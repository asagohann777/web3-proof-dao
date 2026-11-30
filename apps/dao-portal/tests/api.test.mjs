import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { build } from 'esbuild';
import { Miniflare } from 'miniflare';

let mf, db;
const origin = 'https://dao.test';
const owner = {id:'test-owner',email:'owner@example.test'};
const member = {id:'test-member',email:'member@example.test'};
async function call(who, body, extraHeaders={}) {
 const headers = {'content-type':'application/json',origin,...extraHeaders};
 if(who){headers['oai-authenticated-user-id']=who.id;headers['oai-authenticated-user-email']=who.email;}
 const response=await mf.dispatchFetch(origin+'/api/dao',{method:body?'POST':'GET',headers,...(body?{body:JSON.stringify(body)}:{})});
 const data=await response.json();return {status:response.status,data,headers:response.headers};
}
async function ok(who,body){const r=await call(who,body);assert.equal(r.status,200,JSON.stringify(r.data));return r.data;}
before(async()=>{
 const built=await build({stdin:{contents:'import { GET, POST } from "./app/api/dao/route.ts"; export default {fetch(request){return request.method === "GET" ? GET(request) : POST(request)}};',resolveDir:process.cwd(),sourcefile:'test-entry.ts'},bundle:true,format:'esm',platform:'browser',target:'es2022',external:['cloudflare:workers'],write:false});
 mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],d1Databases:['DB'],cf:false,bindings:{DAO_OWNER_EMAIL:owner.email}});
 db=await mf.getD1Database('DB');
 for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort()){
  const statements=(await readFile('drizzle/'+file,'utf8')).split('--> statement-breakpoint').filter(sql=>sql.trim()).map(sql=>db.prepare(sql.trim()));
  await db.batch(statements);
 }
});
after(async()=>{await mf?.dispose();});

test('authentication, role boundaries, consent and private fields',async()=>{
 const anon=await call(null);assert.equal(anon.status,200);assert.equal(anon.data.identity.authenticated,false);assert.match(anon.headers.get('cache-control'),/no-store/);
 const denied=await call(null,{action:'startOperations'});assert.equal(denied.status,401);
 const forged=await call(member,{action:'startOperations'});assert.equal(forged.status,403);
 const cross=await call(owner,{action:'startOperations'},{origin:'https://evil.test'});assert.equal(cross.status,403);
 await ok(owner,{action:'join',displayName:'創設者テスト',bio:'テスト用',ageBand:'adult',guardianConsentDeclared:false});
 await ok(member,{action:'join',displayName:'参加者テスト',bio:'検証に参加',ageBand:'adult',guardianConsentDeclared:false});
 const state=await ok(member);assert.equal(state.member.status,'pending');
 const publicBefore=await ok(null);assert(!JSON.stringify(publicBefore).includes(member.email));assert(!JSON.stringify(publicBefore).includes('test-member'));
 const pendingMutation=await call(member,{action:'createProposal',title:'未承認の提案',body:'未承認会員が提案できないことを確認します。',category:'改善提案',kind:'normal'});assert.equal(pendingMutation.status,403);
 await ok(owner,{action:'verifyMember',memberId:state.member.id,guardianReviewed:false});
 assert.equal((await ok(member)).member.status,'active');
 const minor={id:'test-minor',email:'minor@example.test'};
 await ok(minor,{action:'join',displayName:'未成年テスト',bio:'',ageBand:'13to16',guardianConsentDeclared:true});
 const minorState=await ok(minor);
 const badReview=await call(owner,{action:'verifyMember',memberId:minorState.member.id,guardianReviewed:false});assert(badReview.status>=400);
 await ok(owner,{action:'verifyMember',memberId:minorState.member.id,guardianReviewed:true});
 const pub=await ok(null);assert(!JSON.stringify(pub).includes('guardianConsentDeclared'));assert(!JSON.stringify(pub).includes('ageBand'));assert(!JSON.stringify(pub).includes('minimumAgeConfirmed'));assert(!JSON.stringify(pub).includes(minor.email));
});

test('contribution recording, owner-only grants and idempotent award',async()=>{
 await ok(owner,{action:'startOperations'});
 await ok(member,{action:'submitContribution',title:'操作手順の検証',body:'写真を登録してから証明を確認するまでの手順を検証しました。',category:'検証'});
 let s=await ok(member);const contribution=s.contributions.find(c=>c.title==='操作手順の検証');assert(contribution);
 const grant={action:'award',contributionId:contribution.id,amount:1000,reason:'手順の検証への貢献',requestId:crypto.randomUUID()};
 assert.equal((await call(member,grant)).status,403);
 await ok(owner,grant);
 const first=await ok(member);assert.equal(first.member.balance,1000);assert.equal(first.stats.awardedTotal,1000);
 const retry=await call(owner,grant);assert([200,409].includes(retry.status));assert.equal((await ok(member)).member.balance,1000);
 await ok(owner,{action:'submitContribution',title:'創設者の活動',body:'創設者本人へのボーナスを拒否するテストです。',category:'開発'});
 s=await ok(owner);const own=s.contributions.find(c=>c.title==='創設者の活動');
 const refused=await call(owner,{action:'award',contributionId:own.id,amount:1000,reason:'自己付与の拒否確認',requestId:crypto.randomUUID()});assert(refused.status>=400);
});

