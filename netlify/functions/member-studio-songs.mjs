import {portalUser,verifyPortalMutation} from '../lib/auth.mjs';
import {masteringDb} from '../lib/mastering-db.mjs';
import {createMemberR2Storage,r2Config} from '../lib/member-r2-storage.mjs';
import {studioRequestRuntime} from './member-studio-requests.mjs';
import {listStudioSongs,registerStudioSong,studioSongFiles} from '../lib/member-studio-song-delivery.mjs';

const json=(status,body)=>Response.json(body,{status,headers:{'cache-control':'private, no-store'}});
const fields={register:['sessionId','title','attested'],files:['workId'],reserve:['workId','stage','name','size','requestId'],publish:['workId','fileId'],
 download:['workId','fileId'],approve_mix:['workId','fileId']};
const defaultConfig=()=>{const s=studioRequestRuntime();return {...s,songsEnabled:s.enabled&&Netlify.env.get('STUDIO_MEMBER_'+s.mode.toUpperCase()+'_SONG_DELIVERY_ENABLED')==='true'};};
async function parse(request){
 if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'')||!request.body)return null;
 const reader=request.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
 let total=0,text='';
 try{for(;;){
  const {value,done}=await reader.read();if(done)break;
  if((total+=value.byteLength)>4096){await reader.cancel();return null;}
  text+=decoder.decode(value,{stream:true});
 }
 const body=JSON.parse(text+decoder.decode());
 if(!body||typeof body!=='object'||Array.isArray(body)||!Object.hasOwn(fields,body.action))return null;
 const wanted=fields[body.action];return Object.keys(body).length===wanted.length+1&&wanted.every(k=>Object.hasOwn(body,k))?body:null;
 }catch{return null;}finally{reader.releaseLock();}
}
export function createStudioSongsHandler({configFromRuntime=defaultConfig,user=portalUser,origin=verifyPortalMutation,db=masteringDb,
 storage=mode=>createMemberR2Storage(r2Config(mode,k=>Netlify.env.get(k)),{namespace:'studio-delivery'}),
 list=listStudioSongs,register=registerStudioSong,files=studioSongFiles}={}){
 return async request=>{
  if(!['GET','POST'].includes(request.method))return json(405,{error:'Method not allowed.'});
  try{
   const config=configFromRuntime();
   if(!config.songsEnabled||!['test','live'].includes(config.mode))return json(503,{error:'Studio song delivery is not open yet.'});
   if(request.method==='POST')origin(request);
   const {id:userId}=await user();
   if(typeof userId!=='string'||!userId.trim()||userId.length>160)return json(401,{error:'Sign in to see Studio songs.'});
   const owner=config.reviewEnabled===true&&Array.isArray(config.ownerIds)&&config.ownerIds.includes(userId);
   if(request.method==='GET'){
    const view=new URL(request.url).searchParams.get('view')||'member';
    if(!['owner','member'].includes(view))return json(400,{error:'Invalid view.'});
    if(view==='owner'&&!owner)return json(403,{error:'Only the studio owner can view the Studio work queue.'});
    return json(200,await list(db(config.mode),{userId,owner:view==='owner'}));
   }
   const body=await parse(request);
   if(!body)return json(400,{error:'Invalid Studio action.'});
   if(['register','reserve','publish'].includes(body.action)&&!owner)return json(403,{error:'Only the studio owner can do that.'});
   if(body.action==='register')return json(200,await register(db(config.mode),{ownerId:userId,sessionId:body.sessionId,title:body.title,attested:body.attested}));
   const needsStorage=['reserve','publish','download'].includes(body.action);
   return json(200,await files(db(config.mode),{userId,owner,body,storage:needsStorage?storage(config.mode):null}));
  }catch(e){
   if([400,401,403,404,409,422].includes(e.statusCode))return json(e.statusCode,{error:e.message});
   return json(503,{error:'The Studio audio queue is temporarily unavailable.'});
  }
 };
}
export default createStudioSongsHandler();
export const config={path:'/api/member-studio-songs',rateLimit:{action:'rate_limit',aggregateBy:['domain','ip'],windowSize:60,windowLimit:60}};
