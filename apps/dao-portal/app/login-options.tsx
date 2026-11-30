'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { CheckCircle2, Copy, Loader2, LockKeyhole, Mail, MessageCircle, ShieldCheck } from 'lucide-react';
import './login-options.css';

type Provider = 'chatgpt' | 'email' | 'google' | 'line';
type AuthStatus = {
  authenticated: boolean;
  method: Provider | null;
  providers: Record<Provider, { enabled: boolean }>;
  linkedProviders: string[];
};
type Props = {
  mode?: 'login' | 'link';
  onAuthenticated: () => void | Promise<void>;
  onBusyChange?: (busy: boolean) => void;
};
type AuthResponse = { ok?: boolean; error?: string; challengeId?: string };

const names: Record<Provider, string> = {
  chatgpt: 'ChatGPT', email: 'メールアドレス', google: 'Google', line: 'LINE',
};
const providers: Provider[] = ['chatgpt', 'email', 'google', 'line'];

function ProviderMark({ provider }: { provider: Provider }) {
  if (provider === 'email') return <Mail size={23} aria-hidden="true" />;
  if (provider === 'line') return <MessageCircle size={23} aria-hidden="true" />;
  if (provider === 'chatgpt') return <LockKeyhole size={23} aria-hidden="true" />;
  return <span className="login-google-letter" aria-hidden="true">G</span>;
}

function readStatus(value: unknown): AuthStatus {
  const status = value as AuthStatus | null;
  if (!status || typeof status.authenticated !== 'boolean' || !status.providers ||
    !providers.every(provider => typeof status.providers[provider]?.enabled === 'boolean') ||
    !Array.isArray(status.linkedProviders)) throw new Error('ログイン方法を確認できませんでした。もう一度お試しください。');
  return status;
}