test('simultaneous grants cannot cross the monthly ceiling',async()=>{
 for(let i=0;i<12;i++)await ok(member,{action:'submitContribution',title:'並列付与検証 '+i,body:'月間上限が同時リクエストでも維持されることを検証します。',category:'検証'});
 const s=await ok(owner);const cs=s.contributions.filter(c=>c.title.startsWith('並列付与検証 '));assert.equal(cs.length,12);
 const results=await Promise.all(cs.map(c=>call(owner,{action:'award',contributionId:c.id,amount:100000,reason:'同時付与の上限確認',requestId:crypto.randomUUID()})));
 assert(results.some(r=>r.status>=400));
 const after=await ok(owner);assert(after.stats.awardedMonth<=1000000);assert.equal(after.stats.awardedMonth,901000);assert.equal(after.stats.awardedTotal,901000);
});

test('proposal window and snapshot eligibility are enforced server-side',async()=>{
 await ok(member,{action:'createProposal',title:'使い方ガイドを改善する',body:'初めて利用する人向けのガイドを整えます。',category:'改善提案',kind:'normal'});
 let s=await ok(member);const p=s.proposals.find(p=>p.title==='使い方ガイドを改善する');assert(p);assert.equal(p.status,'draft');
 assert.equal((await call(member,{action:'openProposal',proposalId:p.id})).status,403);
 await ok(owner,{action:'openProposal',proposalId:p.id});
 s=await ok(member);const opened=s.proposals.find(x=>x.id===p.id);assert.equal(opened.electorateCount,0);assert.equal(opened.eligible,false);
 assert((await call(member,{action:'vote',proposalId:p.id,choice:'yes'})).status>=400);
 assert((await call(owner,{action:'decideProposal',proposalId:p.id,approve:true,reason:''})).status>=400);
 await ok(owner,{action:'decideProposal',proposalId:p.id,approve:true,reason:'初期少人数のため意見を確認し、ガイド改善を進めます。'});
 assert.equal((await ok(owner)).proposals.find(x=>x.id===p.id).status,'approved');
 assert((await call(owner,{action:'openProposal',proposalId:p.id})).status>=400);
});

test('ordinary voting freezes electorate, prevents duplicate votes and enforces close time',async()=>{
 const extra=[];
 for(let i=0;i<4;i++){
  const u={id:'voter-'+i,email:'voter'+i+'@example.test'};extra.push(u);
  await ok(u,{action:'join',displayName:'投票者'+i,bio:'',ageBand:'adult',guardianConsentDeclared:false});
  const s=await ok(u);await ok(owner,{action:'verifyMember',memberId:s.member.id,guardianReviewed:false});
 }
 const ago=new Date(Date.now()-8*86400000).toISOString();
 await db.prepare('UPDATE members SET joined_at = ?').bind(ago).run();
 await ok(member,{action:'createProposal',title:'正式な投票の検証',body:'定足数と投票締切を実際のデータベースで検証します。',category:'改善提案',kind:'normal'});
 let s=await ok(owner);const p=s.proposals.find(x=>x.title==='正式な投票の検証');
 await ok(owner,{action:'openProposal',proposalId:p.id});
 s=await ok(owner);assert.equal(s.proposals.find(x=>x.id===p.id).electorateCount,7);
 const early=await call(owner,{action:'decideProposal',proposalId:p.id,approve:true,reason:'まだ締切前なので承認できないことの確認'});assert(early.status>=400);
 const duplicated=await Promise.all([0,1].map(()=>call(member,{action:'vote',proposalId:p.id,choice:'yes'})));
 assert.equal(duplicated.filter(r=>r.status===200).length,1);
 await ok(owner,{action:'vote',proposalId:p.id,choice:'yes'});
 await ok(extra[0],{action:'vote',proposalId:p.id,choice:'yes'});
 await ok(extra[1],{action:'vote',proposalId:p.id,choice:'no'});
 await ok(extra[2],{action:'vote',proposalId:p.id,choice:'abstain'});
 const late={id:'late-voter',email:'late@example.test'};
 await ok(late,{action:'join',displayName:'開始後の会員',bio:'',ageBand:'adult',guardianConsentDeclared:false});
 const lateState=await ok(late);await ok(owner,{action:'verifyMember',memberId:lateState.member.id,guardianReviewed:false});
 await db.prepare('UPDATE members SET joined_at = ? WHERE id = ?').bind(ago,lateState.member.id).run();
 assert((await call(late,{action:'vote',proposalId:p.id,choice:'yes'})).status>=400);
 assert.equal((await ok(owner)).proposals.find(x=>x.id===p.id).electorateCount,7);
 await db.prepare('UPDATE proposals SET closes_at = ? WHERE id = ?').bind(new Date(Date.now()-1000).toISOString(),p.id).run();
 assert((await call(extra[3],{action:'vote',proposalId:p.id,choice:'yes'})).status>=400);
 await ok(owner,{action:'decideProposal',proposalId:p.id,approve:true,reason:'成立条件と賛否結果を確認したので実行を承認します。'});
 const ended=(await ok(owner)).proposals.find(x=>x.id===p.id);assert.equal(ended.status,'approved');assert.equal(ended.yes,3);assert.equal(ended.no,1);assert.equal(ended.abstain,1);
});

