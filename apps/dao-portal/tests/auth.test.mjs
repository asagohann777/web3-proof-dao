import { test, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { createHash, generateKeyPairSync, sign, randomUUID } from 'node:crypto';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

// All upstream services are local doubles. This suite never sends email or uses
// real OAuth credentials, user accounts, access tokens, or production records.
const origin = 'https://dao.test';
const owner = { id: 'native-owner', email: 'owner@example.test' };
const participant = { id: 'native-participant', email: 'participant@example.test' };
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const googleJwk = { ...publicKey.export({ format: 'jwk' }), kid: 'test-google-key', alg: 'RS256', use: 'sig' };
const sha = value => createHash('sha256').update(value).digest('base64url');
const jwt = claims => {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: googleJwk.kid })).toString('base64url');
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const message = header + '.' + payload;
  return message + '.' + sign('RSA-SHA256', Buffer.from(message), privateKey).toString('base64url');
};
const configured = {
  DAO_AUTH_ORIGIN: origin,
  DAO_OWNER_EMAIL: owner.email,
  GOOGLE_CLIENT_ID: 'google-client-test', GOOGLE_CLIENT_SECRET: 'google-secret-test',
  LINE_CHANNEL_ID: 'line-channel-test', LINE_CHANNEL_SECRET: 'line-secret-test',
  RESEND_API_KEY: 'resend-test-only', DAO_EMAIL_FROM: 'DAO <signin@example.test>',
};
let script, sequence = 0;
const runtimes = [];

async function applyMigrations(db, names, batched = true) {
  for (const file of names) {
    const statements = (await readFile('drizzle/' + file, 'utf8')).split('--> statement-breakpoint').filter(sql => sql.trim()).map(sql => db.prepare(sql.trim()));
    if (batched) await db.batch(statements);
    else for (const statement of statements) await statement.run();
  }
}

async function runtime(bindings = configured, options = {}) {
  const grants = new Map(), emails = [], requests = [];
  const json = (body, status = 200) => Response.json(body, { status });
  const upstream = async request => {
    const url = new URL(request.url);
    const text = request.method === 'GET' ? '' : await request.text();
    requests.push({ url: request.url, method: request.method, body: text });
    if (url.origin === 'https://api.resend.com' && url.pathname === '/emails') {
      assert.equal(request.headers.get('authorization'), 'Bearer resend-test-only');
      const email = JSON.parse(text);
      assert.equal(email.from, configured.DAO_EMAIL_FROM);
      emails.push(email);
      return options.mailFailure ? json({ message: 'upstream failure' }, 503) : json({ id: randomUUID() });
    }
    if (url.origin === 'https://www.googleapis.com' && url.pathname === '/oauth2/v3/certs') {
      return json({ keys: [googleJwk] });
    }
    if (url.origin === 'https://oauth2.googleapis.com' && url.pathname === '/token') {
      const values = new URLSearchParams(text), grant = grants.get(values.get('code'));
      assert(grant, 'Only a test authorization code may be exchanged');
      assert.equal(values.get('client_id'), configured.GOOGLE_CLIENT_ID);
      assert.equal(values.get('client_secret'), configured.GOOGLE_CLIENT_SECRET);
      assert.equal(values.get('redirect_uri'), origin + '/api/auth/google/callback');
      assert.equal(sha(values.get('code_verifier')), grant.challenge, 'S256 proof must match the browser start');
      const now = Math.floor(Date.now() / 1000);
      const claims = { iss: 'https://accounts.google.com', aud: configured.GOOGLE_CLIENT_ID, sub: grant.subject, email: grant.email, email_verified: true, nonce: grant.nonce, iat: now, exp: now + 3600, ...grant.claims };
      let token = jwt(claims);
      if (grant.corruptSignature) token = token.slice(0, -10) + 'aaaaaaaaaa';
      return json({ access_token: 'unused-google-access', token_type: 'Bearer', expires_in: 3600, id_token: token });
    }
    if (url.origin === 'https://api.line.me' && url.pathname === '/oauth2/v2.1/token') {
      const values = new URLSearchParams(text), grant = grants.get(values.get('code'));
      assert(grant);
      assert.equal(values.get('client_id'), configured.LINE_CHANNEL_ID);
      assert.equal(values.get('client_secret'), configured.LINE_CHANNEL_SECRET);
      assert.equal(values.get('redirect_uri'), origin + '/api/auth/line/callback');
      assert.equal(sha(values.get('code_verifier')), grant.challenge);
      return json({ access_token: 'unused-line-access', token_type: 'Bearer', expires_in: 3600, id_token: 'line-id-token:' + values.get('code') });
    }
    if (url.origin === 'https://api.line.me' && url.pathname === '/oauth2/v2.1/verify') {
      assert.equal(request.method, 'POST');
      const values = new URLSearchParams(text), grant = grants.get(values.get('id_token')?.replace('line-id-token:', ''));
      assert(grant);
      assert.equal(values.get('client_id'), configured.LINE_CHANNEL_ID);
      assert.equal(values.get('nonce'), grant.nonce);
      if (grant.verifyFailure) return json({ error: 'invalid_token' }, 400);
      return json({ iss: 'https://access.line.me', aud: configured.LINE_CHANNEL_ID, sub: grant.subject, nonce: grant.nonce, exp: Math.floor(Date.now() / 1000) + 3600, iat: Math.floor(Date.now() / 1000), name: 'LINE test account', ...grant.claims });
    }
    throw new Error('Unexpected upstream request: ' + request.method + ' ' + request.url);
  };
  const mf = new Miniflare({ modules: true, script, compatibilityDate: '2026-05-15', compatibilityFlags: ['nodejs_compat'], d1Databases: ['DB'], cf: false, bindings, outboundService: upstream });
  const db = await mf.getD1Database('DB');
  const migrations = (await readdir('drizzle')).filter(f => f.endsWith('.sql')).sort();
  if (!options.noMigrations) await applyMigrations(db, migrations);
  const instance = { mf, db, grants, emails, requests, migrations };
  runtimes.push(instance);
  return instance;
}

