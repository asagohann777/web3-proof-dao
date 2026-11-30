import { REWARD_POLICY } from './rewards';
import type { DaoAction, DaoState, Member } from './types';
import { proposalOutcome, jstMonthBounds, firstYearBounds, validateGrant, voteWindowOpen } from './rules';

export type Identity = { userId: string; email: string | null; authMethod: 'chatgpt' | 'email' | 'google' | 'line' } | null;
export class DaoError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}
type Row = Record<string, any>;
// Legacy under17 includes ages below 13; never infer the new minimum from that band.
const minimumAgeConfirmed = (member: Row) => member.age_band === '17' || member.age_band === 'adult' || !!member.minimum_age_confirmed;
const ageEligibleSql = (alias: string) => `(${alias}.age_band IN ('17','adult') OR ${alias}.minimum_age_confirmed=1)`;
const uuid = () => crypto.randomUUID();
// Legacy contact addresses remain in login_key after the non-destructive schema rename.
const memberEmailSql = (alias: string) => `COALESCE(${alias}.email,CASE WHEN instr(${alias}.login_key,'@')>0 THEN ${alias}.login_key END)`;
const owner = (identity: Identity, email?: string) => !!identity && identity.authMethod === 'chatgpt' && !!identity.email && !!email?.trim() && identity.email.toLowerCase() === email.trim().toLowerCase();
const clean = (value: unknown, name: string, min = 1, max = 200): string => {
  if (typeof value !== 'string') throw new DaoError(`${name}を入力してください。`);
  const s = value.trim();
  if (s.length < min || s.length > max || /\u0000/.test(s)) throw new DaoError(`${name}は${min}〜${max}文字で入力してください。`);
  return s;
};
function integer(value: unknown, name: string, max: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) throw new DaoError(`${name}は1〜${max.toLocaleString()}の整数で入力してください。`);
  return value;
}
function oneOf<T extends string>(value: unknown, values: readonly T[], name: string): T {
  if (typeof value !== 'string' || !values.includes(value as T)) throw new DaoError(`${name}の指定が正しくありません。`);
  return value as T;
}
function flag(value: unknown, name: string): boolean {
  if (typeof value !== 'boolean') throw new DaoError(`${name}の指定が正しくありません。`);
  return value;
}
function identifier(value: unknown): string { return clean(value, '識別子', 1, 80); }
const running = "NOT EXISTS (SELECT 1 FROM settings WHERE id=1 AND paused=1)";
async function rows(db: D1Database, sql: string, values: unknown[] = []): Promise<Row[]> {
  const r = await db.prepare(sql).bind(...values).all<Row>();
  return r.results;
}
async function first(db: D1Database, sql: string, values: unknown[] = []): Promise<Row | null> {
  return db.prepare(sql).bind(...values).first<Row>();
}
function audit(db: D1Database, actorId: string, action: string, summary: string, at: string, condition = '1=1', values: unknown[] = []) {
  return db.prepare(`INSERT INTO activity (id,action,actor_id,summary,created_at) SELECT ?,?,?,?,? WHERE ${condition}`)
    .bind(uuid(), action, actorId, summary, at, ...values);
}
/** Unified read view; separate public IDs avoid exposing the inviter link by a shared ID. */
const allRewards = `SELECT id,member_id,amount,reason,created_at,month_key,contribution_id,'contribution' kind FROM ledger
  UNION ALL SELECT 'joining:'||member_id,member_id,joining_amount,'正式参加の付与',created_at,month_key,NULL,'joining' FROM acquisition_awards
  UNION ALL SELECT 'referral:'||id,referrer_id,referral_amount,'直接紹介の付与',created_at,month_key,NULL,'referral' FROM acquisition_awards WHERE referral_amount>0`;
const memberSelect = `SELECT m.*,
  COALESCE((SELECT SUM(amount) FROM (${allRewards}) WHERE member_id=m.id),0) balance,
  EXISTS(SELECT 1 FROM acquisition_awards WHERE member_id=m.id) onboarding_credited,
  (SELECT COUNT(*) FROM members referred WHERE referred.referrer_id=m.id AND referred.registration_number IS NOT NULL) referral_count,
  (SELECT display_name FROM members WHERE id=m.referrer_id) referrer_name FROM members m`;
const acquisitionCommitted = `COALESCE((SELECT SUM(joining_amount+CASE WHEN referrer_id IS NOT NULL THEN 50 ELSE 0 END) FROM members WHERE is_founder=0 AND registration_number IS NOT NULL),0)`;