test('expense records are owner-only and pause prevents member writes',async()=>{
 const e={action:'recordExpense',category:'operation',amount:1200,description:'検証用の運営費記録',spentAt:new Date().toISOString().slice(0,10)};
 assert.equal((await call(member,e)).status,403);await ok(owner,e);assert.equal((await ok(owner)).stats.expenseTotal,1200);
 await ok(owner,{action:'setPaused',paused:true,reason:'保守点検のため一時停止します。'});
 assert.equal((await ok(member)).settings.paused,true);
 assert((await call(member,{action:'submitContribution',title:'停止中の投稿',body:'停止中の投稿を拒否します。',category:'検証'})).status>=400);
 await ok(owner,{action:'setPaused',paused:false,reason:'保守点検を完了しました。'});
 assert.equal((await ok(member)).settings.paused,false);
});

// Each v2 scenario starts from an empty database; no production records are used.
async function reset() {
 for (const table of ['activity','votes','electorate','ledger','acquisition_awards','contributions','proposals','expenses']) await db.prepare(`DELETE FROM ${table}`).run();
 await db.prepare('UPDATE members SET referrer_id=NULL').run();
 await db.prepare('DELETE FROM members').run();
 await db.prepare('DELETE FROM settings').run();
 await ok(owner,{action:'join',displayName:'創設者',bio:'',ageBand:'adult',guardianConsentDeclared:false});
}
const user = name => ({id:'v2-'+name,email:name+'@example.test'});
async function join(who, referralCode) {
 await ok(who,{action:'join',displayName:who.id,bio:'',ageBand:'adult',guardianConsentDeclared:false,...(referralCode?{referralCode}:{})});
 return (await ok(who)).member;
}
async function verify(who) {
 const m=(await ok(who)).member;
 await ok(owner,{action:'verifyMember',memberId:m.id,guardianReviewed:false});
 return (await ok(who)).member;
}
async function contribute(who, amount) {
 const title='貢献 '+crypto.randomUUID();
 await ok(who,{action:'submitContribution',title,body:'境界条件の独立した検証のための活動記録です。',category:'検証'});
 const c=(await ok(who)).contributions.find(c=>c.title===title);
 return {action:'award',contributionId:c.id,amount,reason:'実際の活動内容を確認しました。',requestId:crypto.randomUUID()};
}
async function launch(at) {
 await ok(owner,{action:'startOperations'});
 if(at)await db.prepare('UPDATE settings SET launch_at=?').bind(at).run();
}
const isoAgo = days => new Date(Date.now()-days*86400000).toISOString();
const monthKey = at => new Date(new Date(at).getTime()+9*3600000).toISOString().slice(0,7);
async function seedContributions(amount, memberId, at) {
 const actor=(await ok(owner)).member.id;
 const n=Math.ceil(amount/100000),prefix=crypto.randomUUID();
 await db.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<?)
 INSERT INTO contributions(id,member_id,title,body,category,status,created_at)
 SELECT ?||x,?,'過去の実貢献','上限境界の既存台帳フィクスチャ','検証','recognized',? FROM n`).bind(n,prefix,memberId,at).run();
 await db.prepare(`INSERT INTO ledger(id,request_id,member_id,contribution_id,amount,reason,actor_id,created_at,month_key)
 SELECT id,id,member_id,id,CASE WHEN CAST(SUBSTR(id,?) AS INTEGER)=? THEN ? ELSE 100000 END,'過去の付与',?,?,? FROM contributions WHERE id LIKE ?`).bind(prefix.length+1,n,amount-(n-1)*100000,actor,at,monthKey(at),prefix+'%').run();
}
async function seedRank(rank,amount=100) {
 const id='rank-'+crypto.randomUUID(),at=isoAgo(50);
 await db.prepare(`INSERT INTO members(id,user_id,login_key,email,display_name,age_band,status,joined_at,verified_at,registration_number,joining_amount,referral_code)
 VALUES (?,?,?,?,'既存参加者','adult','active',?,?,?,?,?)`).bind(id,id,'key:'+id,id+'@example.test',at,at,rank,amount,crypto.randomUUID().replaceAll('-','').slice(0,16)).run();
 return id;
}
async function seedAcquisition(amount, at, paid=true) {
 // Aggregate fixture uses valid persisted reward amounts; it deliberately does not
 // replay tens of thousands of HTTP registrations to exercise the SQL budget guard.
 assert.equal(amount%500,0);
 const n=amount/500,prefix='seed-'+crypto.randomUUID(),actor=(await ok(owner)).member.id;
 await db.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<?)
 INSERT INTO members(id,user_id,login_key,email,display_name,age_band,status,joined_at,verified_at,registration_number,joining_amount)
 SELECT ?||x,?||x,'key:'||?||x,?||x||'@example.test','既存参加者','adult','active',?,?,10000+x,500 FROM n`).bind(n,prefix,prefix,prefix,prefix,at,at).run();
 if(paid)await db.prepare(`INSERT INTO acquisition_awards(id,member_id,referrer_id,joining_amount,referral_amount,actor_id,created_at,month_key)
 SELECT id,id,NULL,joining_amount,0,?,?,? FROM members WHERE id LIKE ?`).bind(actor,at,monthKey(at),prefix+'%').run();
}

