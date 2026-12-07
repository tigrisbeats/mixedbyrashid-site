import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import Stripe from 'stripe';
import {studioType,currentStudioPaidTerm,studioTermCoversRequest,studioPaidTermResolver} from '../netlify/lib/member-studio-terms.mjs';
import {resolveStudioBilling} from '../netlify/lib/member-studio-billing-config.mjs';
import {createStudioBillingHandler} from '../netlify/functions/member-studio-billing.mjs';
import {createStudioBillingWebhook} from '../netlify/functions/member-studio-billing-webhook.mjs';

const env={secretKey:'rk_test_mock',signingSecret:'whsec_studio_fixture',priceId:'price_studio123',portalId:'bpc_studio1',
 taxMode:'none',taxResolved:'true',salesEnabled:'true',webhookEnabled:'true',calendarReady:'true',bookingVerified:'true',
 ownerReviewEnabled:'true',songWorkflowVerified:'true'};
const setup=(overrides={},base={mode:'test'})=>resolveStudioBilling(base,{...env,...overrides});
const c=setup(),person={id:'member-identity',email:'owner@example.test'},customer='cus_bundle',origin='https://preview.example.test';
function testDb(){
 const engine=new PGlite();
 const q=on=>(parts,...vars)=>on.query(parts.reduce((s,part,i)=>s+(i?'$'+i:'')+part,''),vars).then(r=>r.rows);
 const db=q(engine);db.begin=fn=>engine.transaction(tx=>fn(q(tx)));
 return {engine,db};
}
async function migrate(engine){
 for(const name of ['007_quick_master.sql','013_member_studio_billing.sql'])await engine.exec(await readFile('db/'+name,'utf8'));
}
const validPrice={id:c.priceId,livemode:false,active:true,currency:'usd',unit_amount:50000,billing_scheme:'per_unit',
 type:'recurring',recurring:{interval:'month',interval_count:1,usage_type:'licensed'}};
const validPortal={id:c.portalId,livemode:false,active:true,features:{payment_method_update:{enabled:true},subscription_cancel:{enabled:true,mode:'at_period_end'},subscription_update:{enabled:false}}};
function fakeStripe(){
 let catalogPrice=validPrice,portal=validPortal,customerCreations=0;
 const sessions=new Map(),created=[],subs=[],paymentMap=new Map();
 const stripe={
  prices:{retrieve:async()=>catalogPrice},
  billingPortal:{configurations:{retrieve:async()=>portal},sessions:{create:async x=>{assert.equal(x.customer,customer);return {url:'https://billing.stripe.com/test'};}}},
  customers:{create:async()=>{customerCreations++;return {id:customer,livemode:false}}},
  checkout:{sessions:{create:async (x,options)=>{created.push({x,options});const id='cs_test_'+created.length;
    const session={...x,id,status:'open',livemode:false,url:'https://checkout.stripe.com/'+id};
    sessions.set(id,session);return session;},retrieve:async id=>sessions.get(id)}},
  subscriptions:{list:async()=>({data:subs,has_more:false})},
  invoicePayments:{list:async x=>({data:(paymentMap.get(x.payment.payment_intent)||[]).map(invoice=>({invoice})),has_more:false})},
 };
 return {stripe,created,subs,paymentMap,customers:()=>customerCreations,price:p=>{catalogPrice=p},portal:p=>{portal=p}};
}
function paid(overrides={}){
 const now=Math.floor(Date.now()/1000), start=now-60,end=now+86400;
 return {id:'sub_123',livemode:false,status:'active',customer,collection_method:'charge_automatically',
  metadata:{service:studioType,identity_id:person.id},
  items:{data:[{id:'si_mix1',price:validPrice,current_period_start:start,current_period_end:end,quantity:1}]},
  latest_invoice:{id:'in_123',livemode:false,status:'paid',currency:'usd',amount_paid:50000,
    collection_method:'charge_automatically',customer,parent:{subscription_details:{subscription:'sub_123',metadata:{service:studioType,identity_id:person.id}}},
    lines:{has_more:false,data:[{currency:'usd',quantity:1,parent:{subscription_item_details:{subscription_item:'si_mix1',proration:false}},
      pricing:{price_details:{price:c.priceId}},period:{start,end}}]}},
  ...overrides
 };
}
const post=(action,source=origin)=>new Request(origin+'/api/member-studio-billing',{method:'POST',headers:{origin:source},body:JSON.stringify({action,price:'price_bypass',identity_id:'not-owner'})});
const verify=r=>{if(r.headers.get('origin')!==origin)throw Object.assign(new Error(),{statusCode:403})};
const evt=(type,object,over={})=>({id:'evt_'+randomUUID(),livemode:false,type,data:{object},...over});

test('Studio sales require separate webhook, staff, storage and explicit tax-ready gates',()=>{
 assert.equal(c.salesAvailable,true);
 assert.equal(setup({calendarReady:'false'}).salesAvailable,false);
 assert.equal(setup({bookingVerified:'false'}).salesAvailable,false);
 assert.equal(setup({ownerReviewEnabled:'false'}).salesAvailable,false);
 assert.equal(setup({songWorkflowVerified:'false'}).salesAvailable,false);
 assert.equal(setup({webhookEnabled:'false'}).salesAvailable,false);
 assert.equal(setup({taxResolved:'false'}).salesAvailable,false);
 assert.equal(setup({taxMode:'inclusive'}).salesAvailable,false);
 assert.equal(setup({taxMode:'inclusive',taxRegistration:'true',taxCode:'txcd_1234'}).salesAvailable,false);
 assert.equal(setup({}, {mode:'live'}).salesAvailable,false);
 assert.equal(setup({salesEnabled:'false'}).portalAvailable,true);
});

