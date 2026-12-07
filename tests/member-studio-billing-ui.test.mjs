import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {studioBillingControls,studioBillingRedirect} from '../memberships/studio-billing.mjs';
import {createStudioBillingHandler} from '../netlify/functions/member-studio-billing.mjs';
test('Studio signup is invisible unless server enrollment is ready, and existing access stays visible',async()=>{
 const part=await readFile(new URL('../memberships/index.html',import.meta.url),'utf8');
 assert.match(part,/id="studio-join"[^>]*hidden/);
 assert.match(part,/href="\/studio-membership\/" hidden/);
 assert.deepEqual(studioBillingControls(503),{join:false,member:false,manage:false,signIn:false});
 assert.equal(studioBillingControls(401,{enrollment_open:true}).signIn,true);
 assert.equal(studioBillingControls(200,{sales_available:true}).join,true);
 assert.deepEqual(studioBillingControls(200,{sales_available:true,membership_active:true,can_manage:true}),
  {join:false,member:true,manage:true,signIn:false});
 assert.equal(studioBillingControls(200,{can_manage:true}).join,false);
 assert.equal(studioBillingRedirect('checkout','https://checkout.stripe.com/test'),'https://checkout.stripe.com/test');
 for(const u of ['https://billing.stripe.com/test','https://checkout.stripe.com.attacker.test','http://checkout.stripe.com/test','https://user@checkout.stripe.com/test'])
  assert.throws(()=>studioBillingRedirect('checkout',u));
});
test('Guest Studio status exposes only the open boolean, never member billing data',async()=>{
 const f=createStudioBillingHandler({verify:()=>{},settings:()=>({mode:'live',salesAvailable:true,secretKey:'private'}),
  authenticate:async()=>{throw Object.assign(new Error(),{statusCode:401});}});
 const response=await f(new Request('https://fixture.test/api/member-studio-billing'));
 assert.equal(response.status,401);
 assert.deepEqual(await response.json(),{error:'Sign in to access membership billing.',enrollment_open:true});
});