test('all applicants under 18 need declared consent before registration and guardian review before approval',async()=>{
 await reset();
 for(const ageBand of ['13to16','17']){
  const applicant=user('minor-consent-'+ageBand);
  const payload={action:'join',displayName:'保護者同意の確認',bio:'',ageBand,guardianConsentDeclared:false};
  const refused=await call(applicant,payload);
  assert.equal(refused.status,400);assert.match(refused.data.error,/保護者の同意/);
  assert.equal(await db.prepare('SELECT id FROM members WHERE user_id=?').bind(applicant.id).first(),null);
  await ok(applicant,{...payload,guardianConsentDeclared:true});
  const pending=(await ok(applicant)).member;
  assert.equal(pending.status,'pending');assert.equal(pending.minimumAgeConfirmed,true);assert.equal(pending.ageBand,ageBand==='13to16'?'under17':'17');assert.equal(pending.guardianConsentDeclared,true);assert.equal(pending.consentStatus,'declared');
  assert.equal((await call(owner,{action:'verifyMember',memberId:pending.id,guardianReviewed:false})).status,400);
  assert.equal((await ok(applicant)).member.status,'pending');
  await ok(owner,{action:'verifyMember',memberId:pending.id,guardianReviewed:true});
  const approved=(await ok(applicant)).member;
  assert.equal(approved.status,'active');assert.equal(approved.consentStatus,'verified');
 }
 const adult=user('adult-without-consent');await join(adult);await verify(adult);
 assert.equal((await ok(adult)).member.consentStatus,'not_required');
});

test('under-13 and ambiguous legacy age bands cannot register even with guardian consent',async()=>{
 await reset();
 for(const ageBand of ['under13','under17'])for(const guardianConsentDeclared of [false,true]){
  const applicant=user(ageBand+'-'+guardianConsentDeclared);
  const denied=await call(applicant,{action:'join',displayName:'年齢条件の確認',bio:'',ageBand,guardianConsentDeclared});
  assert.equal(denied.status,400);
  assert.equal(await db.prepare('SELECT id FROM members WHERE user_id=?').bind(applicant.id).first(),null);
 }
});

