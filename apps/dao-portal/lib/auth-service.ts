import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from 'jose';

export type AuthMethod = 'chatgpt' | 'email' | 'google' | 'line';
export type DaoIdentity = { userId: string; email: string | null; authMethod: AuthMethod } | null;
export type AuthEnvironment = {
  DAO_AUTH_ORIGIN?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  LINE_CHANNEL_ID?: string;
  LINE_CHANNEL_SECRET?: string;
  RESEND_API_KEY?: string;
  DAO_EMAIL_FROM?: string;
};
type Dependencies = { fetch?: typeof fetch; now?: () => number };
type Provider = 'google' | 'line';
type Intent = 'login' | 'link';
type Flow = { state_hash: string; browser_hash: string; provider: Provider; nonce: string; verifier: string; intent: Intent; actor_user_id: string | null; expires_at: number };
type EmailChallenge = { id: string; email: string; code_hash: string; browser_hash: string; intent: Intent; actor_user_id: string | null; attempts: number; expires_at: number };
type VerifiedIdentity = { provider: 'email' | Provider; subject: string; email: string | null };
const SESSION_COOKIE = '__Host-dao_session';
const OAUTH_COOKIE = '__Host-dao_oauth';
const EMAIL_COOKIE = '__Host-dao_email';
const SESSION_SECONDS = 7 * 24 * 60 * 60;
const FLOW_SECONDS = 10 * 60;
const MAX_BODY_BYTES = 2048;
const NO_STORE = { 'Cache-Control': 'no-store', 'Vary': 'Cookie', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };
const GOOGLE = { authorize: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', jwks: 'https://www.googleapis.com/oauth2/v3/certs' };
const LINE = { authorize: 'https://access.line.me/oauth2/v2.1/authorize', token: 'https://api.line.me/oauth2/v2.1/token', verify: 'https://api.line.me/oauth2/v2.1/verify' };

export class AuthError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message); }
}
function reject(code: string, message: string, status = 400): never { throw new AuthError(code, message, status); }
function json(value: unknown, status = 200, cookies: string[] = []): Response {
  const headers = new Headers({ ...NO_STORE, 'Content-Type': 'application/json; charset=utf-8' });
  cookies.forEach(cookie => headers.append('Set-Cookie', cookie));
  return new Response(JSON.stringify(value), { status, headers });
}
function redirect(url: string, cookies: string[] = []): Response {
  const headers = new Headers({ ...NO_STORE, Location: url });
  cookies.forEach(cookie => headers.append('Set-Cookie', cookie));
  return new Response(null, { status: 303, headers });
}
function cookie(name: string, value: string, seconds: number): string {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Lax`;
}
function readCookie(request: Request, name: string): string | null {
  const matches = (request.headers.get('cookie') ?? '').split(';').map(part => part.trim()).filter(part => part.startsWith(name + '='));
  if (matches.length !== 1) return null;
  const value = matches[0].slice(name.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : null;
}
function base64url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}
function token(): string { return base64url(crypto.getRandomValues(new Uint8Array(32))); }
async function digest(value: string): Promise<string> { return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))); }
function sameHash(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return result === 0;
}
function normalEmail(value: unknown): string {
  if (typeof value !== 'string') reject('invalid_email', 'メールアドレスを確認してください。');
  const email = value.trim().toLowerCase();
  if (email.length > 254 || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(email) || email.startsWith('.') || email.includes('..') || email.split('@')[0].endsWith('.')) reject('invalid_email', 'メールアドレスを確認してください。');
  return email;
}
function configuredOrigin(env: AuthEnvironment): string | null {
  try {
    const url = new URL(env.DAO_AUTH_ORIGIN?.trim() ?? '');
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch { return null; }
}
function isConfigured(env: AuthEnvironment, provider: 'email' | Provider): boolean {
  if (!configuredOrigin(env)) return false;
  if (provider === 'google') return !!env.GOOGLE_CLIENT_ID?.trim() && !!env.GOOGLE_CLIENT_SECRET?.trim();
  if (provider === 'line') return !!env.LINE_CHANNEL_ID?.trim() && !!env.LINE_CHANNEL_SECRET?.trim();
  return !!env.RESEND_API_KEY?.trim() && !!env.DAO_EMAIL_FROM?.trim() && !/[\r\n]/.test(env.DAO_EMAIL_FROM);
}
function requireProvider(request: Request, env: AuthEnvironment, provider: 'email' | Provider): string {
  const origin = configuredOrigin(env);
  if (!origin || !isConfigured(env, provider)) reject('unavailable', 'このログイン方法は接続準備中です。', 503);
  if (new URL(request.url).origin !== origin) reject('wrong_origin', 'DAOの正式なURLからログインしてください。', 403);
  return origin;
}
function checkOrigin(request: Request, env: AuthEnvironment): void {
  const expected = configuredOrigin(env) ?? new URL(request.url).origin;
  if (request.headers.get('origin') !== expected || new URL(request.url).origin !== expected) reject('wrong_origin', 'この画面から操作してください。', 403);
}
async function readBody(request: Request, allowForm = false): Promise<Record<string, unknown>> {
  const contentType = request.headers.get('content-type') ?? '';
  const form = allowForm && contentType.toLowerCase().startsWith('application/x-www-form-urlencoded');
  if (!form && !contentType.toLowerCase().startsWith('application/json')) reject('invalid_request', '送信形式を確認してください。', 415);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) reject('invalid_request', '送信内容が長すぎます。', 413);
  if (!request.body) reject('invalid_request', '送信内容を確認してください。');
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    length += next.value.length;
    if (length > MAX_BODY_BYTES) { await reader.cancel(); reject('invalid_request', '送信内容が長すぎます。', 413); }
    chunks.push(next.value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  const text = new TextDecoder().decode(bytes);
  if (form) return Object.fromEntries(new URLSearchParams(text));
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { return reject('invalid_request', '送信内容を確認してください。'); }
}
function getIntent(value: unknown): Intent {
  if (value === undefined || value === 'login') return 'login';
  if (value === 'link') return 'link';
  return reject('invalid_request', 'ログイン操作を確認してください。');
}

/** Trust platform identity headers only behind the existing Sites dispatch boundary. */
export async function resolveDaoIdentity(db: D1Database, request: Request, _env: AuthEnvironment, now = Date.now()): Promise<DaoIdentity> {
  const sessionToken = readCookie(request, SESSION_COOKIE);
  if (sessionToken) {
    const row = await db.prepare(`SELECT s.user_id,s.method,u.email FROM auth_sessions s JOIN auth_users u ON u.user_id=s.user_id WHERE s.token_hash=? AND s.expires_at>?`).bind(await digest(sessionToken), now).first<{ user_id: string; method: AuthMethod; email: string | null }>();
    if (row) return { userId: row.user_id, email: row.email, authMethod: row.method };
  }
  const userId = request.headers.get('oai-authenticated-user-id');
  const email = request.headers.get('oai-authenticated-user-email');
  return userId && email ? { userId, email: email.trim().toLowerCase(), authMethod: 'chatgpt' } : null;
}
async function requireActor(db: D1Database, request: Request, env: AuthEnvironment, expected: string | null, now: number): Promise<NonNullable<DaoIdentity>> {
  const identity = await resolveDaoIdentity(db, request, env, now);
  if (!identity || (expected !== null && identity.userId !== expected)) reject('login_required', '以前のログイン方法でログインしてから、連携をやり直してください。', 401);
  return identity;
}
async function expireRecords(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM auth_flows WHERE expires_at<=?').bind(now),
    db.prepare('DELETE FROM auth_email_challenges WHERE expires_at<=?').bind(now),
    db.prepare('DELETE FROM auth_sessions WHERE expires_at<=?').bind(now),
    db.prepare('DELETE FROM auth_rate_limits WHERE expires_at<=?').bind(now),
  ]);
}
async function rateLimit(db: D1Database, bucket: string, limit: number, duration: number, now: number): Promise<void> {
  const result = await db.prepare(`INSERT INTO auth_rate_limits(bucket,count,expires_at) VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=CASE WHEN auth_rate_limits.expires_at<=? THEN 1 ELSE auth_rate_limits.count+1 END,expires_at=CASE WHEN auth_rate_limits.expires_at<=? THEN excluded.expires_at ELSE auth_rate_limits.expires_at END WHERE auth_rate_limits.expires_at<=? OR auth_rate_limits.count<? RETURNING count`).bind(bucket, now + duration, now, now, now, limit).first();
  if (!result) reject('rate_limited', '試行回数が多いため、少し時間をおいてお試しください。', 429);
}
async function status(request: Request, db: D1Database, env: AuthEnvironment, now: number): Promise<Response> {
  const identity = await resolveDaoIdentity(db, request, env, now);
  const linked = identity ? (await db.prepare('SELECT provider FROM auth_identities WHERE user_id=?').bind(identity.userId).all<{provider: string}>()).results.map(row => row.provider) : [];
  if (identity?.authMethod === 'chatgpt' && !linked.includes('chatgpt')) linked.unshift('chatgpt');
  return json({ authenticated: !!identity, method: identity?.authMethod ?? null, providers: { chatgpt: { enabled: true }, email: { enabled: isConfigured(env, 'email') }, google: { enabled: isConfigured(env, 'google') }, line: { enabled: isConfigured(env, 'line') } }, linkedProviders: linked });
}

async function finishIdentity(db: D1Database, verified: VerifiedIdentity, actor: NonNullable<DaoIdentity> | null, now: number): Promise<{userId: string; email: string | null}> {
  const previous = await db.prepare('SELECT user_id FROM auth_identities WHERE provider=? AND subject=?').bind(verified.provider, verified.subject).first<{user_id:string}>();
  if (previous) {
    if (actor && previous.user_id !== actor.userId) reject('account_linked_elsewhere', 'この認証方法は別のDAOアカウントに連携されています。', 409);
    const user = await db.prepare('SELECT user_id,email FROM auth_users WHERE user_id=?').bind(previous.user_id).first<{user_id:string;email:string|null}>();
    if (!user) reject('failed', 'ログイン情報を確認できませんでした。', 500);
    return {userId:user.user_id,email:user.email};
  }
  const userId = actor?.userId ?? 'ext:' + crypto.randomUUID();
  if (actor) {
    const other = await db.prepare('SELECT subject FROM auth_identities WHERE user_id=? AND provider=?').bind(userId,verified.provider).first();
    if (other) reject('provider_already_linked', 'このログイン方法はすでに連携されています。', 409);
  }
  // Email is contact data, never proof that two provider accounts belong together.
  if (verified.email) {
    const conflict = await db.prepare(`SELECT user_id FROM auth_users WHERE email=? AND user_id<>? UNION ALL SELECT user_id FROM members WHERE COALESCE(email,CASE WHEN instr(login_key,'@')>0 THEN login_key END)=? AND user_id<>? LIMIT 1`).bind(verified.email,userId,verified.email,userId).first();
    if (conflict) reject('account_exists', '同じメールアドレスの登録があります。以前の方法でログインし、「ログイン方法を追加」から連携してください。', 409);
  }
  const primaryEmail = actor?.email ?? verified.email;
  const writes = [
    db.prepare('INSERT INTO auth_users(user_id,email,created_at) VALUES (?,?,?) ON CONFLICT(user_id) DO NOTHING').bind(userId,primaryEmail,now),
    db.prepare('INSERT INTO auth_identities(provider,subject,user_id,created_at) VALUES (?,?,?,?)').bind(verified.provider,verified.subject,userId,now),
  ];
  if (actor?.authMethod === 'chatgpt') writes.push(db.prepare(`INSERT INTO auth_identities(provider,subject,user_id,created_at) VALUES ('chatgpt',?,?,?) ON CONFLICT(provider,subject) DO NOTHING`).bind(actor.userId,userId,now));
  if (verified.email) {
    writes.push(db.prepare('UPDATE auth_users SET email=COALESCE(email,?) WHERE user_id=?').bind(verified.email,userId));
    if (actor) writes.push(db.prepare("UPDATE members SET email=? WHERE user_id=? AND email IS NULL AND instr(login_key,'@')=0").bind(verified.email,userId));
  }
  try { await db.batch(writes); }
  catch (error) {
    if (error instanceof Error && /UNIQUE constraint/.test(error.message)) reject('account_exists', 'この認証方法は登録済みです。以前の方法でログインして確認してください。', 409);
    throw error;
  }
  const user = await db.prepare('SELECT email FROM auth_users WHERE user_id=?').bind(userId).first<{email:string|null}>();
  return {userId,email:user?.email ?? null};
}
async function createSession(db: D1Database, request: Request, userId: string, method: VerifiedIdentity['provider'], now: number): Promise<string> {
  const fresh = token();
  const old = readCookie(request, SESSION_COOKIE);
  const writes = [db.prepare('INSERT INTO auth_sessions(token_hash,user_id,method,created_at,expires_at) VALUES (?,?,?,?,?)').bind(await digest(fresh),userId,method,now,now + SESSION_SECONDS * 1000)];
  if (old) writes.push(db.prepare('DELETE FROM auth_sessions WHERE token_hash=?').bind(await digest(old)));
  await db.batch(writes);
  return cookie(SESSION_COOKIE,fresh,SESSION_SECONDS);
}
async function externalJson(response: Response): Promise<Record<string,unknown>> {
  if (!response.ok) reject('invalid_response', '認証を確認できませんでした。もう一度ログインしてください。');
  const text = await response.text();
  if (text.length > 128_000) reject('invalid_response', '認証を確認できませんでした。');
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { return reject('invalid_response', '認証を確認できませんでした。'); }
}
function subject(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 255) reject('invalid_response', '認証を確認できませんでした。');
  return value;
}
async function verifyProvider(provider: Provider, code: string, flow: Flow, origin: string, env: AuthEnvironment, upstream: typeof fetch, now: number): Promise<VerifiedIdentity> {
  const clientId = provider === 'google' ? env.GOOGLE_CLIENT_ID! : env.LINE_CHANNEL_ID!;
  const secret = provider === 'google' ? env.GOOGLE_CLIENT_SECRET! : env.LINE_CHANNEL_SECRET!;
  const response = await upstream(provider === 'google' ? GOOGLE.token : LINE.token,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:origin + `/api/auth/${provider}/callback`,client_id:clientId,client_secret:secret,code_verifier:flow.verifier}),signal:AbortSignal.timeout(10_000)});
  const result = await externalJson(response);
  if (typeof result.id_token !== 'string' || result.id_token.length > 24_000) reject('invalid_response','認証を確認できませんでした。');
  if (provider === 'google') {
    try {
      const keys = await externalJson(await upstream(GOOGLE.jwks,{signal:AbortSignal.timeout(10_000)}));
      const {payload} = await jwtVerify(result.id_token,createLocalJWKSet(keys as unknown as JSONWebKeySet),{issuer:['https://accounts.google.com','accounts.google.com'],audience:clientId,algorithms:['RS256'],currentDate:new Date(now),requiredClaims:['sub','iss','aud','exp','iat','nonce'],maxTokenAge:'10m',clockTolerance:30});
      if (payload.nonce !== flow.nonce || payload.email_verified !== true || (payload.azp !== undefined && payload.azp !== clientId) || (Array.isArray(payload.aud) && payload.aud.length > 1 && payload.azp !== clientId)) reject('invalid_response','認証を確認できませんでした。');
      return {provider,subject:subject(payload.sub),email:normalEmail(payload.email)};
    } catch { return reject('invalid_response','Googleの認証を確認できませんでした。もう一度ログインしてください。'); }
  }
  const claims = await externalJson(await upstream(LINE.verify,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({id_token:result.id_token,client_id:clientId,nonce:flow.nonce}),signal:AbortSignal.timeout(10_000)}));
  if (claims.iss !== 'https://access.line.me' || claims.aud !== clientId || typeof claims.exp !== 'number' || claims.exp * 1000 <= now || typeof claims.iat !== 'number' || claims.iat * 1000 > now + 30_000 || claims.iat * 1000 < now - FLOW_SECONDS * 1000 - 30_000 || claims.nonce !== flow.nonce) reject('invalid_response','LINEの認証を確認できませんでした。');
  // LINE email access is optional and not requested; use the verified subject only.
  return {provider,subject:subject(claims.sub),email:null};
}
async function startOAuth(request: Request, db: D1Database, env: AuthEnvironment, provider: Provider, now: number): Promise<Response> {
  const origin = requireProvider(request,env,provider);
  let intent: Intent = 'login';
  let actor: NonNullable<DaoIdentity> | null = null;
  if (request.method === 'POST') {
    checkOrigin(request,env);
    intent = getIntent((await readBody(request,true)).intent);
    if (intent !== 'link') reject('invalid_request','ログイン操作を確認してください。');
    actor = await requireActor(db,request,env,null,now);
  } else if (new URL(request.url).searchParams.get('intent') === 'link') reject('invalid_request','ログイン方法の追加は、連携ボタンから操作してください。');
  await expireRecords(db,now);
  await rateLimit(db,'oauth:' + await digest(request.headers.get('cf-connecting-ip') ?? 'unknown'),40,60_000,now);
  const state = token(), binder = token(), nonce = token(), verifier = token();
  await db.prepare('INSERT INTO auth_flows(state_hash,browser_hash,provider,nonce,verifier,intent,actor_user_id,expires_at) VALUES (?,?,?,?,?,?,?,?)').bind(await digest(state),await digest(binder),provider,nonce,verifier,intent,actor?.userId ?? null,now + FLOW_SECONDS * 1000).run();
  const url = new URL(provider === 'google' ? GOOGLE.authorize : LINE.authorize);
  url.search = new URLSearchParams({response_type:'code',client_id:provider === 'google' ? env.GOOGLE_CLIENT_ID! : env.LINE_CHANNEL_ID!,redirect_uri:origin + `/api/auth/${provider}/callback`,scope:provider === 'google' ? 'openid email profile' : 'openid profile',state,nonce,code_challenge:await digest(verifier),code_challenge_method:'S256'}).toString();
  const cookies = [cookie(OAUTH_COOKIE,binder,FLOW_SECONDS)];
  return request.method === 'POST' && request.headers.get('content-type')?.startsWith('application/json') ? json({url:url.href},200,cookies) : redirect(url.href,cookies);
}
async function callbackOAuth(request: Request, db: D1Database, env: AuthEnvironment, provider: Provider, upstream: typeof fetch, now: number): Promise<Response> {
  const origin = requireProvider(request,env,provider);
  const url = new URL(request.url), state = url.searchParams.get('state'), binder = readCookie(request,OAUTH_COOKIE);
  if (!state || !/^[A-Za-z0-9_-]{43}$/.test(state) || !binder) reject('expired','ログインの有効時間が切れました。もう一度お試しください。');
  const stateHash = await digest(state), browserHash = await digest(binder);
  const flow = await db.prepare('DELETE FROM auth_flows WHERE state_hash=? AND browser_hash=? AND provider=? AND expires_at>? RETURNING *').bind(stateHash,browserHash,provider,now).first<Flow>();
  if (!flow) reject('expired','ログインの有効時間が切れました。もう一度お試しください。');
  const actor = flow.intent === 'link' ? await requireActor(db,request,env,flow.actor_user_id,now) : null;
  if (url.searchParams.has('error')) reject('cancelled','ログインをキャンセルしました。');
  const code = url.searchParams.get('code');
  if (!code || code.length > 4096) reject('invalid_response','認証を確認できませんでした。');
  const verified = await verifyProvider(provider,code,flow,origin,env,upstream,now);
  const user = await finishIdentity(db,verified,actor,now);
  const session = await createSession(db,request,user.userId,provider,now);
  return redirect(origin + (flow.intent === 'link' ? '/?auth=linked' : '/?auth=success'),[session,cookie(OAUTH_COOKIE,'',0)]);
}
function otp(): string {
  // Rejection sampling avoids modulo bias over the six-digit space.
  const values = new Uint32Array(1);
  do { crypto.getRandomValues(values); } while (values[0] >= 4_294_000_000);
  return String(values[0] % 1_000_000).padStart(6,'0');
}
async function requestEmail(request: Request, db: D1Database, env: AuthEnvironment, upstream: typeof fetch, now: number): Promise<Response> {
  requireProvider(request,env,'email'); checkOrigin(request,env);
  const body = await readBody(request), email = normalEmail(body.email), intent = getIntent(body.intent);
  const actor = intent === 'link' ? await requireActor(db,request,env,null,now) : null;
  await expireRecords(db,now);
  await rateLimit(db,'email-minute:' + await digest(email),1,60_000,now);
  await rateLimit(db,'email-hour:' + await digest(email),5,60 * 60_000,now);
  await rateLimit(db,'email-ip:' + await digest(request.headers.get('cf-connecting-ip') ?? 'unknown'),20,60 * 60_000,now);
  await rateLimit(db,'email-global',100,60 * 60_000,now);
  const id = token(), binder = token(), code = otp();
  await db.prepare('INSERT INTO auth_email_challenges(id,email,code_hash,browser_hash,intent,actor_user_id,attempts,expires_at) VALUES (?,?,?,?,?,?,0,?)').bind(id,email,await digest(id + ':' + code),await digest(binder),intent,actor?.userId ?? null,now + FLOW_SECONDS * 1000).run();
  let response: Response;
  try {
    response = await upstream('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer ' + env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'dao-login-' + id},body:JSON.stringify({from:env.DAO_EMAIL_FROM,to:[email],subject:'証明くん DAO のログイン確認コード',text:`証明くん DAO の確認コードは ${code} です。\n\n有効時間は10分です。このコードは他の人に教えないでください。\nお心当たりがない場合は、このメールを破棄してください。`}),signal:AbortSignal.timeout(10_000)});
    if (!response.ok) throw new Error();
  } catch {
    await db.prepare('DELETE FROM auth_email_challenges WHERE id=?').bind(id).run();
    return reject('delivery_failed','確認メールを送信できませんでした。時間をおいてお試しください。',503);
  }
  return json({ok:true,challengeId:id},200,[cookie(EMAIL_COOKIE,binder,FLOW_SECONDS)]);
}
async function verifyEmail(request: Request, db: D1Database, env: AuthEnvironment, now: number): Promise<Response> {
  requireProvider(request,env,'email'); checkOrigin(request,env);
  const body = await readBody(request), binder = readCookie(request,EMAIL_COOKIE);
  if (typeof body.challengeId !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(body.challengeId) || typeof body.code !== 'string' || !/^\d{6}$/.test(body.code) || !binder) reject('invalid_code','確認コードが正しくないか、有効時間が切れています。');
  const challenge = await db.prepare('UPDATE auth_email_challenges SET attempts=attempts+1 WHERE id=? AND browser_hash=? AND expires_at>? AND attempts<5 RETURNING *').bind(body.challengeId,await digest(binder),now).first<EmailChallenge>();
  if (!challenge || !sameHash(await digest(challenge.id + ':' + body.code),challenge.code_hash)) reject('invalid_code','確認コードが正しくないか、有効時間が切れています。');
  const actor = challenge.intent === 'link' ? await requireActor(db,request,env,challenge.actor_user_id,now) : null;
  const consumed = await db.prepare('DELETE FROM auth_email_challenges WHERE id=? AND browser_hash=? AND expires_at>? AND attempts<=5 RETURNING id').bind(challenge.id,challenge.browser_hash,now).first();
  if (!consumed) reject('invalid_code','確認コードが正しくないか、有効時間が切れています。');
  const user = await finishIdentity(db,{provider:'email',subject:challenge.email,email:challenge.email},actor,now);
  const session = await createSession(db,request,user.userId,'email',now);
  return json({ok:true},200,[session,cookie(EMAIL_COOKIE,'',0)]);
}
async function startChatGPT(request: Request, db: D1Database, env: AuthEnvironment): Promise<Response> {
  checkOrigin(request,env);
  const current = readCookie(request,SESSION_COOKIE);
  if (current) await db.prepare('DELETE FROM auth_sessions WHERE token_hash=?').bind(await digest(current)).run();
  return redirect('/signin-with-chatgpt?return_to=/',[cookie(SESSION_COOKIE,'',0),cookie(OAUTH_COOKIE,'',0),cookie(EMAIL_COOKIE,'',0)]);
}
async function logout(request: Request, db: D1Database, env: AuthEnvironment): Promise<Response> {
  checkOrigin(request,env);
  const current = readCookie(request,SESSION_COOKIE);
  if (current) await db.prepare('DELETE FROM auth_sessions WHERE token_hash=?').bind(await digest(current)).run();
  return json({ok:true},200,[cookie(SESSION_COOKIE,'',0),cookie(OAUTH_COOKIE,'',0),cookie(EMAIL_COOKIE,'',0)]);
}

/** Dependency injection is for server tests; the production route always uses real fetch. */
export async function handleAuthRequest(request: Request, db: D1Database, env: AuthEnvironment, dependencies: Dependencies = {}): Promise<Response> {
  const now = dependencies.now?.() ?? Date.now(), upstream = dependencies.fetch ?? fetch;
  const pathname = new URL(request.url).pathname;
  const oauth = pathname.match(/^\/api\/auth\/(google|line)\/(start|callback)$/);
  try {
    if (pathname === '/api/auth/status' && request.method === 'GET') return await status(request,db,env,now);
    if (oauth && oauth[2] === 'start' && (request.method === 'GET' || request.method === 'POST')) return await startOAuth(request,db,env,oauth[1] as Provider,now);
    if (oauth && oauth[2] === 'callback' && request.method === 'GET') return await callbackOAuth(request,db,env,oauth[1] as Provider,upstream,now);
    if (pathname === '/api/auth/email/request' && request.method === 'POST') return await requestEmail(request,db,env,upstream,now);
    if (pathname === '/api/auth/email/verify' && request.method === 'POST') return await verifyEmail(request,db,env,now);
    if (pathname === '/api/auth/logout' && request.method === 'POST') return await logout(request,db,env);
    if (pathname === '/api/auth/chatgpt/start' && request.method === 'POST') return await startChatGPT(request,db,env);
    return json({error:'この操作は利用できません。',code:'not_found'},404);
  } catch (error) {
    const known = error instanceof AuthError;
    const code = known ? error.code : 'failed';
    if (oauth && (request.method === 'GET' || request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))) {
      const origin = configuredOrigin(env) ?? new URL(request.url).origin;
      return redirect(origin + '/?auth_error=' + encodeURIComponent(code),oauth[2] === 'callback' ? [cookie(OAUTH_COOKIE,'',0)] : []);
    }
    return json({error:known ? error.message : 'ログイン処理に失敗しました。時間をおいてお試しください。',code},known ? error.status : 500);
  }
}