function browser(rt, native = null) {
  const cookies = new Map();
  const ip = '203.0.113.' + (++sequence % 250 + 1);
  const request = async (path, body, overrides = {}) => {
    const headers = { origin, 'cf-connecting-ip': ip, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) };
    if (native) { headers['oai-authenticated-user-id'] = native.id; headers['oai-authenticated-user-email'] = native.email; }
    if (cookies.size) headers.cookie = [...cookies].map(([key, value]) => key + '=' + value).join('; ');
    Object.assign(headers, overrides.headers);
    const response = await rt.mf.dispatchFetch(origin + path, { method: body === undefined ? 'GET' : 'POST', headers, redirect: 'manual', ...(body !== undefined ? { body: JSON.stringify(body) } : {}), ...overrides, headers });
    for (const setCookie of response.headers.getSetCookie()) {
      const [pair] = setCookie.split(';'), index = pair.indexOf('='), name = pair.slice(0, index), value = pair.slice(index + 1);
      if (/Max-Age=0(?:;|$)/i.test(setCookie)) cookies.delete(name); else cookies.set(name, value);
    }
    const text = await response.text();
    let data; try { data = JSON.parse(text); } catch { data = null; }
    return { status: response.status, data, headers: response.headers, text, location: response.headers.get('location') };
  };
  return { request, cookies, ip, native };
}

async function oauthStart(rt, visitor, provider = 'google', extra = {}) {
  const result = await visitor.request('/api/auth/' + provider + '/start' + (extra.intent === 'link' ? '' : '?intent=login'), extra.intent === 'link' ? { intent: 'link' } : undefined);
  assert([200,302,303,307].includes(result.status), result.text);
  const url = new URL(result.location || result.data.url);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert(url.searchParams.get('state'));
  assert(url.searchParams.get('nonce'));
  const code = randomUUID();
  rt.grants.set(code, { subject: extra.subject ?? randomUUID(), email: extra.email ?? randomUUID() + '@example.test', nonce: url.searchParams.get('nonce'), challenge: url.searchParams.get('code_challenge'), ...extra });
  return { result, url, code, path: '/api/auth/' + provider + '/callback?state=' + encodeURIComponent(url.searchParams.get('state')) + '&code=' + code };
}