test('legacy age review preserves membership and rewards while blocking unconfirmed participation',async()=>{
 await reset();await launch();
 const applicant=user('legacy-active'),other=user('legacy-new-referral');
 await ok(applicant,{action:'join',displayName:'旧区分の参加者',bio:'',ageBand:'13to16',guardianConsentDeclared:true});
 const pending=(await ok(applicant)).member;
 await ok(owner,{action:'verifyMember',memberId:pending.id,guardianReviewed:true});
 const original=(await ok(applicant)).member;
 const grant=await contribute(applicant,10);
 await db.prepare('UPDATE members SET joined_at=?').bind(isoAgo(8)).run();
 await ok(owner,{action:'createProposal',title:'旧区分の投票条件',body:'年齢確認前後の投票資格を確認するための提案です。',category:'改善提案',kind:'normal'});
 const proposal=(await ok(owner)).proposals.find(p=>p.title==='旧区分の投票条件');
 await ok(owner,{action:'openProposal',proposalId:proposal.id});
 assert.equal((await ok(applicant)).proposals.find(p=>p.id===proposal.id).eligible,true);
 // A pre-policy under17 record did not establish a minimum age.
 await db.prepare('UPDATE members SET minimum_age_confirmed=0 WHERE id=?').bind(original.id).run();
 const legacy=(await ok(applicant)).member;assert.equal(legacy.minimumAgeConfirmed,false);assert.equal(legacy.status,'active');
 assert.equal((await ok(applicant)).proposals.find(p=>p.id===proposal.id).eligible,false);
 const post={action:'submitContribution',title:'年齢未確認の投稿',body:'年齢を再確認する前の投稿を拒否するテストです。',category:'検証'};
 assert.equal((await call(applicant,post)).status,403);
 assert.equal((await call(applicant,{action:'createProposal',title:'年齢未確認の提案',body:'年齢を再確認する前の提案を拒否するテストです。',category:'改善提案',kind:'normal'})).status,403);
 assert.equal((await call(applicant,{action:'vote',proposalId:proposal.id,choice:'yes'})).status,403);
 assert.equal((await call(other,{action:'join',displayName:'紹介先',bio:'',ageBand:'adult',guardianConsentDeclared:false,referralCode:original.referralCode})).status,400);
 assert.equal((await call(owner,grant)).status,409);
 const review={action:'verifyMember',memberId:original.id,guardianReviewed:true};
 assert.equal((await call(applicant,{...review,minimumAgeReviewed:true})).status,403);
 assert.equal((await call(owner,review)).status,400);
 assert.equal((await call(owner,{...review,minimumAgeReviewed:false})).status,400);
 assert.equal((await call(owner,{...review,minimumAgeReviewed:true,guardianReviewed:false})).status,400);
 const results=await Promise.all([0,1].map(()=>call(owner,{...review,minimumAgeReviewed:true})));
 assert.equal(results.filter(r=>r.status===200).length,1);assert(results.every(r=>[200,409].includes(r.status)));
 const approved=(await ok(applicant)).member;
 assert.equal(approved.minimumAgeConfirmed,true);assert.equal(approved.consentStatus,'verified');
 for(const field of ['registrationNumber','joiningAmount','referralCode','balance','verifiedAt'])assert.equal(approved[field],original[field],field);
 assert.equal((await db.prepare('SELECT COUNT(*) n FROM acquisition_awards WHERE member_id=?').bind(original.id).first()).n,1);
 assert.equal((await call(owner,{...review,minimumAgeReviewed:true})).status,409);
 await ok(applicant,post);await ok(applicant,{action:'vote',proposalId:proposal.id,choice:'yes'});await ok(owner,grant);
 assert.equal((await ok(applicant)).member.balance,510);
 const publicState=await ok(null);assert(!JSON.stringify(publicState).includes('minimumAgeConfirmed'));
 // The old 17/adult bands already prove the minimum without rewriting history.
 await db.prepare("UPDATE members SET minimum_age_confirmed=0,age_band='17' WHERE id=?").bind(original.id).run();
 assert.equal((await ok(applicant)).member.minimumAgeConfirmed,true);
 await db.prepare("UPDATE members SET minimum_age_confirmed=0 WHERE age_band='adult'").run();
 assert.equal((await ok(owner)).member.minimumAgeConfirmed,true);
});

test('legacy pending applicants need minimum-age and guardian review and suspended records stay suspended',async()=>{
 await reset();await launch();
 const applicant=user('legacy-pending');
 await ok(applicant,{action:'join',displayName:'旧区分の確認待ち',bio:'',ageBand:'13to16',guardianConsentDeclared:true});
 const pending=(await ok(applicant)).member;
 await db.prepare('UPDATE members SET minimum_age_confirmed=0 WHERE id=?').bind(pending.id).run();
 const review={action:'verifyMember',memberId:pending.id,guardianReviewed:true};
 assert.equal((await call(owner,review)).status,400);
 assert.equal((await ok(applicant)).member.registrationNumber,null);
 await ok(owner,{...review,minimumAgeReviewed:true});
 const approved=(await ok(applicant)).member;
 assert.equal(approved.minimumAgeConfirmed,true);assert.equal(approved.status,'active');assert.equal(approved.registrationNumber,1);assert.equal(approved.balance,500);
 await db.prepare("UPDATE members SET minimum_age_confirmed=0,status='suspended' WHERE id=?").bind(pending.id).run();
 assert.equal((await call(owner,{...review,minimumAgeReviewed:true})).status,409);
 assert.equal((await ok(applicant)).member.status,'suspended');
});

test('participation and direct referral rewards settle once, without exposing referral links',async()=>{
 await reset();await launch();
 const a=user('ref-a'),b=user('ref-b'),c=user('ref-c');
 await join(a);const am=await verify(a);assert.equal(am.registrationNumber,1);assert.equal(am.joiningAmount,500);assert.equal(am.balance,500);assert.match(am.referralCode,/^[a-f0-9]{16}$/);
 await join(b,am.referralCode.toUpperCase());const bm=await verify(b);
 assert.equal(bm.balance,500);assert.equal((await ok(a)).member.balance,550);assert.equal((await ok(a)).member.referralCount,1);
 await join(c,bm.referralCode);await verify(c);
 assert.equal((await ok(a)).member.balance,550);assert.equal((await ok(b)).member.balance,550);
 await Promise.all([0,1].map(()=>ok(owner,{action:'settleOnboarding',memberId:bm.id})));
 assert.equal((await ok(b)).member.balance,550);
 const pub=await ok(null);assert.equal(pub.stats.awardedTotal,1600);
 for(const secret of [am.referralCode,bm.referralCode,'referrerName','referralCode',a.email])assert(!JSON.stringify(pub).includes(secret));
 const joining=pub.ledger.filter(l=>l.kind==='joining'),referrals=pub.ledger.filter(l=>l.kind==='referral');
 assert.equal(joining.length,3);assert.equal(referrals.length,2);
 const suffix=id=>id.slice(id.indexOf(':')+1);
 assert(!joining.some(j=>referrals.some(r=>suffix(j.id)===suffix(r.id))));
 assert.equal((await call(a,{action:'settleOnboarding',memberId:bm.id})).status,403);
});

