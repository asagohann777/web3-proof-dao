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
 mf=new Miniflare({modules:true,script:built.outputFiles[0].text,compatibilityDate:'2026-05-15',compatibilityFlags:['nodejs_compat'],d1Databases:['DB'],bindings:{DAO_OWNER_EMAIL:owner.email}});
 db=await mf.getD1Database('DB');
 for(const file of (await readdir('drizzle')).filter(f=>f.endsWith('.sql')).sort()){
  for(const sql of (await readFile('drizzle/'+file,'utf8')).split('--> statement-breakpoint')) if(sql.trim())await db.prepare(sql.trim()).run();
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
 await ok(minor,{action:'join',displayName:'未成年テスト',bio:'',ageBand:'under17',guardianConsentDeclared:true});
 const minorState=await ok(minor);
 const badReview=await call(owner,{action:'verifyMember',memberId:minorState.member.id,guardianReviewed:false});assert(badReview.status>=400);
 await ok(owner,{action:'verifyMember',memberId:minorState.member.id,guardianReviewed:true});
 const pub=await ok(null);assert(!JSON.stringify(pub).includes('guardianConsentDeclared'));assert(!JSON.stringify(pub).includes('ageBand'));assert(!JSON.stringify(pub).includes(minor.email));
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
