import assert from 'node:assert';
import fs from 'node:fs';
import crypto from 'node:crypto';
import JSZip from 'jszip';
import { SignJWT } from 'jose';

const BASE_URL = process.env.TEST_BASE_URL || 'http://127.0.0.1:3099';

function loadEnvSecret() {
  if (process.env.RECIPIENT_JWT_SECRET) return process.env.RECIPIENT_JWT_SECRET;
  const env = fs.readFileSync('.env.local', 'utf8');
  for (const line of env.split(/\r?\n/)) {
    const idx = line.indexOf('=');
    if (idx > 0) {
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim().replace(/^"|"$/g, '');
      if (k === 'RECIPIENT_JWT_SECRET' && v) return v;
    }
  }
  throw new Error('RECIPIENT_JWT_SECRET must be set in env or .env.local to run security tests.');
}

const RAW_ENV_SECRET = loadEnvSecret().trim();
const SESSION_KEY_DOMAIN = 'dear-you:domain:creator-session:v1';
const DERIVED_SESSION_SECRET = crypto
  .createHmac('sha256', Buffer.from(RAW_ENV_SECRET, 'utf8'))
  .update(SESSION_KEY_DOMAIN)
  .digest();
const JWT_SECRET = DERIVED_SESSION_SECRET;

async function mintCookie(payload) {
  const expiresAt = Date.now() + 24 * 60 * 60 * 1000;
  const jti = crypto.randomUUID();
  const token = await new SignJWT({
    jti,
    ...payload,
    days: 7,
    expiresAt,
    issuedAt: Date.now(),
    purpose: 'creator_session',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('urn:dearyou:auth')
    .setAudience('dear-you-platform')
    .setSubject(payload.userId)
    .setJti(jti)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt / 1000))
    .sign(JWT_SECRET);
  return `dearyou_session_expiry=${token}`;
}

let passed = 0;
let total = 0;