test('unknown, founder, pending and suspended inviter codes are refused, and registration is immutable',async()=>{
 await reset();await launch();
 const candidate=user('invalid-ref');
 const payload={action:'join',displayName:'申込者',bio:'',ageBand:'adult',guardianConsentDeclared:false};
 assert((await call(candidate,{...payload,referralCode:'deadbeefdeadbeef'})).status>=400);
 const founder=(await ok(owner)).member;assert.equal(founder.onboardingStatus,'not_applicable');assert.equal(founder.registrationNumber,null);
 await db.prepare('UPDATE members SET referral_code=? WHERE id=?').bind('aaaaaaaaaaaaaaaa',founder.id).run();
 assert((await call(candidate,{...payload,referralCode:'aaaaaaaaaaaaaaaa'})).status>=400);
 const a=user('pending-inviter');await join(a);const pending=(await ok(a)).member;
 await db.prepare('UPDATE members SET referral_code=? WHERE id=?').bind('bbbbbbbbbbbbbbbb',pending.id).run();
 assert((await call(candidate,{...payload,referralCode:'bbbbbbbbbbbbbbbb'})).status>=400);
 const am=await verify(a);await db.prepare("UPDATE members SET status='suspended' WHERE id=?").bind(am.id).run();
 assert((await call(candidate,{...payload,referralCode:am.referralCode})).status>=400);
 await db.prepare("UPDATE members SET status='active' WHERE id=?").bind(am.id).run();
 const duplicate={id:'different-id',email:a.email};assert((await call(duplicate,{...payload,referralCode:am.referralCode})).status>=400);
 await join(candidate,am.referralCode);
 assert.equal((await call(candidate,{...payload,referralCode:''})).status,409);
 assert.equal((await ok(candidate)).member.referrerName,am.displayName);
});

test('verified order fixes ranks across concurrent approvals and tier boundaries',async()=>{
 await reset();await launch();
 const first=user('first-rank');await join(first);assert.equal((await ok(first)).member.registrationNumber,null);assert.equal((await verify(first)).registrationNumber,1);
 await seedRank(98,500);
 const users=[user('rank99'),user('rank100'),user('rank101')];for(const u of users)await join(u);
 const results=await Promise.all([verify(users[1]),verify(users[0])]);assert.deepEqual(results.map(m=>m.registrationNumber).sort((a,b)=>a-b),[99,100]);assert(results.every(m=>m.joiningAmount===500));
 assert.equal((await verify(users[2])).joiningAmount,300);
 await seedRank(999,300);
 for(const [label,rank,amount] of [['rank1000',1000,300],['rank1001',1001,100]]){
  const u=user(label);await join(u);const m=await verify(u);assert.equal(m.registrationNumber,rank);assert.equal(m.joiningAmount,amount);
  assert.equal((await call(owner,{action:'verifyMember',memberId:m.id,guardianReviewed:false})).status,409);
  assert.equal((await ok(u)).member.registrationNumber,rank);
 }
});

test('prelaunch and paused approvals reserve entitlements until an idempotent owner settlement',async()=>{
 await reset();const a=user('prelaunch'),b=user('paused');await join(a);const am=await verify(a);
 assert.equal(am.balance,0);assert.equal(am.joiningAmount,500);assert.equal(am.onboardingStatus,'pending');
 assert.equal((await ok(owner)).rewards.acquisitionCommitted,500);
 await launch();await join(b);await ok(owner,{action:'setPaused',paused:true,reason:'保守点検のため停止します。'});
 const bm=await verify(b);assert.equal(bm.status,'active');assert.equal(bm.balance,0);
 await call(owner,{action:'settleOnboarding',memberId:am.id});assert.equal((await ok(a)).member.balance,0);
 await ok(owner,{action:'setPaused',paused:false,reason:'点検完了のため再開します。'});
 await Promise.all([am,am,bm].map(m=>ok(owner,{action:'settleOnboarding',memberId:m.id})));
 const s=await ok(owner);assert.equal(s.rewards.acquisitionTotal,1000);assert.equal(s.rewards.acquisitionPending,0);assert.equal(s.rewards.pendingOnboardingCount,0);
 assert.equal((await ok(a)).member.registrationNumber,1);
 const c=user('suspended-after-verification');await join(c,am.referralCode);
 await ok(owner,{action:'setPaused',paused:true,reason:'確定済み紹介の保留を検証します。'});
 const cm=await verify(c);
 await db.prepare("UPDATE members SET status='suspended' WHERE id=?").bind(am.id).run();
 await ok(owner,{action:'setPaused',paused:false,reason:'紹介者状態の確認を再開します。'});
 assert.equal((await call(owner,{action:'settleOnboarding',memberId:cm.id})).status,409);
 let reserved=await ok(owner);assert.equal(reserved.rewards.acquisitionTotal,1000);assert.equal(reserved.rewards.acquisitionCommitted,1550);
 assert.equal((await ok(c)).member.balance,0);
 await db.prepare("UPDATE members SET status='active' WHERE id=?").bind(am.id).run();
 await ok(owner,{action:'settleOnboarding',memberId:cm.id});
 reserved=await ok(owner);assert.equal(reserved.rewards.acquisitionTotal,1550);assert.equal(reserved.rewards.acquisitionPending,0);
 assert.equal((await ok(c)).member.balance,500);assert.equal((await ok(a)).member.balance,550);
});