async function emailRequest(rt, visitor, email, extra = {}) {
  const result = await visitor.request('/api/auth/email/request', { email, ...extra });
  assert.equal(result.status, 200, result.text);
  const sent = rt.emails.at(-1), code = String(sent.text ?? sent.html).match(/\b\d{6}\b/)?.[0];
  assert(code, 'A six-digit code is delivered only to the mocked email service');
  assert.equal(Array.isArray(sent.to) ? sent.to[0] : sent.to, email);
  assert(result.data.challengeId);
  return { result, code, challengeId: result.data.challengeId };
}

async function daoJoin(visitor, displayName = '認証テスト') {
  const response = await visitor.request('/api/dao', { action: 'join', displayName, bio: '', ageBand: 'adult', guardianConsentDeclared: false });
  assert.equal(response.status, 200, response.text);
  const state = await visitor.request('/api/dao');
  return state.data.member;
}

before(async () => {
  const built = await build({ stdin: { contents: 'import { handleAuthRequest } from "./lib/auth-service.ts"; import { GET, POST } from "./app/api/dao/route.ts"; export default {fetch(request, env) { const path = new URL(request.url).pathname; return path === "/api/dao" ? (request.method === "GET" ? GET(request) : POST(request)) : handleAuthRequest(request, env.DB, env); }};', resolveDir: process.cwd(), sourcefile: 'auth-test-entry.ts' }, bundle: true, format: 'esm', platform: 'browser', target: 'es2022', external: ['cloudflare:workers'], write: false });
  script = built.outputFiles[0].text;
});
afterEach(async () => { await Promise.all(runtimes.splice(0).map(rt => rt.mf.dispose())); });

test('native ChatGPT remains usable and unconfigured providers fail closed', async () => {
  const rt = await runtime({ DAO_OWNER_EMAIL: owner.email });
  const anonymous = browser(rt), native = browser(rt, participant);
  const status = await anonymous.request('/api/auth/status');
  assert.equal(status.status, 200);
  assert.equal(status.data.authenticated, false);
  for (const provider of ['email', 'google', 'line']) assert.equal(status.data.providers[provider].enabled, false);
  assert.equal(status.data.providers.chatgpt.enabled, true);
  assert.match(status.headers.get('cache-control'), /no-store/);
  assert.equal((await native.request('/api/auth/status')).data.method, 'chatgpt');
  const joined = await daoJoin(native);
  assert.equal(joined.displayName, '認証テスト');
  for (const provider of ['google', 'line']) {
    const result = await anonymous.request('/api/auth/' + provider + '/start');
    assert(result.status >= 400 || result.location?.includes('auth_error=unavailable'), result.text);
  }
  assert((await anonymous.request('/api/auth/email/request', { email: 'pending@example.test' })).status >= 400);
  assert.equal(rt.requests.length, 0);
});

test('email OTP creates a session with hashed storage and logout revokes it', async () => {
  const rt = await runtime(), visitor = browser(rt);
  const challenge = await emailRequest(rt, visitor, 'email-member@example.test');
  const stored = await rt.db.prepare('SELECT * FROM auth_email_challenges WHERE id=?').bind(challenge.challengeId).first();
  assert(stored);
  assert.notEqual(stored.code_hash, challenge.code);
  assert(!JSON.stringify(stored).includes('"' + challenge.code + '"'));
  const verified = await visitor.request('/api/auth/email/verify', { challengeId: challenge.challengeId, code: challenge.code });
  assert.equal(verified.status, 200, verified.text);
  const cookie = verified.headers.getSetCookie().find(value => value.startsWith('__Host-dao_session='));
  assert(cookie); for (const attribute of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) assert(cookie.includes(attribute));
  const rawToken = visitor.cookies.get('__Host-dao_session');
  const sessions = (await rt.db.prepare('SELECT * FROM auth_sessions').all()).results;
  assert.equal(sessions.length, 1); assert.notEqual(sessions[0].token_hash, rawToken);
  const status = await visitor.request('/api/auth/status');
  assert.equal(status.data.authenticated, true); assert.equal(status.data.method, 'email');
  assert(!JSON.stringify(status.data).includes(rawToken));
  const member = await daoJoin(visitor);
  assert.equal(member.status, 'pending');
  const logout = await visitor.request('/api/auth/logout', {});
  assert.equal(logout.status, 200, logout.text);
  assert.equal((await visitor.request('/api/auth/status')).data.authenticated, false);
  const replay = browser(rt); replay.cookies.set('__Host-dao_session', rawToken);
  assert.equal((await replay.request('/api/auth/status')).data.authenticated, false);
});

