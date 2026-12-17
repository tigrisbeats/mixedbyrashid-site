import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import Stripe from 'stripe';
import {resolveMasteringRuntime} from '../netlify/lib/mastering-config.mjs';
import {accessState,consumeExport} from '../netlify/lib/mastering-access-db.mjs';
import {applyMasteringEvent,createMasteringBillingSession,memberType,creditType} from '../netlify/lib/mastering-billing.mjs';
import {createMasteringAccessHandler} from '../netlify/functions/mastering-access.mjs';
import {createMasteringMembershipHandler} from '../netlify/functions/mastering-membership.mjs';
import {createMasteringWebhook} from '../netlify/functions/mastering-billing-webhook.mjs';

const settings=resolveMasteringRuntime({
  CONTEXT:'deploy-preview',MASTERING_LAB_ENABLED:'true',MASTERING_BILLING_ENABLED:'true',
  MASTERING_TEST_SECRET_KEY:'rk_test_mock',MASTERING_TEST_SIGNING_SECRET:'whsec_test_fixture',
  MASTERING_TEST_MEMBER_PRICE_ID:'price_membership',MASTERING_TEST_CREDIT_PRICE_ID:'price_credit',
  MASTERING_TEST_PORTAL_CONFIG_ID:'bpc_test',
});
function fixture(){
  const db=new PGlite();
  const tag=(engine)=>(frags,...vars)=>engine.query(frags.reduce((s,v,i)=>s+(i?'$'+i:'')+v,''),vars).then(r=>r.rows);
  const sql=tag(db);sql.begin=(fn)=>db.transaction(tx=>fn(tag(tx)));
  return {db,sql};
}
const defaultPrice={active:true,livemode:false,currency:'usd',billing_scheme:'per_unit'};
const membershipPrice={...defaultPrice,id:settings.memberPrice,unit_amount:2000,type:'recurring',recurring:{interval:'month',interval_count:1,usage_type:'licensed'}};
const oneTimePrice={...defaultPrice,id:settings.creditPrice,unit_amount:1000,type:'one_time'};
const identity={id:'user-one',email:'one@example.test'};
const origin='https://example.test';
const customer='cus_test';
const now=()=>Math.floor(Date.now()/1000);
const s=(overrides={})=>({
  id:'sub_test',status:'active',livemode:false,collection_method:'charge_automatically',customer,
  metadata:{service:memberType,identity_id:identity.id},
  items:{data:[{price:membershipPrice,current_period_end:now()+500,quantity:1}]},
  latest_invoice:{id:'in_test',customer,livemode:false,status:'paid',currency:'usd',amount_paid:2000,
    parent:{subscription_details:{subscription:'sub_test'}}},
  ...overrides,
});
const event=(type,object,overrides={})=>({id:'evt_'+randomUUID(),type,data:{object},livemode:false,...overrides});
function request(path,body,headers={}){
  return new Request(origin+path,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
}
function fakeStripe(){
  let customers=0;
  const checkout=new Map(), calls=[], subscriptions=[];
  const chargeById=new Map(), invoicesByIntent=new Map();
  const stripe={
    prices:{retrieve:async (id)=>id===membershipPrice.id?membershipPrice:oneTimePrice},
    customers:{create:async (_body,opts)=>{calls.push(opts.idempotencyKey);return {id:customers++===0?customer:'cus_second',livemode:false}}},
    checkout:{sessions:{
      retrieve:async (id)=>checkout.get(id),
      create:async (body,opts)=>{
        calls.push({body,key:opts.idempotencyKey});
        const id='cs_test_'+checkout.size;
        const c={...body,id,customer:body.customer,url:'https://checkout.stripe.com/'+id,status:'open',livemode:false,payment_status:'unpaid'};
        checkout.set(id,c);return c;
      }
    }},
    billingPortal:{sessions:{create:async (p)=>{assert.equal(p.customer,customer);assert.equal(p.configuration,'bpc_test');return {url:'https://billing.stripe.com/test'}}}},
    subscriptions:{list:async()=>({data:subscriptions,has_more:false}),retrieve:async id=>subscriptions.find(s=>s.id===id)},
    paymentIntents:{retrieve:async()=>({status:'processing'})},
    charges:{retrieve:async id=>chargeById.get(id)},
    invoicePayments:{list:async ({payment})=>({data:(invoicesByIntent.get(payment.payment_intent)||[]).map(invoice=>({invoice})),has_more:false})}
  };
  return {stripe,checkout,calls,subscriptions,chargeById,invoicesByIntent};
}

test('context isolation keeps live and test keys separate; pricing flags fail closed',()=>{
  assert.equal(settings.checkout_available,true);
  assert.equal(settings.credit_checkout_available,true);
  assert.equal(resolveMasteringRuntime({CONTEXT:'production',MASTERING_LAB_ENABLED:'true',MASTERING_BILLING_ENABLED:'true',
    MASTERING_LIVE_SECRET_KEY:'rk_test_invalid',MASTERING_LIVE_SIGNING_SECRET:'whsec_a',MASTERING_LIVE_MEMBER_PRICE_ID:'price_member',
    MASTERING_LIVE_CREDIT_PRICE_ID:'price_credit',MASTERING_LIVE_PORTAL_CONFIG_ID:'bpc_here'}).checkout_available,false);
  assert.equal(resolveMasteringRuntime({CONTEXT:'branch-deploy',MASTERING_LAB_ENABLED:'true'}).enabled,false);
});
test('exports enforce three free, scopes Identity, retries same request, and reject anonymous/cross-origin',async()=>{
  const {db,sql}=fixture();
  try{
    await db.exec(await readFile('db/007_quick_master.sql','utf8'));
    const seen=await Promise.all(Array.from({length:6},()=>consumeExport(sql,'test',identity.id,randomUUID(),settings)));
    assert.equal(seen.filter(x=>x.allowed).length,3);
    assert.equal((await accessState(sql,'test',identity.id,settings)).free_remaining,0);
    assert.equal((await accessState(sql,'live',identity.id,settings)).free_remaining,3);
    assert.equal((await accessState(sql,'test','another-user',settings)).free_remaining,3);
    const key=randomUUID();
    const pair=await Promise.all([consumeExport(sql,'test','another-user',key,settings),consumeExport(sql,'test','another-user',key,settings)]);
    assert(pair.every(x=>x.allowed&&x.free_remaining===2));
    const route=createMasteringAccessHandler({config:()=>settings,user:async()=>identity,origin:r=>{if(r.headers.get('origin')!==origin)throw Object.assign(new Error(),{statusCode:403})},db:()=>sql});
    assert.equal((await route(request('/api/mastering-access',{request_id:randomUUID()},{origin:'https://irrelevant.test'}))).status,403);
    assert.equal((await route(request('/api/mastering-access',{request_id:'not-uuid'},{origin}))).status,400);
    assert.equal((await route(request('/api/mastering-access',{request_id:randomUUID()},{origin}))).status,403);
    const anon=createMasteringAccessHandler({config:()=>settings,user:async()=>{throw Object.assign(new Error(),{statusCode:401})}});
    assert.equal((await anon(new Request(origin+'/api/mastering-access'))).status,401);
  }finally{await db.close();}
});
test('settled one-time credit and membership lifecycle: Stripe price, account identity, signed events, refunds and cancellations',async()=>{
  const {db,sql}=fixture(), {stripe,checkout,calls,subscriptions,invoicesByIntent}=fakeStripe();
  try{
    await db.exec(await readFile('db/007_quick_master.sql','utf8'));
    const billing=createMasteringMembershipHandler({config:()=>settings,user:()=>identity,verifyOrigin:r=>{if(r.headers.get('origin')!==origin)throw Object.assign(new Error(),{statusCode:403})},db:()=>sql,stripe:()=>stripe});
    const buy=(action)=>billing(request('/api/mastering-membership',{action,price:'browser-supplied-price',identity_id:'browser-supplied-id'},{origin}));
    assert.equal((await buy('buy_credit')).status,409);
    for(let i=0;i<3;i++)await consumeExport(sql,'test',identity.id,randomUUID(),settings);
    const created=await buy('buy_credit');
    assert.equal(created.status,200);
    const {url}=await created.json();
    assert.equal((await (await buy('buy_credit')).json()).url,url);
    assert.equal(calls.length,2);
    assert.deepEqual(calls[1].body.line_items,[{price:oneTimePrice.id,quantity:1}]);
    assert.equal(calls[1].body.client_reference_id,identity.id);
    assert.equal(calls[1].body.success_url,origin+'/mastering-lab/?credit=success');
    const [session]=checkout.values(), read=()=>accessState(sql,'test',identity.id,settings);
    const webhook=createMasteringWebhook({config:()=>settings,db:()=>sql,stripe:()=>stripe});
    const send=async (e,sign=true)=>{
      const payload=JSON.stringify(e),signature=Stripe.webhooks.generateTestHeaderString({payload,secret:settings.signingSecret});
      return webhook(new Request(origin+'/api/mastering-billing-webhook',{method:'POST',headers:{'stripe-signature':sign?signature:'bad'},body:payload}));
    };
    assert.equal((await send(event('checkout.session.completed',session),false)).status,400);
    assert.equal((await send(event('checkout.session.completed',session,{livemode:true}))).status,400);
    assert.equal((await send(event('checkout.session.completed',session))).status,200);
    assert.equal((await read()).paid_remaining,0);
    Object.assign(session,{status:'complete',payment_status:'paid',currency:'usd',amount_total:1000,payment_intent:'pi_credit',line_items:{data:[{price:oneTimePrice,quantity:1}]}});
    session.client_reference_id='wrong-user';
    assert.equal((await send(event('checkout.session.async_payment_succeeded',session))).status,200);
    assert.equal((await read()).paid_remaining,0);
    session.client_reference_id=identity.id;
    const paid=event('checkout.session.async_payment_succeeded',session);
    assert.equal((await send(paid)).status,200);
    assert.equal((await send(paid)).status,200);
    assert.equal((await send(event('checkout.session.completed',session))).status,200);
    assert.equal((await read()).paid_remaining,1);
    const id=randomUUID();
    assert.equal((await consumeExport(sql,'test',identity.id,id,settings)).allowed,true);
    assert.equal((await consumeExport(sql,'test',identity.id,id,settings)).allowed,true);
    assert.equal((await consumeExport(sql,'test',identity.id,randomUUID(),settings)).allowed,false);

    assert.equal((await buy('buy_credit')).status,200);
    const later=[...checkout.values()][1];
    Object.assign(later,{status:'complete',payment_status:'paid',currency:'usd',amount_total:1000,payment_intent:'pi_refund',line_items:{data:[{price:oneTimePrice,quantity:1}]}});
    assert.equal((await send(event('charge.refunded',{customer,livemode:false,refunded:true,payment_intent:'pi_refund'}))).status,200);
    assert.equal((await send(event('checkout.session.completed',later))).status,200);
    assert.equal((await read()).paid_remaining,0);

    assert.equal((await buy('checkout')).status,200);
    const membersession=[...checkout.values()][2];
    assert.equal(membersession.mode,'subscription');
    assert.deepEqual(membersession.line_items,[{price:membershipPrice.id,quantity:1}]);
    assert.equal(membersession.cancel_url,origin+'/mastering-lab/?membership=cancel');
    assert.equal((await buy('portal')).status,200);
    const paused=await accessState(sql,'test',identity.id,{...settings,checkout_available:false,credit_checkout_available:false});
    assert.equal(paused.can_manage,true);
    assert.equal(paused.checkout_available,false);
    subscriptions.push(s({latest_invoice:{...s().latest_invoice,status:'open',amount_paid:0}}));
    assert.equal((await send(event('customer.subscription.created',subscriptions[0]))).status,200);
    assert.equal((await read()).member_active,false);
    subscriptions[0]=s({cancel_at_period_end:true});
    assert.equal((await send(event('invoice.paid',subscriptions[0].latest_invoice))).status,200);
    assert.equal((await read()).member_active,true);
    const memberRequest=randomUUID();
    assert.equal((await consumeExport(sql,'test',identity.id,memberRequest,settings)).allowed,true);
    assert.equal((await buy('checkout')).status,409);
    assert.equal((await buy('buy_credit')).status,409);
    subscriptions[0]=s({status:'past_due'});
    assert.equal((await send(event('invoice.payment_failed',subscriptions[0].latest_invoice))).status,200);
    assert.equal((await read()).member_active,false);
    assert.equal((await consumeExport(sql,'test',identity.id,memberRequest,settings)).allowed,true);
    assert.equal((await consumeExport(sql,'test',identity.id,randomUUID(),settings)).allowed,false);
    subscriptions[0]=s();
    assert.equal((await send(event('invoice.paid',subscriptions[0].latest_invoice))).status,200);
    assert.equal((await read()).member_active,true);
    invoicesByIntent.set('pi_member',[subscriptions[0].latest_invoice]);
    assert.equal((await send(event('charge.refunded',{customer,livemode:false,refunded:true,payment_intent:'pi_member'}))).status,200);
    assert.equal((await read()).member_active,false);
    subscriptions[0]=s({status:'canceled'});
    assert.equal((await send(event('customer.subscription.deleted',subscriptions[0]))).status,200);
    assert.equal((await send(event('invoice.paid',s().latest_invoice))).status,200);
    assert.equal((await read()).member_active,false);
    assert.equal((await accessState(sql,'live',identity.id,settings)).paid_remaining,0);

    // Cross-account portal ownership cannot be selected by request body.
    const noCustomer=await createMasteringBillingSession({db:sql,stripe,settings,identity:{id:'anonymous'},action:'portal',origin});
    assert.equal(noCustomer.status,404);
  }finally{await db.close();}
});

test('complimentary Quick Master follows only the confirmed production email without starting billing',async()=>{
 const {db,sql}=fixture();
 try{
  await db.exec(await readFile('db/007_quick_master.sql','utf8'));
  const confirmed={id:'comp',email:'Comp@Example.Test',confirmedAt:'2026-12-17T12:00:00Z'};
  const additional=['one','two','three','four','five'].map(v=>v+'@example.test');
  const live={...settings,...resolveMasteringRuntime({CONTEXT:'production',MASTERING_LAB_ENABLED:'true',MASTERING_LIVE_COMPLIMENTARY_EMAIL:'comp@example.test',MASTERING_LIVE_ADDITIONAL_COMPLIMENTARY_EMAILS:additional.join(',  ')+','})};
  const route=(user=confirmed,config=live)=>createMasteringAccessHandler({user:async()=>user,config:()=>config,origin:()=>{},db:()=>sql});
  const get=()=>new Request(origin+'/api/mastering-access');
  const post=()=>request('/api/mastering-access',{request_id:randomUUID(),email:'comp@example.test'});
  const access=route();
  for(let i=0;i<5;i++)assert.equal((await access(post())).status,200);
  const state=await (await access(get())).json();
  assert.equal(state.complimentary,true);
  assert.equal(state.member_active,false);
  assert.equal(state.free_remaining,3);
  assert.equal(state.paid_remaining,0);
  for(const f of [route({...confirmed,confirmedAt:undefined}),route({...confirmed,email:'other@example.test'}),route(confirmed,settings),route(confirmed,{...live,complimentaryEmail:''})]){
   assert.equal((await (await f(get())).json()).complimentary,false);
  }
  for(const address of additional){
   const extra=route({...confirmed,id:address,email:address.toUpperCase()});
   for(let i=0;i<4;i++)assert.equal((await extra(post())).status,200);
   const extraState=await (await extra(get())).json();
   assert.equal(extraState.complimentary,true);
   assert.equal(extraState.free_remaining,3);
  }
  const other=route({...confirmed,id:'other',email:'other@example.test'});
  for(let i=0;i<3;i++)assert.equal((await other(post())).status,200);
  assert.equal((await other(post())).status,403);
  const billing=createMasteringMembershipHandler({config:()=>live,user:()=>confirmed,verifyOrigin:()=>{},stripe:()=>{assert.fail('must not start Stripe checkout')}});
  for(const action of ['checkout','buy_credit'])assert.equal((await billing(request('/api/mastering-membership',{action}))).status,409);
 }finally{await db.close();}
});