/** Verification reserves immutable rights; this independent step credits both rewards atomically. */
async function settleAcquisition(db:D1Database, memberId:string, actorId:string, now:Date):Promise<boolean> {
  const at=now.toISOString();
  const settings=await first(db,'SELECT launch_at,paused FROM settings WHERE id=1');
  if (!settings?.launch_at || settings.paused || at<settings.launch_at) return false;
  const month=jstMonthBounds(now),year=firstYearBounds(settings.launch_at);
  const inFirstYear=at>=year.start&&at<year.end;
  const id=uuid(),monthKey=new Date(now.getTime()+9*3600_000).toISOString().slice(0,7);
  const amount='m.joining_amount+CASE WHEN m.referrer_id IS NOT NULL THEN 50 ELSE 0 END';
  const results=await db.batch([
    db.prepare(`INSERT INTO acquisition_awards (id,member_id,referrer_id,joining_amount,referral_amount,actor_id,created_at,month_key)
      SELECT ?,m.id,m.referrer_id,m.joining_amount,CASE WHEN m.referrer_id IS NOT NULL THEN 50 ELSE 0 END,?,?,? FROM members m
      WHERE m.id=? AND m.status='active' AND ${ageEligibleSql('m')} AND m.is_founder=0 AND m.registration_number IS NOT NULL
      AND m.joining_amount IN (100,300,500)
      AND (m.referrer_id IS NULL OR EXISTS(SELECT 1 FROM members inviter WHERE inviter.id=m.referrer_id AND inviter.id<>m.id AND inviter.status='active' AND ${ageEligibleSql('inviter')} AND inviter.is_founder=0 AND inviter.registration_number IS NOT NULL))
      AND EXISTS(SELECT 1 FROM settings WHERE id=1 AND paused=0 AND launch_at IS NOT NULL AND launch_at<=?)
      AND NOT EXISTS(SELECT 1 FROM acquisition_awards WHERE member_id=m.id)
      AND COALESCE((SELECT SUM(joining_amount+referral_amount) FROM acquisition_awards),0)+(${amount})<=${REWARD_POLICY.acquisitionPool}
      AND COALESCE((SELECT SUM(amount) FROM (${allRewards}) WHERE created_at>=? AND created_at<?),0)+(${amount})<=${REWARD_POLICY.combinedMonth}
      AND (?=0 OR (COALESCE((SELECT SUM(joining_amount+referral_amount) FROM acquisition_awards WHERE created_at>=? AND created_at<?),0)+(${amount})<=${REWARD_POLICY.acquisitionFirstYear}
        AND COALESCE((SELECT SUM(amount) FROM (${allRewards}) WHERE created_at>=? AND created_at<?),0)+(${amount})<=${REWARD_POLICY.combinedFirstYear}))`)
      .bind(id,actorId,at,monthKey,memberId,at,month.start,month.end,inFirstYear?1:0,year.start,year.end,year.start,year.end),
    audit(db,actorId,'settle_onboarding','正式参加・直接紹介の確定分を台帳へ記録しました。',at,'EXISTS(SELECT 1 FROM acquisition_awards WHERE id=?)',[id]),
  ]);
  return !!results[0].meta.changes;
}

