import { portalUser,verifyPortalMutation } from '../lib/auth.mjs';
import { masteringDb } from '../lib/mastering-db.mjs';
import { masteringRuntimeConfig,sandboxDatabaseMatches } from '../lib/mastering-config.mjs';
import { studioPaidTermResolver } from '../lib/member-studio-terms.mjs';
import { makeCalendlyStudioConflictReader } from '../lib/member-studio-calendar.mjs';
import { makeGoogleCalendarReadToken,makeGoogleStudioBlockVerifier } from '../lib/member-studio-google-calendar.mjs';
import { requestMemberStudio,declineMemberStudio } from '../lib/member-studio-requests.mjs';
import { approveManualMemberStudio } from '../lib/member-studio-manual-approval.mjs';

const json=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(x);
const isId=x=>typeof x==='string'&&x.length>0&&x.length<=160&&x===x.trim();
const stringTime=x=>typeof x==='string'&&x.length<=40;
const isGoogleEventId=x=>typeof x==='string'&&/^[\w-]{1,255}$/.test(x);
const record=(x,keys)=>!!x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const iso=x=>new Date(x).toISOString();
const listed=(r,owner)=>({id:r.id,start:iso(r.starts_at),end:iso(r.ends_at),minutes:r.minutes,status:r.status,
 studioReserved:r.status==='confirmed'&&!!r.calendar_verified_at,...(owner?{memberId:r.member_id}:{})});

export function studioRequestRuntime(){
 const mode=masteringRuntimeConfig().mode;
 if(!['test','live'].includes(mode))return {enabled:false};
 const env=k=>Netlify.env.get(k);
 const prefix='STUDIO_MEMBER_'+mode.toUpperCase()+'_', s=k=>env(prefix+k);
 const testHost=env('MASTERING_TEST_DB_HOST');
 const productionUrl=env('DATABASE_URL');
 if((mode==='test'&&productionUrl&&sandboxDatabaseMatches(productionUrl,testHost))||
    (mode==='live'&&testHost&&sandboxDatabaseMatches(productionUrl,testHost)))return {enabled:false};
 if(s('REQUESTS_ENABLED')!=='true')return {enabled:false};
 const serverToken=s('CALENDLY_READ_TOKEN'),hostUri=s('CALENDLY_HOST_URI');
 const calendarId=s('GOOGLE_CALENDAR_ID'),clientId=s('GOOGLE_CLIENT_ID'),
  clientSecret=s('GOOGLE_CLIENT_SECRET'),refreshToken=s('GOOGLE_REFRESH_TOKEN');
 const reviewEnabled=s('OWNER_REVIEW_ENABLED')==='true';
 const ownerIds=String(s('OWNER_IDS')||'').split(',').map(x=>x.trim()).filter(isId);
 return {enabled:true,mode,reviewEnabled,ownerIds,
  checkSharedCalendar:serverToken&&hostUri?makeCalendlyStudioConflictReader({serverToken,hostUri}):null,
  verifyBusyBlock:calendarId&&clientId&&clientSecret&&refreshToken
   ?makeGoogleStudioBlockVerifier({calendarId,getAccessToken:makeGoogleCalendarReadToken({clientId,clientSecret,refreshToken})}):null};
}

async function readBody(request){
 if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'')||!request.body)return null;
 const reader=request.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
 let length=0,text='';
 try{
  while(true){
   const {done,value}=await reader.read();if(done)break;
   length+=value.byteLength;
   if(length>4096){await reader.cancel();return null;}
   text+=decoder.decode(value,{stream:true});
  }
  return JSON.parse(text+decoder.decode());
 }catch{return null;}finally{reader.releaseLock();}
}

async function listRequests(sql,subject,owner){
 const rows=owner?await sql`select id,member_id,status,starts_at,ends_at,minutes,calendar_verified_at
   from member_studio_requests where status in ('requested','confirmed') order by starts_at asc limit 100`
 :await sql`select id,status,starts_at,ends_at,minutes,calendar_verified_at from member_studio_requests
   where member_id=${subject} order by starts_at desc limit 50`;
 return rows.map(r=>listed(r,owner));
}

async function markCompleted(db,{requestId,ownerId}){
 return db.begin(async sql=>{
  await sql`select id from member_studio_resource where id=1 for update`;
  const [row]=await sql`update member_studio_requests set status='completed',completed_at=now()
   where id=${requestId}::uuid and status='confirmed'
    and calendar_verified_at is not null and calendar_event_id is not null
    and ends_at<=now()
   returning id,status,starts_at,ends_at,minutes,calendar_verified_at`;
  return row?{ok:true,recordedBy:ownerId,request:listed(row,false)}:{ok:false,code:'not_confirmed_ended'};
 });
}

