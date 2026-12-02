import fs from 'node:fs';
import path from 'node:path';

/**
 * Dear You Secret & Credential Leakage Scanner
 * Audits frontend client files, backend code, config, and `.next/static` production bundles
 * to guarantee confidential server secrets never leak into client code or source control.
 */

const CONFIDENTIAL_ENV_KEYS = [
  'SUPABASE_SERVICE_ROLE_KEY',
  'RECIPIENT_JWT_SECRET',
  'SESSION_SECRET',
  'SMTP_PASS',
  'SMTP_USER',
  'RESEND_API_KEY',
  'FAST2SMS_API_KEY',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_ACCOUNT_SID',
  'CLOUDFLARE_TURNSTILE_SECRET_KEY',
];

const FORBIDDEN_LITERALS = [
  { label: 'Hardcoded session fallback secret', regex: /dearyou_secure_persistent_session_secret_2026_xyz/ },
  { label: 'Hardcoded recipient fallback secret', regex: /dear-you-recipient-super-secret-key-32-chars-long/ },
  { label: 'Supabase secret key literal', regex: /sb_secret_[A-Za-z0-9_-]{12,}/ },
  { label: 'Vercel temporary CLI token', regex: /vcn_[A-Za-z0-9_-]{16,}/ },
  { label: 'Resend API key literal', regex: /\bre_[A-Za-z0-9_]{20,}\b/ },
  { label: 'Stripe live key literal', regex: /\bsk_live_[A-Za-z0-9]{16,}\b/ },
  { label: 'AWS Access Key literal', regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: 'GitHub token literal', regex: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}\b/ },
  { label: 'Google API key literal', regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { label: 'Slack token literal', regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { label: 'Postgres connection URI with embedded password', regex: /postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@(?!localhost|127\.0\.0\.1)/i },
  { label: 'Private key block', regex: /BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/ },
];

const findings = [];

function walkFiles(dir, exts) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, exts));
    } else if (!exts || exts.some((ext) => entry.name.endsWith(ext))) {
      results.push(full);
    }
  }
  return results;
}

// 1. Scan client components & client pages in src/
for (const file of walkFiles('src', ['.ts', '.tsx', '.js', '.jsx'])) {
  const content = fs.readFileSync(file, 'utf8');
  const firstLines = content.split(/\r?\n/, 5).join('\n');
  const isClientFile = /^(['"])use client\1;/m.test(firstLines);

  for (const { label, regex } of FORBIDDEN_LITERALS) {
    if (regex.test(content)) {
      findings.push(`[${file}] Forbidden literal detected: ${label}`);
    }
  }

  if (isClientFile) {
    for (const secretName of CONFIDENTIAL_ENV_KEYS) {
      if (new RegExp(`process\\.env\\.${secretName}\\b`).test(content)) {
        findings.push(`[${file}] Client component references confidential env: ${secretName}`);
      }
    }
    if (/@\/lib\/(auth\/roles|auth\/persistent-session|supabase\/admin|mock-data)/.test(content)) {
      findings.push(`[${file}] Client component imports server-only module`);
    }
    if (/kaushikparth(353|363)@gmail\.com/i.test(content) && !file.endsWith(`privacy${path.sep}page.tsx`)) {
      findings.push(`[${file}] Client component embeds internal developer email literal`);
    }
  }
}

// 2. Scan compiled client JS chunks under .next/static (when built)
const staticChunksDir = path.join('.next', 'static');
if (fs.existsSync(staticChunksDir)) {
  for (const file of walkFiles(staticChunksDir, ['.js', '.mjs'])) {
    const content = fs.readFileSync(file, 'utf8');
    for (const secretName of CONFIDENTIAL_ENV_KEYS) {
      if (new RegExp(`\\b${secretName}\\b`).test(content) && !file.includes(`${path.sep}developer${path.sep}settings${path.sep}`)) {
        findings.push(`[${file}] Production client chunk references confidential key name: ${secretName}`);
      }
    }
    for (const { label, regex } of FORBIDDEN_LITERALS) {
      if (regex.test(content)) {
        findings.push(`[${file}] Production client chunk contains secret literal: ${label}`);
      }
    }
    if (/kaushikparth(353|363)@gmail\.com/i.test(content) && !file.includes(`${path.sep}privacy${path.sep}`)) {
      findings.push(`[${file}] Production client chunk exposes developer email literal`);
    }
  }
}

// 3. Scan CI/CD workflows, SQL migrations, scripts, and .env.example for committed credentials
for (const scanDir of ['.github', 'supabase', 'scripts']) {
  for (const file of walkFiles(scanDir, ['.yml', '.yaml', '.sql', '.mjs', '.js', '.ts'])) {
    if (path.resolve(file) === path.resolve('scripts/scan-secrets.mjs')) continue;
    const content = fs.readFileSync(file, 'utf8');
    for (const { label, regex } of FORBIDDEN_LITERALS) {
      if (regex.test(content)) {
        findings.push(`[${file}] Exposed credential pattern in repo artifact: ${label}`);
      }
    }
  }
}

if (fs.existsSync('.env.example')) {
  const envEx = fs.readFileSync('.env.example', 'utf8');
  for (const { label, regex } of FORBIDDEN_LITERALS) {
    if (regex.test(envEx)) {
      findings.push(`[.env.example] Real credential detected inside template: ${label}`);
    }
  }
}

// 4. Verify .gitignore excludes .env files, .vercel, and isolated upload storage
const gitignore = fs.existsSync('.gitignore') ? fs.readFileSync('.gitignore', 'utf8') : '';
if (!gitignore.includes('.env.*') || !gitignore.includes('.vercel') || !gitignore.includes('.private-storage')) {
  findings.push('[.gitignore] Missing .env.*, .vercel, or .private-storage ignore rule');
}

if (findings.length > 0) {
  console.error('❌ Secret & Credential Leakage Scan FAILED:');
  for (const f of findings) {
    console.error(`  - ${f}`);
  }
  process.exit(1);
}

console.log('✅ Secret & Credential Leakage Scan passed cleanly (0 findings).');
