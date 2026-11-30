import { env } from 'cloudflare:workers';
import { handleAuthRequest, type AuthEnvironment } from '@/lib/auth-service';

export const dynamic = 'force-dynamic';
const runtime = env as typeof env & AuthEnvironment;
async function handle(request: Request) {
  if (!runtime.DB) return new Response(JSON.stringify({error:'ログインの準備が完了していません。',code:'unavailable'}),{status:503,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}});
  return handleAuthRequest(request,runtime.DB,runtime);
}
export const GET = handle;
export const POST = handle;
