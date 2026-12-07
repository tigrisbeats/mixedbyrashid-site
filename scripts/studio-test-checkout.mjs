// Never run this on a context with live data. No public QA routes are added.
import postgres from 'postgres';
import {resolveMasteringRuntime,sandboxDatabaseMatches} from '../netlify/lib/mastering-config.mjs';
import {resolveStudioBilling} from '../netlify/lib/member-studio-billing-config.mjs';
import {createStudioBillingHandler} from '../netlify/functions/member-studio-billing.mjs';

const env=process.env;
const origin='https://deploy-preview-35--mixedbyrashid.netlify.app';
const subject='mbr-studio-checkout-qa-20261207-v1';
const dbUrl=env.MASTERING_TEST_DATABASE_URL;
const host=env.MASTERING_TEST_DB_HOST;
const base=resolveMasteringRuntime(env);
const testKey=env.STUDIO_MEMBER_TEST_STRIPE_KEY||base.secretKey;
if(env.CONTEXT!=='deploy-preview'||env.DEPLOY_PRIME_URL!==origin||base.mode!=='test'||
 !/^(sk|rk)_test_/.test(testKey)||!sandboxDatabaseMatches(dbUrl,host)||sandboxDatabaseMatches(env.DATABASE_URL,host))
 throw new Error('Studio Sandbox checkout guard failed.');
const p='STUDIO_MEMBER_TEST_';
const c=resolveStudioBilling(base,{secretKey:testKey,priceId:env[p+'PRICE_ID'],portalId:env[p+'PORTAL_CONFIG_ID'],
 signingSecret:env[p+'SIGNING_SECRET'],webhookEnabled:env[p+'WEBHOOK_ENABLED'],
 taxMode:env[p+'TAX_MODE'],taxResolved:env[p+'TAX_TREATMENT_RESOLVED'],
 // These true values apply only to this single synthetic Identity in this build process.
 calendarReady:'true',bookingVerified:'true',ownerReviewEnabled:'true',songWorkflowVerified:'true',salesEnabled:'true'
});
if(!c.salesAvailable||c.priceId!=='price_1UjsnbJfzqG0a5QETQF3Oa7e')throw new Error('Sandbox Studio monthly price or gates did not match.');
const sql=postgres(dbUrl,{max:2,idle_timeout:5,connect_timeout:10,prepare:false,ssl:'require'});
try{
 const handler=createStudioBillingHandler({settings:()=>c,verify:r=>{
  if(r.headers.get('origin')!==origin||new URL(r.url).origin!==origin)throw new Error('Wrong preview origin.');
 },authenticate:async()=>({id:subject}),db:()=>sql});
 const response=await handler(new Request(origin+'/api/member-studio-billing',{method:'POST',headers:{origin,'content-type':'application/json'},body:'{"action":"checkout"}'}));
 const d=await response.json();
 if(response.status!==200||typeof d.url!=='string'||new URL(d.url).hostname!=='checkout.stripe.com')
  throw new Error('The Studio sandbox checkout flow did not open: HTTP '+response.status+'.');
 const [row]=await sql`SELECT stripe_session_id FROM member_studio_checkout_state WHERE mode='test' AND member_id=${subject}`;
 if(!/^cs_test_/.test(row?.stripe_session_id||''))throw new Error('No test-only checkout was stored for the synthetic Identity.');
 console.log('MBR_STUDIO_CHECKOUT_QA PASS_CREATED_TEST_CHECKOUT');
}finally{await sql.end({timeout:5});}