test('email verification requires its initiating browser and never accepts an expired code', async () => {
  const rt = await runtime(), visitor = browser(rt), other = browser(rt);
  const challenge = await emailRequest(rt, visitor, 'email-expiry@example.test');
  const stolen = await other.request('/api/auth/email/verify', { challengeId: challenge.challengeId, code: challenge.code });
  assert(stolen.status >= 400);
  assert.equal((await other.request('/api/auth/status')).data.authenticated, false);
  await rt.db.prepare('UPDATE auth_email_challenges SET expires_at=0 WHERE id=?').bind(challenge.challengeId).run();
  const expired = await visitor.request('/api/auth/email/verify', { challengeId: challenge.challengeId, code: challenge.code });
  assert(expired.status >= 400);
  assert.equal((await visitor.request('/api/auth/status')).data.authenticated, false);
});

test('wrong email codes have a hard attempt limit and valid codes are one-use under concurrency', async () => {
  const rt = await runtime(), visitor = browser(rt);
  const exhausted = await emailRequest(rt, visitor, 'attempt-limit@example.test');
  const wrong = exhausted.code === '000000' ? '000001' : '000000';
  for (let attempt = 0; attempt < 5; attempt++) assert((await visitor.request('/api/auth/email/verify', { challengeId: exhausted.challengeId, code: wrong })).status >= 400);
  assert((await visitor.request('/api/auth/email/verify', { challengeId: exhausted.challengeId, code: exhausted.code })).status >= 400);
  assert.equal((await visitor.request('/api/auth/status')).data.authenticated, false);
  const winner = browser(rt), fresh = await emailRequest(rt, winner, 'one-use@example.test');
  const competing = await Promise.all([0, 1].map(() => winner.request('/api/auth/email/verify', { challengeId: fresh.challengeId, code: fresh.code })));
  assert.equal(competing.filter(result => result.status === 200).length, 1);
  assert.equal((await rt.db.prepare('SELECT COUNT(*) count FROM auth_sessions').first()).count, 1);
  assert((await winner.request('/api/auth/email/verify', { challengeId: fresh.challengeId, code: fresh.code })).status >= 400);
});

test('email send requests reject cross-origin and invalid input and enforce rate limits', async () => {
  const rt = await runtime(), visitor = browser(rt);
  assert((await visitor.request('/api/auth/email/request', { email: 'recipient@example.test' }, { headers: { origin: 'https://evil.example' } })).status >= 400);
  assert((await visitor.request('/api/auth/email/request', { email: 'bad\r\nBcc: someone@example.test' })).status >= 400);
  assert.equal(rt.emails.length, 0);
  const outcomes = await Promise.all(Array.from({ length: 14 }, () => visitor.request('/api/auth/email/request', { email: 'limited@example.test' })));
  assert(outcomes.some(result => result.status === 429), 'Resend requests must be throttled');
  assert(rt.emails.length < outcomes.length, 'Rate limited requests must not send messages');
});

test('email upstream errors do not disclose service credentials or issue a login session', async () => {
  const rt = await runtime(configured, { mailFailure: true }), visitor = browser(rt);
  const result = await visitor.request('/api/auth/email/request', { email: 'failure@example.test' });
  assert(result.status >= 400, result.text);
  assert(!result.text.includes('resend-test-only'));
  assert(!visitor.cookies.has('__Host-dao_session'));
});

test('Google login uses PKCE and a verified signed ID token, then reuses the same identity', async () => {
  const rt = await runtime(), visitor = browser(rt);
  const flow = await oauthStart(rt, visitor, 'google', { subject: 'google-stable-id', email: 'google@example.test' });
  const response = await visitor.request(flow.path);
  assert(response.status >= 300 && response.status < 400, response.text);
  assert.match(response.location, /auth=success/);
  assert.equal((await visitor.request('/api/auth/status')).data.method, 'google');
  const member = await daoJoin(visitor);
  await visitor.request('/api/auth/logout', {});
  const again = await oauthStart(rt, visitor, 'google', { subject: 'google-stable-id', email: 'renamed-google@example.test' });
  await visitor.request(again.path);
  assert.equal((await visitor.request('/api/dao')).data.member.id, member.id);
});

