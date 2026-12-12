import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import Stripe from 'stripe';
import {createStripeWebhookHandler} from '../netlify/lib/stripe-webhooks.mjs';
import {PGlite} from '@electric-sql/pglite';
import {openRetailStudioCheckout,syncRetailStudioCheckout,retailStudioPurpose} from '../netlify/lib/retail-studio-checkout.mjs';
import {retailStudioHandler} from '../netlify/functions/retail-studio-booking.mjs';
const migrations=['019_retail_studio_requests','020_retail_studio_account','021_retail_deposit_email','023_retail_studio_checkout'];
const request=b=>new Request('https://example.test/api/retail-studio-booking',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});
const email='studio-test@example.invalid', clock=Date.now();
test('only an approved account booking can open checkout; repeat clicks reuse it; matching signed-event data marks only one payment',async()=>{
 const db=new PGlite();
 try{
  for(const name of migrations)await db.exec(await readFile(new URL('../db/'+name+'.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('../db/'+migrations.at(-1)+'.sql',import.meta.url),'utf8'));
  await db.exec('create table member_studio_requests(member_id text,status text,canceled_at timestamptz,calendar_verified_at timestamptz)');
  const sql=(p,...v)=>db.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v).then(r=>r.rows);
  const id=randomUUID(),start=new Date(clock+2*86400000).toISOString(),end=new Date(Date.parse(start)+2*3600000).toISOString();
  await sql`INSERT INTO retail_studio_requests(id,access_hash,customer_name,customer_email,starts_at,ends_at,session_hours,account_user_id)
   VALUES(${id},${'a'.repeat(64)},'Test',${email},${start},${end},2,'client')`;
  const sessions=new Map(),keys=new Map();
  const fake={
   create:async(params,options)=>{
    if(keys.has(options.idempotencyKey))return keys.get(options.idempotencyKey);
    assert.equal(params.line_items[0].price_data.unit_amount,6000);
    assert.equal(params.customer_email,email);
    assert.equal(params.client_reference_id,id);
    assert.equal(params.metadata.purpose,retailStudioPurpose);
    assert.match(params.success_url,new RegExp('booking='+id));
    const s={object:'checkout.session',id:'cs_live_test'+(keys.size+1),livemode:true,status:'open',payment_status:'unpaid',amount_total:6000,currency:'usd',mode:params.mode,
     client_reference_id:id,customer_email:email,metadata:params.metadata,expires_at:params.expires_at,url:'https://checkout.stripe.com/c/pay/testonly'};
    keys.set(options.idempotencyKey,s);sessions.set(s.id,s);return s;
   },
   retrieve:async id=>sessions.get(id)
  };
  let canCheckout=false, identity='client', kind='unavailable', ms=clock;
  const runtime=()=>({context:'production',mode:'live',checkoutEnabled:true,checkoutConfigured:canCheckout,webhookEnabled:true,webhookConfigured:true});
  const openCheckout=(...args)=>openRetailStudioCheckout(...args,{runtime,stripe:()=>({checkout:{sessions:fake}}),now:()=>ms});
  const h=retailStudioHandler({database:()=>sql,identity:async()=>({id:identity,email}),authorize:u=>u.id==='owner',mutation:()=>{},
   verify:async()=>({kind,eventId:'calendar-test'}),emailConfig:()=>null,checkoutAvailable:()=>canCheckout,openCheckout,now:()=>ms});
  assert.equal((await h(request({action:'checkout',id}))).status,409);
  assert.equal(keys.size,0);
  assert.equal((await h(request({action:'approve',id}))).status,404);
  identity='owner';
  assert.equal((await h(request({action:'approve',id}))).status,503);
  canCheckout=true;
  assert.equal((await h(request({action:'approve',id}))).status,409);
  kind='verified';
  assert.equal((await h(request({action:'approve',id}))).status,200);
  assert.equal(keys.size,0);
  identity='other';
  assert.equal((await h(request({action:'checkout',id}))).status,409);
  identity='client';
  assert.equal((await (await h(request({action:'status',id}))).json()).auto_checkout,true);
  const [first, second]=await Promise.all([h(request({action:'checkout',id})),h(request({action:'checkout',id}))]);
  assert.equal(first.status,200);
  assert.equal(second.status,200);
  assert.equal(keys.size,1);
  const [s1]=sessions.values();
  s1.status='expired';ms+=3*3600000;
  assert.equal((await h(request({action:'checkout',id}))).status,200);
  assert.equal(keys.size,2);
  const s=sessions.get('cs_live_test2');
  s.status='complete';
  assert.equal((await h(request({action:'checkout',id}))).status,409);
  const ev=(obj,type='checkout.session.completed')=>({type,livemode:true,data:{object:obj}});
  assert.deepEqual(await syncRetailStudioCheckout(ev(s),'live',()=>sql),{ignored:true});
  s.payment_status='paid';s.payment_intent='pi_test';
  assert.deepEqual(await syncRetailStudioCheckout(ev({...s,id:s1.id}),'live',()=>sql),{ignored:true});
  assert.deepEqual(await syncRetailStudioCheckout(ev({...s,amount_total:1}),'live',()=>sql),{ignored:true});
  assert.deepEqual(await syncRetailStudioCheckout(ev({...s,client_reference_id:randomUUID()}),'live',()=>sql),{ignored:true});
  assert.deepEqual(await syncRetailStudioCheckout(ev({...s,livemode:false}),'live',()=>sql),{ignored:true});
  const signingSecret='whsec_fixture_never_live';
  const hook=createStripeWebhookHandler('live',{runtimeConfig:()=>({context:'production',mode:'live',webhookEnabled:true,webhookConfigured:true,signingSecret}),
   processEvent:(event,mode)=>syncRetailStudioCheckout(event,mode,()=>sql)});
  const payload=JSON.stringify(ev({...s,customer_details:{email:'client-receipt@example.invalid'}},'checkout.session.async_payment_succeeded'));
  const header=Stripe.webhooks.generateTestHeaderString({payload,secret:signingSecret});
  const webhookRequest=signature=>new Request('https://example.test/api/stripe-webhook',{method:'POST',headers:{'stripe-signature':signature},body:payload});
  assert.equal((await hook(webhookRequest('invalid'))).status,400);
  assert.equal((await (await hook(webhookRequest(header))).json()).studio_deposit,true);
  const [{deposit_paid_at:stamp}]=await sql`SELECT deposit_paid_at FROM retail_studio_requests WHERE id=${id}`;
  await syncRetailStudioCheckout(ev(s),'live',()=>sql);
  assert.deepEqual((await sql`SELECT deposit_paid_at FROM retail_studio_requests WHERE id=${id}`)[0].deposit_paid_at,stamp);
  assert.equal((await (await h(request({action:'history'}))).json()).confirmed,1);
  assert.equal((await (await h(request({action:'checkout',id}))).json()).paid,true);
  assert.equal(keys.size,2);
 }finally{await db.close();}
});
