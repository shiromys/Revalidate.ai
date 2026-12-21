require('dotenv').config();
const express = require('express');
const cors = require('cors');
const dns = require('dns').promises;
const net = require('net');

const app = express();
app.use(express.json());
app.use(cors());

// S-3: shared-secret check for /api/verify. The caller must send the X-Verify-Token header.
// If VERIFY_API_TOKEN is not set on the server, every request is refused (fail closed).
const crypto = require('crypto');
function requireVerifyToken(req, res, next) {
    const expected = process.env.VERIFY_API_TOKEN;
    if (!expected) {
        console.error('VERIFY_API_TOKEN is not set: refusing request');
        return res.status(503).json({ error: 'Service not configured' });
    }
    const given = Buffer.from(req.get('X-Verify-Token') || '');
    const wanted = Buffer.from(expected);
    if (given.length === wanted.length && crypto.timingSafeEqual(given, wanted)) return next();
    return res.status(401).json({ error: 'Unauthorized' });
}

// Complete greylist code set — the live version only checked 451/452 and
// missed 450/421, which meant some temp-fails were reported as permanent
// "Undeliverable" instead of being recognized as greylisting.
const GREYLIST_CODES = new Set(['421', '450', '451', '452']);

// Known "accept-then-bounce" perimeter security gateways. These providers
// deliberately accept almost every RCPT TO at the network edge — a "250" is
// only a promise the gateway didn't reject it, NOT confirmation the mailbox
// exists. The real bounce (if any) happens asynchronously later, which a
// live probe structurally cannot see.
const ACCEPT_ALL_GATEWAY_PATTERNS = [
    /\.mail\.protection\.outlook\.com$/i, // Microsoft 365 / Exchange Online Protection
    /\.cf-emailsecurity\.net$/i,          // Cloudflare Area 1
    /\.pphosted\.com$/i,                  // Proofpoint
    /\.mimecast\.com$/i,                  // Mimecast
    /\.barracudanetworks\.com$/i,         // Barracuda
];

function isAcceptAllGateway(mailServer) {
    return ACCEPT_ALL_GATEWAY_PATTERNS.some((pattern) => pattern.test(mailServer));
}

/**
 * Single RCPT TO probe against one mailbox address. Unchanged in structure
 * from the live version — this state machine was already correct, it does
 * wait for and read the actual RCPT TO response before deciding.
 */
function probeMailbox(email, mailServer) {
    return new Promise((resolve) => {
        const socket = net.createConnection(25, mailServer);
        socket.setEncoding('utf-8');
        socket.setTimeout(10000);

        let step = 0;
        let result = { valid: false, code: null, reason: "Connection failed or timed out" };

        socket.on('data', (data) => {
            const response = data.toString();
            const code = response.substring(0, 3);
            console.log(`[SMTP] Server replied: ${response.trim()}`);

            if (step === 0 && code === '220') {
                socket.write('HELO revalidate.ai\r\n');
                step++;
            } else if (step === 1 && code === '250') {
                socket.write('MAIL FROM:<ping@revalidate.ai>\r\n');
                step++;
            } else if (step === 2 && code === '250') {
                socket.write(`RCPT TO:<${email}>\r\n`);
                step++;
            } else if (step === 3) {
                step++; // Increment step so 221 QUIT response doesn't overwrite the result
                if (GREYLIST_CODES.has(code)) {
                    result = { valid: false, code, reason: "Greylisted (Try again later)" };
                } else if (code === '250' || code === '251') {
                    result = { valid: true, code, reason: "Deliverable" };
                } else if (code.startsWith('5')) {
                    result = { valid: false, code, reason: `Undeliverable (SMTP ${code})` };
                } else {
                    result = { valid: false, code, reason: `Ambiguous SMTP response: ${code}` };
                }
                socket.write('QUIT\r\n');
            }
        });

        socket.on('error', (err) => {
            console.error(`[SMTP] Error: ${err.message}`);
            result = { valid: false, code: 'ERROR', reason: `SMTP Port 25 Blocked/Failed: ${err.message}` };
            resolve(result);
        });

        socket.on('timeout', () => {
            console.error(`[SMTP] Timeout on Port 25`);
            result = { valid: false, code: 'TIMEOUT', reason: "SMTP Handshake Timed Out" };
            socket.destroy();
            resolve(result);
        });

        socket.on('end', () => {
            resolve(result);
        });
    });
}

