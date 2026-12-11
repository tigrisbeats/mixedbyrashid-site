import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {studioDepositCents,studioDepositPaid,STUDIO_RATE_CENTS} from '../netlify/lib/portal-rules.mjs';
import {createStudioDepositStatus} from '../netlify/functions/studio-deposit-status.mjs';
import {livePaymentLink} from '../netlify/lib/live-payment-links.mjs';

test('new retail studio deposits are exactly half for every supported session length',async()=>{
 const seen=new Set();
 for(let hours=2;hours<=12;hours++){
  assert.equal(studioDepositCents(hours),hours*STUDIO_RATE_CENTS/2);
  const url=new URL(livePaymentLink('studio',String(hours)));
  assert.match(url.origin,/^https:\/\/(?:book|buy)\.stripe\.com$/);
  assert(!seen.has(url.href));seen.add(url.href);
 }
 const pages=await Promise.all(['booking.html','index.html','policies.html'].map(p=>readFile(new URL('../'+p,import.meta.url),'utf8')));
 for(const page of pages){
  assert.match(page,/50%/);assert.doesNotMatch(page,/25% of the session total|25% deposit|total \* 0\.25/);
 }
 assert.match(pages[0],/render\(paidCents\)/);
});
test('valid prepaid legacy deposits are still recognized and their actual amount is returned',async()=>{
 for(const [hours,amount] of [[2,6000],[3,6000],[4,6000],[5,7500],[12,18000],[5,15000]]){
  assert(studioDepositPaid(hours,amount));
  const check=createStudioDepositStatus({runtimeConfig:()=>({mode:'live'}),database:()=>async()=>[{session_hours:hours,amount_total_cents:amount}]});
  const response=await check(new Request('https://example.test/api/studio-deposit-status?session_id=cs_live_123456789'));
  assert.deepEqual(await response.json(),{paid:true,hours,deposit_paid_cents:amount});
 }
 for(const [hours,amount] of [[5,7499],[5,10000],[5,30001],[1,6000],[13,20000],[4,-1]])assert.equal(studioDepositPaid(hours,amount),false);
});