test('Google rejects invalid signature, audience, issuer, nonce, expiry and unverified email', async () => {
  const cases = [
    { corruptSignature: true },
    { claims: { aud: 'different-client' } },
    { claims: { iss: 'https://malicious.example' } },
    { claims: { nonce: 'different-browser-nonce' } },
    { claims: { exp: Math.floor(Date.now() / 1000) - 1000 } },
    { claims: { email_verified: false } },
    { claims: { azp: 'different-client' } },
    { claims: { nonce: undefined } },
    { claims: { iat: Math.floor(Date.now() / 1000) + 120 } },
    { claims: { iat: Math.floor(Date.now() / 1000) - 720 } },
    { claims: { aud: [configured.GOOGLE_CLIENT_ID, 'another-audience'] } },
  ];
  const rt = await runtime();
  for (const alteration of cases) {
    const visitor = browser(rt), flow = await oauthStart(rt, visitor, 'google', alteration);
    const response = await visitor.request(flow.path);
    assert(response.status >= 400 || response.location?.includes('auth_error='), response.text + ' ' + response.location);
    assert.equal((await visitor.request('/api/auth/status')).data.authenticated, false);
  }
  assert.equal((await rt.db.prepare('SELECT COUNT(*) count FROM auth_sessions').first()).count, 0);
});

test('OAuth state is browser-bound, expires, and cannot be replayed after success', async () => {
  const rt = await runtime(), visitor = browser(rt), attacker = browser(rt);
  const flow = await oauthStart(rt, visitor);
  const stolen = await attacker.request(flow.path);
  assert(stolen.status >= 400 || stolen.location?.includes('auth_error='));
  assert.equal((await attacker.request('/api/auth/status')).data.authenticated, false);
  assert.equal(rt.requests.filter(item => item.url === 'https://oauth2.googleapis.com/token').length, 0);
  const completed = await visitor.request(flow.path);
  assert.match(completed.location, /auth=success/);
  const before = rt.requests.length;
  const replayed = await visitor.request(flow.path);
  assert(replayed.status >= 400 || replayed.location?.includes('auth_error='));
  assert.equal(rt.requests.length, before);
  const second = browser(rt), expiring = await oauthStart(rt, second);
  await rt.db.prepare('UPDATE auth_flows SET expires_at=0').run();
  const expired = await second.request(expiring.path);
  assert(expired.status >= 400 || expired.location?.includes('auth_error='));
  assert.equal((await second.request('/api/auth/status')).data.authenticated, false);
});

test('LINE verifies ID tokens server-side and can register without an email address', async () => {
  const rt = await runtime(), visitor = browser(rt);
  const flow = await oauthStart(rt, visitor, 'line', { subject: 'line-without-email' });
  assert.equal(flow.url.searchParams.get('scope'), 'openid profile');
  const response = await visitor.request(flow.path);
  assert.match(response.location, /auth=success/);
  assert.equal((await visitor.request('/api/auth/status')).data.method, 'line');
  const member = await daoJoin(visitor, 'LINE参加者');
  const row = await rt.db.prepare('SELECT email FROM members WHERE id=?').bind(member.id).first();
  assert.equal(row.email, null, 'LINE does not get a synthetic email identity');
  for (const alteration of [
    { verifyFailure: true },
    { claims: { iss: 'https://malicious.example' } },
    { claims: { aud: 'wrong-line-channel' } },
    { claims: { nonce: 'wrong-line-nonce' } },
    { claims: { exp: Math.floor(Date.now() / 1000) - 60 } },
    { claims: { iat: Math.floor(Date.now() / 1000) + 120 } },
    { claims: { iat: Math.floor(Date.now() / 1000) - 720 } },
  ]) {
    const denied = browser(rt), invalid = await oauthStart(rt, denied, 'line', alteration);
    const rejected = await denied.request(invalid.path);
    assert(rejected.status >= 400 || rejected.location?.includes('auth_error='));
    assert.equal((await denied.request('/api/auth/status')).data.authenticated, false);
  }
});

