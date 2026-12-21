import * as dns from 'dns/promises';
import * as net from 'net';

interface ValidationResult {
  valid: boolean;
  reason: string;
  syntaxValid: boolean;
  mxValid: boolean;
  isCatchAll?: boolean;
}

interface MXRecord {
  exchange: string;
  priority: number;
}

async function getAllMXRecords(domain: string): Promise<MXRecord[]> {
  try {
    const records = await dns.resolveMx(domain);
    if (!records || records.length === 0) return [];
    return records.sort((a, b) => a.priority - b.priority);
  } catch {
    return [];
  }
}

function parseSMTPCode(response: string): { code: number; isTemporary: boolean; isPermanent: boolean; isSuccess: boolean } {
  const code = parseInt(response.substring(0, 3)) || 500;
  return {
    code,
    isSuccess: code >= 200 && code < 300,
    isTemporary: code >= 400 && code < 500, // Greylisting (421, 450, 451)
    isPermanent: code >= 500 && code < 600, // Hard bounce (550)
  };
}

function pingSMTPServer(mxHost: string, targetEmail: string, timeoutMs = 5000): Promise<{ success: boolean; code: number; msg: string; isGreylisted: boolean }> {
  return new Promise((resolve) => {
    // Explicit family: 4 forces clean IPv4 network routing
    const socket = net.createConnection({ port: 25, host: mxHost, family: 4 });
    let stage = 0; 
    let resolved = false;

    socket.setTimeout(timeoutMs);
    socket.setEncoding('utf-8');

    const safeResolve = (success: boolean, code: number, msg: string, isGreylisted = false) => {
      if (resolved) return;
      resolved = true;
      socket.destroy();
      resolve({ success, code, msg, isGreylisted });
    };

    socket.on('connect', () => {});

    socket.on('data', (data: string) => {
      const response = data.trim();
      const status = parseSMTPCode(response);

      if (status.isTemporary) return safeResolve(false, status.code, response, true);
      if (status.isPermanent) return safeResolve(false, status.code, response, false);

      switch (stage) {
        case 0:
          stage = 1;
          socket.write(`HELO revalidate.ai\r\n`);
          break;
        case 1:
          stage = 2;
          socket.write(`MAIL FROM:<verify@revalidate.ai>\r\n`);
          break;
        case 2:
          stage = 3;
          socket.write(`RCPT TO:<${targetEmail}>\r\n`);
          break;
        case 3:
          if (status.isSuccess) safeResolve(true, status.code, response);
          else safeResolve(false, status.code, response);
          break;
      }
    });

    socket.on('timeout', () => safeResolve(false, 408, 'Timeout', true));
    socket.on('error', (err) => safeResolve(false, 500, err.message, false));
    socket.on('close', () => safeResolve(false, 499, 'Closed', false));
  });
}

async function executeSMTPCheckWithRetries(mxRecords: MXRecord[], targetEmail: string): Promise<{ success: boolean; code: number; msg: string }> {
  const backoffDelays = [1000, 3000, 9000]; // Day 10 backoff steps

  // Priority fallback loop
  for (let m = 0; m < Math.min(mxRecords.length, 3); m++) {
    const mxHost = mxRecords[m].exchange;

    for (let attempt = 0; attempt <= backoffDelays.length; attempt++) {
      const result = await pingSMTPServer(mxHost, targetEmail);

      if (result.success || !result.isGreylisted) return result;

      if (attempt < backoffDelays.length) {
        await new Promise((resolve) => setTimeout(resolve, backoffDelays[attempt]));
      }
    }
  }
  return { success: false, code: 421, msg: 'All MX targets throttled or failed' };
}

export async function validateEmailFull(email: string): Promise<ValidationResult> {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    return { valid: false, reason: 'Invalid Email Syntax', syntaxValid: false, mxValid: false };
  }

  const [, domain] = email.split('@');
  const mxRecords = await getAllMXRecords(domain);
  if (mxRecords.length === 0) {
    return { valid: false, reason: 'No active MX records found', syntaxValid: true, mxValid: false };
  }

  // Real SMTP handshake verification execution
  const candidateCheck = await executeSMTPCheckWithRetries(mxRecords, email);
  if (!candidateCheck.success) {
    return { valid: false, reason: `Rejected with SMTP Code ${candidateCheck.code}`, syntaxValid: true, mxValid: true };
  }

  // Catch-all system detection sweep
  const fakeString = `invalid-mailbox-random-${Math.floor(Math.random() * 100000)}@${domain}`;
  const catchAllCheck = await executeSMTPCheckWithRetries(mxRecords, fakeString);

  if (catchAllCheck.success) {
    return { valid: true, reason: 'Catch-all server system detected.', syntaxValid: true, mxValid: true, isCatchAll: true };
  }

  return { valid: true, reason: 'Email verified via deep handshake.', syntaxValid: true, mxValid: true, isCatchAll: false };
}