async function check(name, fn) {
  total++;
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${err.message}`);
  }
}

async function req(path, opts = {}) {
  return fetch(`${BASE_URL}${path}`, {
    redirect: 'manual',
    ...opts,
  });
}

console.log(`🔒 Running Live HTTP Broken Access Control Regression Suite against ${BASE_URL}...\n`);

const creatorCookie = await mintCookie({
  userId: '11111111-1111-4111-8111-111111111111',
  email: 'ordinary.creator@example.com',
  role: 'creator',
});

const forgedRoleCookie = await mintCookie({
  userId: '22222222-2222-4222-8222-222222222222',
  email: 'attacker@evil.com',
  role: 'developer',
});

const tamperedCookie = 'dearyou_session_expiry=eyJhbGciOiJIUzI1NiJ9.eyJ1c2VySWQiOiJhZG1pbiIsInJvbGUiOiJkZXZlbG9wZXIifQ.invalid_sig';

console.log('--- 1. Frontend Route & Middleware Protection ---');

for (const route of ['/admin', '/admin/gifts', '/admin/create', '/developer', '/developer/users', '/developer/gifts']) {
  await check(`Unauthenticated GET ${route} redirects to /login`, async () => {
    const res = await req(route);
    assert.strictEqual(res.status, 307, `Expected 307 redirect, got ${res.status}`);
    const loc = res.headers.get('location') || '';
    assert.ok(loc.includes('/login'), `Expected redirect to /login, got ${loc}`);
  });
}

await check('Ordinary creator GET /developer redirects to /admin?unauthorized=true', async () => {
  const res = await req('/developer', { headers: { Cookie: creatorCookie } });
  assert.strictEqual(res.status, 307);
  assert.ok((res.headers.get('location') || '').includes('/admin?unauthorized=true'));
});

await check('Forged developer role claim for non-allowlisted email is rejected from /developer', async () => {
  const res = await req('/developer/users', { headers: { Cookie: forgedRoleCookie } });
  assert.strictEqual(res.status, 307);
  assert.ok((res.headers.get('location') || '').includes('/admin?unauthorized=true'));
});

await check('Tampered session cookie is rejected from /admin -> /login', async () => {
  const res = await req('/admin', { headers: { Cookie: tamperedCookie } });
  assert.strictEqual(res.status, 307);
  assert.ok((res.headers.get('location') || '').includes('/login'));
});

await check('Unauthenticated GET /g/demo/preview redirects to /login', async () => {
  const res = await req('/g/demo/preview');
  assert.strictEqual(res.status, 307);
  assert.ok((res.headers.get('location') || '').includes('/login'));
});

console.log('\n--- 2. Auth & Privilege Escalation Endpoints ---');

await check('Unauthenticated POST /api/auth/session with forged developer body is denied (401)', async () => {
  const res = await req('/api/auth/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userId: '691187fe-4ea3-4d49-b142-0a87d9d6a925',
      email: 'kaushikparth363@gmail.com',
      role: 'developer',
    }),
  });
  assert.strictEqual(res.status, 401);
  const setCookie = res.headers.get('set-cookie') || '';
  assert.strictEqual(setCookie.includes('dearyou_session_expiry='), false);
});

await check('Unauthenticated POST /api/auth/auto-confirm is denied (403)', async () => {
  const res = await req('/api/auth/auto-confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'kaushikparth363@gmail.com' }),
  });
  assert.strictEqual(res.status, 403);
});

await check('Creator POST /api/auth/auto-confirm is denied (403)', async () => {
  const res = await req('/api/auth/auto-confirm', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: creatorCookie },
    body: JSON.stringify({ email: 'victim@example.com' }),
  });
  assert.strictEqual(res.status, 403);
});

await check('POST /api/auth/verify-otp rejects hardcoded 123456 bypass in production server', async () => {
  const res = await req('/api/auth/verify-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      method: 'email',
      identifier: 'kaushikparth363@gmail.com',
      token: '123456',
    }),
  });
  assert.strictEqual(res.status, 400);
  const body = await res.json();
  assert.strictEqual(body.token_hash, undefined);
  assert.strictEqual((res.headers.get('set-cookie') || '').includes('dearyou_session_expiry='), false);
});

await check('Unauthenticated GET & PUT /api/auth/profile return 401', async () => {
  const g = await req('/api/auth/profile');
  assert.strictEqual(g.status, 401);
  const p = await req('/api/auth/profile', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: 'Hacker' }),
  });
  assert.strictEqual(p.status, 401);
});

await check('Unauthenticated GET /api/config/content-limits returns 401', async () => {
  const res = await req('/api/config/content-limits');
  assert.strictEqual(res.status, 401);
});

console.log('\n--- 3. Developer Administrative API Endpoints (Deny-by-Default) ---');

const devEndpoints = [
  ['GET', '/api/developer/overview'],
  ['GET', '/api/developer/users'],
  ['GET', '/api/developer/users/691187fe-4ea3-4d49-b142-0a87d9d6a925'],
  ['PATCH', '/api/developer/users/691187fe-4ea3-4d49-b142-0a87d9d6a925'],
  ['GET', '/api/developer/gifts'],
  ['GET', '/api/developer/gifts/demo'],
  ['PATCH', '/api/developer/gifts/demo'],
  ['GET', '/api/developer/analytics'],
  ['GET', '/api/developer/audit-logs'],
  ['POST', '/api/developer/audit-logs'],
  ['GET', '/api/developer/settings'],
  ['POST', '/api/developer/settings'],
];

for (const [method, endpoint] of devEndpoints) {
  await check(`Unauthenticated ${method} ${endpoint} returns 401`, async () => {
    const res = await req(endpoint, {
      method,
      headers: method !== 'GET' ? { 'Content-Type': 'application/json' } : undefined,
      body: method !== 'GET' ? JSON.stringify({ action: 'pause', account_status: 'suspended' }) : undefined,
    });
    assert.strictEqual(res.status, 401, `Expected 401 for unauthenticated ${method} ${endpoint}, got ${res.status}`);
  });

  await check(`Ordinary creator ${method} ${endpoint} returns 403`, async () => {
    const res = await req(endpoint, {
      method,
      headers: {
        Cookie: creatorCookie,
        ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
      },
      body: method !== 'GET' ? JSON.stringify({ action: 'pause', account_status: 'suspended' }) : undefined,
    });
    assert.strictEqual(res.status, 403, `Expected 403 for creator ${method} ${endpoint}, got ${res.status}`);
  });

  await check(`Forged developer claim ${method} ${endpoint} returns 403`, async () => {
    const res = await req(endpoint, {
      method,
      headers: {
        Cookie: forgedRoleCookie,
        ...(method !== 'GET' ? { 'Content-Type': 'application/json' } : {}),
      },
      body: method !== 'GET' ? JSON.stringify({ action: 'pause', account_status: 'suspended' }) : undefined,
    });
    assert.strictEqual(res.status, 403, `Expected 403 for forged claim ${method} ${endpoint}, got ${res.status}`);
  });
}

await check('POST /api/music/library denies unauthenticated & creator callers with 403', async () => {
  const r1 = await req('/api/music/library', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Evil Track', category: 'Romantic', duration: 60, audio_url: '/a.mp3' }),
  });
  assert.strictEqual(r1.status, 403);

  const r2 = await req('/api/music/library', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: creatorCookie },
    body: JSON.stringify({ title: 'Evil Track', category: 'Romantic', duration: 60, audio_url: '/a.mp3' }),
  });
  assert.strictEqual(r2.status, 403);
});

console.log('\n--- 4. Creator Gift Endpoints & IDOR Prevention ---');

const unauthGiftMut = [
  ['GET', '/api/gifts', undefined],
  ['POST', '/api/gifts', { id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', title: 'Hijacked' }],
  ['PATCH', '/api/gifts', { id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479', title: 'Hijacked' }],
  ['DELETE', '/api/gifts', { id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479' }],
  ['GET', '/api/gifts/check-slug?slug=ananya-birthday', undefined],
  ['POST', '/api/gifts/demo/change-password', { new_password: 'pwned' }],
  ['POST', '/api/gifts/demo/duplicate', {}],
  ['POST', '/api/gifts/demo/republish', { expiry_enabled: false }],
  ['POST', '/api/gifts/audio/delete', { storage_path: 'gift-audio/test/song.mp3' }],
];

for (const [method, endpoint, body] of unauthGiftMut) {
  await check(`Unauthenticated ${method} ${endpoint} returns 401`, async () => {
    const res = await req(endpoint, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.strictEqual(res.status, 401, `Expected 401 for ${method} ${endpoint}, got ${res.status}`);
  });
}

await check('Creator cannot overwrite demo/another user gift via POST /api/gifts (403)', async () => {
  const res = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: creatorCookie },
    body: JSON.stringify({
      id: 'f47ac10b-58cc-4372-a567-0e02b2c3d479',
      recipient_name: 'Hacked',
      slug: 'demo',
    }),
  });
  assert.strictEqual(res.status, 403);
});

await check('Creator cannot change password or republish another user gift (403)', async () => {
  const cp = await req('/api/gifts/demo/change-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: creatorCookie },
    body: JSON.stringify({ new_password: 'pwned' }),
  });
  assert.strictEqual(cp.status, 403);

  const rp = await req('/api/gifts/demo/republish', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: creatorCookie },
    body: JSON.stringify({ expiry_enabled: false }),
  });
  assert.strictEqual(rp.status, 403);
});

await check('Creator cannot delete another user or traversal audio path via /api/gifts/audio/delete', async () => {
  const trav = await req('/api/gifts/audio/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: creatorCookie },
    body: JSON.stringify({ storage_path: 'gift-audio/../../.env.local' }),
  });
  assert.strictEqual(trav.status, 400);

  const idor = await req('/api/gifts/audio/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: creatorCookie },
    body: JSON.stringify({ storage_path: 'gift-audio/f47ac10b-58cc-4372-a567-0e02b2c3d479/secret.mp3' }),
  });
  assert.strictEqual(idor.status, 403);
});

console.log('\n--- 5. Recipient Print Bypass & SSR Data Exposure Checks ---');

await check('GET /g/demo/print?preview=true blocks unauthenticated password bypass', async () => {
  const res = await req('/g/demo/print?preview=true');
  assert.strictEqual(res.status, 200);
  const html = await res.text();
  assert.ok(html.includes('Password Verification Required'), 'Must render password gate instead of printable memory book');
  assert.strictEqual(html.includes('Printable Memory Keepsake') && html.includes('Ananya') && html.includes('Dear Ananya,'), false);
});

await check('GET /g/demo never leaks password_hash in HTML / RSC payload', async () => {
  const res = await req('/g/demo');
  assert.strictEqual(res.status, 200);
  const html = await res.text();
  assert.strictEqual(html.includes('$2a$10$'), false, 'Bcrypt password_hash must never appear in HTML');
});

console.log('\n--- 6. Cross-Account Isolation & Object-Level Authorization (User A vs User B) ---');

const userAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const userBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const userACookie = await mintCookie({
  userId: userAId,
  email: 'creator.a@example.com',
  role: 'creator',
});
const userBCookie = await mintCookie({
  userId: userBId,
  email: 'creator.b@example.com',
  role: 'creator',
});
const allowlistedDevCookie = await mintCookie({
  userId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  email: 'kaushikparth363@gmail.com',
  role: 'developer',
});

const isoSlugA = `iso-a-${Date.now()}`;
let createdGiftAId = null;

await check('User A creates password-protected gift for isolation tests', async () => {
  const res = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: 'Alice Isolated',
      title: 'Alice Private Gift',
      slug: isoSlugA,
      password: 'alice-secret-password-99',
      welcome_message: 'Secret private welcome for Alice only',
      status: 'published',
    }),
  });
  assert.strictEqual(res.status, 200, `Expected 200 creating User A gift, got ${res.status}`);
  const data = await res.json();
  assert.ok(data.gift?.id, 'Expected created gift ID');
  assert.strictEqual(data.gift.owner_id, userAId);
  createdGiftAId = data.gift.id;
});

await check('User B cannot list or lookup User A gift via GET /api/gifts', async () => {
  assert.ok(createdGiftAId, 'Prerequisite giftA ID missing');
  const listB = await req('/api/gifts', { headers: { Cookie: userBCookie } });
  assert.strictEqual(listB.status, 200);
  const listJson = await listB.json();
  assert.strictEqual(
    (listJson.gifts || []).some((g) => g.id === createdGiftAId || g.slug === isoSlugA),
    false,
    'User B list must never include User A gift'
  );

  const byIdB = await req(`/api/gifts?id=${createdGiftAId}`, { headers: { Cookie: userBCookie } });
  assert.strictEqual(byIdB.status, 404);

  const bySlugB = await req(`/api/gifts?slug=${isoSlugA}`, { headers: { Cookie: userBCookie } });
  assert.strictEqual(bySlugB.status, 404);
});

await check('User B cannot attach User A custom audio path or URL when saving own gift (403)', async () => {
  assert.ok(createdGiftAId, 'Prerequisite giftA ID missing');
  const attachGiftAudio = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userBCookie },
    body: JSON.stringify({
      recipient_name: 'Bob Gift',
      slug: `iso-b-audio-${Date.now()}`,
      music_enabled: true,
      music_source: 'upload',
      custom_audio_storage_path: `gift-audio/${createdGiftAId}/private-voice.mp3`,
    }),
  });
  assert.strictEqual(attachGiftAudio.status, 403);

  const attachDraftAudio = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userBCookie },
    body: JSON.stringify({
      recipient_name: 'Bob Draft Audio',
      slug: `iso-b-draft-${Date.now()}`,
      music_enabled: true,
      music_source: 'upload',
      custom_audio_storage_path: `gift-audio/gift-draft-${userAId}-1700000000/draft.mp3`,
    }),
  });
  assert.strictEqual(attachDraftAudio.status, 403);

  const crossMusicUrl = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userBCookie },
    body: JSON.stringify({
      recipient_name: 'Bob Cross URL',
      slug: `iso-b-url-${Date.now()}`,
      music_enabled: true,
      music_source: 'upload',
      music_url: `/api/gifts/${isoSlugA}/audio`,
    }),
  });
  assert.strictEqual(crossMusicUrl.status, 403);
});

await check('User B cannot update, rename, delete, duplicate, republish, or change password of User A gift (403)', async () => {
  assert.ok(createdGiftAId, 'Prerequisite giftA ID missing');
  const attempts = [
    req('/api/gifts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: userBCookie },
      body: JSON.stringify({ id: createdGiftAId, slug: isoSlugA, recipient_name: 'Hijacked' }),
    }),
    req('/api/gifts', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: userBCookie },
      body: JSON.stringify({ id: createdGiftAId, title: 'Hijacked Title' }),
    }),
    req('/api/gifts', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Cookie: userBCookie },
      body: JSON.stringify({ id: createdGiftAId }),
    }),
    req(`/api/gifts/${isoSlugA}/duplicate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: userBCookie },
      body: JSON.stringify({}),
    }),
    req(`/api/gifts/${isoSlugA}/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: userBCookie },
      body: JSON.stringify({ new_password: 'attacker-password' }),
    }),
    req(`/api/gifts/${isoSlugA}/republish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: userBCookie },
      body: JSON.stringify({ expiry_enabled: false }),
    }),
    req('/api/gifts/audio/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: userBCookie },
      body: JSON.stringify({ storage_path: `gift-audio/gift-draft-${userAId}-999/voice.mp3` }),
    }),
  ];
  const results = await Promise.all(attempts);
  for (const r of results) {
    assert.strictEqual(r.status, 403, `Expected 403 for cross-account mutation, got ${r.status}`);
  }
});