export default function LoginOptions({ mode = 'login', onAuthenticated, onBusyChange }: Props) {
  const id = useId();
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState('');
  const [emailOpen, setEmailOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [sentEmail, setSentEmail] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [retryAt, setRetryAt] = useState(0);
  const [clock, setClock] = useState(0);
  const [copyMessage, setCopyMessage] = useState('');
  const [copyFallback, setCopyFallback] = useState('');
  const mounted = useRef(true);
  const busyRef = useRef(false);
  const requestController = useRef<AbortController | null>(null);
  const statusController = useRef<AbortController | null>(null);
  const onBusyChangeRef = useRef(onBusyChange);
  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  useEffect(() => { onBusyChangeRef.current = onBusyChange; }, [onBusyChange]);
  const cooldown = Math.max(0, Math.ceil((retryAt - clock) / 1000));

  const setWorking = useCallback((value: boolean) => {
    busyRef.current = value;
    if (mounted.current) {
      setBusy(value);
      onBusyChangeRef.current?.(value);
    }
  }, []);

  const refreshStatus = useCallback(() => {
    statusController.current?.abort();
    const controller = new AbortController();
    statusController.current = controller;
    return fetch('/api/auth/status', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error('ログイン方法を確認できませんでした。もう一度お試しください。');
        return readStatus(await response.json());
      })
      .then(next => {
        if (mounted.current && !controller.signal.aborted) setStatus(next);
      })
      .catch((cause: unknown) => {
        if (mounted.current && !controller.signal.aborted) setStatusError(cause instanceof Error ? cause.message : '通信をご確認ください。');
      })
      .finally(() => {
        if (mounted.current && !controller.signal.aborted) setStatusLoading(false);
      });
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refreshStatus();
    return () => {
      mounted.current = false;
      requestController.current?.abort();
      statusController.current?.abort();
      onBusyChangeRef.current?.(false);
    };
  }, [refreshStatus]);

  useEffect(() => {
    if (!retryAt) return;
    const timer = window.setInterval(() => {
      const now = Date.now();
      setClock(now);
      if (now >= retryAt) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [retryAt]);

  useEffect(() => {
    if (emailOpen && !challengeId) emailRef.current?.focus();
    if (emailOpen && challengeId) codeRef.current?.focus();
  }, [emailOpen, challengeId]);
  useEffect(() => { if (copyFallback) { urlRef.current?.focus(); urlRef.current?.select(); } }, [copyFallback]);

  async function post(path: string, body: Record<string, unknown>): Promise<AuthResponse> {
    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    const response = await fetch(path, {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal: controller.signal,
    });
    let result: AuthResponse;
    try { result = await response.json() as AuthResponse; }
    catch { throw new Error('認証の結果を確認できませんでした。もう一度お試しください。'); }
    if (!response.ok || !result.ok) throw new Error(result.error || '認証できませんでした。もう一度お試しください。');
    return result;
  }

  async function sendCode(event?: React.FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    if (busyRef.current || cooldown > 0) return;
    setWorking(true);
    setError('');
    setMessage('');
    try {
      const targetEmail = challengeId ? sentEmail : email.trim();
      const response = await post('/api/auth/email/request', { email: targetEmail, intent: mode });
      if (typeof response.challengeId !== 'string' || !response.challengeId) throw new Error('確認コードの受付を確認できませんでした。もう一度お試しください。');
      if (!mounted.current) return;
      setSentEmail(targetEmail);
      setChallengeId(response.challengeId);
      setCode('');
      setClock(Date.now());
      setRetryAt(Date.now() + 60_000);
      setMessage('確認コードの送信を受け付けました。届いたメールをご確認ください。');
    } catch (cause) {
      if (mounted.current && !requestController.current?.signal.aborted) setError(cause instanceof Error ? cause.message : '送信できませんでした。');
    } finally { setWorking(false); }
  }

  async function verifyCode(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busyRef.current) return;
    setWorking(true);
    setError('');
    setMessage('');
    try {
      await post('/api/auth/email/verify', { challengeId, code });
      if (!mounted.current) return;
      setMessage(mode === 'link' ? 'メールアドレスでのログインを追加しました。' : 'メールアドレスを確認しました。');
      await refreshStatus();
      if (mounted.current) await onAuthenticated();
    } catch (cause) {
      if (mounted.current && !requestController.current?.signal.aborted) setError(cause instanceof Error ? cause.message : '確認できませんでした。');
    } finally { setWorking(false); }
  }

  async function copySiteUrl() {
    const url = window.location.origin + '/';
    try {
      await navigator.clipboard.writeText(url);
      if (mounted.current) { setCopyFallback(''); setCopyMessage('URLをコピーしました。Safariなどで開けます。'); }
    } catch {
      if (mounted.current) { setCopyFallback(url); setCopyMessage('下のURLを長押ししてコピーしてください。'); }
    }
  }

  function option(provider: Provider) {
    const linked = mode === 'link' && !!status && (provider === 'chatgpt' ? status.method === 'chatgpt' : status.method === provider || status.linkedProviders.includes(provider));
    const switchToChatGPT = mode === 'link' && provider === 'chatgpt' && !linked;
    const enabled = !!status?.providers[provider].enabled && !statusLoading && !statusError && (mode !== 'link' || status.authenticated);
    const disabled = !enabled || linked || busy;
    const label = switchToChatGPT ? 'ChatGPTに切り替える' : mode === 'link' ? names[provider] + 'を追加' : names[provider] + 'でログイン';
    const content = <><span className="login-option-mark"><ProviderMark provider={provider}/></span><span className="login-option-copy"><span>{label}</span>{linked ? <small><CheckCircle2 size={14}/>連携済み</small> : !enabled && !statusLoading && !statusError ? <small>接続準備中</small> : switchToChatGPT ? <small>ChatGPTの会員情報で入り直す</small> : null}</span></>;
    const className = 'login-option login-option-' + provider;
    if (disabled || provider === 'email') return <button key={provider} className={className} type="button" disabled={disabled} aria-expanded={provider === 'email' ? emailOpen : undefined} aria-controls={provider === 'email' ? id + '-email' : undefined} onClick={provider === 'email' ? () => { setEmailOpen(true); setError(''); setMessage(''); } : undefined}>{content}</button>;
    if (mode === 'link' && (provider === 'google' || provider === 'line')) return <form key={provider} className="login-option-form" action={'/api/auth/' + provider + '/start'} method="post" target="_top" onSubmit={() => setWorking(true)}><input type="hidden" name="intent" value="link"/><button className={className} type="submit">{content}</button></form>;
    if (provider === 'chatgpt') return <form key={provider} className="login-option-form" action="/api/auth/chatgpt/start" method="post" target="_top" onSubmit={() => setWorking(true)}><button className={className} type="submit">{content}</button></form>;
    const href = '/api/auth/' + provider + '/start';
    return <a key={provider} className={className} href={href} target="_top">{content}</a>;
  }

  return <section className="login-options" aria-labelledby={id + '-title'}>
    <div className="login-options-intro"><span className="login-options-symbol"><ShieldCheck size={23}/></span><div><h3 id={id + '-title'}>{mode === 'link' ? 'ログイン方法を追加' : 'ログイン方法を選ぶ'}</h3><p>{mode === 'link' ? 'すでに使っている会員情報に、ログイン方法を追加します。活動やPFTの記録はそのままです。' : '使いやすい方法でログインして、参加登録へ進めます。'}</p></div></div>
    {statusLoading && <p className="login-status" role="status"><Loader2 size={18} className="login-spinner"/>利用できる方法を確認しています。</p>}
    {statusError && <div className="login-message login-error" role="alert"><p>{statusError}</p><button type="button" className="text-button" disabled={statusLoading} onClick={() => { setStatusLoading(true); setStatusError(''); void refreshStatus(); }}>もう一度確認する</button></div>}
    <div className="login-options-grid">{providers.map(option)}</div>
    {!!status && !statusLoading && !statusError && providers.some(provider => !status.providers[provider].enabled) && <p className="login-options-note">「接続準備中」の方法は、まだ利用できません。利用可能な方法をお選びください。</p>}
    {mode === 'link' && status && !status.authenticated && <p className="login-message login-error" role="alert">ログインし直してから、追加してください。</p>}
    {emailOpen && status?.providers.email.enabled && <div className="login-email-panel" id={id + '-email'}>
      <h4><Mail size={20}/>{mode === 'link' ? 'メールアドレスを追加' : 'メールアドレスでログイン'}</h4>
      {!challengeId ? <form onSubmit={event => void sendCode(event)}>
        <p className="login-options-note">メールで届く6桁の確認コードを使います。パスワードの設定は不要です。</p>
        <label className="login-input-label" htmlFor={id + '-address'}>メールアドレス</label>
        <input ref={emailRef} id={id + '-address'} className="login-text-input" type="email" autoComplete="email" inputMode="email" maxLength={254} required disabled={busy} value={email} onChange={event => setEmail(event.target.value)} placeholder="例：name@example.com"/>
        <button className="button primary full" type="submit" disabled={busy || cooldown > 0}>{busy ? <><Loader2 size={18} className="login-spinner"/>送信しています</> : cooldown > 0 ? `再送まで${cooldown}秒` : '確認コードを送る'}</button>
      </form> : <form onSubmit={event => void verifyCode(event)}>
        <p className="login-sent-address">送信先：<strong>{sentEmail}</strong></p>
        <label className="login-input-label" htmlFor={id + '-code'}>6桁の確認コード</label>
        <input ref={codeRef} id={id + '-code'} className="login-text-input login-code-input" type="text" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" minLength={6} maxLength={6} required disabled={busy} value={code} onChange={event => setCode(event.target.value.replace(/[^0-9]/g, '').slice(0, 6))} aria-describedby={id + '-expiry'} placeholder="000000"/>
        <p id={id + '-expiry'} className="login-options-note">コードの有効期限は10分です。届かない場合は迷惑メールもご確認ください。</p>
        <button className="button primary full" type="submit" disabled={busy || code.length !== 6}>{busy ? <><Loader2 size={18} className="login-spinner"/>確認しています</> : mode === 'link' ? '確認して追加する' : '確認してログインする'}</button>
        <div className="login-email-actions"><button className="text-button" type="button" disabled={busy || cooldown > 0} onClick={() => void sendCode()}>{cooldown > 0 ? `再送まで${cooldown}秒` : 'コードをもう一度送る'}</button><button className="text-button" type="button" disabled={busy} onClick={() => { setChallengeId(''); setCode(''); setError(''); setMessage(''); }}>メールアドレスを変更</button></div>
      </form>}
    </div>}
    {error && <p className="login-message login-error" role="alert">{error}</p>}
    {message && <p className="login-message login-success" role="status">{message}</p>}
    <div className="login-browser-help"><p>GoogleやLINEのログイン画面が開かない場合は、このページをSafariなどのブラウザーで開いてください。</p><button className="text-button" type="button" onClick={() => void copySiteUrl()}><Copy size={16}/>このページのURLをコピー</button>{copyMessage && <p role="status">{copyMessage}</p>}{copyFallback && <input ref={urlRef} className="login-text-input" value={copyFallback} readOnly aria-label="このページのURL" onFocus={event => event.currentTarget.select()}/>}</div>
  </section>;
}
