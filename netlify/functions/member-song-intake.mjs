import {portalUser,verifyPortalMutation} from '../lib/auth.mjs';
import {createMemberR2Storage,r2Config} from '../lib/member-r2-storage.mjs';
import {masteringDb} from '../lib/mastering-db.mjs';
import {memberSongConfig,memberSongStorage} from '../lib/member-song-storage.mjs';
import {listMemberSongs,memberSongMutation,settleSongRequestClosure} from '../lib/member-song-intake.mjs';
const response=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});
const maxBodyBytes=8192;

export function createMemberSongIntakeHandler({settings=memberSongConfig,getIdentity=portalUser,verifyOrigin=verifyPortalMutation,db=masteringDb,makeStorage=memberSongStorage,makeR2Storage=mode=>createMemberR2Storage(r2Config(mode,k=>Netlify.env.get(k)))}={}){
 return async(request)=>{
  if(!['GET','POST'].includes(request.method))return response(405,{error:'Method not allowed.'});
  try{
   if(request.method==='POST')verifyOrigin(request);
   const identity=await getIdentity();
   if(!identity?.id)return response(401,{error:'Sign in to manage member songs.'});
   const {mode,enabled,provider}=settings();
   if(!enabled||!['test','live'].includes(mode))return response(503,{error:'Member song intake is not available yet.'});
   if(request.method==='GET')return response(200,{...(await listMemberSongs(db(mode),mode,identity.id)),provider:provider==='r2'?'r2':'dropbox'});
   if(Number(request.headers.get('content-length'))>maxBodyBytes)return response(413,{error:'Request too large.'});
   const text=await request.text();
   if(Buffer.byteLength(text)>maxBodyBytes)return response(413,{error:'Request too large.'});
   let body;
   try{body=JSON.parse(text);}catch{return response(400,{error:'Invalid JSON.'})}
   if(!body||typeof body!=='object'||Array.isArray(body))return response(400,{error:'A JSON object is required.'});
   const result=await memberSongMutation(db(mode),{mode,userId:identity.id,body,makeStorage,makeR2Storage:provider==='r2'?makeR2Storage:undefined,ensureClosed:(d,row)=>settleSongRequestClosure(d,row,makeStorage)});
   return response(result.status,result.body);
  }catch(e){
   if([400,401,403,404,409,422].includes(e.statusCode))return response(e.statusCode,{error:e.message});
   console.error('member-song-intake-unavailable',{code:e.code||'unknown'});
   return response(503,{error:'Member song intake is temporarily unavailable.'});
  }
 };
}
export default createMemberSongIntakeHandler();
export const config={path:'/api/member-song-intake',rateLimit:{action:'rate_limit',aggregateBy:['domain','ip'],windowSize:60,windowLimit:30}};