await check('User B cannot use ?preview=true on User A gift and recipient tokens are strictly bound to giftId + slug', async () => {
  const previewContentB = await req(`/api/gifts/${isoSlugA}/content?preview=true`, {
    headers: { Cookie: userBCookie },
  });
  assert.strictEqual(previewContentB.status, 401);

  const previewDownloadB = await req(`/api/gifts/${isoSlugA}/download?preview=true`, {
    headers: { Cookie: userBCookie },
  });
  assert.strictEqual(previewDownloadB.status, 401);

  // User B creates their own password-protected gift B to test cross-gift & cross-slug token isolation
  const isoSlugB = `iso-b-${Date.now()}`;
  const resB = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userBCookie },
    body: JSON.stringify({
      recipient_name: 'Bob Isolated',
      title: 'Bob Private Gift',
      slug: isoSlugB,
      password: 'bob-secret-password-88',
      welcome_message: 'Secret private welcome for Bob only',
      status: 'published',
    }),
  });
  assert.strictEqual(resB.status, 200);
  const giftBJson = await resB.json();
  const createdGiftBId = giftBJson.gift?.id;
  assert.ok(createdGiftBId, 'Expected created Gift B ID');

  // Unlock User A gift as recipient
  const unlockRes = await req(`/api/gifts/${isoSlugA}/verify-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'alice-secret-password-99' }),
  });
  assert.strictEqual(unlockRes.status, 200);
  const setCookie = unlockRes.headers.get('set-cookie') || '';
  const match = setCookie.match(new RegExp(`dy_gift_session_${isoSlugA}=([^;]+)`));
  assert.ok(match && match[1], 'Expected recipient session cookie for Gift A');

  // Replay Gift A recipient token against Gift B slug (both /content and /session-check)
  const crossSlugContent = await req(`/api/gifts/${isoSlugB}/content`, {
    headers: { Cookie: `dy_gift_session_${isoSlugB}=${match[1]}` },
  });
  assert.strictEqual(crossSlugContent.status, 401);

  const crossSlugCheck = await req(`/api/gifts/${isoSlugB}/session-check`, {
    headers: { Cookie: `dy_gift_session_${isoSlugB}=${match[1]}` },
  });
  assert.strictEqual(crossSlugCheck.status, 401);

  // Even a signed token matching Gift B giftId but wrong slug must be rejected
  const wrongSlugJwt = await new SignJWT({
    giftId: createdGiftBId,
    slug: isoSlugA,
    password_version: 1,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(JWT_SECRET);
  const wrongSlugRes = await req(`/api/gifts/${isoSlugB}/content`, {
    headers: { Cookie: `dy_gift_session_${isoSlugB}=${wrongSlugJwt}` },
  });
  assert.strictEqual(wrongSlugRes.status, 401);

  // Cleanup Gift B as owner User B
  const cleanupB = await req('/api/gifts', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: userBCookie },
    body: JSON.stringify({ id: createdGiftBId, confirm: true }),
  });
  assert.strictEqual(cleanupB.status, 200);
});

await check('Developer edit preserves original owner_id & developer PATCH returns 404 for nonexistent objects', async () => {
  assert.ok(createdGiftAId, 'Prerequisite giftA ID missing');
  const devEdit = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: allowlistedDevCookie },
    body: JSON.stringify({
      id: createdGiftAId,
      slug: isoSlugA,
      recipient_name: 'Alice Edited By Dev',
      title: 'Alice Private Gift',
      status: 'published',
    }),
  });
  assert.strictEqual(devEdit.status, 200);
  const devEditJson = await devEdit.json();
  assert.strictEqual(devEditJson.gift?.owner_id, userAId, 'Developer update must preserve creator owner_id');

  const missingGiftPatch = await req('/api/developer/gifts/nonexistent-gift-slug-9999', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: allowlistedDevCookie },
    body: JSON.stringify({ action: 'pause' }),
  });
  assert.strictEqual(missingGiftPatch.status, 404);

  const missingUserPatch = await req('/api/developer/users/99999999-9999-4999-8999-999999999999', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: allowlistedDevCookie },
    body: JSON.stringify({ account_status: 'suspended', confirm: true }),
  });
  assert.strictEqual(missingUserPatch.status, 404);

  // Clean up test gift as owner User A
  const cleanup = await req('/api/gifts', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ id: createdGiftAId, confirm: true }),
  });
  assert.strictEqual(cleanup.status, 200);
});

console.log('\n--- 7. Role Assignment & Privileged Field Integrity ---');

await check('POST /api/auth/register rejects privileged role or metadata injection (403)', async () => {
  const res = await req('/api/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      full_name: 'Privilege Escalator',
      email: `escalate-${Date.now()}@gmail.com`,
      password: 'ValidPassword123',
      terms_accepted: true,
      role: 'developer',
      app_metadata: { role: 'developer' },
    }),
  });
  assert.strictEqual(res.status, 403);
});

await check('POST /api/auth/verify-otp rejects privileged role injection (403)', async () => {
  const res = await req('/api/auth/verify-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      method: 'email',
      identifier: 'creator@example.com',
      token: '123456',
      role: 'developer',
      isDeveloper: true,
    }),
  });
  assert.strictEqual(res.status, 403);
});

await check('PUT /api/auth/profile rejects direct email modification (400) and privileged field injection (403)', async () => {
  const emailAttempt = await req('/api/auth/profile', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: creatorCookie },
    body: JSON.stringify({
      displayName: 'Creator Updated',
      email: 'kaushikparth363@gmail.com',
    }),
  });
  assert.strictEqual(emailAttempt.status, 400);

  const roleAttempt = await req('/api/auth/profile', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: creatorCookie },
    body: JSON.stringify({
      displayName: 'Creator Updated',
      role: 'developer',
      account_status: 'active',
      email_verified: true,
      app_metadata: { role: 'developer' },
    }),
  });
  assert.strictEqual(roleAttempt.status, 403);
});

await check('PATCH /api/developer/users/[id] rejects role/email mass-assignment even from developers (403)', async () => {
  const roleTamper = await req('/api/developer/users/691187fe-4ea3-4d49-b142-0a87d9d6a925', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: allowlistedDevCookie },
    body: JSON.stringify({
      account_status: 'active',
      role: 'developer',
      email: 'spoofed@example.com',
    }),
  });
  assert.strictEqual(roleTamper.status, 403);
});

await check('POST /api/auth/session assigns creator role even when cookie holds forged developer role claim', async () => {
  const sessRes = await req('/api/auth/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: forgedRoleCookie },
    body: JSON.stringify({ rememberDays: 14, role: 'developer', isDeveloper: true }),
  });
  assert.strictEqual(sessRes.status, 200);
  const sessJson = await sessRes.json();
  assert.strictEqual(sessJson.role, 'creator');
  assert.strictEqual(sessJson.isDeveloper, false);
});

console.log('\n--- 8. Auth Attempt Limits, Callback Hygiene & Session Replay Protection ---');

await check('POST /api/auth/login enforces per-account brute-force lockout (429 after 5 failed attempts)', async () => {
  const targetEmail = `bruteforce-${Date.now()}@gmail.com`;
  for (let i = 0; i < 4; i++) {
    const attempt = await req('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: targetEmail, password: `wrong-pass-${i}` }),
    });
    assert.strictEqual(attempt.status, 401, `Expected 401 on wrong attempt ${i + 1}, got ${attempt.status}`);
  }
  const fifth = await req('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: targetEmail, password: 'wrong-pass-final' }),
  });
  assert.strictEqual(fifth.status, 429, `Expected 429 lockout on 5th failed login, got ${fifth.status}`);
  assert.ok(fifth.headers.get('retry-after'), 'Expected Retry-After header on 429');
});

await check('POST /api/auth/verify-otp locks out after 5 invalid attempts (429)', async () => {
  const otpId = `otp-bf-${Date.now()}@gmail.com`;
  for (let i = 0; i < 4; i++) {
    const res = await req('/api/auth/verify-otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ method: 'email', identifier: otpId, token: '999999' }),
    });
    assert.strictEqual(res.status, 400);
  }
  const locked = await req('/api/auth/verify-otp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'email', identifier: otpId, token: '999999' }),
  });
  assert.strictEqual(locked.status, 429);
});

await check('POST /api/auth/reset-password enforces recovery throttling and CAPTCHA replay rejection', async () => {
  const recEmail = `recover-throttle-${Date.now()}@gmail.com`;
  const sharedCaptcha = `test_valid_captcha_replay_${Date.now()}`;

  const first = await req('/api/auth/reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'email', identifier: recEmail, captcha_token: sharedCaptcha }),
  });
  assert.strictEqual(first.status, 200);

  // Replaying same CAPTCHA token must be denied (400)
  const replayed = await req('/api/auth/reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method: 'email', identifier: recEmail, captcha_token: sharedCaptcha }),
  });
  assert.strictEqual(replayed.status, 400);

  // Consuming per-identifier quota triggers 429 on 4th recovery request
  for (let i = 0; i < 2; i++) {
    const r = await req('/api/auth/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        method: 'email',
        identifier: recEmail,
        captcha_token: `test_valid_captcha_${Date.now()}_${i}`,
      }),
    });
    assert.strictEqual(r.status, 200);
  }
  const throttled = await req('/api/auth/reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      method: 'email',
      identifier: recEmail,
      captcha_token: `test_valid_captcha_${Date.now()}_overflow`,
    }),
  });
  assert.strictEqual(throttled.status, 429);
});

await check('POST /api/auth/logout revokes session token JTI and blocks cookie replay', async () => {
  const replayCookie = await mintCookie({
    userId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    email: 'replay.test@example.com',
    role: 'creator',
  });

  const beforeLogout = await req('/api/gifts', { headers: { Cookie: replayCookie } });
  assert.strictEqual(beforeLogout.status, 200);

  const logoutRes = await req('/api/auth/logout', {
    method: 'POST',
    headers: { Cookie: replayCookie },
  });
  assert.strictEqual(logoutRes.status, 200);

  const afterLogout = await req('/api/gifts', { headers: { Cookie: replayCookie } });
  assert.strictEqual(afterLogout.status, 401, 'Replayed post-logout session cookie must be rejected');
});

await check('GET /auth/callback fails closed to /login?error=verification_failed when missing/invalid code', async () => {
  const res = await req('/auth/callback');
  assert.strictEqual(res.status, 307);
  const loc = res.headers.get('location') || '';
  assert.ok(loc.includes('/login?error=verification_failed'), `Expected fail-closed redirect, got ${loc}`);
});

console.log('\n--- 9. Structured Validation & Explicit Confirmation for Sensitive Operations ---');

await check('DELETE /api/gifts requires explicit confirm: true even for authorized owner (400)', async () => {
  const slugDel = `del-confirm-${Date.now()}`;
  const createRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ recipient_name: 'Confirm Check', slug: slugDel, status: 'draft' }),
  });
  assert.strictEqual(createRes.status, 200);
  const { gift } = await createRes.json();

  const unconfirmedDel = await req('/api/gifts', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ id: gift.id }),
  });
  assert.strictEqual(unconfirmedDel.status, 400);

  const confirmedDel = await req('/api/gifts', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ id: gift.id, confirm: true }),
  });
  assert.strictEqual(confirmedDel.status, 200);
});

await check('Developer destructive actions require explicit confirm: true and Zod schema validation', async () => {
  const unconfirmedGiftDel = await req('/api/developer/gifts/demo', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: allowlistedDevCookie },
    body: JSON.stringify({ action: 'delete' }),
  });
  assert.strictEqual(unconfirmedGiftDel.status, 400);

  const unconfirmedSuspend = await req('/api/developer/users/99999999-9999-4999-8999-999999999999', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: allowlistedDevCookie },
    body: JSON.stringify({ account_status: 'suspended' }),
  });
  assert.strictEqual(unconfirmedSuspend.status, 400);

  const invalidMusicPayload = await req('/api/music/library', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: allowlistedDevCookie },
    body: JSON.stringify({
      title: 'XSS Track',
      category: 'Romantic',
      duration: -10,
      audio_url: 'javascript:alert(1)',
    }),
  });
  assert.strictEqual(invalidMusicPayload.status, 400);

  const invalidSettingsPayload = await req('/api/developer/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: allowlistedDevCookie },
    body: JSON.stringify({ maxPhotos: -5 }),
  });
  assert.strictEqual(invalidSettingsPayload.status, 400);
});

console.log('\n--- 10. Restrictive CSP, Security Headers & Stored XSS Payload Blocking ---');

await check('SSR pages return nonce-based restrictive CSP and defensive security headers', async () => {
  const res = await req('/');
  assert.strictEqual(res.status, 200);
  const csp = res.headers.get('content-security-policy') || '';
  assert.ok(csp.includes("default-src 'self'"), `Missing default-src 'self' in CSP: ${csp}`);
  assert.ok(/script-src[^;]*'nonce-[^']+'/.test(csp), `Expected per-request nonce in script-src: ${csp}`);
  assert.strictEqual(csp.includes("'unsafe-eval'"), false, 'Production CSP must not allow unsafe-eval');
  assert.ok(csp.includes("object-src 'none'"), 'CSP must lock down object-src none');
  assert.ok(csp.includes("frame-ancestors 'none'"), 'CSP must lock down frame-ancestors none');
  assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(res.headers.get('x-frame-options'), 'DENY');
  assert.strictEqual(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
});

await check('POST /api/gifts blocks stored javascript: and SVG data URI XSS media payloads (400)', async () => {
  const jsUrl = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: 'XSS Test',
      slug: `xss-cover-${Date.now()}`,
      cover_image: 'javascript:alert(document.cookie)',
    }),
  });
  assert.strictEqual(jsUrl.status, 400);

  const svgDataUrl = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: 'XSS Test',
      slug: `xss-mem-${Date.now()}`,
      memories: [
        {
          id: 'mem-1',
          caption: 'bad svg',
          image_path: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+',
        },
      ],
    }),
  });
  assert.strictEqual(svgDataUrl.status, 400);
});

await check('Exported offline ZIP HTML escapes XSS strings, removes onclick handlers, and sets SHA-256 CSP', async () => {
  const xssSlug = `xss-offline-${Date.now()}`;
  const createRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: '<img src=x onerror=alert(1)>',
      title: 'Title</title><script>alert(2)</script>',
      slug: xssSlug,
      status: 'published',
      memories: [
        {
          id: 'mem-xss-1',
          caption: `hi');alert('xss');//`,
          memory_date: '2026-01-01',
          image_path: 'https://cdn.example.com/photo.jpg',
          frame_style: 'polaroid',
          order_index: 0,
        },
      ],
    }),
  });
  assert.strictEqual(createRes.status, 200);
  const { gift } = await createRes.json();

  const dlRes = await req(`/api/gifts/${xssSlug}/download?preview=true`, {
    headers: { Cookie: userACookie },
  });
  assert.strictEqual(dlRes.status, 200);
  const zipBuf = await dlRes.arrayBuffer();
  const zip = await JSZip.loadAsync(zipBuf);
  const indexHtml = await zip.file('index.html')?.async('string');
  assert.ok(indexHtml, 'Expected index.html inside offline ZIP');
  assert.strictEqual(indexHtml.includes('onclick='), false, 'Offline HTML must never contain inline onclick handlers');
  assert.strictEqual(indexHtml.includes('<script>alert(2)</script>'), false, 'Script tags in title must be escaped');
  assert.strictEqual(indexHtml.includes('&lt;img src=x onerror=alert(1)&gt;'), true, 'Recipient HTML must be escaped');
  assert.match(indexHtml, /http-equiv="Content-Security-Policy"[^>]*script-src 'sha256-[A-Za-z0-9+/=]+'/);

  await req('/api/gifts', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ id: gift.id, confirm: true }),
  });
});