test('contribution and referral settlement compete for one combined monthly allowance atomically',async()=>{
 await reset();await launch();const a=user('monthly-a'),b=user('monthly-b');await join(a);const am=await verify(a);
 await seedContributions(998950,am.id,new Date().toISOString());
 await join(b,am.referralCode);await ok(owner,{action:'setPaused',paused:true,reason:'同時更新の検証準備です。'});const bm=await verify(b);
 await ok(owner,{action:'setPaused',paused:false,reason:'同時更新の検証を開始します。'});
 const grant=await contribute(a,550);
 const responses=await Promise.all([call(owner,grant),call(owner,{action:'settleOnboarding',memberId:bm.id})]);
 assert(responses.every(r=>[200,409].includes(r.status)));
 const s=await ok(owner);assert.equal(s.stats.awardedMonth,1000000);
 const paid=(await ok(b)).member.onboardingStatus==='credited';
 assert.equal(s.rewards.acquisitionTotal,paid?1050:500);
 assert.equal(s.rewards.contributionTotal,paid?998950:999500);
 assert.equal(s.rewards.acquisitionCommitted,1050);
});

test('first-year acquisition ceiling defers a fixed entitlement without consuming the contribution budget',async()=>{
 await reset();await launch(isoAgo(100));await seedAcquisition(1999500,isoAgo(40));
 const a=user('year-acq-a'),b=user('year-acq-b');await join(a);const am=await verify(a);
 // Fixture uses historical ranks beyond 1000, so the current reward is 100.
 assert.equal(am.joiningAmount,100);assert.equal(am.balance,100);
 await seedContributions(400,am.id,new Date().toISOString());
 for(let i=0;i<4;i++){const u=user('year-fill-'+i);await join(u);await verify(u);}
 assert.equal((await ok(owner)).rewards.acquisitionFirstYear,2000000);
 await join(b);const bm=await verify(b);assert.equal(bm.onboardingStatus,'pending');assert.equal(bm.balance,0);assert.equal(bm.joiningAmount,100);
 const s=await ok(owner);assert.equal(s.rewards.contributionFirstYear,400);assert.equal(s.rewards.firstYearTotal,2000400);assert.equal(s.rewards.acquisitionPending,100);
 await db.prepare('UPDATE settings SET launch_at=?').bind(isoAgo(400)).run();await ok(owner,{action:'settleOnboarding',memberId:bm.id});assert.equal((await ok(b)).member.balance,100);
});

test('first-year contribution ceiling cannot consume the acquisition allocation',async()=>{
 await reset();await launch(isoAgo(100));const a=user('year-contrib');await join(a);const am=await verify(a);
 await seedContributions(7999999,am.id,isoAgo(40));
 await ok(owner,await contribute(a,1));assert.equal((await ok(owner)).rewards.contributionFirstYear,8000000);
 assert.equal((await call(owner,await contribute(a,1))).status,409);
 const b=user('year-still-join');await join(b);assert.equal((await verify(b)).balance,500);
 assert.equal((await ok(owner)).rewards.firstYearTotal,8001000);
});

test('lifetime contribution ceiling excludes participant adjustment reserves',async()=>{
 await reset();await launch(isoAgo(400));const a=user('lifetime-contrib');await join(a);const am=await verify(a);
 await seedContributions(199999999,am.id,isoAgo(40));await ok(owner,await contribute(a,1));
 assert.equal((await ok(owner)).rewards.contributionTotal,200000000);
 assert.equal((await call(owner,await contribute(a,1))).status,409);
});

