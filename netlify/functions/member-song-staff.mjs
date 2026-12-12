import {portalUser,verifyPortalMutation} from '../lib/auth.mjs';
import {additionalLiveOwnerIds} from '../lib/owner-workspace-access.mjs';
import {masteringDb} from '../lib/mastering-db.mjs';
import {masteringRuntimeConfig} from '../lib/mastering-config.mjs';
import {r2Config,createMemberR2Storage} from '../lib/member-r2-storage.mjs';
import {memberSongStaffQueue,memberSongStaffSource,memberSongStaffStart} from '../lib/member-song-staff-store.mjs';
const json=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store','referrer-policy':'no-referrer'}});
const env=k=>Netlify.env.get(k);
export function resolveMemberSongStaff(mode,env){
 const prefix=['test','live'].includes(mode)?'MIX_MASTER_'+mode.toUpperCase()+'_':null;
 const ownerId=prefix?String(env(prefix+'STAFF_OWNER_ID')||'').trim():'';
 return {mode,ownerId,additionalOwnerIds:mode==='live'?additionalLiveOwnerIds(env):[],enabled:Boolean(ownerId&&ownerId.length<=160&&env(prefix+'STAFF_API_ENABLED')==='true')};
}
const settings=()=>resolveMemberSongStaff(masteringRuntimeConfig().mode,env);
const r2=mode=>createMemberR2Storage(r2Config(mode,env));

export function memberSongStaffHandler({getSettings=settings,identity=portalUser,verifyOrigin=verifyPortalMutation,db=masteringDb,storage=r2}={}){
 return async request=>{
  if(!['GET','POST'].includes(request.method))return json(405,{error:'Method not allowed.'});
  try{
   if(request.method==='POST')verifyOrigin(request);
   const owner=await identity();
   if(!owner?.id)return json(401,{error:'Sign in to access member projects.'});
   const c=getSettings();
   if(!c.enabled||!['test','live'].includes(c.mode))return json(503,{error:'Member production queue unavailable.'});
   // Exact Identity owner only. Generic admin, staff role, and verified-email
   // aliases never grant visibility or R2 signing access.
   if(owner.id!==c.ownerId&&!(c.mode==='live'&&c.additionalOwnerIds?.includes(owner.id)))return json(403,{error:'The studio owner is required.'});
   if(request.method==='GET'){
    const input=new URL(request.url).searchParams;
    const raw=input.get('offset');
    if(raw!==null&&!/^\d{1,6}$/.test(raw))return json(400,{error:'Invalid work queue page.'});
    const view=input.get('view')??'active',offset=Number(raw??0);
    if(!['active','history'].includes(view)||offset>100000)return json(400,{error:'Invalid work queue page.'});
    return json(200,await memberSongStaffQueue(db(c.mode),c.mode,{view,offset}));
   }
   if(Number(request.headers.get('content-length'))>8192)return json(413,{error:'Request too large.'});
   const text=await request.text();
   if(Buffer.byteLength(text)>8192)return json(413,{error:'Request too large.'});
   let body;
   try{body=JSON.parse(text);}catch{return json(400,{error:'Invalid JSON.'});}
   const {action,project_id:projectId,file_id:fileId,request_id:requestId}=body||{};
   if(action==='source_download')return json(200,await memberSongStaffSource(db(c.mode),{mode:c.mode,projectId,fileId,makeStorage:storage}));
   if(['start_mix','start_master'].includes(action))return json(200,await memberSongStaffStart(db(c.mode),{mode:c.mode,projectId,action,requestId,ownerId:owner.id}));
   return json(400,{error:'Unsupported member project action.'});
  }catch(e){
   if([400,401,403,404,409,422].includes(e.statusCode))return json(e.statusCode,{error:e.message});
   console.error('member-song-staff-unavailable',{code:e.code||'unknown'});
   return json(503,{error:'Member production queue temporarily unavailable.'});
  }
 };
}
export default memberSongStaffHandler();
export const config={path:'/api/member-song-staff',rateLimit:{action:'rate_limit',aggregateBy:['domain','ip'],windowSize:60,windowLimit:30}};
