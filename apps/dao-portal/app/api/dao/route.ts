import { env } from 'cloudflare:workers';
import { DaoError, getDaoState, performDaoAction, type Identity } from '@/lib/dao-service';

export const dynamic = 'force-dynamic';
const runtime = env as typeof env & { DAO_OWNER_EMAIL?: string };
const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Vary': 'Cookie', 'X-Content-Type-Options': 'nosniff' };
function reply(data: unknown, status = 200) { return new Response(JSON.stringify(data), { status, headers }); }
async function readBoundedBody(request: Request): Promise<string> {
  if(!request.body)return '';
  const reader=request.body.getReader(),chunks:Uint8Array[]=[];
  let total=0;
  while(true){
    const {done,value}=await reader.read();
    if(done)break;
    total+=value.byteLength;
    if(total>24000){await reader.cancel();throw new DaoError('送信内容が長すぎます。',413);}
    chunks.push(value);
  }
  const joined=new Uint8Array(total);
  let offset=0;
  for(const chunk of chunks){joined.set(chunk,offset);offset+=chunk.byteLength;}
  return new TextDecoder().decode(joined);
}
function identity(request: Request): Identity {
  const userId=request.headers.get('oai-authenticated-user-id');
  const email=request.headers.get('oai-authenticated-user-email');
  return userId && email ? {userId,email} : null;
}
function fail(error: unknown) {
  if(error instanceof DaoError)return reply({error:error.message},error.status);
  // Do not return private database, identity, SQL, or environment details to clients.
  if(error instanceof Error && /UNIQUE constraint failed/.test(error.message))return reply({error:'同じ内容がすでに登録されています。画面を更新してご確認ください。'},409);
  console.error('DAO request failed', error instanceof Error ? error.name : 'unknown');
  return reply({error:'記録の読み書きに失敗しました。時間を置いて再度お試しください。'},500);
}
export async function GET(request: Request) {
  try {
    if(!runtime.DB)return reply({error:'データベースの準備が完了していません。'},503);
    return reply(await getDaoState(runtime.DB,identity(request),runtime.DAO_OWNER_EMAIL));
  } catch(e) { return fail(e); }
}
export async function POST(request: Request) {
  try {
    if(!runtime.DB)return reply({error:'データベースの準備が完了していません。'},503);
    const origin=request.headers.get('origin');
    if(!origin || origin!==new URL(request.url).origin)return reply({error:'この画面から操作してください。'},403);
    if(!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))return reply({error:'JSON形式で送信してください。'},415);
    const declaredLength=Number(request.headers.get('content-length')??0);
    if(declaredLength>24000)return reply({error:'送信内容が長すぎます。'},413);
    const text=await readBoundedBody(request);
    let body:unknown;
    try{body=JSON.parse(text);}catch{return reply({error:'送信内容を読み取れませんでした。'},400);}
    return reply(await performDaoAction(runtime.DB,identity(request),runtime.DAO_OWNER_EMAIL,body));
  } catch(e) { return fail(e); }
}
