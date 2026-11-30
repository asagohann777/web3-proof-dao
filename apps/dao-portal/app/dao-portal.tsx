'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity as ActivityIcon, Award, BookOpen, Check, CheckCircle2, CircleHelp, ClipboardCheck, FileText, Flag, HeartHandshake, Home, Info, Layers3, Loader2, LockKeyhole, MessageSquareText, PauseCircle, Play, Plus, RefreshCw, Search, Settings2, ShieldCheck, Sparkles, Users, Vote, WalletCards, X } from 'lucide-react';
import { joiningReward, REWARD_POLICY } from '../lib/rewards';
import FullRules from './full-rules';
import OfficialSite from './official-site';
import LoginOptions from './login-options';
import type { JoinAgeBand, Member, DaoAction, DaoState, Expense, Proposal } from '../lib/types';
type Section = 'home' | 'proposals' | 'contributions' | 'ledger' | 'rules' | 'admin' | 'official' | 'fullRules';
type Modal = {
    type: 'welcome' | 'account' | 'join' | 'proposal' | 'contribution' | 'expense' | 'start' | 'pause' | 'review' | 'award' | 'proposalDetail' | 'settle';
    id?: string;
} | null;
const nav = [
    { id: 'home', label: 'ホーム', shortLabel: 'ホーム', icon: Home },
    { id: 'proposals', label: 'アイデア・投票', shortLabel: 'アイデア', icon: Vote },
    { id: 'contributions', label: '活動をシェア', shortLabel: '活動', icon: HeartHandshake },
    { id: 'ledger', label: 'PFTの記録', shortLabel: 'PFT', icon: WalletCards },
    { id: 'rules', label: '参加とルール', shortLabel: 'ルール', icon: BookOpen },
] as const;
const nf = new Intl.NumberFormat('ja-JP');
const formatDate = (date: string | null, withTime = false) => date ? new Date(date).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo', year: 'numeric', month: 'short', day: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) }) : '未設定';
const proposalStatus = (p: Proposal) => p.status === 'draft' ? ['準備中', 'neutral'] : p.status === 'approved' ? ['承認済み', 'green'] : p.status === 'rejected' ? ['不承認', 'neutral'] : p.closesAt && new Date(p.closesAt).getTime() <= Date.now() ? ['判断待ち', 'amber'] : ['投票受付中', 'green'];
const ageLabel = (member: Member) => member.ageBand === 'under17' ? member.minimumAgeConfirmed ? '13〜16歳' : '16歳以下（旧区分・年齢確認が必要）' : member.ageBand === '17' ? '17歳' : '18歳以上';
const needsAgeReview = (member: Member) => member.ageBand === 'under17' && !member.minimumAgeConfirmed;
const needsMemberReview = (member: Member) => member.status === 'pending' || (member.status === 'active' && needsAgeReview(member));
const rewardLabels = { joining: '参加', referral: '紹介', contribution: '貢献' } as const;
const expenseLabels: Record<Expense['category'], string> = { setup: '初期設定・公開準備', review: '外部の法務・安全性確認', operation: '月々の運用', reserve: '予備費' };
const budgets = [{ key: 'setup', label: '初期設定・公開準備', cap: 50000 }, { key: 'review', label: '外部の法務・安全性確認', cap: 150000 }, { key: 'operation', label: '年間の運用費', cap: 60000 }, { key: 'reserve', label: '予備費', cap: 40000 }];
function Avatar({ name, small = false }: {
    name: string;
    small?: boolean;
}) { return <span className={`avatar${small ? ' small' : ''}`} aria-hidden="true">{Array.from(name || '会')[0]}</span>; }
function Tag({ children, tone = 'neutral' }: {
    children: React.ReactNode;
    tone?: string;
}) { return <span className={`tag ${tone}`}>{children}</span>; }
function Empty({ icon: Icon = FileText, title, description, action }: {
    icon?: typeof FileText;
    title: string;
    description: string;
    action?: React.ReactNode;
}) {
    return <div className="empty-state"><span className="empty-icon"><Icon size={26} strokeWidth={1.6}/></span><h3 className="empty-title">{title}</h3><p className="empty-description">{description}</p>{action}</div>;
}
function VoteBar({ proposal }: {
    proposal: Proposal;
}) {
    const total = proposal.yes + proposal.no + proposal.abstain;
    return <div className="vote-summary"><div className="vote-track" aria-label={`賛成${proposal.yes}票、反対${proposal.no}票、棄権${proposal.abstain}票`}><span className="vote-yes" style={{ width: `${total ? proposal.yes / total * 100 : 0}%` }}/><span className="vote-no" style={{ width: `${total ? proposal.no / total * 100 : 0}%` }}/><span className="vote-abstain" style={{ width: `${total ? proposal.abstain / total * 100 : 0}%` }}/></div><div className="vote-legend"><span><i className="legend-dot green"/>賛成 {proposal.yes}</span><span><i className="legend-dot red"/>反対 {proposal.no}</span><span>棄権 {proposal.abstain}</span><strong>{total}票</strong></div></div>;
}
export default function DaoPortal() {
    const [data, setData] = useState<DaoState | null>(null);
    const [section, setSection] = useState<Section>('home');
    const [resourceReturnSection, setResourceReturnSection] = useState<Section>('home');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [modal, setModal] = useState<Modal>(null);
    const [formError, setFormError] = useState('');
    const [toast, setToast] = useState('');
    const [filter, setFilter] = useState('all');
    const [query, setQuery] = useState('');
    const [joinBand, setJoinBand] = useState<JoinAgeBand | 'under13' | ''>('');
    const [awardAmount, setAwardAmount] = useState(1000);
    const [clock, setClock] = useState(Date.now());
    const dialogRef = useRef<HTMLDivElement>(null);
    const authCallbackHandled = useRef(false);
    const load = useCallback(async () => {
        try {
            const res = await fetch('/api/dao', { cache: 'no-store', credentials: 'same-origin' });
            const json = await res.json() as DaoState & {
                error?: string;
            };
            if (!res.ok)
                throw new Error(json.error || '記録を読み込めませんでした。');
            if (!json.identity || !Array.isArray(json.proposals))
                throw new Error('記録の形式を確認できませんでした。');
            setData(json);
            setError('');
            if (!authCallbackHandled.current) {
                authCallbackHandled.current = true;
                const url = new URL(window.location.href);
                const authResult = url.searchParams.get('auth');
                const authError = url.searchParams.get('auth_error');
                if (authResult || authError) {
                    url.searchParams.delete('auth'); url.searchParams.delete('auth_error');
                    window.history.replaceState(null, '', url.pathname + url.search + url.hash);
                    if (authError) {
                        const messages: Record<string, string> = {
                            cancelled: 'ログインをキャンセルしました。別の方法も選べます。',
                            expired: 'ログインの有効時間が過ぎました。もう一度お試しください。',
                            invalid_response: 'ログイン情報を確認できませんでした。もう一度お試しください。',
                            account_exists: '同じメールアドレスの会員情報があります。以前の方法でログインし、「ログイン方法」から連携してください。',
                            account_linked_elsewhere: 'このログイン方法は別の会員情報に連携されています。',
                            provider_already_linked: 'この種類のログイン方法は、すでに連携されています。',
                            unavailable: 'このログイン方法は接続準備中です。利用できる方法を選んでください。',
                            login_required: '先に、現在の会員情報でログインしてください。',
                        };
                        setFormError(messages[authError] || 'ログインを完了できませんでした。もう一度お試しください。');
                        setModal({type: json.identity.authenticated ? 'account' : 'welcome'});
                    } else if (json.identity.authenticated) {
                        setToast(authResult === 'linked' ? 'ログイン方法を追加しました。会員情報とPFTの記録は共通です。' : 'ログインしました。');
                        if (!json.member) setModal({type:'join'});
                    }
                }
            }
            return json;
        }
        catch (e) {
            setError(e instanceof Error ? e.message : '通信を確認して、再度お試しください。');
        }
        finally {
            setLoading(false);
        }
    }, []);
    useEffect(() => { void load(); }, [load]);
    useEffect(() => {
        if (modal?.type !== 'proposalDetail') return;
        setClock(Date.now());
        const id = window.setInterval(() => setClock(Date.now()), 30000);
        return () => clearInterval(id);
    }, [modal?.type, modal?.id]);
    useEffect(() => { if (!toast)
        return; const id = setTimeout(() => setToast(''), 5500); return () => clearTimeout(id); }, [toast]);
    useEffect(() => {
        if (!modal)
            return;
        const previous = document.activeElement as HTMLElement | null;
        const priorOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
        const timer = setTimeout(() => dialogRef.current?.focus(), 20);
        const key = (e: KeyboardEvent) => {
            if (e.key === 'Escape' && !busy)
                setModal(null);
            if (e.key !== 'Tab' || !dialogRef.current)
                return;
            const focusable = [...dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),summary,[tabindex="0"]')].filter(element => element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden');
            if (!focusable.length) {
                e.preventDefault();
                return;
            }
            const first = focusable[0], last = focusable[focusable.length - 1];
            if (e.shiftKey && (document.activeElement === first || document.activeElement === dialogRef.current)) {
                e.preventDefault();
                last.focus();
            }
            else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        };
        document.addEventListener('keydown', key);
        return () => { clearTimeout(timer); document.body.style.overflow = priorOverflow; document.removeEventListener('keydown', key); previous?.focus(); };
    }, [modal?.type, modal?.id, busy]);
    const open = (next: Modal) => { setFormError(''); setAwardAmount(1000); setModal(next); };
    const go = (next: Section) => { setSection(next); setFilter('all'); setQuery(''); window.scrollTo({ top: 0, behavior: 'instant' }); requestAnimationFrame(() => document.getElementById('main-content')?.focus({ preventScroll: true })); };
    const openResource = (next: 'official' | 'fullRules') => {
        if (section !== 'official' && section !== 'fullRules') setResourceReturnSection(section);
        go(next);
    };
    const send = async (action: DaoAction, success: string, close = true) => {
        if (busy)
            return false;
        setBusy(true);
        setFormError('');
        try {
            const res = await fetch('/api/dao', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action) });
            const json = await res.json() as {
                ok?: boolean;
                error?: string;
            };
            if (!res.ok)
                throw new Error(json.error || '保存できませんでした。');
            await load();
            if (close)
                setModal(null);
            setToast(success);
            return true;
        }
        catch (e) {
            setFormError(e instanceof Error ? e.message : '保存できませんでした。');
            return false;
        }
        finally {
            setBusy(false);
        }
    };
    const owner = !!data?.identity.isOwner;
    const active = data?.member?.status === 'active' && !needsAgeReview(data.member);
    const formData = (e: React.FormEvent<HTMLFormElement>) => { e.preventDefault(); return new FormData(e.currentTarget); };
    const value = (f: FormData, key: string) => String(f.get(key) || '').trim();
    const memberAction = (type: 'proposal' | 'contribution') => {
        if (data?.settings.paused) {
            setToast('現在は受付を休止しています。アイデアや活動の記録は読むことができます。');
            return;
        }
        if (!data?.identity.authenticated) {
            open({ type: 'welcome' });
            return;
        }
        if (!data.member)
            open({ type: 'join' });
        else if (needsAgeReview(data.member))
            setToast('13歳以上であることを運営へお知らせください。確認が終わると投稿や投票を再開できます。');
        else if (!active)
            setToast(data.member.status === 'suspended' ? '現在、このアカウントの利用は停止されています。運営へご確認ください。' : '申し込みを確認中です。参加確認が終わると投稿できます。');
        else
            open({ type });
    };
    const selectedProposal = data?.proposals.find(p => p.id === modal?.id);
    const selectedContribution = data?.contributions.find(p => p.id === modal?.id);
    const selectedMember = data?.members.find(p => p.id === modal?.id);
    const registrationButton = !data || data.member ? null : data.settings.paused ? <button className="button join-cta" disabled><PauseCircle size={20}/>参加受付は休止中</button> : !data.identity.authenticated ? <button className="button join-cta" onClick={() => open({ type: 'welcome' })}><Users size={21}/>無料で参加する</button> : <button className="button join-cta" onClick={() => open({ type: 'join' })}><Users size={21}/>無料で参加する</button>;
    const hasJoinDock = !!data && !data.member && !data.settings.paused && section !== 'official' && section !== 'fullRules';
    const joinHint = data?.identity.authenticated ? '紹介コードなしでも申し込めます' : 'ログイン方法を選んで申し込み';
    const writeNotice = data?.member?.status === 'active' && needsAgeReview(data.member) ? <div className="notice warning"><Info size={20}/><div><strong>参加年齢の確認が必要です</strong><p>参加は13歳以上が対象です。13歳以上であることを運営へお知らせください。確認が終わると投稿や投票を再開できます。</p></div></div> : data?.member?.status === 'suspended' ? <div className="notice warning"><PauseCircle size={20}/><div><strong>アカウントの利用を停止しています</strong><p>投稿や投票はできません。状況については運営へご確認ください。</p></div></div> : data?.member?.status === 'pending' ? <div className="notice warning"><ClockIcon /><div><strong>申し込みを確認中です</strong><p>運営が登録内容を確認しています。完了するとアイデアや活動を投稿できます。</p></div></div> : data?.settings.paused ? <div className="notice warning"><PauseCircle size={20}/><div><strong>新しい活動の受付は休止中です</strong><p>これまでのアイデアや活動の記録は読めます。</p></div></div> : null;
    function proposalCard(p: Proposal) {
        const [status, tone] = proposalStatus(p);
        return <button className="proposal-card" key={p.id} onClick={() => open({ type: 'proposalDetail', id: p.id })}><div className="proposal-card-top"><div className="tag-row"><Tag tone={tone}>{status}</Tag><span className="subtle-label">{p.kind === 'major' ? '重要議案' : '通常議案'} · {p.category}</span></div></div><h3 className="proposal-title">{p.title}</h3><p className="proposal-excerpt">{p.body}</p><div className="proposal-meta"><span><Avatar name={p.authorName} small/>{p.authorName}</span><span>{p.closesAt ? `${formatDate(p.closesAt)}まで` : formatDate(p.createdAt)}</span></div>{p.status !== 'draft' && <VoteBar proposal={p}/>}</button>;
    }
    function activityList(limit: number) {
        const rows = data?.activity.slice(0, limit) || [];
        return rows.length ? <div className="activity-list">{rows.map(a => <div className="activity-row" key={a.id}><div className="activity-icon">{a.action.includes('award') ? <Award size={17}/> : a.action.includes('vote') ? <Vote size={17}/> : <ActivityIcon size={17}/>}</div><div className="activity-copy"><p>{a.summary}</p><span>{a.actorName}</span></div><time className="activity-time">{formatDate(a.createdAt)}</time></div>)}</div> : <Empty icon={ActivityIcon} title="ここから、活動がつながります。" description="参加したこと、提案したこと、協力したこと。ひとつずつ、ここに残っていきます。"/>;
    }
    function home() {
        return <>
          <section className="hero-card cosmic-hero" aria-labelledby="welcome-title">
            <div className="hero-content">
              <p className="welcome-kicker"><Sparkles size={18}/>証明くんを、みんなで育てる。</p>
              <h1 id="welcome-title"><span className="hero-word">ちょっとした</span><span className="hero-word">気づきが、</span><br/><span className="hero-highlight"><span className="hero-word">次の証明くんを</span><span className="hero-word">つくる。</span></span></h1>
              <p className="hero-intro">使ってみた感想も、<br className="mobile-break"/>「こんな機能がほしい」も。<br/>アイデアを持ち寄って、一緒に育てよう。</p>
              {registrationButton ? <><div className="hero-actions">{registrationButton}<button className="button secondary" onClick={() => document.getElementById('discover')?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' })}>できることを見る</button></div><p className="join-hint">{data?.settings.paused ? '再開後に、ここから申し込めます' : joinHint}</p><div className="hero-promises"><span><Check size={16}/>参加無料</span><span><Check size={16}/>紹介なしでもOK</span></div></> : data?.member ? <div className="member-welcome"><Tag>{data.member.status === 'active' ? '参加メンバー' : data.member.status === 'pending' ? '申し込みを確認中' : '利用停止中'}</Tag><p>{data.member.status === 'active' ? `${data.member.displayName}さん、今日の気づきを残してみませんか。` : data.member.status === 'pending' ? '登録ありがとうございます。運営の確認が終わるまで、みんなのアイデアをのぞいてみてください。' : '活動の再開については運営にご確認ください。'}</p><button className="button secondary" onClick={() => active && !data.settings.paused ? memberAction('proposal') : go('proposals')}>{active && !data.settings.paused ? 'アイデアを書いてみる' : 'みんなのアイデアを見る'}</button></div> : null}
            </div>
            <div className="hero-art" aria-hidden="true"><img className="heart-mascot" src="/brand/shomei-winged-heart.webp" alt="" width={1494} height={1220} fetchPriority="high"/><p className="orbit-word">証明を、点から線へ。</p></div>
          </section>
          {writeNotice}
          <section className="community-intro" aria-labelledby="dao-intro-heading">
            <span className="intro-icon" aria-hidden="true"><HeartHandshake size={30}/></span>
            <div className="intro-copy">
              <h2 id="dao-intro-heading">ひとりの気づきが、みんなの力に。</h2>
              <p className="intro-definition">DAO（ダオ）は「分散型自律組織」。<strong>運営の権限を参加者で分かち合い、共通のルールに沿って、提案や投票で物事を決めていく仕組みです。</strong></p>
              <p>Web3 Proof DAOでは、証明くんを使った感想や「こんな機能がほしい」というアイデアを持ち寄ります。話し合いや投票、できることからの協力で、証明くんを一緒に育てていきます。</p>
              <p className="intro-governance">最初は創設者が運営と最終判断を担い、みんなの提案や投票を取り入れながら進めます。</p>
            </div>
          </section>
          <section id="discover" className="discovery-section" aria-labelledby="discover-title">
            <div className="section-intro"><p className="eyebrow">好きなところから</p><h2 id="discover-title">ここで、できること。</h2><p>特別な知識がなくても大丈夫。小さな一歩から参加できます。</p></div>
            <div className="discovery-grid">
              <button className="discovery-card sky" onClick={() => memberAction('contribution')}><span className="discovery-icon"><ClipboardCheck size={28}/></span><strong>使って、気づきをシェア</strong><p>使いやすかったこと、不便だったこと。試してわかったことを残そう。</p><small>活動を書いてみる</small></button>
              <button className="discovery-card peach" onClick={() => memberAction('proposal')}><span className="discovery-icon"><MessageSquareText size={28}/></span><strong>「こんなのほしい」を提案</strong><p>思いついたアイデアが、次の改善につながるかもしれません。</p><small>アイデアを書いてみる</small></button>
              <button className="discovery-card lilac" onClick={() => go('proposals')}><span className="discovery-icon"><Vote size={28}/></span><strong>みんなのアイデアに参加</strong><p>提案を読んで、気になるテーマを見つけよう。条件を満たすと投票もできます。</p><small>アイデアを見てみる</small></button>
            </div>
          </section>
          {!data?.member && <section className="join-guide" aria-labelledby="join-guide-title"><div className="section-intro"><p className="eyebrow">はじめてでも、ひとつずつ</p><h2 id="join-guide-title">参加までの流れ</h2></div><ol className="join-steps participation-steps"><li className="join-step"><span className="step-icon"><Users size={24}/></span><h3>名前などを登録</h3><p>ログイン方法を選び、公開名や年齢区分を入力します。紹介コードは、紹介された方のみ入力します。</p></li><li className="join-step"><span className="step-icon"><ShieldCheck size={24}/></span><h3>運営が確認</h3><p>参加は13歳以上が対象です。運営が参加の意思や重複登録を確認します。13〜17歳は保護者の同意が必要です。</p></li><li className="join-step"><span className="step-icon"><Sparkles size={24}/></span><h3>一緒につくる</h3><p>確認後にアイデアや活動を投稿。投票には登録から7日以上などの条件があります。</p></li></ol><button className="text-button" onClick={() => go('rules')}>参加条件を詳しく見る</button></section>}
          <PersonalRewards />
          <div className="community-panels">
            <section className="card community-ideas"><div className="card-header"><div><p className="eyebrow">みんなのアイデア</p><h2>いま、話し合っていること</h2></div><button className="text-button" onClick={() => go('proposals')}>すべて見る</button></div>{data?.proposals.length ? <div className="proposal-list">{data.proposals.slice(0, 3).map(proposalCard)}</div> : <Empty icon={MessageSquareText} title="最初のアイデアは、ここから。" description="「こうなったら便利かも」くらいの気づきから。思いついたことを書いてみませんか。" action={<button className="button secondary" onClick={() => memberAction('proposal')}><Plus size={18}/>アイデアを書いてみる</button>}/>}</section>
            <section className="card principle-card community-principles"><div className="card-body"><ShieldCheck size={28}/><h2>参加の前に、知っておこう。</h2><div className="principle-list"><div className="principle-row"><Check size={18}/><span>参加・活動は、今後もずっと無料</span></div><div className="principle-row"><Check size={18}/><span>運営費は、今後もすべて創設者が負担します。参加者に費用を請求することはありません。</span></div><div className="principle-row"><Check size={18}/><span>投票は1人1票。実行は創設者が最終承認</span></div></div><button className="text-button" onClick={() => go('rules')}>参加とルールを読む</button></div></section>
            <section className="card community-activity"><div className="card-header"><div><p className="eyebrow">一歩ずつ、つながる</p><h2>活動のあしあと</h2></div><ActivityIcon size={21}/></div>{activityList(5)}</section>
            <section className="pft-invitation community-pft"><Award size={30}/><h2>協力したことが、記録に残る。</h2><p>PFT（プルーフ・トークン）は、参加や協力を残すアプリ内の記録です。今は売買や換金はできません。</p><button className="button secondary" onClick={() => go('ledger')}>PFTの記録を見る</button></section>
          </div>
          <section className="community-counts" aria-label="現在の活動件数"><div className="section-intro"><h2>いまのコミュニティ</h2><p>ここに集まった、実際の参加と活動の記録です。</p></div><div className="stats-grid"><Stat icon={Users} label="参加メンバー" value={data?.stats.memberCount ?? 0} unit="人" note={`確認済み ${data?.stats.verifiedCount ?? 0}人`}/><Stat icon={Vote} label="アイデア" value={data?.stats.proposalCount ?? 0} unit="件" note="次の改善への提案"/><Stat icon={HeartHandshake} label="シェアされた活動" value={data?.stats.contributionCount ?? 0} unit="件" note="協力のあしあと"/><Stat icon={Award} label="記録されたPFT" value={data?.stats.awardedTotal ?? 0} unit="PFT" note="参加・紹介・貢献の合計"/></div></section>
        </>;
    }
    function proposals() {
        const list = (data?.proposals || []).filter(p => filter === 'all' || p.status === filter).filter(p => `${p.title} ${p.body}`.includes(query));
        return <><PageHeading eyebrow="気づきを、次の一歩に" title="アイデア・投票" description="こんな機能がほしい。ここを変えてみたい。みんなの声を持ち寄ろう。" action={<button className="button primary" onClick={() => memberAction('proposal')}><Plus size={18}/>アイデアを書く</button>}/>{writeNotice}<div className="notice"><Vote size={20}/><p>投票は1人1票。参加確認が済み、登録から7日以上たったメンバーが対象です。投票開始時に対象者を決め、実行は創設者が最終承認します。</p></div><div className="toolbar"><div className="tabs" role="group" aria-label="提案を絞り込む">{[['all', 'すべて'], ['open', '投票・判断待ち'], ['draft', '準備中'], ['approved', '承認済み']].map(([v, l]) => <button key={v} className={`filter-tab ${filter === v ? 'active' : ''}`} onClick={() => setFilter(v)} aria-pressed={filter === v}>{l}</button>)}</div><SearchBox value={query} onChange={setQuery} placeholder="提案を検索"/></div><section className="card">{list.length ? <div className="proposal-list full">{list.map(proposalCard)}</div> : <Empty icon={MessageSquareText} title={query || filter !== 'all' ? '条件に合う提案はありません' : 'まだ提案はありません'} description="使って感じたこと、よりよくしたいことを、ひとつの提案として残せます。"/>}</section></>;
    }
    function contributions() {
        const list = (data?.contributions || []).filter(c => filter === 'all' || c.status === filter);
        return <><PageHeading eyebrow="やってみたことを、残そう" title="活動をシェア" description="試してわかったこと、作ったガイド、運営への協力。小さな活動もここへ。" action={<button className="button primary" onClick={() => memberAction('contribution')}><Plus size={18}/>活動を書く</button>}/>{writeNotice}<div className="notice"><HeartHandshake size={21}/><p>活動に応じたPFTは、創設者が内容を確認して判断します。投稿しただけで必ず付くものではありません。</p></div><div className="toolbar"><div className="tabs">{[['all', 'すべての活動'], ['submitted', '確認待ち'], ['recognized', 'ボーナス記録済み']].map(([v, l]) => <button key={v} className={`filter-tab ${filter === v ? 'active' : ''}`} aria-pressed={filter === v} onClick={() => setFilter(v)}>{l}</button>)}</div></div>{list.length ? <div className="contribution-grid">{list.map(c => <article className="card contribution-card" key={c.id}><div className="card-body"><div className="tag-row"><Tag tone={c.status === 'recognized' ? 'green' : 'amber'}>{c.status === 'recognized' ? 'ボーナス記録済み' : '確認待ち'}</Tag><span className="subtle-label">{c.category}</span></div><h2>{c.title}</h2><p className="details-copy">{c.body}</p><div className="proposal-meta"><span><Avatar name={c.memberName} small/>{c.memberName}</span><span>{formatDate(c.createdAt)}</span></div>{c.awardAmount > 0 && <div className="earned-award"><Award size={19}/>{nf.format(c.awardAmount)} <span>PFT</span></div>}{owner && c.status === 'submitted' && <div className="contribution-action"><button className="button secondary small" disabled={!data?.settings.launchAt || c.memberId === data?.member?.id} onClick={() => open({ type: 'award', id: c.id })}><Award size={16}/>ボーナスを記録</button>{c.memberId === data?.member?.id ? <p className="field-help">創設者本人へのボーナスは対象外です。</p> : !data?.settings.launchAt && <p className="field-help">運営開始日を設定すると付与できます。</p>}</div>}</div></article>)}</div> : <section className="card"><Empty icon={HeartHandshake} title="最初の「やってみた」を残そう。" description="使って気づいたことや、誰かのために作った使い方ガイドなど。取り組んだことを教えてください。"/></section>}</>;
    }
    function PersonalRewards() {
        const m = data?.member;
        if (!m || m.onboardingStatus === 'not_applicable') return null;
        const copyCode = async () => {
            if (!m.referralCode) return;
            try { await navigator.clipboard.writeText(m.referralCode); setToast('紹介コードをコピーしました。'); }
            catch { setToast('コピーできませんでした。表示されたコードを選択してコピーしてください。'); }
        };
        return <section className="card personal-rewards"><div className="card-header"><div><p className="eyebrow">自分のあしあと</p><h2>自分の参加記録</h2></div><Tag tone={m.onboardingStatus === 'credited' ? 'green' : 'amber'}>{m.onboardingStatus === 'credited' ? 'PFTの記録済み' : m.registrationNumber ? 'PFTの記録待ち' : '申し込みを確認中'}</Tag></div><div className="card-body"><div className="reward-detail-grid"><div><span>正式な参加順位</span><strong>{m.registrationNumber ? `${nf.format(m.registrationNumber)}番` : '確認後に確定'}</strong></div><div><span>確定した参加PFT</span><strong>{m.registrationNumber ? `${nf.format(m.joiningAmount)} PFT` : '未確定'}</strong></div><div><span>紹介した確認済みメンバー</span><strong>{nf.format(m.referralCount || 0)}人</strong></div></div>{m.registrationNumber && m.onboardingStatus === 'pending' && <p className="field-help">この参加PFTは残高に含まれていません。運営開始・再開と付与枠の確認後、運営者が記録します。確定した数量は減りません。</p>}{m.referralCode && m.status === 'active' && <div className="referral-code-row"><label><span>自分の紹介コード</span><input readOnly value={m.referralCode} aria-label="自分の紹介コード" onFocus={e => e.currentTarget.select()}/></label><button className="button secondary small" onClick={() => void copyCode()}>コードをコピー</button><p className="field-help">同じコードで何人でも紹介できます。人数の上限はありません。紹介した相手の参加が運営に正式確認されると、1人につき50 PFTが付与対象になります。紹介先にも通常の参加PFTがつきます。紹介人数と付与済み件数は、保留状況により異なります。</p></div>}</div></section>;
    }
    function RewardPolicySection() {
        return <section className="card"><div className="card-header"><div><p className="eyebrow">参加も、紹介も、記録に</p><h2>参加と紹介のPFT</h2></div><Tag>参加無料</Tag></div><div className="card-body"><p className="muted">公開の申込窓口から参加し、運営が本人と重複登録を確認します。紹介コードは、紹介された方のみ入力します。OpenChatの参加人数や申込順ではなく、正式確認の順番で参加PFTを決めます。</p><div className="reward-tiers">{[['1〜100番', joiningReward(1)], ['101〜1,000番', joiningReward(101)], ['1,001番以降', joiningReward(1001)]].map(([label, amount]) => <div key={label}><span>{label}</span><strong>{nf.format(Number(amount))}<small> PFT</small></strong><span>1人1回</span></div>)}</div><div className="notice"><HeartHandshake size={21}/><div><strong>紹介は何人でも。正式参加1人につき50 PFT</strong><p><strong>紹介する方：</strong>人数の上限はありません。自分の紹介コードを、複数の人に渡せます。</p><p><strong>参加を申し込む方：</strong>入力できるのは、紹介してくれた人1人分のコードです。コードがなくても参加できます。</p><p>紹介した相手の参加が運営に正式確認されると、紹介者に50 PFTの付与が確定します。紹介者は確認済みの有効な参加者に限ります。多段紹介・自分自身への紹介・重複登録・創設者本人への参加／紹介報酬はありません。</p></div></div><p className="field-help">参加順位と付与数は正式確認時に固定します。運営開始前・休止中・月間／初年度上限到達時は保留し、条件が整い次第、運営者が記録します。参加・紹介の生涯枠は、付与済みと未付与の確定分を合わせて管理します。</p></div></section>;
    }
    function RewardBudgetSection() {
        const r = data?.rewards;
        if (!r) return null;
        const categories = [
            {key: 'acquisition', label: '参加・紹介', cap: REWARD_POLICY.acquisitionPool, paid: r.acquisitionTotal, committed: r.acquisitionCommitted, pending: r.acquisitionPending, firstYear: r.acquisitionFirstYear, firstYearCap: REWARD_POLICY.acquisitionFirstYear},
            {key: 'contribution', label: '実際の貢献', cap: REWARD_POLICY.contributionPool, paid: r.contributionTotal, committed: r.contributionTotal, pending: 0, firstYear: r.contributionFirstYear, firstYearCap: REWARD_POLICY.contributionFirstYear},
        ];
        return <section className="card reward-budget-section"><div className="card-header"><div><p className="eyebrow">配布できるPFTを確認</p><h2>参加者枠2億5,000万PFTの内訳</h2></div><Tag>上限管理</Tag></div><div className="card-body"><div className="reward-budget-grid">{categories.map(c => <article className={`reward-budget ${c.key}`} key={c.key}><h3>{c.label}</h3><p className="reward-cap">{nf.format(c.cap)}<small> PFT</small></p><dl><div><dt>付与済み</dt><dd>{nf.format(c.paid)}</dd></div>{c.label === '参加・紹介' && <div><dt>未付与の確定分</dt><dd>{nf.format(c.pending)}</dd></div>}<div><dt>{c.label === '参加・紹介' ? '予約可能な残り' : '残り'}</dt><dd>{nf.format(Math.max(0, c.cap - c.committed))}</dd></div><div><dt>初年度の付与済み</dt><dd>{nf.format(c.firstYear)} / {nf.format(c.firstYearCap)}</dd></div></dl><div className="budget-meter"><span style={{width: `${Math.min(100, c.committed / c.cap * 100)}%`}}/></div></article>)}<article className="reward-budget reserve"><h3>調整用の留保</h3><p className="reward-cap">{nf.format(REWARD_POLICY.adjustmentReserve)}<small> PFT</small></p><p className="field-help">将来の制度調整用です。参加・紹介や貢献の枠が尽きても、自動で取り崩しません。</p></article></div><div className="reward-total-row"><span>今月・全種類合計</span><strong>{nf.format(data?.stats.awardedMonth || 0)} / {nf.format(REWARD_POLICY.combinedMonth)} PFT</strong></div><div className="reward-total-row"><span>最初の12か月・全種類合計</span><strong>{nf.format(r.firstYearTotal)} / {nf.format(REWARD_POLICY.combinedFirstYear)} PFT</strong></div><p className="field-help">月次は日本時間です。初年度は実際の運営開始日から12か月。参加・紹介枠のうち付与済み＋未付与確定分が1,400万PFTに達したとき、または年1回、制度を見直します。変更は将来の対象者に適用し、確定済みの正当な数量は減らしません。</p>{r.reviewDue && <div className="notice warning"><Info size={21}/><div><strong>配分制度の見直し時期です</strong><p>{r.reviewReasons.join(' / ') || '創設者が制度と残りの枠を確認してください。'} 自動的な減額や配分変更は行いません。</p></div></div>}{r.annualReviewAt && <p className="field-help">年次見直しの基準日：{formatDate(r.annualReviewAt)}</p>}</div></section>;
    }
    function ledger() {
        const rows = (data?.ledger || []).filter(l => filter === 'all' || l.kind === filter).filter(l => `${l.memberName} ${l.reason}`.includes(query));
        return <><PageHeading eyebrow="参加と協力のあしあと" title="PFTの記録" description="どんな参加や協力が、どれだけ記録されたかを見られます。"/><div className="notice"><Info size={21}/><div><strong>PFT（プルーフ・トークン）は、参加や協力の記録です。</strong><p>今はお金に換えたり、人に売ったり渡したりすることはできません。ブロックチェーン上の発行枚数や残高とも別です。</p></div></div><div className="stats-grid three"><Stat icon={WalletCards} label="自分の記録残高" value={data?.member?.balance ?? 0} unit="PFT" note={data?.member ? '付与済みの参加・紹介・貢献の合計' : '参加登録後に表示されます'}/><Stat icon={Award} label="全体の記録合計" value={data?.stats.awardedTotal ?? 0} unit="PFT" note="創設者・開発の配分設定は含みません"/><Stat icon={Layers3} label="今月の付与記録" value={data?.stats.awardedMonth ?? 0} unit="PFT" note="全種類合計の月間上限 1,000,000 PFT"/></div><PersonalRewards /><div className="toolbar"><div className="tabs" role="group" aria-label="PFTの種類を絞り込む">{[['all', 'すべて'], ['joining', '参加'], ['referral', '紹介'], ['contribution', '貢献']].map(([v, label]) => <button key={v} className={`filter-tab ${filter === v ? 'active' : ''}`} aria-pressed={filter === v} onClick={() => setFilter(v)}>{label}</button>)}</div><SearchBox value={query} onChange={setQuery} placeholder="参加者・理由を検索"/></div><section className="card">{rows.length ? <div className="table-wrap"><table className="table ledger-table"><thead><tr><th>参加者</th><th>種類</th><th>付与理由</th><th className="number-cell">PFT</th><th>記録日</th></tr></thead><tbody>{rows.map(l => <tr key={l.id}><td data-label="参加者"><span className="table-person"><Avatar name={l.memberName} small/>{l.memberName}</span></td><td data-label="種類"><Tag>{rewardLabels[l.kind]}</Tag></td><td data-label="理由">{l.reason}</td><td data-label="PFT" className="number-cell positive">+{nf.format(l.amount)}</td><td data-label="記録日" className="nowrap">{formatDate(l.createdAt)}</td></tr>)}</tbody></table></div> : <Empty icon={WalletCards} title={filter !== 'all' || query ? '条件に合う記録はありません' : 'PFTの付与記録はまだありません'} description="参加・紹介の付与と、創設者が判断した貢献ボーナスの理由・数量・日付が残ります。"/>}</section><RuleDetails title="PFTの配布上限と残り" description="参加・紹介・貢献の枠を、数字で確認できます。"><RewardBudgetSection /></RuleDetails></>;
    }
    function rules(embedded = false) {
        return <>
          {embedded ? <div className="join-rules-heading"><h2>運営ルール</h2><p>各項目を開くと、詳しい条件を確認できます。</p></div> : <PageHeading eyebrow="安心して、一緒につくるために" title="参加とルール" description="まずは参加の条件から。詳しい数字や運営方針も、ここで確認できます。" action={<button className="button secondary" type="button" onClick={() => openResource('fullRules')}>ルールの全文を読む</button>}/>}
          <div className="rule-grid">
            <section className="card rule-card"><Users size={28}/><h2>参加は無料。紹介なしでもOK。</h2><p>13歳以上の方は、紹介がなくても公開の申込窓口から申し込めます。運営が本人の意思と重複登録を確認します。</p><FreeParticipationNotice /></section>
            <section className="card rule-card"><HeartHandshake size={28}/><h2>参加は13歳から。18歳未満は保護者の同意を。</h2><p>13〜17歳の方は、保護者の同意を得てから、お申し込みください。</p><p>18歳以上の方は、ご自身でお申し込みいただけます。</p><p>このDAOへの参加は13歳以上が対象です。13歳未満の方は申し込めません。</p></section>
          </div>
          <section className="card rule-card pft-explainer"><Award size={28}/><h2>PFTって、何？</h2><p><strong>PFTは、証明くんを一緒に育てる「参加と貢献のしるし」です。</strong></p><p>参加する、仲間を紹介する、改善に協力する。そうした一人ひとりの関わりを、PFTという形で記録していきます。</p><p>PFTはProof Token（プルーフ・トークン）の略。参加や紹介、実際の協力をアプリ内の台帳に残すための記録です。</p><p>今は売買・換金・人への譲渡はできません。将来の価格や換金できることを約束するものでもありません。</p></section>
          <RewardPolicySection />
          <RuleDetails title="投票と、みんなで決める仕組み" description="1人1票。投票の期間・対象者・決まり方を確認できます。">
            <div className="rule-grid"><section className="card rule-card"><Vote size={25}/><h2>投票は1人1票</h2><p>参加確認済みで、登録から7日以上のメンバーを、投票開始時に対象者として確定します。</p><dl className="rule-list"><div><dt>通常議案</dt><dd>7日間・賛否票の過半数</dd></div><div><dt>重要議案</dt><dd>14日間・賛否票の3分の2以上</dd></div><div><dt>成立条件</dt><dd>対象者の20％以上、かつ5人以上</dd></div><div><dt>最終判断</dt><dd>創設者が承認して実行</dd></div></dl><p>棄権は参加人数に含め、賛否の割合からは除きます。対象者が5人未満の間は、意見を聞いたうえで創設者が決定します。初期の投票委任はありません。</p></section><section className="card rule-card"><ShieldCheck size={25}/><h2>最初の運営は創設者が担当</h2><p>創設者は荻原一彦（おじいちゃんコンビニ）。開発・保守は天地愛プロジェクト（代表：荻原一彦）が担います。</p><p>日常運営・開発方針・予算執行・貢献ボーナスを創設者が判断します。重要変更は重要議決と創設者承認が必要です。</p></section></div>
          </RuleDetails>
          <RuleDetails title="PFTの配分と、配布できる上限" description="総上限10億PFT。誰にどの枠があるのか、残りはいくつかを公開します。">
            <section className="card"><div className="card-header"><h2>PFTの配分設定</h2><Tag>総発行上限 10億PFT</Tag></div><div className="card-body"><p className="muted">総上限10億PFTは将来も増やしません。以下は配分設定で、発行済み枚数や実際の保有残高ではありません。</p><div className="allocation-bar" aria-label="創設者30%、開発20%、参加者25%、教育研究10%、運営留保15%">{[30, 20, 25, 10, 15].map((v, i) => <span key={i} className={`allocation-${i}`} style={{ width: `${v}%` }}>{v}%</span>)}</div><div className="allocation-legend">{[['創設者', '荻原一彦（おじいちゃんコンビニ）', '30％'], ['開発・保守', '天地愛プロジェクト（代表：荻原一彦）', '20％'], ['参加者', '参加・紹介・実貢献・調整用留保', '25％'], ['教育・研究・連携', '教育・研究機関等との連携', '10％'], ['将来の運営用留保', '現金の共同資金とは別の枠', '15％']].map(([name, desc, amount], i) => <div key={name}><i className={`allocation-${i}`}/><span><strong>{name}</strong><small>{desc}</small></span><b>{amount}</b></div>)}</div><div className="notice"><Info size={19}/><p>創設者枠と開発枠の帰属先は同一人物で、本人合計は<strong>50％</strong>です。事業収入で運営費を12か月連続して賄い、担当者が育った後、重要議決と創設者承認を経て創設者枠のみ年5ポイントずつ30％から15％へ移します。開発枠20％は維持し、本人合計は最終35％となります。</p></div></div></section>
            <RewardBudgetSection />
          </RuleDetails>
          <RuleDetails title="売買・換金について" description="今は取引できません。12か月後も自動的には解禁しません。"><section className="card rule-card"><LockKeyhole size={25}/><h2>当初は取引を行いません</h2><p>記録された正式な運営開始日時から少なくとも12か月は、参加者間の売買・譲渡・交換・送付・換金を禁止します。運営の無償付与・規定再配分は例外です。</p><p>12か月後も自動解禁しません。安全性・法務・税務等の確認、重要議決、創設者承認が必要です。将来の取引・金銭的価値は保証しません。</p></section></RuleDetails>
          <RuleDetails title="創設者が負担する運営費" description="初年度予算30万円。参加者の費用負担はありません。"><BudgetSection readOnly={embedded}/></RuleDetails>
          {!embedded && <RuleDetails title="一緒につくるメンバー" description={`確認済み ${nf.format(data?.stats.verifiedCount || 0)}人。公開名と自己紹介を見られます。`}><section className="card"><div className="card-body">{data?.members.filter(m => m.status === 'active').length ? <div className="member-grid">{data.members.filter(m => m.status === 'active').map(m => <div className="member-card" key={m.id}><Avatar name={m.displayName}/><div><strong>{m.displayName}</strong><p>{m.bio || '証明くんを一緒に育てるメンバー'}</p><small>{formatDate(m.joinedAt)} 参加</small></div></div>)}</div> : <p className="muted">参加確認が済んだメンバーが、ここに表示されます。</p>}</div></section></RuleDetails>}
        </>;
    }
    function BudgetSection({ readOnly = false }: { readOnly?: boolean } = {}) {
        const total = data?.stats.expenseTotal || 0;
        return <section className="card expenses-section"><div className="card-header"><div><p className="eyebrow">お金の使い方を公開</p><h2>創設者が負担する運営費</h2></div>{owner && !readOnly && <button className="button secondary small" onClick={() => open({ type: 'expense' })}><Plus size={16}/>支出を記録</button>}</div><div className="card-body"><div className="budget-top"><div><span className="muted">記録された支出</span><p className="budget-value">¥{nf.format(total)}<small> / 初年度予算 ¥300,000</small></p></div><Tag tone={total > 300000 ? 'red' : 'green'}>{total > 300000 ? '予算を超えています' : `予算残額 ¥${nf.format(300000 - total)}`}</Tag></div><div className="budget-meter"><span style={{ width: `${Math.min(total / 300000 * 100, 100)}%` }}/></div><div className="budget-grid">{budgets.map(b => { const spent = (data?.expenses || []).filter(e => e.category === b.key).reduce((a, e) => a + e.amount, 0); return <div className="budget-row" key={b.key}><span>{b.label}</span><strong>¥{nf.format(spent)}<small> / ¥{nf.format(b.cap)}</small></strong></div>; })}</div><p className="field-help">現金の共同資金は当初設けません。費用は創設者が全額負担します。金額は支出の記録であり、この画面から支払いは行いません。</p>{!!data?.expenses.length && <div className="table-wrap"><table className="table"><thead><tr><th>日付</th><th>用途</th><th>内容</th><th className="number-cell">金額</th></tr></thead><tbody>{data.expenses.map(e => <tr key={e.id}><td className="nowrap">{formatDate(e.spentAt)}</td><td>{expenseLabels[e.category]}</td><td>{e.description}</td><td className="number-cell">¥{nf.format(e.amount)}</td></tr>)}</tbody></table></div>}</div></section>;
    }
    function admin() {
        if (!owner)
            return null;
        const pending = data?.members.filter(needsMemberReview) || [];
        const unsettled = data?.members.filter(m => m.registrationNumber && m.onboardingStatus === 'pending') || [];
        return <><PageHeading eyebrow="創設者専用" title="運営管理" description="会員の確認、運営の開始・停止、活動への評価を行います。"/><div className="notice"><ShieldCheck size={21}/><p>この画面は創設者専用です。操作の権限はサーバーで確認され、主な判断は履歴に残ります。</p></div>{!data?.member && <section className="card admin-founder-card"><div className="card-body"><h2>創設者の参加登録</h2><p className="muted">まず公開名を登録すると、提案や貢献を記録できます。</p>{registrationButton}</div></section>}<div className="admin-grid"><section className="card admin-status-card"><div className="card-header"><h2>運営の状態</h2><Tag tone={data?.settings.paused ? 'amber' : 'green'}>{data?.settings.paused ? '受付停止中' : '受付可能'}</Tag></div><div className="card-body"><p className="muted">運営開始日</p><p className="state-date">{data?.settings.launchAt ? formatDate(data.settings.launchAt) : 'まだ設定されていません'}</p><p className="field-help">開始日は初年度のボーナス上限・取引禁止期間の起点です。準備完了後に設定してください。</p><div className="form-actions">{!data?.settings.launchAt && <button className="button primary" disabled={!active} onClick={() => open({ type: 'start' })}><Flag size={17}/>運営開始日を設定</button>}<button className={`button ${data?.settings.paused ? 'secondary' : 'ghost'}`} onClick={() => open({ type: 'pause' })}>{data?.settings.paused ? <Play size={17}/> : <PauseCircle size={17}/>}{data?.settings.paused ? '受付を再開' : '受付を一時停止'}</button></div></div></section><section className="card admin-bonus-card"><div className="card-header"><h2>ボーナスの付与枠</h2><Award size={21}/></div><div className="card-body"><div className="budget-row"><span>今月の記録</span><strong>{nf.format(data?.stats.awardedMonth || 0)} PFT</strong></div><div className="budget-row"><span>月間上限</span><strong>1,000,000 PFT</strong></div><div className="budget-row"><span>初年度上限</span><strong>10,000,000 PFT</strong></div><button className="button secondary" onClick={() => go('contributions')}>貢献内容を確認する</button></div></section></div><section className="card admin-members-card"><div className="card-header"><h2>参加登録の確認</h2><Tag tone={pending.length ? 'amber' : 'neutral'}>{pending.length}件</Tag></div>{pending.length ? <div className="card-body review-list">{pending.map(m => <div className="review-card" key={m.id}><Avatar name={m.displayName}/><div><strong>{m.displayName}</strong><p>{m.bio || '自己紹介の記載なし'}</p><div className="tag-row"><Tag>{ageLabel(m)}</Tag><span className="subtle-label">{formatDate(m.joinedAt)} 登録</span></div></div><button className="button secondary small" onClick={() => open({ type: 'review', id: m.id })}>確認する</button></div>)}</div> : <Empty icon={ClipboardCheck} title="確認待ちの参加登録はありません" description="新しい参加申込みが届くと、ここから確認できます。"/>}</section><RewardBudgetSection /><section className="card admin-unsettled-card"><div className="card-header"><h2>未付与の参加・紹介PFT</h2><Tag tone={unsettled.length ? 'amber' : 'neutral'}>{data?.rewards.pendingOnboardingCount || 0}件</Tag></div>{unsettled.length ? <div className="card-body review-list">{unsettled.map(m => <div className="review-card" key={m.id}><Avatar name={m.displayName}/><div><strong>{m.displayName}</strong><p>参加順位 {nf.format(m.registrationNumber!)}番・参加 {nf.format(m.joiningAmount)} PFT</p><p className="field-help">{m.referrerName ? `紹介者：${m.referrerName}（50 PFT）` : '紹介者なし'}</p></div><button className="button secondary small" disabled={busy || !data?.settings.launchAt || data?.settings.paused} onClick={() => open({type: 'settle', id: m.id})}>付与を確認</button></div>)}<p className="field-help">運営開始・再開後に付与できます。月間または初年度上限に達している間は保留されます。</p></div> : <Empty icon={Award} title="未付与の参加・紹介PFTはありません" description="正式確認後に付与を保留した記録が、ここに表示されます。"/>}</section><BudgetSection /><section className="card admin-activity-card"><div className="card-header"><h2>運営・活動の履歴</h2><ActivityIcon size={20}/></div>{activityList(30)}</section></>;
    }
    const titles: Record<NonNullable<Modal>['type'], string> = { welcome: 'ログイン方法を選ぶ', account: 'ログイン方法', join: '無料で参加を申し込む', proposal: 'アイデアを書いてみる', contribution: '活動をシェアする', expense: '支出を記録する', start: '運営開始日を設定', pause: data?.settings.paused ? '受付を再開する' : '受付を一時停止する', review: '参加登録の確認', award: '貢献ボーナスを記録', proposalDetail: '提案の詳細', settle: '参加・紹介PFTの付与確認' };
    function submitButton(label: string, disabled = false) { return <button className={`button ${modal?.type === 'join' ? 'join-cta' : 'primary'}`} type="submit" disabled={busy || disabled}>{busy && <Loader2 size={17} className="spin"/>}{busy ? '保存しています' : label}</button>; }
    function modalContents() {
        if (!modal)
            return null;
        if (modal.type === 'welcome')
            return <div className="welcome-dialog"><img src="/brand/shomei-winged-heart.webp" alt="証明くんの羽のあるハート" width={1494} height={1220}/><p>はじめての方も、参加済みの方も、ここからログインできます。</p><p>はじめての方は、ログイン後に公開名などを登録します。参加・活動は今後もずっと無料です。</p><LoginOptions onBusyChange={setBusy} onAuthenticated={async () => { const updated = await load(); if (!updated) return; setFormError(''); setModal(updated.member ? null : {type:'join'}); setToast('ログインしました。'); }}/><p className="field-help">参加は13歳以上が対象です。13〜17歳は保護者の同意が必要です。紹介コードなしでも申し込めます。</p><button className="text-button" onClick={() => { setModal(null); go('rules'); }}>先に参加条件を読む</button></div>;
        if (modal.type === 'account')
            return <div className="account-dialog"><p>同じ会員情報で使えるログイン方法を管理します。追加しても、参加順位やPFTの記録は変わりません。</p><LoginOptions mode="link" onBusyChange={setBusy} onAuthenticated={async () => { await load(); setToast('ログイン方法を追加しました。'); }}/>{data?.identity.isOwner && <p className="field-help">創設者の運営管理は、ChatGPTでログインしたときに利用できます。</p>}<div className="form-actions">{data?.identity.method === 'chatgpt' ? <a className="button secondary" href="/signout-with-chatgpt?return_to=/" target="_top">ログアウト</a> : <button type="button" className="button secondary" disabled={busy} onClick={async () => { setBusy(true); setFormError(''); try { const response = await fetch('/api/auth/logout', {method:'POST', credentials:'same-origin', headers:{'Content-Type':'application/json'}, body:'{}'}); if (!response.ok) throw new Error('ログアウトできませんでした。'); await load(); setModal(null); setToast('追加したログイン方法での接続を終了しました。'); } catch (e) { setFormError(e instanceof Error ? e.message : '通信を確認してください。'); } finally { setBusy(false); } }}>このログインを終了</button>}</div></div>;
        if (modal.type === 'join')
            return <form onSubmit={e => { const f = formData(e); if (!joinBand || joinBand === 'under13') { setFormError('参加は13歳以上が対象です。年齢区分を確認してください。'); return; } void send({ action: 'join', displayName: value(f, 'displayName'), bio: value(f, 'bio'), ageBand: joinBand, guardianConsentDeclared: f.get('guardian') === 'on', referralCode: value(f, 'referralCode') || undefined }, '参加登録を受け付けました。'); }}><p className="muted">まずは、ここで使う名前を教えてください。参加は無料です。運営の本人・重複確認後に、参加番号と参加PFTが確定します。</p><Field label="ここで使う名前" help="本名でなくてもOK。投稿や活動の記録に表示されます。"><input name="displayName" required maxLength={48} minLength={1} defaultValue={owner ? 'おじいちゃんコンビニ' : ''} placeholder="活動するときの名前"/></Field><Field label="ひとこと自己紹介（任意）" help="400文字まで。あとから読む人に伝わる、短い紹介で大丈夫です。"><textarea name="bio" maxLength={400} rows={3} placeholder="関心のあること、協力してみたいことなど"/></Field><Field label="紹介コード（紹介された方のみ入力）" help={<>紹介者からコードを受け取った方は、1人分のコードを入力してください。参加が正式に確認されると、その紹介者へのお礼のPFTの付与が確定します。<br/><strong>コードを受け取っていない方は、空欄のままお進みください。紹介なしでも参加できます。</strong><br/>紹介者を指定できるのは、この申込み時だけです。登録後の追加・変更はできません。<br/><strong>参加が正式確認された後は、自分の紹介コードで何人でも紹介できます。</strong></>}><input name="referralCode" maxLength={16} pattern="[a-fA-F0-9]{16}" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="紹介者から受け取ったコードを入力" disabled={owner}/></Field><Field label="年齢区分" help="参加は13歳以上が対象です。ご自身の年齢に合うものを選んでください。"><select required value={joinBand} onChange={e => setJoinBand(e.target.value as JoinAgeBand | 'under13' | '')}><option value="" disabled>年齢区分を選択</option><option value="under13">12歳以下</option><option value="13to16">13〜16歳</option><option value="17">17歳</option><option value="adult">18歳以上</option></select></Field>{joinBand === 'under13' && <div className="notice warning" role="alert"><Info size={19}/><p>このDAOへの参加は13歳以上が対象です。12歳以下の方は、保護者の同意があっても申し込めません。</p></div>}{(joinBand === '13to16' || joinBand === '17') && <><div className="notice warning"><Info size={19}/><p>13〜17歳の方は、保護者の同意を得てからお申し込みください。運営が同意を確認するまでは、会員登録は確認待ちになります。</p></div><label className="checkbox-row"><input type="checkbox" name="guardian" required/><span>保護者に参加内容を説明し、同意を得ています。</span></label></>}<FreeParticipationNotice /><details className="join-rules"><summary className="button secondary" aria-controls="join-rules-content"><BookOpen size={20}/>運営ルールを読む<span className="join-rules-toggle" aria-hidden="true">＋</span></summary><div className="join-rules-content" id="join-rules-content" role="region" aria-label="運営ルールの内容" tabIndex={0}>{rules(true)}</div></details><p className="field-help">この画面内でルールを確認できます。もう一度ボタンを押すと閉じます。入力内容はそのまま残ります。</p><label className="checkbox-row"><input type="checkbox" required/><span>運営ルールを確認し、同意します。</span></label><div className="form-actions">{submitButton('参加を申し込む', !joinBand || joinBand === 'under13')}</div></form>;
        if (modal.type === 'proposal')
            return <form onSubmit={e => { const f = formData(e); void send({ action: 'createProposal', title: value(f, 'title'), body: value(f, 'body'), category: value(f, 'category'), kind: value(f, 'kind') as 'normal' | 'major' }, '提案を保存しました。創設者の確認後に投票を開始できます。'); }}><Field label="提案のタイトル"><input name="title" required minLength={4} maxLength={120} placeholder="例：検証結果を共有しやすくしたい"/></Field><div className="form-grid"><Field label="分野"><select name="category"><option>使いやすさ</option><option>機能・改善</option><option>コミュニティ</option><option>運営ルール</option><option>その他</option></select></Field><Field label="議案の種類"><select name="kind"><option value="normal">通常議案（投票7日間）</option><option value="major">重要議案（投票14日間）</option></select></Field></div><Field label="提案内容" help="何に気づいたか、どうなるとうれしいかを10文字以上で書いてください。"><textarea name="body" required minLength={10} maxLength={5000} rows={8} placeholder="どんなことに気づきましたか？"/></Field><p className="field-help">配分・取引解禁などの変更は重要議案として提案してください。</p><div className="form-actions">{submitButton('提案を保存する')}</div></form>;
        if (modal.type === 'contribution')
            return <form onSubmit={e => { const f = formData(e); void send({ action: 'submitContribution', title: value(f, 'title'), body: value(f, 'body'), category: value(f, 'category') }, '貢献の記録を保存しました。'); }}><Field label="取り組んだこと"><input name="title" required minLength={4} maxLength={120} placeholder="例：iPadで写真登録の動作を確認しました"/></Field><Field label="活動の種類"><select name="category"><option>検証・不具合報告</option><option>改善アイデア</option><option>資料・使い方の作成</option><option>開発・運営協力</option><option>その他</option></select></Field><Field label="活動内容" help="何を試して、何がわかったかを10文字以上で書いてください。個人情報や秘密情報は書かないでください。"><textarea name="body" required minLength={10} maxLength={5000} rows={7}/></Field><div className="form-actions">{submitButton('活動をシェアする')}</div></form>;
        if (modal.type === 'expense')
            return <form onSubmit={e => { const f = formData(e); void send({ action: 'recordExpense', category: value(f, 'category') as Expense['category'], amount: Number(f.get('amount')), description: value(f, 'description'), spentAt: value(f, 'spentAt') }, '支出の記録を保存しました。'); }}><div className="notice"><Info size={20}/><p>支払済みの費用を記録します。この操作で送金や決済は行われません。</p></div><div className="form-grid"><Field label="支出日"><input name="spentAt" type="date" required defaultValue={new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Tokyo' }).format(new Date())}/></Field><Field label="金額（円）"><input name="amount" type="number" min={1} max={10000000} step={1} required inputMode="numeric"/></Field></div><Field label="区分"><select name="category">{Object.entries(expenseLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field><Field label="支出の内容"><textarea name="description" required minLength={4} maxLength={1000} rows={3} placeholder="支払先と用途など。個人情報は含めないでください。"/></Field><div className="form-actions">{submitButton('支出を記録する')}</div></form>;
        if (modal.type === 'start')
            return <form onSubmit={e => { e.preventDefault(); void send({ action: 'startOperations' }, '運営開始日を記録しました。'); }}><div className="notice warning"><Flag size={21}/><p>現在の日付を正式な運営開始日として記録します。最初の12か月の集計と取引禁止期間の起点になります。サイトの公開範囲は、この操作では変わりません。</p></div><label className="checkbox-row"><input type="checkbox" required/><span>参加受付と運営の準備を確認し、この日を開始日とします。</span></label><div className="form-actions">{submitButton('開始日を記録する')}</div></form>;
        if (modal.type === 'pause')
            return <form onSubmit={e => { const f = formData(e); void send({ action: 'setPaused', paused: !data?.settings.paused, reason: value(f, 'reason') }, data?.settings.paused ? '受付を再開しました。' : '受付を一時停止しました。'); }}><p className="muted">{data?.settings.paused ? '新しい活動の受付を再開します。' : '新しい投稿や投票の受付を一時停止します。過去の記録は引き続き閲覧できます。'}</p><Field label="判断の理由" help="理由は運営履歴に残ります。"><textarea name="reason" required minLength={10} maxLength={1000} rows={4}/></Field><div className="form-actions">{submitButton(data?.settings.paused ? '受付を再開する' : '一時停止する')}</div></form>;
        if (modal.type === 'review' && selectedMember)
            return <form onSubmit={e => { const f = formData(e); void send({ action: 'verifyMember', memberId: selectedMember.id, guardianReviewed: f.get('guardianReviewed') === 'on', minimumAgeReviewed: f.get('minimumAgeReviewed') === 'on' }, selectedMember.status === 'active' ? '参加年齢の確認を記録しました。' : '会員確認を完了しました。参加PFTの付与状況を確認してください。'); }}><div className="member-card"><Avatar name={selectedMember.displayName}/><div><strong>{selectedMember.displayName}</strong><p>{selectedMember.bio || '自己紹介なし'}</p></div></div><dl className="rule-list"><div><dt>登録日</dt><dd>{formatDate(selectedMember.joinedAt)}</dd></div><div><dt>年齢区分</dt><dd>{ageLabel(selectedMember)}</dd></div><div><dt>保護者同意の申告</dt><dd>{selectedMember.guardianConsentDeclared ? '同意ありと申告' : '申告なし'}</dd></div></dl><label className="checkbox-row"><input type="checkbox" required/><span>本人の参加意思と、重複登録・自身の別アカウントへの紹介による重複報酬がないことを確認しました。</span></label>{needsAgeReview(selectedMember) && <label className="checkbox-row"><input type="checkbox" name="minimumAgeReviewed" required/><span>13歳以上であることを確認しました。</span></label>}{selectedMember.ageBand !== 'adult' && <label className="checkbox-row"><input type="checkbox" name="guardianReviewed" required/><span>保護者の同意を運営側で確認しました。本人のチェック申告だけで判断していません。</span></label>}{selectedMember.status === 'active' ? <div className="notice"><Info size={19}/><p>参加年齢と保護者同意の確認を記録します。既存の参加順位やPFTは変わりません。</p></div> : <div className="notice"><Info size={19}/><p>正式確認順に参加順位と付与数を固定します。運営開始前・休止中・月間／初年度上限到達時は、確定数量を未付与として保留します。生涯の参加・紹介枠を予約できない場合、会員確認は保留されます。</p></div>}<div className="form-actions">{submitButton(selectedMember.status === 'active' ? '参加年齢の確認を記録する' : '参加順位を確定して登録')}</div></form>;
        if (modal.type === 'settle' && selectedMember)
            return <form onSubmit={e => { e.preventDefault(); void send({ action: 'settleOnboarding', memberId: selectedMember.id }, '付与状況を更新しました。未付与の場合は保留条件を確認してください。'); }}><div className="notice"><Award size={21}/><div><strong>{selectedMember.displayName}</strong><p>参加順位 {selectedMember.registrationNumber ? nf.format(selectedMember.registrationNumber) : '未確定'}番・参加 {nf.format(selectedMember.joiningAmount)} PFT</p></div></div><p className="details-copy">紹介者がいる場合は、その紹介分50 PFTも同時に記録します。運営開始前・休止中・上限到達時は、数量を変えずに未付与のまま保留します。すでに記録済みの分を重複付与することはありません。</p><div className="form-actions">{submitButton('付与条件を確認して記録する')}</div></form>;
        if (modal.type === 'award' && selectedContribution)
            return <form onSubmit={e => { const f = formData(e); void send({ action: 'award', contributionId: selectedContribution.id, amount: awardAmount, reason: value(f, 'reason'), requestId: crypto.randomUUID() }, '貢献ボーナスを台帳に記録しました。'); }}><div className="notice"><Award size={21}/><div><strong>{selectedContribution.title}</strong><p>{selectedContribution.memberName}さんの貢献</p></div></div><p className="details-copy">{selectedContribution.body}</p><Field label="付与する記録数量（PFT）"><div className="amount-presets">{[1000, 10000, 50000, 100000].map(n => <button type="button" key={n} className={`filter-tab ${awardAmount === n ? 'active' : ''}`} onClick={() => setAwardAmount(n)}>{nf.format(n)}</button>)}</div><input type="number" min={1} max={100000} step={1} required value={awardAmount} onChange={e => setAwardAmount(Number(e.target.value))}/></Field><Field label="評価した理由" help="受領者の公開名・数量・理由・日付が履歴に残ります。"><textarea name="reason" required minLength={10} maxLength={1000} rows={4}/></Field><p className="field-help">貢献は1件10万PFT、生涯2億PFT、初年度800万PFTが上限です。参加・紹介との合計も月100万PFT、初年度1,000万PFT以内に制限します。ブロックチェーン上の発行や送付は行いません。</p><div className="form-actions">{submitButton('ボーナスを記録する')}</div></form>;
        if (modal.type === 'proposalDetail' && selectedProposal) {
            const p = selectedProposal, [label, tone] = proposalStatus(p), ended = !!p.closesAt && new Date(p.closesAt).getTime() <= clock;
            const votes = p.yes + p.no + p.abstain, quorum = Math.max(5, Math.ceil(p.electorateCount * .2));
            const canDecide = p.status === 'open' && (ended || p.electorateCount < 5);
            const substantive = p.yes + p.no;
            const canApprove = p.electorateCount < 5 || (votes >= quorum && substantive > 0 && (p.kind === 'major' ? p.yes * 3 >= substantive * 2 : p.yes * 2 > substantive));
            return <><div className="tag-row"><Tag tone={tone}>{label}</Tag><Tag>{p.kind === 'major' ? '重要議案' : '通常議案'}</Tag><span className="subtle-label">{p.category}</span></div><h3 className="detail-title">{p.title}</h3><div className="proposal-meta"><span><Avatar name={p.authorName} small/>{p.authorName}</span><span>{formatDate(p.createdAt)}</span></div><p className="details-copy">{p.body}</p>{p.status !== 'draft' && <><VoteBar proposal={p}/><div className="detail-grid"><div className="detail-item"><span>投票期限</span><strong>{formatDate(p.closesAt, true)}</strong></div><div className="detail-item"><span>開始時の有権者</span><strong>{p.electorateCount}人</strong></div><div className="detail-item"><span>成立に必要な参加</span><strong>{p.electorateCount < 5 ? '初期の創設者判断' : `${votes} / ${quorum}人`}</strong></div><div className="detail-item"><span>可決条件</span><strong>{p.kind === 'major' ? '賛否票の3分の2以上' : '賛否票の過半数'}</strong></div></div></>}{p.myVote && <div className="notice success"><CheckCircle2 size={20}/><p>「{p.myVote === 'yes' ? '賛成' : p.myVote === 'no' ? '反対' : '棄権'}」で投票済みです。</p></div>}{p.status === 'open' && !ended && !p.myVote && (p.eligible && !data?.settings.paused ? <div className="vote-buttons">{[['yes', '賛成'], ['no', '反対'], ['abstain', '棄権']].map(([choice, label]) => <button key={choice} className={`button ${choice === 'yes' ? 'primary' : 'secondary'}`} disabled={busy} onClick={() => void send({ action: 'vote', proposalId: p.id, choice: choice as 'yes' | 'no' | 'abstain' }, '投票を記録しました。', false)}>{label}</button>)}</div> : <p className="field-help">{data?.settings.paused ? '現在、投票の受付を停止しています。' : 'この議案の投票開始時点で資格を満たしている会員が投票できます。'}</p>)}{p.decisionReason && <div className="decision-note"><h4>創設者の判断理由</h4><p>{p.decisionReason}</p></div>}{owner && p.status === 'draft' && <div className="form-actions"><button className="button primary" disabled={busy || data?.settings.paused} onClick={() => void send({ action: 'openProposal', proposalId: p.id }, '投票を開始しました。', false)}><Play size={17}/>投票を開始する</button></div>}{owner && canDecide && <form className="decision-form" onSubmit={e => { const f = formData(e); void send({ action: 'decideProposal', proposalId: p.id, approve: value(f, 'decision') === 'approve', reason: value(f, 'reason') }, '判断を記録しました。'); }}><h4>創設者の最終判断</h4>{p.electorateCount < 5 && <p className="field-help">有権者5人未満の初期段階です。メンバーの意見を確認したうえで判断してください。</p>}<Field label="判断"><select name="decision" defaultValue={canApprove ? 'approve' : 'reject'}><option value="approve" disabled={!canApprove}>承認する</option><option value="reject">不承認にする</option></select></Field>{!canApprove && <p className="field-help">成立条件または可決条件を満たしていないため、承認できません。</p>}<Field label="理由"><textarea name="reason" required minLength={10} maxLength={1000} rows={3}/></Field>{submitButton('判断を記録する')}</form>}</>;
        }
        return <p className="muted">対象の記録を読み込めませんでした。</p>;
    }
    return <div className={`app-shell youth-shell ${hasJoinDock ? 'has-join-dock' : ''}`}>
      <a className="skip-link" href="#main-content">本文へ進む</a>
      <header className="site-header">
        <button className="brand" onClick={() => go('home')} aria-label="Web3 Proof DAO ホーム"><img className="brand-heart" src="/brand/shomei-winged-heart.webp" alt="" width={1494} height={1220}/><span><span className="brand-name">Web3 Proof <span>DAO</span></span><span className="brand-caption">みんなで育てる証明くん。</span></span></button>
        <div className="header-account">{owner && <button className={`button ghost admin-access ${section === 'admin' ? 'active' : ''}`} onClick={() => go('admin')} aria-label="運営管理"><Settings2 size={19}/><span>運営管理</span>{!!data?.members.filter(needsMemberReview).length && <b className="nav-count">{data.members.filter(needsMemberReview).length}</b>}</button>}<button className="icon-button" aria-label="記録を再読み込み" onClick={() => void load()} disabled={loading || busy}><RefreshCw size={19}/></button>{data?.member ? <button type="button" className="header-profile" aria-label="ログイン方法を管理" onClick={() => open({type:'account'})}><Avatar name={data.member.displayName} small/><span>{data.member.displayName}</span></button> : data && <div className="header-join">{data.identity.authenticated && <button type="button" className="icon-button" aria-label="ログイン方法を管理" onClick={() => open({type:'account'})}><LockKeyhole size={20}/></button>}{registrationButton}</div>}</div>
      </header>
      <nav className="desktop-nav site-nav" aria-label="メインナビゲーション">{nav.map(({ id, label, icon: Icon }) => <button className={`nav-item ${section === id ? 'active' : ''}`} aria-current={section === id ? 'page' : undefined} key={id} onClick={() => go(id)}><Icon size={20}/><span>{label}</span></button>)}</nav>
      <div className="main-shell"><main className={`page-body page-${section}`} id="main-content" tabIndex={-1}>
        {error && <div className="error-banner" role="alert"><Info size={19}/><span>{error}</span><button className="text-button" onClick={() => void load()}>もう一度読み込む</button></div>}
        {section === 'official' ? <><PageHeading eyebrow="証明を、点から線へ。" title="証明くん公式サイト" description="証明くんの公式サイトを、この画面でご覧いただけます。" action={<button type="button" className="button secondary" onClick={() => go(resourceReturnSection)}>DAOの画面に戻る</button>}/><OfficialSite /></> : section === 'fullRules' ? <><PageHeading eyebrow="参加と運営の約束" title="運営ルールの全文" description="公開している運営ルールを、全文掲載しています。" action={<button type="button" className="button secondary" onClick={() => go(resourceReturnSection)}>DAOの画面に戻る</button>}/><FullRules /></> : loading ? <div className="loading-state" aria-live="polite"><img src="/brand/shomei-winged-heart.webp" width={1494} height={1220} alt=""/><Loader2 className="spin" size={27}/><h1>みんなの記録を読み込んでいます</h1><p>証明くんを、みんなで育てる。</p></div> : !data ? <section className="card"><Empty icon={CircleHelp} title="記録に接続できませんでした" description="通信状況を確認して、もう一度読み込んでください。" action={<button className="button primary" onClick={() => void load()}>もう一度読み込む</button>}/></section> : <>{section === 'home' ? home() : section === 'proposals' ? proposals() : section === 'contributions' ? contributions() : section === 'ledger' ? ledger() : section === 'rules' ? rules() : admin()}</>}
        <footer className="brand-footer"><img className="footer-mark" src="/brand/tenchiai-dao-mark.png" alt="天地愛プロジェクトのオレンジ色のハートと緑の羽のロゴ" width={356} height={356} loading="lazy"/><div className="footer-copy"><strong>証明を、点から線へ。</strong><p>一人ひとりの記録を大切に。<br/>天地愛プロジェクト / Web3 Proof DAO</p></div><div className="footer-links"><button type="button" onClick={() => openResource('official')}>証明くん公式サイト</button><button type="button" onClick={() => openResource('fullRules')}>運営ルールの全文</button><span>© 2026 天地愛プロジェクト</span></div></footer>
      </main></div>
      {!modal && <><nav className="mobile-nav" aria-label="スマートフォン用ナビゲーション">{nav.map(({ id, label, shortLabel, icon: Icon }) => <button className={`nav-item ${section === id ? 'active' : ''}`} aria-label={label} aria-current={section === id ? 'page' : undefined} key={id} onClick={() => go(id)}><Icon size={22}/><span>{shortLabel}</span></button>)}</nav>{hasJoinDock && <div className="join-dock mobile-join-bar"><div><strong>一緒につくる仲間になろう</strong><span>{data?.identity.authenticated ? '参加無料・紹介なしでもOK' : 'ログイン方法を選んで申し込み'}</span></div>{registrationButton}</div>}</>}
      {toast && <div className="toast" role="status"><CheckCircle2 size={19}/><span>{toast}</span><button className="icon-button" aria-label="通知を閉じる" onClick={() => setToast('')}><X size={16}/></button></div>}
      {modal && <div className="modal-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) setModal(null); }}><div className={`modal ${modal.type === 'proposalDetail' ? 'wide' : modal.type === 'join' ? 'join-modal' : ''}`} role="dialog" aria-modal="true" aria-labelledby="modal-title" tabIndex={-1} ref={dialogRef}><div className="modal-header"><h2 id="modal-title">{titles[modal.type]}</h2><button className="icon-button" disabled={busy} onClick={() => setModal(null)} aria-label="閉じる"><X size={22}/></button></div><div className="modal-body">{formError && <div className="error-banner" role="alert"><Info size={18}/><span>{formError}</span></div>}{modalContents()}</div></div></div>}
    </div>;

}
function ClockIcon() { return <ClipboardCheck size={20}/>; }
function Stat({ icon: Icon, label, value, unit, note }: {
    icon: typeof Users;
    label: string;
    value: number;
    unit: string;
    note: string;
}) { return <div className="stat-card"><div className="stat-label"><span>{label}</span><Icon size={19}/></div><p className="stat-value">{nf.format(value)}<span>{unit}</span></p><p className="stat-note">{note}</p></div>; }
function PageHeading({ eyebrow, title, description, action }: {
    eyebrow: string;
    title: string;
    description: string;
    action?: React.ReactNode;
}) { return <div className="page-heading cosmic-heading"><div className="page-heading-copy"><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p className="page-description">{description}</p>{action && <div className="header-actions">{action}</div>}</div><div className="page-heading-art" aria-hidden="true"><img src="/brand/shomei-winged-heart.webp" width="1494" height="1220" alt=""/></div></div>; }
function Field({ label, help, children }: {
    label: string;
    help?: React.ReactNode;
    children: React.ReactNode;
}) { return <label className="field"><span className="field-label">{label}</span>{children}{help && <span className="field-help">{help}</span>}</label>; }
function SearchBox({ value, onChange, placeholder }: {
    value: string;
    onChange: (value: string) => void;
    placeholder: string;
}) { return <label className="search-box"><Search size={17}/><input aria-label={placeholder} placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)}/></label>; }

function RuleDetails({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
    return <details className="rule-details card"><summary className="details-summary"><span><strong>{title}</strong><small>{description}</small></span><Plus size={21} aria-hidden="true"/></summary><div className="details-content">{children}</div></details>;
}

function FreeParticipationNotice() {
    return <div className="free-participation"><p className="free-participation-title"><ShieldCheck size={23} aria-hidden="true"/><strong>このDAOへの参加・活動は、今後もずっと無料です。</strong></p><p><strong>参加費・会費・運営費など、参加者の費用負担は一切ありません。</strong></p><p className="free-participation-note">運営費は創設者が負担します。</p></div>;
}