test('lifetime acquisition reservation includes unpaid rewards and blocks concurrent overcommit',async()=>{
 await reset();await seedAcquisition(19999500,isoAgo(40),false);
 // A paid historical reward and the unpaid entitlements reserve the same finite pool.
 const actor=(await ok(owner)).member.id;
 await db.prepare("INSERT INTO acquisition_awards(id,member_id,joining_amount,referral_amount,actor_id,created_at,month_key) SELECT id,id,joining_amount,0,?,?,? FROM members WHERE registration_number IS NOT NULL LIMIT 1").bind(actor,isoAgo(40),monthKey(isoAgo(40))).run();
 let s=await ok(owner);assert.equal(s.rewards.acquisitionTotal,500);assert.equal(s.rewards.acquisitionCommitted,19999500);assert.equal(s.rewards.reviewDue,true);
 const people=[];for(let i=0;i<8;i++){const u=user('reservation-'+i);const m=await join(u);people.push({u,m});}
 const results=await Promise.all(people.map(({m})=>call(owner,{action:'verifyMember',memberId:m.id,guardianReviewed:false})));
 assert.equal(results.filter(r=>r.status===200).length,5);assert.equal(results.filter(r=>r.status===409).length,3);
 s=await ok(owner);assert.equal(s.rewards.acquisitionCommitted,20000000);assert.equal(s.rewards.acquisitionTotal,500);
 const denied=people[results.findIndex(r=>r.status===409)];assert.equal((await ok(denied.u)).member.status,'pending');assert.equal((await ok(denied.u)).member.registrationNumber,null);
 await join(user('application-after-cap')); // Registration stays open even at the reward ceiling.
});

test('acquisition paid history and annual anniversary trigger review without changing rewards',async()=>{
 await reset();await launch(isoAgo(400));const a=user('annual-review');await join(a);const am=await verify(a);
 let s=await ok(owner);assert.equal(s.rewards.reviewDue,true);assert(s.rewards.annualReviewAt);assert(s.rewards.reviewReasons.length>0);
 await seedAcquisition(14000000,isoAgo(40));
 s=await ok(owner);assert.equal(s.rewards.acquisitionTotal,14000500);assert.equal(s.rewards.acquisitionCommitted,14000500);assert.equal(s.rewards.reviewDue,true);
 assert.equal((await ok(a)).member.joiningAmount,am.joiningAmount);
});

test('migration preserves legacy contributions and assigns deterministic non-founder ranks without issuing rewards',async()=>{
 const legacy=new Miniflare({modules:true,script:'export default {fetch(){return new Response("ok")}}',compatibilityDate:'2026-05-15',d1Databases:['DB'],cf:false});
 try{
  const old=await legacy.getD1Database('DB');
  const files=(await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort();
  await old.batch((await readFile('drizzle/'+files[0],'utf8')).split('--> statement-breakpoint').filter(sql=>sql.trim()).map(sql=>old.prepare(sql.trim())));
  for(const [id,founder,verified] of [['owner',1,'2026-01-01T00:00:00.000Z'],['member-b',0,'2026-01-03T00:00:00.000Z'],['member-a',0,'2026-01-02T00:00:00.000Z'],['member-c',0,'2026-01-04T00:00:00.000Z'],['pending',0,null]]){
   await old.prepare("INSERT INTO members(id,user_id,email,display_name,age_band,is_founder,status,joined_at,verified_at) VALUES(?,?,?,?,'adult',?,?,?,?)").bind(id,id,id+'@example.test',id,founder,verified?'active':'pending','2026-01-01T00:00:00.000Z',verified).run();
  }
  await old.prepare("UPDATE members SET status='suspended' WHERE id='member-c'").run();
  await old.prepare("UPDATE members SET age_band='under17' WHERE id='member-a'").run();
  await old.prepare("UPDATE members SET age_band='17' WHERE id='member-b'").run();
  await old.prepare("INSERT INTO contributions(id,member_id,title,body,category,status,created_at) VALUES('old-c','member-a','過去の活動','過去の活動記録です','検証','recognized','2026-01-05T00:00:00.000Z')").run();
  await old.prepare("INSERT INTO ledger(id,request_id,member_id,contribution_id,amount,reason,actor_id,created_at,month_key) VALUES('old-l','old-r','member-a','old-c',1200,'過去の付与','owner','2026-01-05T00:00:00.000Z','2026-01')").run();
  for(const file of files.slice(1))await old.batch((await readFile('drizzle/'+file,'utf8')).split('--> statement-breakpoint').filter(sql=>sql.trim()).map(sql=>old.prepare(sql.trim())));
  const migrated=(await old.prepare('SELECT * FROM members ORDER BY id').all()).results;
  assert.equal(migrated.find(m=>m.id==='member-a').registration_number,1);assert.equal(migrated.find(m=>m.id==='member-b').registration_number,2);
  assert.equal(migrated.find(m=>m.id==='member-c').registration_number,3);assert.equal(migrated.find(m=>m.id==='member-c').status,'suspended');
  assert.equal(migrated.find(m=>m.id==='owner').registration_number,null);assert.equal(migrated.find(m=>m.id==='pending').registration_number,null);
  assert.equal(migrated.find(m=>m.id==='member-a').joining_amount,500);
  assert.equal(migrated.find(m=>m.id==='member-a').age_band,'under17');assert.equal(migrated.find(m=>m.id==='member-b').age_band,'17');
  assert(migrated.every(m=>m.minimum_age_confirmed===0)); // Schema migration does not invent confirmations or rewrite historical records.
  assert.equal((await old.prepare('SELECT SUM(amount) total FROM ledger').first()).total,1200);
  assert.equal((await old.prepare('SELECT COUNT(*) n FROM acquisition_awards').first()).n,0);
 }finally{await legacy.dispose();}
});
