import {portalUser,verifyPortalMutation} from '../lib/auth.mjs';
import {additionalLiveOwnerIds} from '../lib/owner-workspace-access.mjs';
import {masteringRuntimeConfig} from '../lib/mastering-config.mjs';
import {masteringDb} from '../lib/mastering-db.mjs';
import {createMemberR2Storage,r2Config} from '../lib/member-r2-storage.mjs';
import {memberSongDelivery} from '../lib/member-song-delivery.mjs';

const json=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});
function configFromRuntime(){
 const {mode}=masteringRuntimeConfig();
 if(!['test','live'].includes(mode))return {enabled:false};
 const get=k=>Netlify.env.get(k), prefix='MIX_MASTER_'+mode.toUpperCase()+'_';
 return {mode,enabled:get(prefix+'DELIVERY_API_ENABLED')==='true',ownerId:get(prefix+'STAFF_OWNER_ID'),additionalOwnerIds:mode==='live'?additionalLiveOwnerIds(get):[]};
}
export function memberSongDeliveryHandler({settings=configFromRuntime,identity=portalUser,verify=verifyPortalMutation,db=masteringDb,r2=mode=>createMemberR2Storage(r2Config(mode,k=>Netlify.env.get(k)),{namespace:'delivery'})}={}){
 return async request=>{
  if(request.method!=='POST')return json(405,{error:'Method not allowed.'});
  try{
   verify(request);
   const user=await identity();
   if(!user?.id)return json(401,{error:'Sign in to access your deliveries.'});
   const s=settings();
   if(!s.enabled||!['test','live'].includes(s.mode))return json(503,{error:'Member delivery is unavailable.'});
   if(Number(request.headers.get('content-length'))>4096)return json(413,{error:'Request too large.'});
   const raw=await request.text();
   if(Buffer.byteLength(raw)>4096)return json(413,{error:'Request too large.'});
   let body;try{body=JSON.parse(raw);}catch{return json(400,{error:'Invalid JSON.'});}
   if(!body||typeof body!=='object'||Array.isArray(body))return json(400,{error:'A JSON object is required.'});
   const canDeliver=user.id===s.ownerId||(s.mode==='live'&&s.additionalOwnerIds?.includes(user.id));
   if(['reserve','publish'].includes(body.action)&&!canDeliver)return json(403,{error:'Only the studio owner can deliver audio.'});
   return json(200,await memberSongDelivery(db(s.mode),{mode:s.mode,userId:user.id,ownerId:canDeliver?user.id:null,storage:r2(s.mode),body}));
  }catch(e){
   if([400,401,403,404,409,422].includes(e.statusCode))return json(e.statusCode,{error:e.message});
   console.error('member-song-delivery-unavailable',{code:e.code||'unknown'});
   return json(503,{error:'Member delivery is temporarily unavailable.'});
  }
 };
}
export default memberSongDeliveryHandler();
export const config={path:'/api/member-song-delivery',rateLimit:{action:'rate_limit',aggregateBy:['domain','ip'],windowSize:60,windowLimit:30}};