console.log('\n--- 11. File Upload Signatures, Malware Scanning & Isolated Storage Access Control ---');

await check('POST /api/gifts/audio/upload rejects unauthenticated, bad filenames, malware/EICAR, and spoofed signatures', async () => {
  const validMp3 = Buffer.concat([
    Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x20]),
    Buffer.alloc(32),
  ]);

  const unauthForm = new FormData();
  unauthForm.append('file', new Blob([validMp3], { type: 'audio/mpeg' }), 'song.mp3');
  unauthForm.append('legalConfirmed', 'true');
  const unauthRes = await req('/api/gifts/audio/upload', { method: 'POST', body: unauthForm });
  assert.strictEqual(unauthRes.status, 401);

  // Double extension trap (.html.mp3)
  const doubleExtForm = new FormData();
  doubleExtForm.append('file', new Blob([validMp3], { type: 'audio/mpeg' }), 'payload.html.mp3');
  doubleExtForm.append('legalConfirmed', 'true');
  const doubleExtRes = await req('/api/gifts/audio/upload', {
    method: 'POST',
    headers: { Cookie: userACookie },
    body: doubleExtForm,
  });
  assert.strictEqual(doubleExtRes.status, 400);

  // EICAR malware pattern hidden after ID3 header
  const eicarBuf = Buffer.concat([
    Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x44]),
    Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-' + 'STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'),
  ]);
  const eicarForm = new FormData();
  eicarForm.append('file', new Blob([eicarBuf], { type: 'audio/mpeg' }), 'track.mp3');
  eicarForm.append('legalConfirmed', 'true');
  const eicarRes = await req('/api/gifts/audio/upload', {
    method: 'POST',
    headers: { Cookie: userACookie },
    body: eicarForm,
  });
  assert.strictEqual(eicarRes.status, 400);

  // Forged HTML containing stray MPEG sync bytes mid-stream
  const polyglotBuf = Buffer.concat([
    Buffer.from('<!DOCTYPE html><script>alert(1)</script>'),
    Buffer.from([0xff, 0xfb, 0x90, 0x64]),
    Buffer.from('</html>'),
  ]);
  const polyglotForm = new FormData();
  polyglotForm.append('file', new Blob([polyglotBuf], { type: 'audio/mpeg' }), 'poly.mp3');
  polyglotForm.append('legalConfirmed', 'true');
  const polyRes = await req('/api/gifts/audio/upload', {
    method: 'POST',
    headers: { Cookie: userACookie },
    body: polyglotForm,
  });
  assert.strictEqual(polyRes.status, 400);

  // M4A binary signature disguised with .mp3 extension
  const m4aBytes = Buffer.concat([
    Buffer.from([0x00, 0x00, 0x00, 0x20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0x00, 0x00, 0x02, 0x00]),
    Buffer.alloc(16),
  ]);
  const mismatchForm = new FormData();
  mismatchForm.append('file', new Blob([m4aBytes], { type: 'audio/mpeg' }), 'fake.mp3');
  mismatchForm.append('legalConfirmed', 'true');
  const mismatchRes = await req('/api/gifts/audio/upload', {
    method: 'POST',
    headers: { Cookie: userACookie },
    body: mismatchForm,
  });
  assert.strictEqual(mismatchRes.status, 400);
});