test('matching email never automatically takes over a native ChatGPT member or founder role', async () => {
  const rt = await runtime(), native = browser(rt, owner);
  const founder = await daoJoin(native, '創設者');
  assert.equal((await native.request('/api/dao')).data.identity.isOwner, true);
  const external = browser(rt), flow = await oauthStart(rt, external, 'google', { email: owner.email });
  const result = await external.request(flow.path);
  assert(result.status >= 400 || result.location?.includes('auth_error='), result.text);
  const state = await external.request('/api/dao');
  assert.equal(state.data.identity.isOwner, false);
  assert.equal(state.data.member, null);
  assert.equal((await native.request('/api/dao')).data.member.id, founder.id);
  assert((await external.request('/api/dao', { action: 'startOperations' })).status >= 400);
});

test('an external provider cannot gain founder authority solely from a verified owner email', async () => {
  const rt = await runtime(), visitor = browser(rt);
  const flow = await oauthStart(rt, visitor, 'google', { email: owner.email });
  assert.match((await visitor.request(flow.path)).location, /auth=success/);
  const attempt = await visitor.request('/api/dao', { action: 'join', displayName: '創設者偽装', bio: '', ageBand: 'adult', guardianConsentDeclared: false });
  assert.equal(attempt.status, 403);
  const state = (await visitor.request('/api/dao')).data;
  assert.equal(state.identity.isOwner, false);
  assert.equal(state.member, null);
  assert.equal((await visitor.request('/api/dao', { action: 'startOperations' })).status, 403);
});

test('explicit Google linking preserves existing membership, votes and PFT attribution', async () => {
  const rt = await runtime(), nativeOwner = browser(rt, owner), nativeMember = browser(rt, participant);
  await daoJoin(nativeOwner, '創設者');
  const member = await daoJoin(nativeMember, '連携参加者');
  assert.equal((await nativeOwner.request('/api/dao', { action: 'verifyMember', memberId: member.id, guardianReviewed: false })).status, 200);
  assert.equal((await nativeOwner.request('/api/dao', { action: 'startOperations' })).status, 200);
  assert.equal((await nativeOwner.request('/api/dao', { action: 'settleOnboarding', memberId: member.id })).status, 200);
  await rt.db.prepare('UPDATE members SET joined_at=?').bind(new Date(Date.now() - 8 * 86400_000).toISOString()).run();
  assert.equal((await nativeMember.request('/api/dao', { action: 'createProposal', title: '認証連携後も投票を保つ', body: 'ログイン方法を追加しても一人一票が守られることを検証します。', category: '改善', kind: 'normal' })).status, 200);
  const proposal = (await nativeMember.request('/api/dao')).data.proposals[0];
  assert.equal((await nativeOwner.request('/api/dao', { action: 'openProposal', proposalId: proposal.id })).status, 200);
  assert.equal((await nativeMember.request('/api/dao', { action: 'vote', proposalId: proposal.id, choice: 'yes' })).status, 200);
  const before = (await nativeMember.request('/api/dao')).data.member;
  const flow = await oauthStart(rt, nativeMember, 'google', { intent: 'link', subject: 'linked-google', email: participant.email });
  const linked = await nativeMember.request(flow.path);
  assert.match(linked.location, /auth=linked/);
  const external = browser(rt), next = await oauthStart(rt, external, 'google', { subject: 'linked-google', email: participant.email });
  await external.request(next.path);
  const after = (await external.request('/api/dao')).data.member;
  assert.equal(after.id, before.id);
  assert.equal(after.registrationNumber, before.registrationNumber);
  assert.equal(after.balance, before.balance);
  assert.equal((await rt.db.prepare('SELECT COUNT(*) count FROM members').first()).count, 2);
  assert.equal((await rt.db.prepare('SELECT COUNT(*) count FROM acquisition_awards').first()).count, 1);
  assert.equal((await external.request('/api/dao')).data.proposals.find(row => row.id === proposal.id).myVote, 'yes');
  assert.equal((await external.request('/api/dao', { action: 'vote', proposalId: proposal.id, choice: 'no' })).status, 409);
  assert.equal((await external.request('/api/dao', { action: 'join', displayName: '重複', bio: '', ageBand: 'adult', guardianConsentDeclared: false })).status, 409);
});