const statusFor=code=>({
 active_paid_studio_term_required:403,owner_required:403,studio_calendar_unavailable:503,paid_term_unavailable:503,
 studio_conflict:409,calendar_block_mismatch:409,calendar_event_already_used:409,already_confirmed:409,not_pending:409,
 not_confirmed_ended:409,request_key_conflict:409,daily_cap:409,weekly_day_cap:409,request_time_passed:409,
}[code]||422);

export function createMemberStudioRequestsHandler({runtime=studioRequestRuntime,user=portalUser,origin=verifyPortalMutation,db=masteringDb,
 terms=studioPaidTermResolver,requestSlot=requestMemberStudio,approve=approveManualMemberStudio,decline=declineMemberStudio,
 complete=markCompleted,list=listRequests}={}){
 return async request=>{
  if(!['GET','POST'].includes(request.method))return json(405,{error:'Method not allowed.'});
  try{
   const config=runtime();
   if(!config.enabled||!['test','live'].includes(config.mode))return json(503,{code:'studio_requests_closed'});
   if(request.method==='POST')origin(request);
   const identity=await user();
   if(!isId(identity?.id))return json(401,{code:'sign_in_required'});
   // Independently scoped immutable server allowlist. Never trust generic admin/email/Identity metadata/body.
   const owner=config.reviewEnabled===true&&Array.isArray(config.ownerIds)&&config.ownerIds.includes(identity.id);
   if(request.method==='GET'){
    const view=new URL(request.url).searchParams.get('view')||'member';
    if(!['member','owner'].includes(view))return json(400,{code:'invalid_view'});
    if(view==='owner'&&!owner)return json(403,{code:'owner_required'});
    return json(200,{requests:await list(db(config.mode),identity.id,view==='owner')});
   }
   const body=await readBody(request);
   const actions=['request','approve','decline','complete'];
   if(!body||!actions.includes(body.action))return json(400,{code:'invalid_request'});
   if(body.action!=='request'&&!owner)return json(403,{code:'owner_required'});
   let result;
   if(body.action==='request'){
    if(!record(body,['action','requestKey','start','end'])||!uuid(body.requestKey)||!stringTime(body.start)||!stringTime(body.end))return json(400,{code:'invalid_request'});
    if(!config.checkSharedCalendar)return json(503,{code:'studio_calendar_unavailable'});
    result=await requestSlot(db(config.mode),{input:{requestKey:body.requestKey,start:body.start,end:body.end},
     trusted:{memberId:identity.id},resolvePaidTerm:terms(config.mode),checkSharedCalendar:config.checkSharedCalendar});
   }else if(body.action==='approve'){
    if(!record(body,['action','requestId','calendarEventId'])||!uuid(body.requestId)||!isGoogleEventId(body.calendarEventId))return json(400,{code:'invalid_request'});
    if(!config.verifyBusyBlock)return json(503,{code:'studio_calendar_unavailable'});
    result=await approve(db(config.mode),{input:{requestId:body.requestId,calendarEventId:body.calendarEventId},
     trusted:{role:'owner',ownerId:identity.id,calendarProvider:'google-calendar'},resolvePaidTerm:terms(config.mode),verifyBusyBlock:config.verifyBusyBlock});
   }else if(body.action==='decline'){
    if(!record(body,['action','requestId'])||!uuid(body.requestId))return json(400,{code:'invalid_request'});
    result=await decline(db(config.mode),{requestId:body.requestId,trusted:{role:'owner',ownerId:identity.id}});
   }else{
    if(!record(body,['action','requestId','attestSessionOccurred'])||!uuid(body.requestId)||body.attestSessionOccurred!==true)return json(400,{code:'invalid_request'});
    result=await complete(db(config.mode),{requestId:body.requestId,ownerId:identity.id});
   }
   if(!result.ok)return json(statusFor(result.code),{code:result.code});
   return json(body.action==='request'&&!result.replayed?201:200,{request:result.request,replayed:!!result.replayed});
  }catch(error){
   if(error?.statusCode===401)return json(401,{code:'sign_in_required'});
   if(error?.statusCode===403)return json(403,{code:'invalid_request_origin'});
   return json(503,{code:'studio_requests_unavailable'});
  }
 };
}
export default createMemberStudioRequestsHandler();
export const config={path:'/api/member-studio-requests'};