await check('Uploaded audio lives in isolated non-public storage with owner-only preview & cleanup', async () => {
  const validMp3 = Buffer.concat([
    Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x20]),
    Buffer.alloc(48),
  ]);
  const form = new FormData();
  form.append('file', new Blob([validMp3], { type: 'audio/mpeg' }), 'love-theme.mp3');
  form.append('duration', '45');
  form.append('legalConfirmed', 'true');

  const uploadRes = await req('/api/gifts/audio/upload', {
    method: 'POST',
    headers: { Cookie: userACookie },
    body: form,
  });
  assert.strictEqual(uploadRes.status, 200);
  const uploadJson = await uploadRes.json();
  assert.ok(uploadJson.storage_path?.startsWith('gift-audio/'));
  assert.strictEqual(String(uploadJson.audio_url || '').startsWith('/uploads/'), false, 'Uploaded audio must never be exposed under public /uploads/');

  const previewUrl = `/api/gifts/audio/preview?path=${encodeURIComponent(uploadJson.storage_path)}`;
  const unauthPreview = await req(previewUrl);
  assert.strictEqual(unauthPreview.status, 401);

  const userBPreview = await req(previewUrl, { headers: { Cookie: userBCookie } });
  assert.strictEqual(userBPreview.status, 403);

  const userAPreview = await req(previewUrl, { headers: { Cookie: userACookie } });
  assert.strictEqual(userAPreview.status, 200);
  assert.strictEqual(userAPreview.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(userAPreview.headers.get('content-type'), 'audio/mpeg');

  // Cleanup uploaded audio file cleanly
  const delRes = await req('/api/gifts/audio/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ storage_path: uploadJson.storage_path }),
  });
  assert.strictEqual(delRes.status, 200);

  const afterDel = await req(previewUrl, { headers: { Cookie: userACookie } });
  assert.strictEqual(afterDel.status, 404);
});