/**
 * THE FIX FOR YOUR MAIN ISSUE: probes a randomly-generated, essentially
 * guaranteed-nonexistent mailbox at the same domain. If the server accepts
 * that too, the domain is a catch-all — meaning a "250 Deliverable" for the
 * REAL target address doesn't actually confirm that specific mailbox
 * exists, since the server would say yes to almost anything.
 *
 * This was completely absent from the live api.js. It's the most likely
 * cause of your "45 of 50 deliverable, evenly spread across unrelated
 * domains" pattern — catch-all misconfiguration is a property of each
 * individual company's mail server, not tied to a specific vendor, so it
 * shows up scattered at random exactly like you described.
 */
async function detectCatchAll(domain, mailServer) {
    const randomLocalPart = `no-such-user-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const probeAddress = `${randomLocalPart}@${domain}`;

    try {
        const result = await probeMailbox(probeAddress, mailServer);
        // If the server accepts a mailbox we just invented, it's catch-all.
        return result.valid === true;
    } catch (err) {
        console.error(`[Catch-All Probe] Error: ${err.message}`);
        return false; // inconclusive — don't block a real result on a failed probe
    }
}

app.get('/', (req, res) => {
    res.status(200).json({ status: 'online', message: 'Revalidate.ai Worker is running!' });
});

app.post('/api/verify', requireVerifyToken, async (req, res) => {
    const { email } = req.body;

    if (!email || !email.includes('@')) {
        return res.status(400).json({ valid: false, error: "Please provide a valid email address." });
    }

    const domain = email.split('@')[1];

    try {
        console.log(`\n🔍 Starting Deep Validation for: ${email}`);

        const mxRecords = await dns.resolveMx(domain);
        if (!mxRecords || mxRecords.length === 0) {
            return res.status(200).json({ valid: false, mxValid: false, reason: "No mail servers found for this domain." });
        }

        mxRecords.sort((a, b) => a.priority - b.priority);
        const topMailServer = mxRecords[0].exchange;
        console.log(`✅ Found Mail Server: ${topMailServer}. Starting Port 25 Handshake...`);

        const smtpResult = await probeMailbox(email, topMailServer);

        // If the target mailbox was rejected outright, that's a trustworthy
        // signal on its own — no need to run the catch-all or gateway checks.
        if (!smtpResult.valid) {
            return res.status(200).json({
                valid: false,
                syntaxValid: true,
                mxValid: true,
                mail_server_found: topMailServer,
                smtpCode: smtpResult.code,
                isCatchAll: false,
                isAcceptAllGateway: false,
                reason: smtpResult.reason,
            });
        }

        // The target mailbox was accepted (250/251). Before trusting that,
        // check whether this is a known accept-all perimeter gateway, and
        // separately whether the domain itself is catch-all.
        const gatewayHit = isAcceptAllGateway(topMailServer);

        if (gatewayHit) {
            console.log(`🚧 ${topMailServer} matches a known accept-all perimeter gateway — downgrading.`);
            return res.status(200).json({
                valid: false,
                syntaxValid: true,
                mxValid: true,
                mail_server_found: topMailServer,
                smtpCode: smtpResult.code,
                isCatchAll: false,
                isAcceptAllGateway: true,
                validationCertainty: 0.4,
                reason: `Accepted by a perimeter security gateway (${topMailServer}) — mailbox existence not independently confirmed`,
            });
        }

        console.log(`🔎 Running catch-all probe against ${domain}...`);
        const isCatchAll = await detectCatchAll(domain, topMailServer);

        if (isCatchAll) {
            console.log(`⚠️  ${domain} is a catch-all domain — cannot confirm ${email} specifically.`);
            return res.status(200).json({
                valid: false,
                syntaxValid: true,
                mxValid: true,
                mail_server_found: topMailServer,
                smtpCode: smtpResult.code,
                isCatchAll: true,
                isAcceptAllGateway: false,
                validationCertainty: 0.3,
                reason: "Catch-All Domain Detected — cannot confirm this specific mailbox exists",
            });
        }

        // Genuinely confirmed: real 250, not a gateway, not catch-all.
        return res.status(200).json({
            valid: true,
            syntaxValid: true,
            mxValid: true,
            mail_server_found: topMailServer,
            smtpCode: smtpResult.code,
            isCatchAll: false,
            isAcceptAllGateway: false,
            validationCertainty: 0.9,
            reason: smtpResult.reason,
        });

    } catch (error) {
        console.error(`❌ Validation Error:`, error.message);
        return res.status(200).json({ valid: false, mxValid: false, reason: "Domain DNS lookup failed." });
    }
});

const PORT = 3000;
app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 Express Worker listening on port ${PORT}`);
});