test('linking requires the same authenticated actor and cannot steal an existing provider identity', async () => {
  const rt = await runtime(), anonymous = browser(rt), original = browser(rt, participant);
  const denied = await anonymous.request('/api/auth/google/start', { intent: 'link' });
  assert(denied.status >= 400);
  const cross = await original.request('/api/auth/google/start', { intent: 'link' }, { headers: { origin: 'https://evil.example' } });
  assert(cross.status >= 400);
  const flow = await oauthStart(rt, original, 'google', { intent: 'link', subject: 'owned-identity' });
  const changedActor = browser(rt, owner); for (const [name, value] of original.cookies) changedActor.cookies.set(name, value);
  const wrong = await changedActor.request(flow.path);
  assert(wrong.status >= 400 || wrong.location?.includes('auth_error='));
  const fresh = await oauthStart(rt, original, 'google', { intent: 'link', subject: 'owned-identity' });
  assert.match((await original.request(fresh.path)).location, /auth=linked/);
  const hijacker = browser(rt, owner), attempt = await oauthStart(rt, hijacker, 'google', { intent: 'link', subject: 'owned-identity' });
  const refused = await hijacker.request(attempt.path);
  assert(refused.status >= 400 || refused.location?.includes('auth_error='));
  const row = await rt.db.prepare("SELECT user_id FROM auth_identities WHERE provider='google' AND subject='owned-identity'").first();
  assert.equal(row.user_id, participant.id);
});

test('email linking rechecks the actor and retains the existing DAO member', async () => {
  const rt = await runtime(), original = browser(rt, participant), other = browser(rt, owner);
  const member = await daoJoin(original);
  const challenge = await emailRequest(rt, original, participant.email, { intent: 'link' });
  for (const [key, value] of original.cookies) other.cookies.set(key, value);
  const wrong = await other.request('/api/auth/email/verify', { challengeId: challenge.challengeId, code: challenge.code });
  assert.equal(wrong.status, 401);
  assert.equal((await original.request('/api/auth/email/verify', { challengeId: challenge.challengeId, code: challenge.code })).status, 200);
  assert.equal((await original.request('/api/auth/status')).data.method, 'email');
  assert.equal((await original.request('/api/dao')).data.member.id, member.id);
  assert.deepEqual(new Set((await original.request('/api/auth/status')).data.linkedProviders), new Set(['chatgpt', 'email']));
  assert.equal((await rt.db.prepare('SELECT COUNT(*) count FROM members').first()).count, 1);
});

test('switching back to ChatGPT revokes the external session and requires a same-origin action', async () => {
  const rt = await runtime(), visitor = browser(rt, participant);
  const flow = await oauthStart(rt, visitor, 'line');
  await visitor.request(flow.path);
  const previousSession = visitor.cookies.get('__Host-dao_session');
  assert.equal((await visitor.request('/api/auth/status')).data.method, 'line');
  assert.equal((await visitor.request('/api/auth/chatgpt/start', {}, { headers: { origin: 'https://evil.example' } })).status, 403);
  const switched = await visitor.request('/api/auth/chatgpt/start', {});
  assert.equal(switched.status, 303);
  assert.equal(switched.location, '/signin-with-chatgpt?return_to=/');
  assert.equal((await visitor.request('/api/auth/status')).data.method, 'chatgpt');
  const replay = browser(rt); replay.cookies.set('__Host-dao_session', previousSession);
  assert.equal((await replay.request('/api/auth/status')).data.authenticated, false);
});

test('expired or forged sessions do not replace trusted native ChatGPT identity', async () => {
  const rt = await runtime(), visitor = browser(rt), native = browser(rt, participant);
  const flow = await oauthStart(rt, visitor, 'line');
  await visitor.request(flow.path);
  const token = visitor.cookies.get('__Host-dao_session');
  assert(token);
  await rt.db.prepare('UPDATE auth_sessions SET expires_at=0').run();
  assert.equal((await visitor.request('/api/auth/status')).data.authenticated, false);
  native.cookies.set('__Host-dao_session', token);
  assert.equal((await native.request('/api/auth/status')).data.method, 'chatgpt');
  native.cookies.set('__Host-dao_session', 'not-a-real-session');
  assert.equal((await native.request('/api/auth/status')).data.method, 'chatgpt');
  assert((await native.request('/api/auth/logout', {}, { headers: { origin: 'https://evil.example' } })).status >= 400);
});

