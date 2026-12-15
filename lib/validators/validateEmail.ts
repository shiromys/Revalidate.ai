import { Resolver } from 'dns/promises';

const dnsResolver = new Resolver();
dnsResolver.setServers(
  process.env.DNS_SERVERS ? process.env.DNS_SERVERS.split(',').map((s) => s.trim()) : ['1.1.1.1', '8.8.8.8']
);

const DISPOSABLE_DOMAINS = new Set(
  (process.env.DISPOSABLE_DOMAINS
    ? process.env.DISPOSABLE_DOMAINS.split(',').map((d) => d.trim().toLowerCase())
    : ['mailinator.com', '10minutemail.com', 'guerrillamail.com', 'yopmail.com', 'tempmail.com', 'burnermail.io', 'temp-mail.org', 'throwaway.email']
  ).filter((d) => d.length > 0)
);

const ROLE_PREFIXES = new Set(
  (process.env.ROLE_EMAIL_PREFIXES
    ? process.env.ROLE_EMAIL_PREFIXES.split(',').map((r) => r.trim().toLowerCase())
    : ['admin', 'support', 'info', 'sales', 'contact', 'jobs', 'marketing', 'billing', 'help', 'team', 'office', 'noreply', 'no-reply']
  ).filter((r) => r.length > 0)
);

export interface BasicValidationResult {
  valid: boolean;
  syntaxValid: boolean;
  mxValid: boolean;
  disposableValid: boolean;
  roleValid: boolean;
  customStatus: string;
  reason: string;
}

function validateSyntax(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function checkMXRecords(domain: string): Promise<boolean> {
  try {
    return (await dnsResolver.resolveMx(domain)).length > 0;
  } catch {
    try {
      return (await dnsResolver.resolve4(domain)).length > 0;
    } catch {
      return false;
    }
  }
}

export async function validateEmailBasic(rawEmail: string): Promise<BasicValidationResult> {
  const email = rawEmail.toLowerCase().trim();
  const isSyntaxValid = validateSyntax(email);
  const [prefix, domain] = email.split('@');
  const isDisposable = domain ? DISPOSABLE_DOMAINS.has(domain) : false;
  const isRoleBased = prefix ? ROLE_PREFIXES.has(prefix) : false;

  if (!isSyntaxValid || !domain) {
    return { valid: false, syntaxValid: false, mxValid: false, disposableValid: false, roleValid: !isRoleBased, customStatus: 'Undeliverable', reason: 'Invalid Syntax or Domain' };
  }

  const isMxValid = await checkMXRecords(domain);
  const isOverallValid = isSyntaxValid && isMxValid && !isDisposable;
  const customStatus = !isMxValid ? 'Undeliverable' : isDisposable ? 'Risky (Temporary Email)' : 'Deliverable';

  return {
    valid: isOverallValid, syntaxValid: isSyntaxValid, mxValid: isMxValid,
    disposableValid: !isDisposable, roleValid: !isRoleBased, customStatus,
    reason: isOverallValid ? 'Valid Email Address' : 'Undeliverable',
  };
}