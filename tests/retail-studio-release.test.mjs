import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {retailStudioHandler} from '../netlify/functions/retail-studio-booking.mjs';
import {releaseUnpaidRetailHold} from '../netlify/lib/retail-studio-release.mjs';
import {appRetailHoldId,removeRetailCalendarHold} from '../netlify/lib/retail-studio-calendar-hold.mjs';
import {closeRetailCheckout,openRetailStudioCheckout,retailStudioPurpose} from '../netlify/lib/retail-studio-checkout.mjs';

const id='4383ee19-19d3-4328-9589-c68a522a02c8', checkout='cs_live_fixture';
const start=new Date(Date.now()+86400000*3).toISOString(),end=new Date(Date.parse(start)+7200000).toISOString();
const runtime=()=>({context:'production',mode:'live',checkoutEnabled:true,checkoutConfigured:true,webhookEnabled:true,webhookConfigured:true});
const stripeSession=(extra={})=>({object:'checkout.session',id:checkout,livemode:true,mode:'payment',currency:'usd',amount_total:6000,
  metadata:{purpose:retailStudioPurpose,booking_id:id},client_reference_id:id,status:'open',payment_status:'unpaid',payment_intent:null,...extra});
test('safe release covers no checkout, open checkout, manual hold, processing, payment race, and retry after Google failure',async()=>{
 const db=new PGlite();
 try{
  for(const n of ['019_retail_studio_requests','020_retail_studio_account','021_retail_deposit_email','023_retail_studio_checkout'])await db.exec(await readFile(new URL('../db/'+n+'.sql',import.meta.url),'utf8'));
  const sql=(p,...v)=>db.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v).then(r=>r.rows);
  const seed=async({sessionId=checkout,calendarId=appRetailHoldId(id)}={})=>{
   await sql`DELETE FROM retail_studio_requests`;
   await sql`INSERT INTO retail_studio_requests(id,access_hash,customer_name,customer_email,starts_at,ends_at,session_hours,account_user_id,status,staff_id,calendar_event_id,deposit_checkout_session_id)
    VALUES(${id},${'a'.repeat(64)},'Client','fixture@example.invalid',${start},${end},2,'client','ready','owner',${calendarId},${sessionId})`;
  };
  let stripeMode='open',googleOK=false,removed=0,expires=0;
  const api={
   retrieve:async()=>stripeSession(stripeMode==='paid'?{status:'complete',payment_status:'paid',payment_intent:'pi_paid'}:
    stripeMode==='processing'?{status:'complete',payment_intent:'pi_pending'}:{status:stripeMode}),
   expire:async()=>{
    expires++;
    if(stripeMode==='race'){stripeMode='paid';throw new Error('payment won');}
    stripeMode='expired';return stripeSession({status:'expired'});
   },
  };
  const close=(...args)=>closeRetailCheckout(...args,{runtime,stripe:()=>({checkout:{sessions:api}})});
  const remove=async()=>{removed++;return googleOK;};
  const release=()=>releaseUnpaidRetailHold(sql,id,'owner',{close,remove});
  let loggedIn='client';
  const req=action=>new Request('https://example.test/api/retail-studio-booking',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,id})});
  const handler=retailStudioHandler({database:()=>sql,identity:async()=>({id:loggedIn}),authorize:u=>u.id==='owner',
    mutation:()=>{},releaseHold:release,emailConfig:()=>null});
  await seed();
  assert.equal((await handler(req('release'))).status,404);
  loggedIn='owner';
  assert.equal((await handler(req('release'))).status,409);
  assert.equal(expires,1);
  assert.equal(removed,1);
  assert.equal((await openRetailStudioCheckout(sql,id,'client',{runtime})).status,'unavailable');
  loggedIn='client';
  assert.equal((await (await handler(req('status'))).json()).status,'closing');
  googleOK=true;
  assert.equal(await release(),'released');
  assert.equal(expires,1);
  assert.equal(removed,2);
  assert.equal(await release(),'not_available');
  await seed({sessionId:null});
  assert.equal(await release(),'released');
  await seed({sessionId:null,calendarId:'human-installed'});
  assert.equal(await release(),'manual_calendar');
  assert.equal(removed,3);
  await seed();stripeMode='processing';
  assert.equal(await release(),'processing');
  assert.equal(removed,3);
  await seed();stripeMode='race';
  const retrieve=api.retrieve;
  api.retrieve=async key=>stripeMode==='race'?stripeSession():retrieve(key);
  assert.equal(await release(),'paid');
  assert.equal(removed,3);
  assert.equal(await release(),'not_available');
  assert.ok((await sql`SELECT deposit_paid_at FROM retail_studio_requests WHERE id=${id}`)[0].deposit_paid_at);
  await seed({sessionId:null});
  let complete,started;
  const inFlight=new Promise(resolve=>{started=resolve;});
  const sent=openRetailStudioCheckout(sql,id,'client',{runtime,stripe:()=>({checkout:{sessions:{
   create:async params=>{started();return await new Promise(resolve=>{complete=()=>resolve(stripeSession({
    expires_at:params.expires_at,customer_email:params.customer_email,url:'https://checkout.stripe.com/c/pay/testonly'
   }));});}
  }}})});
  await inFlight;
  assert.equal(await release(),'released');
  complete();
  assert.deepEqual(await sent,{status:'unavailable'});
  assert.equal((await sql`SELECT deposit_checkout_session_id FROM retail_studio_requests WHERE id=${id}`)[0].deposit_checkout_session_id,null);

 }finally{await db.close();}
});
test('Google removes only the exact app-created hold, using the checked version',async()=>{
 const eventId=appRetailHoldId(id);
 const row={id,calendar_event_id:eventId,starts_at:start,ends_at:end};
 const config={calendarId:'studio@example.invalid',getAccessToken:async()=>'fixture'};
 const original={id:eventId,status:'confirmed',summary:'MBR-STUDIO-'+id.toUpperCase(),start:{dateTime:start},
  end:{dateTime:new Date(Date.parse(end)+1800000).toISOString()},etag:'"fixture"',extendedProperties:{private:{mbrBooking:id}}};
 let event=original, deletes=0, missing=false, response=204;
 const fetchImpl=async(url,options)=>{
  if(options.method==='DELETE'){
    deletes++;assert.equal(options.headers['If-Match'],'"fixture"');return new Response(null,{status:response});
  }
  if(new URL(url).searchParams.get('fields')==='accessRole')return Response.json({accessRole:'writer'});
  return missing?new Response(null,{status:404}):Response.json(event);
 };
 const remove=(x=row)=>removeRetailCalendarHold(x,{config,fetchImpl});
 assert.equal(await remove({...row,calendar_event_id:'manual-hold'}),false);
 event={...original,extendedProperties:{private:{mbrBooking:'other'}}};
 assert.equal(await remove(),false); assert.equal(deletes,0);
 event=original;response=412;assert.equal(await remove(),false);
 response=204;assert.equal(await remove(),true);
 missing=true;assert.equal(await remove(),true);assert.equal(deletes,2);
});
