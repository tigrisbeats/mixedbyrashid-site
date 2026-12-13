import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {getDb} from '../lib/db.mjs';
import {portalUser,verifyPortalMutation} from '../lib/auth.mjs';
import {isWebsiteOwner} from '../lib/owner-workspace-access.mjs';
import {makeGoogleStudioBlockVerifier,makeGoogleStudioRequestCodeLookup,studioCalendarRequestCode} from '../lib/member-studio-google-calendar.mjs';
import {studioDepositCents} from '../lib/portal-rules.mjs';
import {createStudioOpenings,liveCalendar} from './studio-opening-times.mjs';

import {depositEmailConfig,deliverStudioDepositEmail} from '../lib/studio-deposit-email.mjs';
import {releaseUnpaidRetailHold} from '../lib/retail-studio-release.mjs';
import {retailCalendarWriter,placeRetailCalendarHold} from '../lib/retail-studio-calendar-hold.mjs';
import {openRetailStudioCheckout,retailCheckoutAvailable} from '../lib/retail-studio-checkout.mjs';
import {stripeInvoiceLink} from '../lib/retail-studio-invoices.mjs';
export {stripeInvoiceLink};

const day=86400000;
const dateFmt=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Chicago'});
const emailNotice=(row,now,active)=>{
 if(row.deposit_email_sent_at)return 'sent';
 if(row.deposit_email_failed_at||(row.deposit_email_attempted_at&&now-Date.parse(row.deposit_email_attempted_at)>10*60000))return 'needs_review';
 if(!active||!row.deposit_email_queued_at)return 'not_enabled';
 if(now-Date.parse(row.deposit_email_queued_at)>24*60*60000)return 'needs_review';
 return 'queued';
};
const tokenPattern=/^[A-Za-z0-9_-]{43}$/;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const json=(status,data)=>Response.json(data,{status,headers:{'cache-control':'private, no-store','referrer-policy':'no-referrer'}});
const digest=s=>createHash('sha256').update(s).digest('hex');
const unavailable=()=>json(503,{error:'Studio booking is temporarily unavailable. No payment was taken.'});
const iso=x=>new Date(x).toISOString();
const view=(row,now)=>{
 const status=row.invoice_voided_at?'declined':row.deposit_paid_at?'paid':Date.parse(row.starts_at)<=now?'expired':row.status==='ready'&&row.deposit_release_started_at?'closing':row.status;
 return {id:row.id,start:iso(row.starts_at),end:iso(row.ends_at),hours:row.session_hours,deposit:studioDepositCents(row.session_hours),status,...(status==='ready'?(row.invoice_url?{checkout:row.invoice_url}:{auto_checkout:true}):{})};
};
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
 now=Date.now, openings=createStudioOpenings(),verify=verifiedBlock,emailConfig=depositEmailConfig,deliverEmail=deliverStudioDepositEmail,checkoutAvailable=retailCheckoutAvailable,openCheckout=openRetailStudioCheckout,calendarWriter=retailCalendarWriter,writeHold=placeRetailCalendarHold,releaseHold=releaseUnpaidRetailHold}={}){
 return async request=>{
  if(request.method!=='POST')return json(405,{error:'Use the booking form.'});
  try{mutation(request);}catch{return json(403,{error:'Request not allowed.'});}
  const b=await read(request);
  if(!b||typeof b!=='object'||Array.isArray(b))return json(400,{error:'Invalid request.'});
  try{
   const current=now();
   if(b.action==='request'){
    const account=await identity();
    if(!account?.id||!account.email)return json(401,{error:'Sign in to save this booking to your account.'});
    const name=typeof b.name==='string'?b.name.trim():'',email=String(account.email).trim().toLowerCase();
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
     INSERT INTO retail_studio_requests(id,access_hash,customer_name,customer_email,starts_at,ends_at,session_hours,account_user_id)
     SELECT ${id},${digest(access)},${name},${email},${available.start},${available.end},${b.hours},${account.id}
     WHERE (SELECT count(*) FROM retail_studio_requests WHERE account_user_id=${account.id} AND status='requested' AND created_at>now()-interval '1 day')<3
     RETURNING id,starts_at,ends_at,session_hours,status`;
    if(!insert.length)return json(429,{error:'You already have several requests. Please wait for the studio to respond.'});
    return json(201,view(insert[0],current));
   }
   if(b.action==='checkout'){
    const account=await identity();
    if(!account?.id)return json(401,{error:'Sign in to pay your studio deposit.'});
    if(typeof b.id!=='string'||!uuid.test(b.id))return json(404,{error:'Booking not found.'});
    const result=await openCheckout(database(),b.id,account.id);
    if(result.status==='open')return json(200,{checkout:result.url});
    if(result.status==='paid')return json(200,{paid:true});
    if(result.status==='processing')return json(409,{error:'Stripe is still confirming your deposit. Don’t pay again.'});
    if(result.status==='closed')return json(409,{error:'Online deposit checkout has closed for this time. Contact the studio.'});
    if(result.status==='offline')return json(503,{error:'Stripe checkout is temporarily unavailable. Try again shortly.'});
    return json(409,{error:'No new deposit is available for this booking.'});
   }
   if(['history','claim'].includes(b.action)||(b.action==='status'&&b.id!==undefined)){
    const account=await identity();
    if(!account?.id)return json(401,{error:'Sign in to view your studio bookings.'});
    const sql=database();
    if(b.action==='history'){
     const [[count],rows,[member]]=await Promise.all([
      sql`SELECT count(*)::int AS count FROM retail_studio_requests
         WHERE account_user_id=${account.id} AND deposit_paid_at IS NOT NULL AND invoice_voided_at IS NULL`,
      sql`SELECT id,starts_at,ends_at,session_hours,status,invoice_url,deposit_paid_at,invoice_voided_at,deposit_release_started_at
        FROM retail_studio_requests WHERE account_user_id=${account.id} ORDER BY starts_at DESC LIMIT 100`,
      sql`SELECT count(*)::int AS count FROM member_studio_requests WHERE member_id=${account.id} AND status IN ('confirmed','completed') AND canceled_at IS NULL AND calendar_verified_at IS NOT NULL`
     ]);
     return json(200,{confirmed:(count?.count||0)+(member?.count||0),member_confirmed:member?.count||0,bookings:rows.map(r=>view(r,current))});
    }
    if(b.action==='claim'){
     if(typeof b.access!=='string'||!tokenPattern.test(b.access)||!account.email)return json(404,{error:'Request not found.'});
     const email=String(account.email).trim().toLowerCase();
     const [claimed]=await sql`UPDATE retail_studio_requests SET account_user_id=${account.id}
       WHERE access_hash=${digest(b.access)} AND lower(customer_email)=${email} AND (account_user_id IS NULL OR account_user_id=${account.id})
       RETURNING id,starts_at,ends_at,session_hours,status,invoice_url,deposit_paid_at,invoice_voided_at,deposit_release_started_at`;
     return claimed?json(200,view(claimed,current)):json(404,{error:'Use the same account email you used when booking.'});
    }
    if(typeof b.id!=='string'||!uuid.test(b.id))return json(404,{error:'Request not found.'});
    const [row]=await sql`SELECT id,starts_at,ends_at,session_hours,status,invoice_url,deposit_paid_at,invoice_voided_at,deposit_release_started_at
      FROM retail_studio_requests WHERE id=${b.id} AND account_user_id=${account.id}`;
    return row?json(200,view(row,current)):json(404,{error:'Request not found for this account.'});
   }
   if(b.action==='status'){
    if(typeof b.access!=='string'||!tokenPattern.test(b.access))return json(404,{error:'Request not found.'});
    const [row]=await database()`SELECT starts_at,ends_at,session_hours,status,invoice_url,deposit_paid_at,invoice_voided_at,deposit_release_started_at
      FROM retail_studio_requests WHERE access_hash=${digest(b.access)} AND account_user_id IS NULL`;
    return row?json(200,view(row,current)):json(404,{error:'Request not found.'});
   }
   if(!['queue','approve','decline','release'].includes(b.action))return json(400,{error:'Invalid request.'});
   const owner=await identity();
   if(!owner?.id)return json(401,{error:'Sign in first.'});
   if(!authorize(owner))return json(404,{error:'Page not found.'});
   const sql=database();
   if(b.action==='queue'){
    const rows=await sql`SELECT id,customer_name,customer_email,starts_at,ends_at,session_hours,status,invoice_url,deposit_paid_at,invoice_voided_at,deposit_release_started_at,deposit_released_at,deposit_release_manual_calendar,deposit_email_queued_at,deposit_email_attempted_at,deposit_email_sent_at,deposit_email_failed_at
      FROM retail_studio_requests WHERE starts_at>now() AND (status IN ('requested','ready') OR deposit_release_manual_calendar) ORDER BY starts_at LIMIT 100`;
    const emailActive=Boolean(emailConfig());
    return json(200,{automatic_checkout:checkoutAvailable(),automatic_hold:Boolean(calendarWriter()),requests:rows.map(r=>({...view(r,current),id:r.id,name:r.customer_name,email:r.customer_email,code:studioCalendarRequestCode(r.id),notification:emailNotice(r,current,emailActive),release_available:r.status==='ready'&&!r.invoice_url&&!r.deposit_paid_at&&!r.invoice_voided_at,manual_calendar_release:r.deposit_release_manual_calendar}))});
   }
   if(typeof b.id!=='string'||!uuid.test(b.id))return json(400,{error:'Invalid request reference.'});
   if(b.action==='release'){
    const result=await releaseHold(sql,b.id,owner.id);
    if(result==='released'||result==='manual_calendar')return json(200,{status:result});
    const error={
     paid:'Stripe already verified payment. The time is still held.',
     processing:'Stripe may still be processing a deposit. The time is still held and new checkout is paused.',
     calendar_retry:'Checkout is closed, but Google Calendar did not confirm release. Retry here before rebooking.',
     retry:'Stripe could not verify that checkout was closed. The time is still held. Retry here.',
     not_available:'This hold cannot be released here. If it already shows paid, keep the slot held.',
    }[result];
    return json(409,{error});
   }
   if(b.action==='decline'){
    const decline=async tx=>{
     if(calendarWriter())await tx`SELECT pg_advisory_xact_lock(72533924)`;
     return tx`UPDATE retail_studio_requests SET status='declined',staff_id=${owner.id} WHERE id=${b.id} AND status='requested' RETURNING id`;
    };
    const updated=calendarWriter()?await sql.begin(decline):await decline(sql);
    return updated.length?json(200,{status:'declined'}):json(409,{error:'The request is no longer pending.'});
   }
   const invoice=b.invoice===undefined?null:stripeInvoiceLink(b.invoice);
   if(b.invoice!==undefined&&!invoice)return json(400,{error:'Enter a hosted Stripe invoice URL.'});
   const writer=calendarWriter();
   const approve=async tx=>{
    if(writer)await tx`SELECT pg_advisory_xact_lock(72533924)`;
    const [row]=await tx`SELECT id,starts_at,ends_at,session_hours,status,account_user_id FROM retail_studio_requests WHERE id=${b.id}`;
    if(!row||row.status!=='requested'||Date.parse(row.starts_at)<=current)return {error:json(409,{error:'The request is not pending or has expired.'})};
    if(!invoice&&!row.account_user_id)return {error:json(409,{error:'Have the customer link this older request to their account first.'})};
    if(!invoice&&!checkoutAvailable())return {error:json(503,{error:'Automatic Stripe checkout is not ready. No payment link was released.'})};
    let block=await verify(row);
    if(!block&&writer)block=await writeHold(row,{config:writer});
    if(block?.kind!=='verified'){
     const message=writer?'The Calendar hold or availability could not be verified. Check the shared studio calendar; no payment was released.':
      'Calendar hold not verified. Use the booking code as the event title, marked Busy, ending 30 minutes after the session, with no conflicting booking.';
     return {error:json(409,{error:message})};
    }
    const queueEmail=Boolean(row.account_user_id&&emailConfig());
    const recorded=await tx`UPDATE retail_studio_requests SET status='ready',calendar_event_id=${block.eventId},invoice_url=${invoice},staff_id=${owner.id},deposit_email_queued_at=CASE WHEN ${queueEmail} THEN now() ELSE NULL END
      WHERE id=${b.id} AND status='requested' AND starts_at>now() RETURNING id`;
    if(!recorded.length)return {error:json(409,{error:'The request is no longer pending.'})};
    return {queueEmail};
   };
   const result=writer?await sql.begin(approve):await approve(sql);
   if(result.error)return result.error;
   const {queueEmail}=result;
   let notification='not_enabled';
   if(queueEmail){
    try{notification=await deliverEmail(b.id);}catch{notification='queued';}
   }
   return json(200,{status:'ready',notification});
  }catch(e){
   if(e?.statusCode===401)return json(401,{error:'Sign in first.'});
   if(e?.code==='23505')return json(409,{error:'That calendar hold or Stripe invoice already belongs to another request.'});
   return unavailable();
  }
 };
}
export default retailStudioHandler();
export const config={path:'/api/retail-studio-booking'};
