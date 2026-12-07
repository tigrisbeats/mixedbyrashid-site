import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {portalLoginDestination} from '../netlify/functions/portal-login.mjs';
import {presets,masteringSettings,finish,measure,db,wav,audioInfo} from '../mastering-lab/dsp.mjs';

const read=(file)=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
test('portal login returns to the Lab or existing portal, never an external destination',()=>{
  assert.equal(portalLoginDestination('/mastering-lab/'),'/mastering-lab/');
  assert.equal(portalLoginDestination('/memberships/?mixmaster=success'),'/memberships/?mixmaster=success');
  assert.equal(portalLoginDestination('/admin?tab=projects'),'/admin?tab=projects');
  for (const path of ['https://example.invalid','//example.invalid','/\\example.invalid','/\t/example.invalid','/something-else','']) assert.equal(portalLoginDestination(path),'/client');
  assert.match(read('client-dashboard.html'),/href="\/mastering-lab\/"/);
});
test('homepage and Lab preserve the separate personal mastering order and disclose prices',()=>{
  const home=read('index.html'), lab=read('mastering-lab/index.html');
  assert.match(home,/href="\/mastering-lab\/"/);
  assert.match(lab,/href="\/order\?service=mastering"/);
  assert.match(lab,/renews automatically until canceled/i);
  assert.match(lab,/Buy 1 Quick Master for \$10/);
  assert.match(lab,/name="preset"/);
  assert.match(lab,/\.mp3,audio\/wav/);
});
test('all eighteen DSP combinations return a valid 24-bit WAV within the sample ceiling',()=>{
  assert.equal(Object.keys(presets).length,6);
  const rate=44100, left=Float32Array.from({length:4096},(_,i)=>.42*Math.sin(i/7)+(i%2027===0?.35:0));
  for (const preset of Object.keys(presets)) for(const strength of ['light','standard','strong']){
    const output=finish([left],rate,masteringSettings(preset,strength)), result=wav(output,rate);
    assert(db(measure(output).peak)<-1.19);
    assert.equal(new DataView(result).getUint16(34,true),24);
    assert.deepEqual(audioInfo(result),{rate,channels:1});
  }
});

import {resolveMasteringRuntime,sandboxDatabaseMatches} from '../netlify/lib/mastering-config.mjs';
test('reuse of the existing test key is explicit and never applies in production',()=>{
 const testKey='sk_test_example'; const settings={MASTERING_USE_EXISTING_STRIPE_KEY:'true',STRIPE_TEST_SECRET_KEY:testKey};
 assert.equal(resolveMasteringRuntime({CONTEXT:'deploy-preview',...settings}).secretKey,testKey);
 assert.equal(resolveMasteringRuntime({CONTEXT:'production',...settings}).secretKey,'');
 assert.equal(resolveMasteringRuntime({CONTEXT:'deploy-preview',STRIPE_TEST_SECRET_KEY:testKey}).secretKey,'');
});

test('sandbox database guard accepts the intended endpoint and rejects an unrelated database',()=>{
 const host='ep-preview.neon.tech';
 assert.equal(sandboxDatabaseMatches('postgres://user@ep-preview.neon.tech/neondb',host),true);
 assert.equal(sandboxDatabaseMatches('postgres://user@ep-preview-pooler.neon.tech/neondb',host),true);
 assert.equal(sandboxDatabaseMatches('postgres://user@ep-production.neon.tech/neondb',host),false);
 assert.equal(sandboxDatabaseMatches('postgres://user@ep-preview.neon.tech/neondb',''),false);
});

test('tax-inclusive checkout remains disabled pending confirmed registration and both product codes',()=>{
  const base={CONTEXT:'deploy-preview',MASTERING_LAB_ENABLED:'true',MASTERING_BILLING_ENABLED:'true',MASTERING_TEST_SECRET_KEY:'sk_test_fixture',MASTERING_TEST_SIGNING_SECRET:'whsec_fixture',MASTERING_TEST_MEMBER_PRICE_ID:'price_membership',MASTERING_TEST_CREDIT_PRICE_ID:'price_credit',MASTERING_TEST_PORTAL_CONFIG_ID:'bpc_fake',MASTERING_TAX_INCLUSIVE_ENABLED:'true'};
  assert.equal(resolveMasteringRuntime(base).checkout_available,false);
  assert.equal(resolveMasteringRuntime({...base,MASTERING_TAX_REGISTRATION_CONFIRMED:'true'}).tax_enabled,false);
  const ready=resolveMasteringRuntime({...base,MASTERING_TAX_REGISTRATION_CONFIRMED:'true',MASTERING_MEMBER_TAX_CODE:'txcd_1',MASTERING_CREDIT_TAX_CODE:'txcd_2'});
  assert.equal(ready.tax_enabled,true);
  assert.equal(ready.checkout_available,true);
});

