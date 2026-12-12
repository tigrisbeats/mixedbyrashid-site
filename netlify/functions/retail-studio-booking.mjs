import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {getDb} from '../lib/db.mjs';
import {portalUser,verifyPortalMutation} from '../lib/auth.mjs';
import {isWebsiteOwner} from '../lib/owner-workspace-access.mjs';
import {makeGoogleStudioBlockVerifier,makeGoogleStudioRequestCodeLookup,studioCalendarRequestCode} from '../lib/member-studio-google-calendar.mjs';
import {studioDepositCents} from '../lib/portal-rules.mjs';
import {createStudioOpenings,liveCalendar} from './studio-opening-times.mjs';

const day=86400000;
const dateFmt=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Chicago'});
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const json=(status,data)=>Response.json(data,{status,headers:{'cache-control':'private, no-store','referrer-policy':'no-referrer'}});
const digest=s=>createHash('sha256').update(s).digest('hex');
const unavailable=()=>json(503,{error:'Studio booking is temporarily unavailable. No payment was taken.'});
const iso=x=>new Date(x).toISOString();
const view=(row,now)=>{
 const status=Date.parse(row.starts_at)<=now?'expired':row.status;
 return {start:iso(row.starts_at),end:iso(row.ends_at),hours:row.session_hours,deposit:studioDepositCents(row.session_hours),status,...(status==='ready'?{checkout:row.invoice_url}:{})};
};
export function stripeInvoiceLink(value){
 if(typeof value!=='string'||value.length>450)return null;
 try{
  const u=new URL(value.trim());
  if(u.origin!=='https://invoice.stripe.com'||u.username||u.password||u.hash||
   !/^\/i\/acct_[A-Za-z0-9]+\/live_[A-Za-z0-9_=-]+$/.test(u.pathname)||
   [...u.searchParams].some(([key,value])=>key!=='s'||!/^[A-Za-z0-9_-]{1,24}$/.test(value)))return null;
  return u.origin+u.pathname;
 }catch{return null;}
}
async function read(request){
 if(!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||'')||!request.body)return null;
 const reader=request.body.getReader(), decoder=new TextDecoder('utf-8',{fatal:true});
 let length=0,s='';
 try{
  while(true){
   const {value,done}=await reader.read();
   if(done)return JSON.parse(s+decoder.decode());
   length+=value.length;
   if(length>4096){await reader.cancel();return null;}
   s+=decoder.decode(value,{stream:true});
  }
 }catch{return null;}finally{reader.releaseLock();}
}
async function verifiedBlock(row){
 const cfg=liveCalendar();
 if(!cfg)return null;
 const verify=makeGoogleStudioBlockVerifier({calendarId:cfg.id,getAccessToken:cfg.token});
 const start=Date.parse(row.starts_at),end=Date.parse(row.ends_at),buffer=30*60000;
 const lookup=makeGoogleStudioRequestCodeLookup({calendarId:cfg.id,getAccessToken:cfg.token,maxDurationMs:12*60*60*1000});
 const slot={startsAt:iso(start),endsAt:iso(end)};
 const found=await lookup({requestId:row.id,...slot});
 if(found.kind!=='found')return null;
 const result=await verify({provider:'google-calendar',eventId:found.eventId,...slot,checkFrom:iso(start-buffer),checkTo:iso(end+buffer)});
 return result.kind==='verified'?{...result,eventId:found.eventId}:result;
}
export function retailStudioHandler({database=getDb,identity=portalUser,authorize=isWebsiteOwner,mutation=verifyPortalMutation,
 now=Date.now, openings=createStudioOpenings(),verify=verifiedBlock}={}){
 return async request=>{
  if(request.method!=='POST')return json(405,{error:'Use the booking form.'});
  try{mutation(request);}catch{return json(403,{error:'Request not allowed.'});}
  const b=await read(request);
  if(!b||typeof b!=='object'||Array.isArray(b))return json(400,{error:'Invalid request.'});
  try{
   const current=now();
   if(b.action==='request'){
    const name=typeof b.name==='string'?b.name.trim():'',email=typeof b.email==='string'?b.email.trim().toLowerCase():'';
    const start=typeof b.start==='string'&&b.start.length<=27?Date.parse(b.start):NaN;
    if(!name||name.length>100||email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email)||b.extra||
      !Number.isInteger(b.hours)||b.hours<2||b.hours>12||!Number.isFinite(start)||start<current+day||start>current+31*day)
      return json(400,{error:'Choose an opening at least 24 hours ahead and enter your name and email.'});
    const calendarUrl=new URL('/api/studio-opening-times',request.url);
    calendarUrl.search=new URLSearchParams({date:dateFmt.format(start),hours:String(b.hours)});
    const result=await openings(new Request(calendarUrl));
    if(!result.ok)return unavailable();
    const available=(await result.json()).openings.find(o=>o.start===iso(start));
    if(!available)return json(409,{error:'That time is no longer available. Check the calendar again.'});
    const access=randomBytes(32).toString('base64url'), id=randomUUID();
    const insert=await database()`
     INSERT INTO retail_studio_requests(id,access_hash,customer_name,customer_email,starts_at,ends_at,session_hours)
     SELECT ${id},${digest(access)},${name},${email},${available.start},${available.end},${b.hours}
     WHERE (SELECT count(*) FROM retail_studio_requests WHERE customer_email=${email} AND status='requested' AND created_at>now()-interval '1 day')<3
     RETURNING starts_at,ends_at,session_hours,status`;
    if(!insert.length)return json(429,{error:'You already have several requests. Please wait for the studio to respond.'});
    return json(201,{...view(insert[0],current),access});
   }
   if(b.action==='status'){
    if(typeof b.access!=='string'||!tokenPattern.test(b.access))return json(404,{error:'Request not found.'});
    const [row]=await database()`SELECT starts_at,ends_at,session_hours,status,invoice_url FROM retail_studio_requests WHERE access_hash=${digest(b.access)}`;
    return row?json(200,view(row,current)):json(404,{error:'Request not found.'});
   }
   if(!['queue','approve','decline'].includes(b.action))return json(400,{error:'Invalid request.'});
   const owner=await identity();
   if(!owner?.id)return json(401,{error:'Sign in first.'});
   if(!authorize(owner))return json(404,{error:'Page not found.'});
   const sql=database();
   if(b.action==='queue'){
    const rows=await sql`SELECT id,customer_name,customer_email,starts_at,ends_at,session_hours,status
      FROM retail_studio_requests WHERE starts_at>now() AND status IN ('requested','ready') ORDER BY starts_at LIMIT 100`;
    return json(200,{requests:rows.map(r=>({...view(r,current),id:r.id,name:r.customer_name,email:r.customer_email,code:studioCalendarRequestCode(r.id)}))});
   }
   if(typeof b.id!=='string'||!uuid.test(b.id))return json(400,{error:'Invalid request reference.'});
   if(b.action==='decline'){
    const updated=await sql`UPDATE retail_studio_requests SET status='declined',staff_id=${owner.id} WHERE id=${b.id} AND status='requested' RETURNING id`;
    return updated.length?json(200,{status:'declined'}):json(409,{error:'The request is no longer pending.'});
   }
   const invoice=stripeInvoiceLink(b.invoice);
   if(!invoice)return json(400,{error:'Enter a hosted Stripe invoice URL.'});
   const [row]=await sql`SELECT id,starts_at,ends_at,session_hours,status FROM retail_studio_requests WHERE id=${b.id}`;
   if(!row||row.status!=='requested'||Date.parse(row.starts_at)<=current)return json(409,{error:'The request is not pending or has expired.'});
   const block=await verify(row);
   if(block?.kind!=='verified')
    return json(409,{error:'Calendar hold not verified. Use the booking code as the event title, marked Busy, ending 30 minutes after the session, with no conflicting booking.'});
   const recorded=await sql`UPDATE retail_studio_requests SET status='ready',calendar_event_id=${block.eventId},invoice_url=${invoice},staff_id=${owner.id}
     WHERE id=${b.id} AND status='requested' AND starts_at>now() RETURNING id`;
   return recorded.length?json(200,{status:'ready'}):json(409,{error:'The request is no longer pending.'});
  }catch(e){
   if(e?.statusCode===401)return json(401,{error:'Sign in first.'});
   if(e?.code==='23505')return json(409,{error:'That calendar hold or Stripe invoice already belongs to another request.'});
   return unavailable();
  }
 };
}
export default retailStudioHandler();
export const config={path:'/api/retail-studio-booking'};