for (const batched of [true, false]) test('auth migration preserves members, referrals, votes and token ledgers (' + (batched ? 'batched' : 'individual statements') + ')', async () => {
  const rt = await runtime(configured, { noMigrations: true });
  const oldMigrations = rt.migrations.filter(name => !name.startsWith('0003_'));
  const newMigrations = rt.migrations.filter(name => name.startsWith('0003_'));
  assert.equal(newMigrations.length, 1);
  await applyMigrations(rt.db, oldMigrations);
  const at = '2026-11-01T00:00:00.000Z';
  await rt.db.prepare(`INSERT INTO members(id,user_id,email,display_name,age_band,minimum_age_confirmed,is_founder,status,joined_at,verified_at,registration_number,joining_amount,referral_code,referrer_id)
    VALUES ('owner','native-owner','owner@example.test','創設者','adult',1,1,'active',?,?,NULL,0,NULL,NULL),
    ('member','native-member','member@example.test','参加者','adult',1,0,'active',?,?,1,500,'ref-member',NULL),
    ('referred','native-referred','referred@example.test','紹介先','adult',1,0,'active',?,?,2,500,'ref-referred','member')`).bind(at, at, at, at, at, at).run();
  await rt.db.prepare("INSERT INTO proposals(id,author_id,title,body,category,kind,status,created_at,electorate_count) VALUES('proposal','member','提案','本文','改善','normal','draft',?,1)").bind(at).run();
  await rt.db.prepare("INSERT INTO electorate(proposal_id,member_id) VALUES('proposal','member')").run();
  await rt.db.prepare("INSERT INTO votes(proposal_id,member_id,choice,created_at) VALUES('proposal','member','yes',?)").bind(at).run();
  await rt.db.prepare("INSERT INTO contributions(id,member_id,title,body,category,status,created_at) VALUES('contribution','member','活動','本文','検証','recognized',?)").bind(at).run();
  await rt.db.prepare("INSERT INTO ledger(id,request_id,member_id,contribution_id,amount,reason,actor_id,created_at,month_key) VALUES('grant','request','member','contribution',1000,'貢献','owner',?,'2026-11')").bind(at).run();
  await rt.db.prepare("INSERT INTO acquisition_awards(id,member_id,referrer_id,joining_amount,referral_amount,actor_id,created_at,month_key) VALUES('acq','referred','member',500,50,'owner',?,'2026-11')").bind(at).run();
  await rt.db.prepare("INSERT INTO activity(id,action,actor_id,summary,created_at) VALUES('activity','award','owner','付与',?)").bind(at).run();
  const tables = ['members', 'proposals', 'electorate', 'votes', 'contributions', 'ledger', 'acquisition_awards', 'activity'];
  const snapshots = new Map();
  for (const table of tables) snapshots.set(table, (await rt.db.prepare('SELECT * FROM ' + table).all()).results);
  await applyMigrations(rt.db, newMigrations, batched);
  for (const table of tables) {
    const expected = table === 'members' ? snapshots.get(table).map(row => ({ ...row, login_key: row.email, email: null })) : snapshots.get(table);
    assert.deepEqual((await rt.db.prepare('SELECT * FROM ' + table).all()).results, expected, table + ' preserved');
  }
  const contacts = (await rt.db.prepare("SELECT id,COALESCE(email,CASE WHEN instr(login_key,'@')>0 THEN login_key END) email FROM members").all()).results;
  assert.deepEqual(contacts, snapshots.get('members').map(({ id, email }) => ({ id, email })));
  assert.deepEqual((await rt.db.prepare('PRAGMA foreign_key_check').all()).results, []);
  await rt.db.prepare("INSERT INTO members(id,user_id,login_key,email,display_name,age_band,status,joined_at) VALUES('line-member','line-user','key:line-member',NULL,'LINE','adult','pending',?)").bind(at).run();
  assert.equal((await rt.db.prepare("SELECT email FROM members WHERE id='line-member'").first()).email, null);
  await assert.rejects(() => rt.db.prepare("INSERT INTO members(id,user_id,login_key,email,display_name,age_band,status,joined_at) VALUES('duplicate-member','duplicate-user','key:duplicate-member','member@example.test','重複','adult','pending',?)").bind(at).run(), /UNIQUE constraint/);
});