test('production checkout stays off until live tax treatment is resolved',()=>{
 const config={CONTEXT:'production',MASTERING_LAB_ENABLED:'true',MASTERING_PAID_LAUNCH_ENABLED:'true',MASTERING_LIVE_SECRET_KEY:'sk_live_fixture',MASTERING_LIVE_SIGNING_SECRET:'whsec_fixture',MASTERING_LIVE_MEMBER_PRICE_ID:'price_live',MASTERING_LIVE_CREDIT_PRICE_ID:'price_credit',MASTERING_LIVE_PORTAL_CONFIG_ID:'bpc_fixture'};
 assert.equal(resolveMasteringRuntime(config).checkout_available,false);
 assert.equal(resolveMasteringRuntime(config).webhook_enabled,true);
 assert.equal(resolveMasteringRuntime({...config,MASTERING_LIVE_TAX_TREATMENT_RESOLVED:'true'}).checkout_available,true);
});

import {createMasteringPublicStatus} from '../netlify/functions/mastering-public-status.mjs';
test('free production launch allows free exports without opening paid checkout',async()=>{
 const settings=resolveMasteringRuntime({CONTEXT:'production',MASTERING_FREE_LAUNCH_ENABLED:'true'});
 assert(settings.enabled);
 assert.equal(settings.checkout_available,false);
 assert.equal(settings.credit_checkout_available,false);
 assert.equal(resolveMasteringRuntime({CONTEXT:'deploy-preview',MASTERING_FREE_LAUNCH_ENABLED:'true'}).enabled,false);
 const request=new Request('https://unit.invalid/api/mastering-public-status');
 const handler=createMasteringPublicStatus({config:()=>settings,db:mode=>{assert.equal(mode,'live');return async()=>[];}});
 assert.deepEqual(await (await handler(request)).json(),{free_exports_available:true,paid_enrollment_open:false,billing_catalog_verified:false});
 const failure=createMasteringPublicStatus({config:()=>settings,db:()=>{throw Error('unavailable')}});
 assert.equal((await failure(request)).status,503);
});

import {guardMasteringSales,verifyMasteringCatalog} from '../netlify/lib/mastering-catalog.mjs';
test('live catalog checks keep sales off when Stripe rejects the launch contract',async()=>{
 const raw={CONTEXT:'production',MASTERING_FREE_LAUNCH_ENABLED:'true',MASTERING_PAID_LAUNCH_ENABLED:'true',MASTERING_LIVE_TAX_TREATMENT_RESOLVED:'true',MASTERING_USE_EXISTING_LIVE_STRIPE_KEY:'true',STRIPE_LIVE_SECRET_KEY:'rk_live_fixture',MASTERING_LIVE_SIGNING_SECRET:'whsec_fixture',MASTERING_LIVE_MEMBER_PRICE_ID:'price_member_verified',MASTERING_LIVE_CREDIT_PRICE_ID:'price_credit_verified',MASTERING_LIVE_PORTAL_CONFIG_ID:'bpc_verified'};
 const settings=resolveMasteringRuntime(raw);
 assert.equal(settings.secretKey,'rk_live_fixture');
 assert.equal(resolveMasteringRuntime({...raw,CONTEXT:'deploy-preview'}).secretKey,'');
 assert.equal(resolveMasteringRuntime({...raw,MASTERING_PAID_LAUNCH_ENABLED:'false'}).checkout_available,false);
 assert.equal((await guardMasteringSales(settings,async()=>false)).checkout_available,false);
 assert.equal((await guardMasteringSales(settings,async()=>true)).checkout_available,true);
 const fake=(good)=>({prices:{retrieve:async id=>id===settings.memberPrice?
  {id,active:true,livemode:true,currency:'usd',unit_amount:good?2000:3000,billing_scheme:'per_unit',type:'recurring',recurring:{interval:'month',interval_count:1,usage_type:'licensed'}}:
  {id,active:true,livemode:true,currency:'usd',unit_amount:1000,billing_scheme:'per_unit',type:'one_time'}},
  billingPortal:{configurations:{retrieve:async()=>({active:true,livemode:true,features:{subscription_cancel:{enabled:true,mode:'at_period_end'},subscription_update:{enabled:false}}})}}
 });
 assert.equal(await verifyMasteringCatalog({...settings,portalConfiguration:'bpc_bad'},()=>fake(false)),false);
 assert.equal(await verifyMasteringCatalog(settings,()=>fake(true)),true);
});