test('Identity-bound checkout validates price and cancellation and does not stack an existing plan',async()=>{
 const {engine,db}=testDb();try{
  await migrate(engine);
  const f=fakeStripe();
  const api=createStudioBillingHandler({settings:()=>c,verify,authenticate:async()=>person,db:()=>db,stripe:()=>f.stripe});
  const paused=createStudioBillingHandler({settings:()=>setup({salesEnabled:'false'}),verify,authenticate:async()=>person,db:()=>db,stripe:()=>f.stripe});
  assert.equal((await api(post('checkout','https://outside.test'))).status,403);
  assert.equal((await paused(post('checkout'))).status,503);
  f.price({...validPrice,unit_amount:2000});
  assert.equal((await api(post('checkout'))).status,503);
  f.price(validPrice);
  f.portal({...validPortal,features:{...validPortal.features,subscription_cancel:{enabled:true,mode:'immediately'}}});
  assert.equal((await api(post('checkout'))).status,503);
  f.portal(validPortal);
  const replies=await Promise.all([api(post('checkout')),api(post('checkout'))]);assert(replies.every(r=>r.status===200));
  const data=await Promise.all(replies.map(r=>r.json()));assert.equal(data[0].url,data[1].url);
  assert.equal(f.created.length,1);assert.equal(f.customers(),1);
  const x=f.created[0].x;
  assert.deepEqual(x.line_items,[{price:c.priceId,quantity:1}]);assert.deepEqual(x.automatic_tax,{enabled:false});
  assert.equal(x.metadata.identity_id,person.id);assert.equal(x.metadata.service,studioType);
  assert.equal(x.success_url,origin+'/memberships/?studio_membership=success');
  f.subs.push(paid());
  assert.equal((await api(post('checkout'))).status,409);
  assert.equal((await paused(post('portal'))).status,200);
  const g=await paused(new Request(origin+'/api/member-studio-billing'));
  assert.deepEqual(await g.json(),{sales_available:false,can_manage:true,membership_active:false,paid_through:null,deposit_required:false,booking_is_owner_reviewed:true});
 }finally{await engine.close();}
});

test('real Stripe fixture signatures, paid matching invoice, no queue effect until verified, and owner-reviewed term boundaries and risk revocation',async()=>{
 const {engine,db}=testDb();try{
  await migrate(engine);
  await engine.query('INSERT INTO quick_master_accounts(mode,user_id,stripe_customer_id) VALUES($1,$2,$3)',['test',person.id,customer]);
  const f=fakeStripe(),route=createStudioBillingWebhook({config:()=>c,db:()=>db,stripe:()=>f.stripe});
  function send(e,tamper=false){
    const payload=JSON.stringify(e),sig=Stripe.webhooks.generateTestHeaderString({payload,secret:env.signingSecret});
    return route(new Request(origin+'/api/member-studio-billing-webhook',{method:'POST',headers:{'stripe-signature':sig},body:tamper?payload+' ':payload}));
  }
  f.subs.push(paid());
  const invoice=f.subs[0].latest_invoice,paymentEvent=evt('invoice.paid',invoice);
  assert.equal((await send(paymentEvent,true)).status,400);
  assert.equal((await send({...paymentEvent,livemode:true})).status,400);
  const account=()=>currentStudioPaidTerm(db,{mode:'test',memberId:person.id});
  assert.equal(await account(),null);
  const unpaidCheckout=evt('checkout.session.completed',{mode:'subscription',status:'complete',payment_status:'unpaid',customer,metadata:{service:studioType,identity_id:person.id}});
  assert.equal((await send(unpaidCheckout)).status,200);
  assert.equal(await account(),null);
  assert.equal((await send(paymentEvent)).status,200);
  assert.equal((await account()).tier,'studio');
  assert.equal((await send(paymentEvent)).status,200);
  assert.equal((await engine.query('SELECT count(*)::int AS n FROM member_studio_paid_terms')).rows[0].n,1);
  const term=await account();
  const inside=new Date(Date.now()+3600000).toISOString(), outside=new Date(+new Date(term.endsAt)+1).toISOString();
  assert.equal((await db.begin(q=>studioTermCoversRequest(q,{mode:'test',memberId:person.id,paidTermId:term.id,start:inside,end:term.endsAt}))).id,term.id);
  assert.equal(await db.begin(q=>studioTermCoversRequest(q,{mode:'test',memberId:person.id,paidTermId:term.id,start:inside,end:outside})),null);
  assert.equal(await db.begin(q=>studioTermCoversRequest(q,{mode:'test',memberId:'other',start:inside,end:term.endsAt})),null);
  assert.equal(await currentStudioPaidTerm(db,{mode:'live',memberId:person.id}),null);
  const resolve=studioPaidTermResolver('test');
  assert.equal((await db.begin(q=>resolve(q,{memberId:person.id,paidTermId:term.id,lock:true}))).id,term.id);
  assert.equal(await db.begin(q=>resolve(q,{memberId:person.id,paidTermId:randomUUID(),lock:true})),null);

  await send(evt('customer.subscription.updated',paid({metadata:{service:'quick_master_membership'}})));
  assert.equal((await account()).tier,'studio');
  f.paymentMap.set('pi_bundle',[invoice]);
  const risk=evt('charge.refunded',{livemode:false,refunded:true,customer,payment_intent:'pi_bundle'});
  assert.equal((await send(risk)).status,200);
  assert.equal(await account(),null);
  // Replayed or fresh historical lifecycle events observe the authoritative held subscription.
  assert.equal((await send(evt('invoice.paid',invoice))).status,200);
  assert.equal(await account(),null);
  assert.equal((await engine.query('SELECT member_until FROM quick_master_accounts')).rows[0].member_until,null);
 }finally{await engine.close();}
});