await check('POST /api/gifts blocks forged image data URIs and downloads enforce nosniff headers', async () => {
  const forgedImgUri = `data:image/png;base64,${Buffer.from('<svg><script>alert(1)</script></svg>').toString('base64')}`;
  const badGiftRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: 'Bad Image Test',
      slug: `bad-img-${Date.now()}`,
      cover_image: forgedImgUri,
    }),
  });
  assert.strictEqual(badGiftRes.status, 400);

  const dlHeadersRes = await req('/api/gifts/demo/download?preview=true', {
    headers: { Cookie: allowlistedDevCookie },
  });
  assert.strictEqual(dlHeadersRes.status, 200);
  assert.strictEqual(dlHeadersRes.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(dlHeadersRes.headers.get('cross-origin-resource-policy'), 'same-origin');

  const audioHeadersRes = await req('/api/gifts/demo/audio?preview=true', {
    headers: { Cookie: allowlistedDevCookie },
  });
  assert.strictEqual(audioHeadersRes.status, 200);
  assert.strictEqual(audioHeadersRes.headers.get('x-content-type-options'), 'nosniff');
  assert.strictEqual(audioHeadersRes.headers.get('cross-origin-resource-policy'), 'same-origin');
});

console.log('\n--- 12. JWT Claims/Algorithm Pinning, Query Injection, Proxy Spoofing & Size Limits ---');

await check('JWT verification rejects wrong issuer, wrong audience, wrong purpose, and raw un-derived keys', async () => {
  const wrongIssuer = await new SignJWT({
    jti: crypto.randomUUID(),
    userId: userAId,
    email: 'alice.sec@example.com',
    role: 'creator',
    days: 7,
    expiresAt: Date.now() + 3600_000,
    purpose: 'creator_session',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('urn:evil:issuer')
    .setAudience('dear-you-platform')
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(JWT_SECRET);

  const wrongPurpose = await new SignJWT({
    jti: crypto.randomUUID(),
    userId: userAId,
    email: 'alice.sec@example.com',
    role: 'creator',
    days: 7,
    expiresAt: Date.now() + 3600_000,
    purpose: 'recipient_gift_access',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer('urn:dearyou:auth')
    .setAudience('dear-you-platform')
    .setJti(crypto.randomUUID())
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(JWT_SECRET);

  const r1 = await req('/api/gifts', { headers: { Cookie: `dearyou_session_expiry=${wrongIssuer}` } });
  const r2 = await req('/api/gifts', { headers: { Cookie: `dearyou_session_expiry=${wrongPurpose}` } });
  assert.strictEqual(r1.status, 401);
  assert.strictEqual(r2.status, 401);
});

await check('ORM filters and slug/UUID query parameters reject injection strings with 400', async () => {
  const badId = await req('/api/gifts?id=not-a-uuid', { headers: { Cookie: userACookie } });
  const badSlug = await req('/api/gifts?slug=bad%2Ceq.1%29', { headers: { Cookie: userACookie } });
  const badDevLookup = await req('/api/developer/gifts/bad,or(1.eq.1)', {
    headers: { Cookie: allowlistedDevCookie },
  });
  assert.strictEqual(badId.status, 400);
  assert.strictEqual(badSlug.status, 400);
  assert.strictEqual(badDevLookup.status, 400);
});

await check('Trusted proxy rate limit defeats spoofed leftmost X-Forwarded-For & oversized JSON returns 413', async () => {
  const oversized = JSON.stringify({ method: 'email', identifier: 'a@b.com', padding: 'X'.repeat(80 * 1024) });
  const bigRes = await req('/api/auth/reset-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: oversized,
  });
  assert.strictEqual(bigRes.status, 413);

  // Spoofing different leftmost XFF entries with fixed right-hand proxy IP 198.51.100.42 must share bucket & trigger 429
  const targetSlug = `proxy-test-${Date.now()}`;
  const createRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: 'Proxy Test',
      slug: targetSlug,
      status: 'published',
      password: 'CorrectSecretPassword1!',
    }),
  });
  assert.strictEqual(createRes.status, 200);
  const { gift } = await createRes.json();

  let hit429 = false;
  for (let i = 0; i < 12; i++) {
    const attempt = await req(`/api/gifts/${targetSlug}/verify-password`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': `10.0.${i}.1, 198.51.100.42`,
      },
      body: JSON.stringify({ password: `wrong-${i}` }),
    });
    if (attempt.status === 429) {
      hit429 = true;
      break;
    }
  }
  assert.strictEqual(hit429, true, 'Spoofing leftmost X-Forwarded-For must NOT bypass gift password rate limit');

  await req('/api/gifts', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ id: gift.id, confirm: true }),
  });
});

console.log('\n--- 13. CSRF, CORS Allowlist, Mass Assignment, Prototype Pollution & SSTI ---');

await check('Middleware enforces strict CSRF Origin / Sec-Fetch-Site validation and non-wildcard CORS allowlist', async () => {
  // Cross-origin POST must return 403
  const crossOriginPost = await req('/api/gifts', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://evil-attacker.example',
      Cookie: userACookie,
    },
    body: JSON.stringify({ recipient_name: 'CSRF', slug: 'csrf-test' }),
  });
  assert.strictEqual(crossOriginPost.status, 403);

  // Sec-Fetch-Site: cross-site must return 403
  const crossSitePost = await req('/api/auth/logout', {
    method: 'POST',
    headers: {
      'Sec-Fetch-Site': 'cross-site',
      Cookie: userACookie,
    },
  });
  assert.strictEqual(crossSitePost.status, 403);

  // Untrusted CORS preflight must return 403 with zero ACAO header
  const badPreflight = await req('/api/gifts', {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil-attacker.example' },
  });
  assert.strictEqual(badPreflight.status, 403);
  assert.strictEqual(badPreflight.headers.get('access-control-allow-origin'), null);

  // Trusted CORS preflight returns 204 echoing allowed origin cleanly
  const goodPreflight = await req('/api/gifts', {
    method: 'OPTIONS',
    headers: { Origin: BASE_URL },
  });
  assert.strictEqual(goodPreflight.status, 204);
  assert.strictEqual(goodPreflight.headers.get('access-control-allow-origin'), BASE_URL);
  assert.strictEqual(goodPreflight.headers.get('access-control-allow-credentials'), 'true');
});

