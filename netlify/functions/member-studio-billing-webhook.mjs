import Stripe from 'stripe';
import {masteringDb} from '../lib/mastering-db.mjs';
import {masteringStripe} from '../lib/mastering-billing.mjs';
import {studioBillingRuntime} from '../lib/member-studio-billing-config.mjs';
import {applyStudioBillingEvent} from '../lib/member-studio-billing.mjs';
const json=(status,body)=>Response.json(body,{status});
export function createStudioBillingWebhook({config=studioBillingRuntime,db=masteringDb,stripe=masteringStripe,apply=applyStudioBillingEvent}={}){
 return async request=>{
  if(request.method!=='POST')return json(405,{error:'Method not allowed.'});
  const c=config();
  if(!c.webhookReady)return json(503,{error:'Studio webhook is not configured.'});
  let event;
  try{
   if(Number(request.headers.get('content-length'))>1000000)return json(413,{error:'Webhook too large.'});
   const text=await request.text();
   if(Buffer.byteLength(text)>1000000)return json(413,{error:'Webhook too large.'});
   event=Stripe.webhooks.constructEvent(text,request.headers.get('stripe-signature'),c.signingSecret);
  }catch{return json(400,{error:'Invalid Stripe signature.'});}
  if(event.livemode!==(c.mode==='live'))return json(400,{error:'Unexpected Stripe mode.'});
  try{await apply({event,db:db(c.mode),stripe:stripe(c.secretKey),c});return json(200,{received:true});}
  catch(e){console.error('studio-member-webhook-retry',{type:event.type,code:e.code||'unknown'});return json(500,{error:'Webhook processing failed. Retry delivery.'});}
 };
}
export default createStudioBillingWebhook();
export const config={path:'/api/member-studio-billing-webhook'};
