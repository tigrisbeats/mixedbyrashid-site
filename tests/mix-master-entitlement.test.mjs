import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {bundleType,verifiedMixMasterCycle,reconcileMixMasterCycles,mixMasterAllowance,claimMixMasterPair} from '../netlify/lib/mix-master-entitlement.mjs';

const now=Math.floor(Date.now()/1000);
const itemId='si_test_bundle',subId='sub_test_bundle',priceId='price_test_bundle',userId='test-booking-user',customerId='cus_test_bundle';
const account={mode:'test',user_id:userId,stripe_customer_id:customerId};
const start=now-1000,end=now+1000;
function settled(invoiceId='in_test_month_1',periodStart=start,periodEnd=end){
 return {id:subId,livemode:false,customer:customerId,metadata:{service:bundleType,identity_id:userId},status:'active',collection_method:'charge_automatically',
   items:{has_more:false,data:[{id:itemId,quantity:1,current_period_start:periodStart,current_period_end:periodEnd,
     price:{id:priceId,currency:'usd',livemode:false,unit_amount:10000,billing_scheme:'per_unit',type:'recurring',
       recurring:{interval:'month',interval_count:1,usage_type:'licensed'}}}]},
   latest_invoice:{id:invoiceId,livemode:false,customer:customerId,status:'paid',currency:'usd',amount_paid:10000,
     collection_method:'charge_automatically',parent:{subscription_details:{subscription:subId}},
     lines:{has_more:false,data:[{currency:'usd',quantity:1,parent:{subscription_item_details:{subscription_item:itemId,proration:false}},pricing:{price_details:{price:priceId}},
       period:{start:periodStart,end:periodEnd}}]}}
 };
}
test('five-song access accepts only the correct settled Stripe price, identity and current service period',()=>{
 assert(verifiedMixMasterCycle(settled(),account,priceId,now));
 for(const mutate of [
  s=>s.livemode=true,s=>s.metadata.identity_id='another-user',s=>s.customer='cus_other',
  s=>s.status='past_due',s=>s.collection_method='send_invoice',s=>s.latest_invoice.status='open',
  s=>s.latest_invoice.amount_paid=2000,s=>s.latest_invoice.customer='cus_other',
  s=>s.latest_invoice.parent.subscription_details.subscription='sub_other',
  s=>s.latest_invoice.lines.data[0].parent.subscription_item_details.proration=true,
  s=>s.latest_invoice.lines.data[0].period.end=start,s=>s.latest_invoice.lines.data[0].pricing.price_details.price='price_other',
  s=>s.items.data[0].price.recurring.interval='year',s=>s.items.data[0].price.unit_amount=2000,s=>s.items.data[0].quantity=2,
 ]){const s=settled();mutate(s);assert.equal(verifiedMixMasterCycle(s,account,priceId,now),null);}
 assert.equal(verifiedMixMasterCycle(settled('in_expired',now-5000,now-2000),account,priceId,now),null);
 assert.equal(verifiedMixMasterCycle(settled(),account,undefined,now),null);
});

test('paired claims cap at five per cycle, remain idempotent, reconcile renewal and honor holds',async()=>{
 const db=new PGlite();
 const qTag=(conn)=>(parts,...vals)=>conn.query(parts.reduce((acc,x,i)=>acc+(i?'$'+i:'')+x,''),vals).then(r=>r.rows);
 const q=qTag(db);q.begin=fn=>db.transaction(tx=>fn(qTag(tx)));
 try{
  for(const f of ['007_quick_master.sql','008_mix_master_cycle.sql'])await db.exec(await readFile('db/'+f,'utf8'));
  await db.query("INSERT INTO quick_master_accounts (mode,user_id,stripe_customer_id) VALUES ('test',$1,$2),('live',$1,'cus_live'),('test','other-user','cus_other')",[userId,customerId]);
  const sync=s=>q.begin(tx=>reconcileMixMasterCycles(tx,account,s,priceId,now));
  const input=(canonicalSongId=randomUUID(),requestId=randomUUID(),extra={})=>({mode:'test',userId,canonicalSongId,requestId,...extra});
  assert.equal((await claimMixMasterPair(q,input())).reason,'membership_required');
  const activated=await sync([settled()]);
  assert(activated?.id);
  assert.equal((await mixMasterAllowance(q,'test',userId)).remaining,5);
  assert.equal((await sync([settled()])).id,activated.id);
  const first=input(),repeats=await Promise.all([claimMixMasterPair(q,first),claimMixMasterPair(q,first)]);
  assert(repeats.every(r=>r.allowed&&r.claimId===repeats[0].claimId));
  assert.equal((await claimMixMasterPair(q,{...first,canonicalSongId:randomUUID()})).reason,'request_conflict');
  assert.equal((await claimMixMasterPair(q,{...first,requestId:randomUUID()})).claimId,repeats[0].claimId);
  const burst=await Promise.all(Array.from({length:8},()=>claimMixMasterPair(q,input())));
  assert.equal(burst.filter(x=>x.allowed).length,4);
  assert.equal((await mixMasterAllowance(q,'test',userId)).remaining,0);
  assert.equal((await claimMixMasterPair(q,input(undefined,undefined,{mode:'live'}))).reason,'membership_required');
  assert.equal((await claimMixMasterPair(q,input(undefined,undefined,{userId:'other-user'}))).reason,'membership_required');
  // Renewal grants the next five without removing historical pair claims.
  const next=settled('in_test_month_2',now-10,now+2500);
  assert((await sync([next]))?.id);
  assert.equal((await mixMasterAllowance(q,'test',userId)).remaining,5);
  await db.query('INSERT INTO quick_master_subscription_holds (mode,stripe_subscription_id,reason,event_id) VALUES ($1,$2,$3,$4)',['test',subId,'refund','evt_test']);
  assert.equal((await claimMixMasterPair(q,input())).reason,'membership_required');
  assert.equal(await sync([next]),null);
  assert.equal(await mixMasterAllowance(q,'test',userId),null);
  // Retrying returns an existing claim identity, not a new project or unit.
  assert.equal((await claimMixMasterPair(q,first)).claimId,repeats[0].claimId);
 }finally{await db.close();}
});