function toMember(r: Row, sensitive = false): Member {
  return {
    id: r.id, displayName: r.display_name, bio: r.bio, joinedAt: r.joined_at, verifiedAt: r.verified_at,
    status: r.status, balance: Number(r.balance ?? 0),
    registrationNumber:r.registration_number??null, joiningAmount:Number(r.joining_amount??0),
    onboardingStatus:r.is_founder?'not_applicable':r.onboarding_credited?'credited':'pending',
    ...(sensitive?{referralCode:r.referral_code??null,referralCount:Number(r.referral_count??0),referrerName:r.referrer_name??null}:{}),
    ...(sensitive ? { ageBand: r.age_band, minimumAgeConfirmed: minimumAgeConfirmed(r), guardianConsentDeclared: !!r.guardian_consent_declared, consentStatus: r.age_band === 'adult' ? 'not_required' : r.guardian_verified ? 'verified' : r.guardian_consent_declared ? 'declared' : 'pending' } : {}),
  };
}
export async function getDaoState(db: D1Database, identity: Identity, ownerEmail?: string, now = new Date()): Promise<DaoState> {
  const isOwner = owner(identity, ownerEmail);
  const me = identity ? await first(db, `${memberSelect} WHERE m.user_id=?`, [identity.userId]) : null;
  const [ms, ps, cs, ls, es, acts, settingsRow, counts] = await Promise.all([
    rows(db, `${memberSelect} ${isOwner ? '' : "WHERE status='active'"} ORDER BY joined_at DESC LIMIT 1000`),
    rows(db, `SELECT p.*, m.display_name author_name,
      (SELECT COUNT(*) FROM votes v WHERE v.proposal_id=p.id AND v.choice='yes') yes_count,
      (SELECT COUNT(*) FROM votes v WHERE v.proposal_id=p.id AND v.choice='no') no_count,
      (SELECT COUNT(*) FROM votes v WHERE v.proposal_id=p.id AND v.choice='abstain') abstain_count,
      (SELECT choice FROM votes v WHERE v.proposal_id=p.id AND v.member_id=?) my_vote,
      EXISTS (SELECT 1 FROM electorate e WHERE e.proposal_id=p.id AND e.member_id=?) eligible
      FROM proposals p JOIN members m ON m.id=p.author_id ORDER BY p.created_at DESC LIMIT 200`, [me?.id ?? '', me?.id ?? '']),
    rows(db, `SELECT c.*,m.display_name member_name, COALESCE(l.amount,0) award_amount FROM contributions c JOIN members m ON m.id=c.member_id LEFT JOIN ledger l ON l.contribution_id=c.id ORDER BY c.created_at DESC LIMIT 300`),
    rows(db, `SELECT l.*,m.display_name member_name FROM (${allRewards}) l JOIN members m ON m.id=l.member_id ORDER BY l.created_at DESC,l.id DESC LIMIT 500`),
    rows(db, 'SELECT id,category,amount,description,spent_at,created_at FROM expenses ORDER BY spent_at DESC LIMIT 500'),
    rows(db, `SELECT a.id,a.action,a.summary,a.created_at,m.display_name actor_name FROM activity a JOIN members m ON m.id=a.actor_id ${isOwner ? '' : "WHERE m.status='active'"} ORDER BY a.created_at DESC,a.id DESC LIMIT 100`),
    first(db, 'SELECT launch_at,paused FROM settings WHERE id=1'),
    first(db, `SELECT (SELECT COUNT(*) FROM members) member_count,
      (SELECT COUNT(*) FROM members WHERE status='active') verified_count,
      (SELECT COUNT(*) FROM proposals) proposal_count,
      (SELECT COUNT(*) FROM contributions) contribution_count,
      COALESCE((SELECT SUM(amount) FROM (${allRewards})),0) awarded_total,
      COALESCE((SELECT SUM(amount) FROM (${allRewards}) WHERE month_key=?),0) awarded_month,
      COALESCE((SELECT SUM(amount) FROM expenses),0) expense_total`, [new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 7)]),
  ]);
  const year=settingsRow?.launch_at?firstYearBounds(settingsRow.launch_at):null;
  const rewardTotals=await first(db,`SELECT
    COALESCE((SELECT SUM(joining_amount+referral_amount) FROM acquisition_awards),0) acquisition_total,
    ${acquisitionCommitted} acquisition_committed,
    COALESCE((SELECT SUM(amount) FROM ledger),0) contribution_total,
    COALESCE((SELECT SUM(joining_amount+referral_amount) FROM acquisition_awards WHERE created_at>=? AND created_at<?),0) acquisition_year,
    COALESCE((SELECT SUM(amount) FROM ledger WHERE created_at>=? AND created_at<?),0) contribution_year,
    (SELECT COUNT(*) FROM members m WHERE m.is_founder=0 AND m.registration_number IS NOT NULL AND NOT EXISTS(SELECT 1 FROM acquisition_awards WHERE member_id=m.id)) pending_count`,
    [year?.start??'',year?.end??'',year?.start??'',year?.end??'']);
  const acquisitionTotal=Number(rewardTotals?.acquisition_total??0), committed=Number(rewardTotals?.acquisition_committed??0);
  const reviewReasons:string[]=[];
  if(committed>=REWARD_POLICY.acquisitionReviewAt)reviewReasons.push('参加・紹介の確定済み権利が生涯枠の70%に達しています。');
  if(year&&now.toISOString()>=year.end)reviewReasons.push('運営開始から1年が経過しています。年次の制度確認が必要です。');
  return {
    identity: { authenticated: !!identity, isOwner, method: identity?.authMethod ?? null }, member: me ? toMember(me, true) : null,
    members: ms.map(m => toMember(m, isOwner)),
    proposals: ps.map(p => ({ id:p.id, title:p.title, body:p.body, category:p.category, kind:p.kind, status:p.status, authorName:p.author_name, createdAt:p.created_at, openedAt:p.opened_at, closesAt:p.closes_at, electorateCount:p.electorate_count, yes:p.yes_count, no:p.no_count, abstain:p.abstain_count, myVote:p.my_vote ?? null, eligible:!!p.eligible && me?.status==='active' && minimumAgeConfirmed(me), decisionReason:p.decision_reason })),
    contributions: cs.map(c=>({id:c.id,memberId:c.member_id,memberName:c.member_name,title:c.title,body:c.body,category:c.category,status:c.status,createdAt:c.created_at,awardAmount:c.award_amount})),
    ledger: ls.map(l=>({id:l.id,memberId:l.member_id,memberName:l.member_name,amount:l.amount,reason:l.reason,createdAt:l.created_at,contributionId:l.contribution_id,kind:l.kind})),
    expenses: es.map(e=>({id:e.id,category:e.category,amount:e.amount,description:e.description,spentAt:e.spent_at,createdAt:e.created_at})),
    activity: acts.map(a=>({id:a.id,action:a.action,actorName:a.actor_name,summary:a.summary,createdAt:a.created_at})),
    settings: { launchAt:settingsRow?.launch_at ?? null, paused:!!settingsRow?.paused },
    stats: { memberCount:counts?.member_count ?? 0,verifiedCount:counts?.verified_count ?? 0,proposalCount:counts?.proposal_count ?? 0,contributionCount:counts?.contribution_count ?? 0,awardedTotal:counts?.awarded_total ?? 0,awardedMonth:counts?.awarded_month ?? 0,expenseTotal:counts?.expense_total ?? 0 },
    rewards:{acquisitionTotal,acquisitionCommitted:committed,acquisitionPending:Math.max(0,committed-acquisitionTotal),
      contributionTotal:Number(rewardTotals?.contribution_total??0),acquisitionFirstYear:Number(rewardTotals?.acquisition_year??0),
      contributionFirstYear:Number(rewardTotals?.contribution_year??0),firstYearTotal:Number(rewardTotals?.acquisition_year??0)+Number(rewardTotals?.contribution_year??0),
      pendingOnboardingCount:Number(rewardTotals?.pending_count??0),reviewDue:reviewReasons.length>0,reviewReasons,annualReviewAt:year?.end??null},
    ownerConfigured: !!ownerEmail?.trim(),
  };
}