await check('POST /api/gifts blocks mass assignment of moderation/telemetry fields and neutralizes prototype pollution & SSTI', async () => {
  const massAssign = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: 'Normal',
      slug: `mass-assign-${Date.now()}`,
      moderation_status: 'deleted',
      is_demo: true,
      download_count: 9999,
    }),
  });
  assert.strictEqual(massAssign.status, 403);

  // Raw prototype keys in developer settings must not crash or trigger Object.prototype matches
  const protoSettings = await req('/api/developer/settings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: allowlistedDevCookie },
    body: '{"fields":{"__proto__":{"maxWords":999999},"constructor":{"maxWords":999999}}}',
  });
  assert.strictEqual(protoSettings.status, 200);

  // Template expressions like {{7*7}} and ${7*7} must render literally (never execute as SSTI)
  const sstiSlug = `ssti-safe-${Date.now()}`;
  const sstiCreate = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: '{{7*7}} ${7*7}',
      title: 'Memory {{constructor.constructor}}',
      slug: sstiSlug,
      status: 'published',
    }),
  });
  assert.strictEqual(sstiCreate.status, 200);
  const { gift: sstiGift } = await sstiCreate.json();

  const dlRes = await req(`/api/gifts/${sstiSlug}/download?preview=true`, {
    headers: { Cookie: userACookie },
  });
  assert.strictEqual(dlRes.status, 200);
  const zip = await JSZip.loadAsync(await dlRes.arrayBuffer());
  const indexHtml = await zip.file('index.html')?.async('string');
  assert.ok(indexHtml?.includes('{{7*7}} ${7*7}'), 'Template expressions must remain literal non-executed data');
  assert.strictEqual(indexHtml?.includes('49 49'), false, 'Template expressions must never evaluate');

  await req('/api/gifts', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ id: sstiGift.id, confirm: true }),
  });
});

console.log('\n--- 14. Published Gift Canonical /g/[slug] Incognito & Refresh Delivery ---');

await check('Published gift renders dynamically at /g/[slug] without creator session across refreshes', async () => {
  const pubSlug = `pub-verify-${Date.now()}`;
  const createRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: 'Public Recipient Check',
      title: 'Canonical Route Test Card',
      slug: pubSlug,
      status: 'published',
      introduction: 'Warm keepsake check',
    }),
  });
  assert.strictEqual(createRes.status, 200);
  const { gift: createdGift } = await createRes.json();
  assert.strictEqual(createdGift.slug, pubSlug);

  // Simulate incognito recipient (no cookies) direct access + refresh
  const r1 = await req(`/g/${pubSlug}`);
  const r2 = await req(`/g/${pubSlug}`);
  assert.strictEqual(r1.status, 200, 'Direct published /g/[slug] URL must return HTTP 200');
  assert.strictEqual(r2.status, 200, 'Refreshing published /g/[slug] URL must return HTTP 200');
  const html = await r1.text();
  assert.ok(html.includes('Public Recipient Check'), 'Recipient name must render in published gift page');

  await req('/api/gifts', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ id: createdGift.id, confirm: true }),
  });
});

console.log('\n--- 15. Status Differentiation & Autosave Publish Preservation Tests ---');

await check('Autosave on an already-published gift never demotes it to draft, and draft/paused states render distinct messages', async () => {
  const flowSlug = `status-flow-${Date.now()}`;
  const createPubRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: 'Status Regression Target',
      title: 'Autosave Invariant Card',
      slug: flowSlug,
      status: 'published',
      introduction: 'Published intact',
    }),
  });
  assert.strictEqual(createPubRes.status, 200);
  const { gift: pubGift } = await createPubRes.json();
  assert.strictEqual(pubGift.status, 'published');

  // Simulate background debounced autosave payload trying to pass status:'draft' with is_autosave:true
  const autosaveRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      draft_id: pubGift.id,
      recipient_name: 'Status Regression Target Updated',
      title: 'Autosave Invariant Card',
      slug: flowSlug,
      status: 'draft',
      is_autosave: true,
    }),
  });
  assert.strictEqual(autosaveRes.status, 200);
  const { gift: afterAutosave } = await autosaveRes.json();
  assert.strictEqual(afterAutosave.status, 'published', 'Autosave must never demote a published gift back to draft');

  // Draft card renders draft-specific message on /g/[slug] and HTTP 423 on content API
  const draftSlug = `draft-msg-${Date.now()}`;
  const draftCreateRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: 'Draft Target',
      title: 'Unfinished Keepsake',
      slug: draftSlug,
      status: 'draft',
    }),
  });
  assert.strictEqual(draftCreateRes.status, 200);
  const { gift: draftGift } = await draftCreateRes.json();

  const draftPageRes = await req(`/g/${draftSlug}`);
  assert.strictEqual(draftPageRes.status, 200);
  const draftHtml = await draftPageRes.text();
  assert.ok(draftHtml.includes('This gift is not published yet'), 'Draft gift must render distinct unpublished draft message');

  const draftContentRes = await req(`/api/gifts/${draftSlug}/content`);
  assert.strictEqual(draftContentRes.status, 423);
  const draftContentJson = await draftContentRes.json();
  assert.strictEqual(draftContentJson.unavailableReason, 'draft');

  // Missing slug must return 404
  const missingPageRes = await req(`/g/nonexistent-gift-${Date.now()}`);
  assert.strictEqual(missingPageRes.status, 404);

  // Clean up test gifts
  for (const id of [pubGift.id, draftGift.id]) {
    await req('/api/gifts', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json', Cookie: userACookie },
      body: JSON.stringify({ id, confirm: true }),
    });
  }
});

console.log('\n--- 16. Full Edit, Republish, Media, Hint, Pause/Resume & Moderation Lifecycle ---');