export async function performDaoAction(db: D1Database, identity: Identity, ownerEmail: string | undefined, input: unknown, now = new Date()): Promise<{ok:true}> {
  if (!identity) throw new DaoError('ログインしてから操作してください。', 401);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new DaoError('送信内容が正しくありません。');
  const body = input as Record<string, unknown>;
  const action = clean(body.action, '操作', 1, 40) as DaoAction['action'];
  const isOwner = owner(identity, ownerEmail);
  const at = now.toISOString();
  const settingsRow = await first(db, 'SELECT launch_at,paused FROM settings WHERE id=1');
  const me = await first(db, 'SELECT * FROM members WHERE user_id=?', [identity.userId]);
  const requireMember = () => {
    if (!me) throw new DaoError('先に参加登録を行ってください。', 403);
    if (me.status !== 'active') throw new DaoError('運営による会員確認が完了してから操作できます。', 403);
    if (!minimumAgeConfirmed(me)) throw new DaoError('13歳以上であることの確認が必要です。運営に年齢区分の確認を依頼してください。', 403);
    return me;
  };
  const requireOwner = () => {
    if (!isOwner) throw new DaoError('この操作は創設者のみ行えます。', 403);
    return requireMember();
  };
  const requireRunning = () => { if (settingsRow?.paused) throw new DaoError('現在は運営を一時停止しています。', 409); };

  if (action === 'join') {
    requireRunning();
    if (me) throw new DaoError('すでに参加登録されています。', 409);
    if (!isOwner && identity.email && ownerEmail?.trim() && identity.email.toLowerCase() === ownerEmail.trim().toLowerCase()) throw new DaoError('創設者の参加登録にはChatGPTでログインしてください。', 403);
    const displayName = isOwner ? '荻原一彦（おじいちゃんコンビニ）' : clean(body.displayName, '公開名', 1, 48);
    const bio = clean(body.bio ?? '', '自己紹介', 0, 400);
    if (body.ageBand === 'under13') throw new DaoError('DAOへの参加は13歳以上の方が対象です。');
    if (body.ageBand === 'under17') throw new DaoError('13歳以上であることを確認できる年齢区分を選び直してください。');
    const ageBand = oneOf(body.ageBand, ['13to16','17','adult'] as const, '年齢区分');
    const storedAgeBand = ageBand === '13to16' ? 'under17' : ageBand;
    const consent = flag(body.guardianConsentDeclared, '保護者同意');
    if (ageBand !== 'adult' && !consent) throw new DaoError('13〜17歳の参加には保護者の同意が必要です。');
    if (isOwner && ageBand !== 'adult') throw new DaoError('創設者の登録は18歳以上を選択してください。');
    const code=clean(body.referralCode??'', '紹介コード',0,40).toLowerCase();
    if(isOwner&&code)throw new DaoError('創設者は参加・紹介付与の対象外です。');
    const referrer=code?await first(db,`SELECT id,${memberEmailSql('members')} email,user_id FROM members WHERE referral_code=? AND status='active' AND ${ageEligibleSql('members')} AND is_founder=0 AND registration_number IS NOT NULL`,[code]):null;
    if(code&&!referrer)throw new DaoError('紹介コードが無効です。確認済みの参加者のコードを入力してください。');
    if(referrer&&(referrer.user_id===identity.userId||(!!referrer.email && !!identity.email && referrer.email.toLowerCase()===identity.email.toLowerCase())))throw new DaoError('自分自身は紹介できません。');
    const id = uuid();
    const results = await db.batch([
      db.prepare(`INSERT INTO members (id,user_id,login_key,email,display_name,bio,age_band,minimum_age_confirmed,guardian_consent_declared,guardian_verified,is_founder,status,joined_at,verified_at,referrer_id) SELECT ?,?,?,?,?,?,?,1,?,0,?,?,?,?,? WHERE ${running} AND (? IS NULL OR EXISTS(SELECT 1 FROM members inviter WHERE inviter.id=? AND inviter.status='active' AND ${ageEligibleSql('inviter')} AND inviter.is_founder=0 AND inviter.registration_number IS NOT NULL AND inviter.user_id<>? AND (${memberEmailSql('inviter')} IS NULL OR ? IS NULL OR LOWER(${memberEmailSql('inviter')})<>?)))`)
        .bind(id,identity.userId,'key:'+id,identity.email?.toLowerCase() ?? null,displayName,bio,storedAgeBand,consent?1:0,isOwner?1:0,isOwner?'active':'pending',at,isOwner?at:null,referrer?.id??null,referrer?.id??null,referrer?.id??null,identity.userId,identity.email?.toLowerCase() ?? null,identity.email?.toLowerCase() ?? null),
      audit(db,id,'join',isOwner?'創設者が参加登録しました。':`${displayName}さんが参加を申し込みました。`,at,'EXISTS (SELECT 1 FROM members WHERE id=?)',[id]),
    ]);
    if (!results[0].meta.changes) throw new DaoError('参加受付または紹介者の状態が更新されました。紹介コードと運営状態を確認してください。',409);
    return {ok:true};
  }

  if (action === 'verifyMember') {
    const actor = requireOwner();
    const id = identifier(body.memberId);
    const target = await first(db,'SELECT * FROM members WHERE id=?',[id]);
    if (!target) throw new DaoError('会員が見つかりません。',404);
    const needsAgeReview = !minimumAgeConfirmed(target);
    if (target.status !== 'pending' && !(target.status === 'active' && needsAgeReview)) throw new DaoError('確認待ち、または年齢区分の再確認が必要な会員のみ承認できます。',409);
    if (needsAgeReview && !flag(body.minimumAgeReviewed ?? false,'13歳以上の確認')) throw new DaoError('13歳以上であることを運営側で確認してください。');
    const reviewed = flag(body.guardianReviewed,'保護者同意の確認');
    if (target.age_band !== 'adult' && !reviewed) throw new DaoError('未成年者の正式登録には、運営側で保護者同意を確認してください。');
    if (target.status === 'active') {
      // Existing registration and rewards remain unchanged; this is only an eligibility review.
      const results=await db.batch([
        db.prepare("UPDATE members SET minimum_age_confirmed=1,guardian_verified=? WHERE id=? AND status='active' AND age_band='under17' AND minimum_age_confirmed=0").bind(reviewed?1:0,id),
        audit(db,actor.id,'review_member',`${target.display_name}さんの会員確認を更新しました。`,at,'changes()=1'),
      ]);
      if(!results[0].meta.changes)throw new DaoError('会員の状態が更新されました。再読み込みしてください。',409);
      return {ok:true};
    }
    const code=crypto.randomUUID().replaceAll('-','').slice(0,16);
    const results=await db.batch([
      db.prepare(`WITH next AS MATERIALIZED (SELECT COALESCE(MAX(registration_number),0)+1 rank FROM members),
        entitlement AS MATERIALIZED (SELECT rank,CASE WHEN rank<=100 THEN 500 WHEN rank<=1000 THEN 300 ELSE 100 END amount FROM next),
        reserved AS MATERIALIZED (SELECT ${acquisitionCommitted} amount)
        UPDATE members SET status='active',verified_at=?,guardian_verified=?,minimum_age_confirmed=1,registration_number=(SELECT rank FROM entitlement),
          joining_amount=(SELECT amount FROM entitlement),referral_code=?
        WHERE id=? AND status='pending' AND is_founder=0 AND registration_number IS NULL
          AND (SELECT amount FROM reserved)+(SELECT amount FROM entitlement)+CASE WHEN referrer_id IS NOT NULL THEN 50 ELSE 0 END<=${REWARD_POLICY.acquisitionPool}`)
        .bind(at,reviewed?1:0,code,id),
      audit(db,actor.id,'verify_member',`${target.display_name}さんの会員確認が完了しました。参加付与の権利を確定しました。`,at,"changes()=1 AND EXISTS (SELECT 1 FROM members WHERE id=? AND status='active' AND verified_at=?)",[id,at]),
    ]);
    if(!results[0].meta.changes)throw new DaoError('会員の状態が更新されたか、参加・紹介の生涯枠2,000万PFTを予約できません。申込みは確認待ちのまま保持されます。',409);
    await settleAcquisition(db,id,actor.id,now);
    return {ok:true};
  }

  if (action === 'settleOnboarding') {
    const actor=requireOwner(),id=identifier(body.memberId);
    const target=await first(db,'SELECT * FROM members WHERE id=?',[id]);
    if(!target)throw new DaoError('会員が見つかりません。',404);
    if(target.is_founder||target.registration_number===null)throw new DaoError('正式な参加確認が完了した参加者のみ精算できます。',409);
    if(await first(db,'SELECT 1 FROM acquisition_awards WHERE member_id=?',[id]))return {ok:true};
    if(!await settleAcquisition(db,id,actor.id,now)) {
      // A simultaneous retry may have completed the same immutable entitlement.
      if(await first(db,'SELECT 1 FROM acquisition_awards WHERE member_id=?',[id]))return {ok:true};
      throw new DaoError('運営開始・停止状態・月間または初年度の上限を確認してください。確定済みの付与は保留されています。',409);
    }
    return {ok:true};
  }

  if (action === 'createProposal') {
    const actor=requireMember();requireRunning();
    const title=clean(body.title,'提案タイトル',4,120),content=clean(body.body,'提案内容',10,6000),category=clean(body.category,'分野',1,40);
    const kind=oneOf(body.kind,['normal','major'] as const,'議案区分');
    const id=uuid();
    const results=await db.batch([
      db.prepare(`INSERT INTO proposals (id,author_id,title,body,category,kind,status,created_at,electorate_count) SELECT ?,?,?,?,?,?,'draft',?,0 WHERE ${running}`).bind(id,actor.id,title,content,category,kind,at),
      audit(db,actor.id,'create_proposal',`提案「${title}」を作成しました。`,at,'EXISTS (SELECT 1 FROM proposals WHERE id=?)',[id]),
    ]);
    if(!results[0].meta.changes)throw new DaoError('運営を一時停止しています。',409);
    return {ok:true};
  }

  if (action === 'openProposal') {
    const actor=requireOwner();requireRunning();
    const id=identifier(body.proposalId),p=await first(db,'SELECT * FROM proposals WHERE id=?',[id]);
    if(!p)throw new DaoError('提案が見つかりません。',404);
    if(p.status!=='draft')throw new DaoError('この提案はすでに投票開始済みです。',409);
    const end=new Date(now.getTime()+(p.kind==='major'?14:7)*86400_000).toISOString();
    const cutoff=new Date(now.getTime()-7*86400_000).toISOString();
    const openToken=uuid();
    const results=await db.batch([
      db.prepare(`UPDATE proposals SET status='open',opened_at=?,closes_at=?,open_token=? WHERE id=? AND status='draft' AND ${running}`).bind(at,end,openToken,id),
      db.prepare(`INSERT INTO electorate (proposal_id,member_id) SELECT ?,m.id FROM members m WHERE m.status='active' AND ${ageEligibleSql('m')} AND m.verified_at IS NOT NULL AND m.verified_at<=? AND m.joined_at<=? AND EXISTS (SELECT 1 FROM proposals WHERE id=? AND open_token=?)`).bind(id,at,cutoff,id,openToken),
      db.prepare('UPDATE proposals SET electorate_count=(SELECT COUNT(*) FROM electorate WHERE proposal_id=?) WHERE id=? AND open_token=?').bind(id,id,openToken),
      audit(db,actor.id,'open_proposal',`提案「${p.title}」の投票を開始しました。`,at,'EXISTS (SELECT 1 FROM proposals WHERE id=? AND open_token=?)',[id,openToken]),
    ]);
    if(!results[0].meta.changes)throw new DaoError('提案の状態が更新されたか、運営が一時停止されています。',409);
    return {ok:true};
  }

  if (action === 'vote') {
    const actor=requireMember();requireRunning();
    const id=identifier(body.proposalId),choice=oneOf(body.choice,['yes','no','abstain'] as const,'投票');
    const p=await first(db,'SELECT * FROM proposals WHERE id=?',[id]);
    if(!p)throw new DaoError('提案が見つかりません。',404);
    if(p.status!=='open'||!voteWindowOpen(p.opened_at,p.closes_at,now))throw new DaoError('現在は投票期間外です。',409);
    if(!await first(db,'SELECT 1 FROM electorate WHERE proposal_id=? AND member_id=?',[id,actor.id]))throw new DaoError('この提案の投票開始時点では投票資格がありません。',403);
    if(await first(db,'SELECT 1 FROM votes WHERE proposal_id=? AND member_id=?',[id,actor.id]))throw new DaoError('この提案にはすでに投票済みです。',409);
    const results=await db.batch([
      db.prepare(`INSERT INTO votes (proposal_id,member_id,choice,created_at) SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM proposals WHERE id=? AND status='open' AND opened_at<=? AND closes_at>?) AND EXISTS(SELECT 1 FROM electorate WHERE proposal_id=? AND member_id=?) AND ${running}`).bind(id,actor.id,choice,at,id,at,at,id,actor.id),
      audit(db,actor.id,'vote',`提案「${p.title}」に投票しました。`,at,'EXISTS (SELECT 1 FROM votes WHERE proposal_id=? AND member_id=? AND created_at=?)',[id,actor.id,at]),
    ]);
    if(!results[0].meta.changes)throw new DaoError('投票受付が終了したか、一時停止されています。',409);
    return {ok:true};
  }

  if (action === 'decideProposal') {
    const actor=requireOwner();
    const id=identifier(body.proposalId),approve=flag(body.approve,'承認'),reason=clean(body.reason,'判断理由',4,2000);
    const p=await first(db,"SELECT p.*,(SELECT COUNT(*) FROM votes WHERE proposal_id=p.id AND choice='yes') yes_count,(SELECT COUNT(*) FROM votes WHERE proposal_id=p.id AND choice='no') no_count,(SELECT COUNT(*) FROM votes WHERE proposal_id=p.id AND choice='abstain') abstain_count FROM proposals p WHERE p.id=?",[id]);
    if(!p)throw new DaoError('提案が見つかりません。',404);
    if(p.status!=='open')throw new DaoError('投票開始後の未決定の提案のみ判断できます。',409);
    const outcome=proposalOutcome({kind:p.kind,electorateCount:p.electorate_count,yes:p.yes_count,no:p.no_count,abstain:p.abstain_count});
    if(!outcome.founderReview && new Date(p.closes_at).getTime()>now.getTime())throw new DaoError('投票期間が終わるまで最終判断はできません。',409);
    if(approve&&!outcome.founderReview&&!outcome.passed)throw new DaoError('可決条件を満たしていないため承認できません。',409);
    const results=await db.batch([
      db.prepare("UPDATE proposals SET status=?,decision_reason=?,decided_at=? WHERE id=? AND status='open' AND (SELECT COUNT(*) FROM votes WHERE proposal_id=?)=?").bind(approve?'approved':'rejected',reason,at,id,id,p.yes_count+p.no_count+p.abstain_count),
      audit(db,actor.id,'decide_proposal',`提案「${p.title}」を${approve?'承認':'不承認'}としました。${outcome.founderReview?'初期の意見聴取による創設者判断。':''}理由：${reason}`,at,'changes()=1 AND EXISTS (SELECT 1 FROM proposals WHERE id=? AND decided_at=?)',[id,at]),
    ]);
    if(!results[0].meta.changes)throw new DaoError('この提案はすでに判断済みです。',409);
    return {ok:true};
  }

  if (action === 'submitContribution') {
    const actor=requireMember();requireRunning();
    const title=clean(body.title,'活動タイトル',4,120),content=clean(body.body,'活動内容',10,6000),category=clean(body.category,'分野',1,40),id=uuid();
    const results=await db.batch([
      db.prepare(`INSERT INTO contributions (id,member_id,title,body,category,status,created_at) SELECT ?,?,?,?,?,'submitted',? WHERE ${running}`).bind(id,actor.id,title,content,category,at),
      audit(db,actor.id,'submit_contribution',`活動「${title}」を報告しました。`,at,'EXISTS (SELECT 1 FROM contributions WHERE id=?)',[id]),
    ]);
    if(!results[0].meta.changes)throw new DaoError('運営を一時停止しています。',409);
    return {ok:true};
  }

  if (action === 'award') {
    const actor=requireOwner();requireRunning();
    if(!settingsRow?.launch_at)throw new DaoError('運営開始日を設定してから付与できます。',409);
    const contributionId=identifier(body.contributionId),amount=integer(body.amount,'付与数量',100000),reason=clean(body.reason,'付与理由',4,1000),requestId=identifier(body.requestId);
    const existing=await first(db,'SELECT * FROM ledger WHERE request_id=?',[requestId]);
    if(existing){
      if(existing.contribution_id===contributionId&&existing.amount===amount&&existing.reason===reason&&existing.actor_id===actor.id)return {ok:true};
      throw new DaoError('同じ送信識別子が別の記録に使われています。',409);
    }
    const c=await first(db,`SELECT c.*,m.status member_status,m.is_founder,${memberEmailSql('m')} email,m.age_band,m.minimum_age_confirmed FROM contributions c JOIN members m ON m.id=c.member_id WHERE c.id=?`,[contributionId]);
    if(!c)throw new DaoError('活動報告が見つかりません。',404);
    if(await first(db,'SELECT 1 FROM ledger WHERE contribution_id=?',[contributionId]))throw new DaoError('この活動には付与済みです。',409);
    const month=jstMonthBounds(now),year=firstYearBounds(settingsRow.launch_at);
    const totals=await first(db,`SELECT COALESCE(SUM(amount),0) total,COALESCE(SUM(CASE WHEN created_at>=? AND created_at<? THEN amount ELSE 0 END),0) month_total,COALESCE(SUM(CASE WHEN created_at>=? AND created_at<? THEN amount ELSE 0 END),0) year_total,
      COALESCE(SUM(CASE WHEN kind='contribution' THEN amount ELSE 0 END),0) contribution_total,
      COALESCE(SUM(CASE WHEN kind='contribution' AND created_at>=? AND created_at<? THEN amount ELSE 0 END),0) contribution_year FROM (${allRewards})`,[month.start,month.end,year.start,year.end,year.start,year.end]);
    const inFirstYear=at>=year.start&&at<year.end;
    const valid=validateGrant({amount,recipientIsOwner:!!c.is_founder||(!!c.email&&c.email.toLowerCase()===ownerEmail?.trim().toLowerCase()),recipientVerified:c.member_status==='active'&&minimumAgeConfirmed(c),monthlyTotal:Number(totals?.month_total??0),firstYearTotal:Number(totals?.year_total??0),totalAwarded:Number(totals?.total??0),contributionTotal:Number(totals?.contribution_total??0),contributionFirstYear:Number(totals?.contribution_year??0),inFirstYear});
    if(!valid.ok)throw new DaoError(valid.error??'付与条件を満たしていません。',409);
    const id=uuid(),monthKey=new Date(now.getTime()+9*3600_000).toISOString().slice(0,7);
    const results=await db.batch([
      db.prepare(`INSERT INTO ledger (id,request_id,member_id,contribution_id,amount,reason,actor_id,created_at,month_key)
        SELECT ?,?,c.member_id,c.id,?,?,?,?,? FROM contributions c JOIN members m ON m.id=c.member_id
        WHERE c.id=? AND c.status='submitted' AND m.status='active' AND ${ageEligibleSql('m')} AND m.is_founder=0 AND (${memberEmailSql('m')} IS NULL OR LOWER(${memberEmailSql('m')})<>?)
        AND ${running}
        AND NOT EXISTS(SELECT 1 FROM ledger WHERE contribution_id=c.id)
        AND EXISTS(SELECT 1 FROM settings WHERE id=1 AND launch_at IS NOT NULL AND launch_at<=?)
        AND COALESCE((SELECT SUM(amount) FROM ledger),0)+?<=${REWARD_POLICY.contributionPool}
        AND COALESCE((SELECT SUM(amount) FROM (${allRewards}) WHERE created_at>=? AND created_at<?),0)+?<=${REWARD_POLICY.combinedMonth}
        AND (?=0 OR (COALESCE((SELECT SUM(amount) FROM ledger WHERE created_at>=? AND created_at<?),0)+?<=${REWARD_POLICY.contributionFirstYear}
          AND COALESCE((SELECT SUM(amount) FROM (${allRewards}) WHERE created_at>=? AND created_at<?),0)+?<=${REWARD_POLICY.combinedFirstYear}))`)
        .bind(id,requestId,amount,reason,actor.id,at,monthKey,contributionId,ownerEmail?.trim().toLowerCase()??'',at,amount,month.start,month.end,amount,inFirstYear?1:0,year.start,year.end,amount,year.start,year.end,amount),
      db.prepare("UPDATE contributions SET status='recognized' WHERE id=? AND EXISTS(SELECT 1 FROM ledger WHERE id=?)").bind(contributionId,id),
      audit(db,actor.id,'award',`活動「${c.title}」に${amount.toLocaleString('ja-JP')} PFTを記録しました。理由：${reason}`,at,'EXISTS (SELECT 1 FROM ledger WHERE id=?)',[id]),
    ]);
    if(!results[0].meta.changes)throw new DaoError('付与上限・会員状態・重複を確認してください。別の操作により条件が変わった可能性があります。',409);
    return {ok:true};
  }

  if (action === 'recordExpense') {
    const actor=requireOwner();
    const category=oneOf(body.category,['setup','review','operation','reserve'] as const,'費目'),amount=integer(body.amount,'支出額',10000000),description=clean(body.description,'支出内容',4,1000);
    const dateInput=clean(body.spentAt,'支出日',10,40);
    if(!/^\d{4}-\d{2}-\d{2}$/.test(dateInput))throw new DaoError('支出日は年月日の形式で指定してください。');
    const spentAt=new Date(`${dateInput}T00:00:00+09:00`);
    if(!Number.isFinite(spentAt.getTime())||new Date(spentAt.getTime()+9*3600_000).toISOString().slice(0,10)!==dateInput||spentAt.getTime()>now.getTime())throw new DaoError('有効な過去または本日の支出日を指定してください。');
    const id=uuid();
    await db.batch([
      db.prepare('INSERT INTO expenses (id,category,amount,description,spent_at,created_at,actor_id) VALUES (?,?,?,?,?,?,?)').bind(id,category,amount,description,spentAt.toISOString(),at,actor.id),
      audit(db,actor.id,'record_expense',`${amount.toLocaleString('ja-JP')}円の支出を記録しました。${description}`,at),
    ]);
    return {ok:true};
  }

  if (action === 'startOperations') {
    const actor=requireOwner();
    if(settingsRow?.launch_at)throw new DaoError('運営開始日は設定済みです。変更・リセットはできません。',409);
    const results=await db.batch([
      db.prepare('INSERT INTO settings (id,launch_at,paused) VALUES (1,?,0) ON CONFLICT(id) DO UPDATE SET launch_at=excluded.launch_at WHERE settings.launch_at IS NULL').bind(at),
      audit(db,actor.id,'start_operations','運営開始日を設定しました。売買等を自動的に解禁することはありません。',at,'changes()=1 AND EXISTS(SELECT 1 FROM settings WHERE id=1 AND launch_at=?)',[at]),
    ]);
    if(!results[0].meta.changes)throw new DaoError('運営開始日はすでに設定されています。',409);
    return {ok:true};
  }

  if (action === 'setPaused') {
    const actor=requireOwner(),paused=flag(body.paused,'停止状態'),reason=clean(body.reason,'判断理由',4,1000);
    if(!!settingsRow?.paused===paused)throw new DaoError('すでに指定された運営状態です。',409);
    await db.batch([
      db.prepare('INSERT INTO settings (id,paused) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET paused=excluded.paused').bind(paused?1:0),
      audit(db,actor.id,paused?'pause':'resume',`${paused?'運営を一時停止':'運営を再開'}しました。理由：${reason}`,at),
    ]);
    return {ok:true};
  }
  throw new DaoError('対応していない操作です。');
}