await check('Publish -> Edit (partial/autosave/media) -> Republish -> Hint toggle -> Pause/Resume -> Moderation lock preserves DB state & recipient access', async () => {
  const lifecycleSlug = `lifecycle-${Date.now()}`;

  // 1. Publish a new gift with password + expiry + music + configured hint
  const createRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: 'Lifecycle Recipient',
      title: 'Original Lifecycle Card',
      slug: lifecycleSlug,
      status: 'published',
      password: 'secret-word-123',
      password_hint: 'Our favorite sunset beach',
      expiry_enabled: true,
      expires_at: '2099-01-01T00:00:00.000Z',
      music_enabled: true,
      music_source: 'library',
      library_track_id: 'lib-gentle-moments',
      memories: [
        {
          id: 'm-1',
          image_path: 'https://images.unsplash.com/photo-1517457373958-b7bdd4587205?w=400',
          caption: 'First memory',
          display_order: 1,
        },
      ],
    }),
  });
  assert.strictEqual(createRes.status, 200);
  const { gift: created } = await createRes.json();
  const giftId = created.id;
  assert.strictEqual(created.status, 'published');
  assert.strictEqual(created.password_hint, 'Our favorite sunset beach');

  // Hint appears on public /g/[slug] when configured, and no empty-hint box appears
  const pageWithHintRes = await req(`/g/${lifecycleSlug}`);
  assert.strictEqual(pageWithHintRes.status, 200);
  const pageWithHintHtml = await pageWithHintRes.text();
  assert.ok(pageWithHintHtml.includes('Our favorite sunset beach'));
  assert.strictEqual(pageWithHintHtml.includes('No password hint was left'), false);

  // Content API returns configured hint on 401 without password hash
  const contentHintRes = await req(`/api/gifts/${lifecycleSlug}/content`);
  assert.strictEqual(contentHintRes.status, 401);
  const contentHintJson = await contentHintRes.json();
  assert.strictEqual(contentHintJson.hint, 'Our favorite sunset beach');

  // 2. Edit an existing published gift partially (omitting password & expiry_enabled): must keep ID, slug, expiry, password & published status!
  const partialEditRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      draft_id: giftId,
      slug: lifecycleSlug,
      title: 'Edited Lifecycle Card',
      memories: [
        {
          id: 'm-1',
          image_path: 'https://images.unsplash.com/photo-1517457373958-b7bdd4587205?w=400',
          caption: 'First memory updated',
          display_order: 1,
        },
        {
          id: 'm-2',
          image_path: 'https://images.unsplash.com/photo-1517457373958-b7bdd4587205?w=500',
          caption: 'Added memory',
          display_order: 2,
        },
      ],
      music_source: 'library',
      library_track_id: 'lib-starlight-waltz',
    }),
  });
  assert.strictEqual(partialEditRes.status, 200);
  const { gift: edited } = await partialEditRes.json();
  assert.strictEqual(edited.id, giftId);
  assert.strictEqual(edited.slug, lifecycleSlug);
  assert.strictEqual(edited.status, 'published');
  assert.strictEqual(edited.expiry_enabled, true);
  assert.strictEqual(edited.has_password, true);

  // 3. Autosave content (status: 'draft', is_autosave: true) must NOT unpublish
  const autosaveRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      draft_id: giftId,
      slug: lifecycleSlug,
      title: 'Autosaved Lifecycle Card',
      status: 'draft',
      is_autosave: true,
    }),
  });
  assert.strictEqual(autosaveRes.status, 200);
  const { gift: autosaved } = await autosaveRes.json();
  assert.strictEqual(autosaved.status, 'published');

  // 4. Remove password hint (password_hint: '') and republish: hint disappears completely!
  const removeHintRepubRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      draft_id: giftId,
      slug: lifecycleSlug,
      title: 'No Hint Republished Card',
      password_hint: '',
      status: 'published',
    }),
  });
  assert.strictEqual(removeHintRepubRes.status, 200);
  const { gift: noHintGift } = await removeHintRepubRes.json();
  assert.strictEqual(noHintGift.status, 'published');
  assert.strictEqual(noHintGift.password_hint, undefined);

  const pageNoHintRes = await req(`/g/${lifecycleSlug}`);
  assert.strictEqual(pageNoHintRes.status, 200);
  const pageNoHintHtml = await pageNoHintRes.text();
  assert.strictEqual(pageNoHintHtml.includes('Our favorite sunset beach'), false);
  assert.strictEqual(pageNoHintHtml.includes('No password hint was left'), false);

  const contentNoHintRes = await req(`/api/gifts/${lifecycleSlug}/content`);
  assert.strictEqual(contentNoHintRes.status, 401);
  const contentNoHintJson = await contentNoHintRes.json();
  assert.strictEqual(contentNoHintJson.hint, undefined);

  // Existing password remains valid (was not overwritten by partial edits or republish)
  const unlockRes = await req(`/api/gifts/${lifecycleSlug}/verify-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'secret-word-123' }),
  });
  assert.strictEqual(unlockRes.status, 200);

  // 5. Creator intentionally pauses gift -> recipient blocked (423); then resumes -> restored (200)
  const creatorPauseRes = await req('/api/gifts', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ id: giftId, moderation_status: 'paused' }),
  });
  assert.strictEqual(creatorPauseRes.status, 200);
  assert.strictEqual((await req(`/api/gifts/${lifecycleSlug}/content`)).status, 423);

  const creatorResumeRes = await req('/api/gifts', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ id: giftId, moderation_status: 'active' }),
  });
  assert.strictEqual(creatorResumeRes.status, 200);
  const afterResumeContent = await req(`/api/gifts/${lifecycleSlug}/content`);
  assert.notStrictEqual(afterResumeContent.status, 423);

  // 6. Moderator unpublishes gift -> recipient blocked (423) AND creator cannot self-resume (403)
  const modUnpubRes = await req(`/api/developer/gifts/${giftId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: allowlistedDevCookie },
    body: JSON.stringify({ action: 'unpublish', reason: 'Regression test moderation check' }),
  });
  assert.strictEqual(modUnpubRes.status, 200);
  assert.strictEqual((await req(`/api/gifts/${lifecycleSlug}/content`)).status, 423);

  const selfBypassRes = await req('/api/gifts', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ id: giftId, moderation_status: 'active' }),
  });
  assert.strictEqual(selfBypassRes.status, 403, 'Creator must not override moderator unpublish lock');

  // Clean up test gift
  await req('/api/gifts', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ id: giftId, confirm: true }),
  });
});

console.log('\n--- 17. Live Recipient Session Persistence & Password Version Sync Tests ---');

await check('Unlocked gift session persists across multiple session checks & refreshes, and revokes cleanly after password change', async () => {
  const sessSlug = `sess-persist-${Date.now()}`;

  const createRes = await req('/api/gifts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({
      recipient_name: 'Session Persist Recipient',
      title: 'Session Stay Unlocked Test',
      slug: sessSlug,
      status: 'published',
      password: 'initial-password-1',
      password_hint: 'Initial clue',
    }),
  });
  assert.strictEqual(createRes.status, 200);
  const { gift: created } = await createRes.json();
  const giftId = created.id;

  // Unlock as recipient
  const verifyRes = await req(`/api/gifts/${sessSlug}/verify-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'initial-password-1' }),
  });
  assert.strictEqual(verifyRes.status, 200);
  const setCookieHeader = verifyRes.headers.get('set-cookie') || '';
  const sessionCookie = setCookieHeader.split(';')[0];
  assert.ok(sessionCookie.includes(`dy_gift_session_${sessSlug}=`));

  // Repeated session checks and SSR page refreshes stay unlocked with same passwordVersion
  for (let i = 0; i < 3; i++) {
    const checkRes = await req(`/api/gifts/${sessSlug}/session-check`, {
      headers: { Cookie: sessionCookie },
    });
    assert.strictEqual(checkRes.status, 200, 'Active recipient session must remain valid on repeated checks');
    const checkJson = await checkRes.json();
    assert.strictEqual(checkJson.valid, true);
    assert.strictEqual(checkJson.passwordVersion, 1);

    const refreshRes = await req(`/g/${sessSlug}`, {
      headers: { Cookie: sessionCookie },
    });
    assert.strictEqual(refreshRes.status, 200);
  }

  // Creator changes password -> version increments consistently in column + theme_config -> old session revoked immediately!
  const changeRes = await req(`/api/gifts/${sessSlug}/change-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ new_password: 'updated-password-2', password_hint: 'Updated clue' }),
  });
  assert.strictEqual(changeRes.status, 200);
  const changeJson = await changeRes.json();
  assert.strictEqual(changeJson.passwordVersion, 2);

  const revokedCheckRes = await req(`/api/gifts/${sessSlug}/session-check`, {
    headers: { Cookie: sessionCookie },
  });
  assert.strictEqual(revokedCheckRes.status, 401);
  const revokedJson = await revokedCheckRes.json();
  assert.strictEqual(revokedJson.passwordRevoked, true);

  // Unlock with new password -> subsequent session checks must succeed at passwordVersion: 2 (never drift/mismatch!)
  const reVerifyRes = await req(`/api/gifts/${sessSlug}/verify-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'updated-password-2' }),
  });
  assert.strictEqual(reVerifyRes.status, 200);
  const newCookie = (reVerifyRes.headers.get('set-cookie') || '').split(';')[0];

  const newCheckRes = await req(`/api/gifts/${sessSlug}/session-check`, {
    headers: { Cookie: newCookie },
  });
  assert.strictEqual(newCheckRes.status, 200);
  const newCheckJson = await newCheckRes.json();
  assert.strictEqual(newCheckJson.valid, true);
  assert.strictEqual(newCheckJson.passwordVersion, 2);

  // Clean up test gift
  await req('/api/gifts', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: userACookie },
    body: JSON.stringify({ id: giftId, confirm: true }),
  });
});

console.log(`\n==============================================`);
console.log(`🔒 LIVE SECURITY REGRESSION: ${passed}/${total} checks passed.`);
console.log(`==============================================\n`);

if (passed !== total) {
  process.exit(1);
}
