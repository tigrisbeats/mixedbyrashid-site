import Stripe from 'stripe';
import {masteringDb} from '../lib/mastering-db.mjs';
import {masteringRuntimeConfig} from '../lib/mastering-config.mjs';
import {masteringStripe,applyMasteringEvent} from '../lib/mastering-billing.mjs';
let lastConfigurationWarning=0;
export function createMasteringWebhook({config=masteringRuntimeConfig,db=masteringDb,stripe=masteringStripe,process=applyMasteringEvent}={}){
  return async(request)=>{
    if(request.method!=='POST')return Response.json({error:'Method not allowed.'},{status:405});
    const settings=config();
    if(!settings.webhook_enabled){
      const now=Date.now();
      if(settings.mode==='live'&&now-lastConfigurationWarning>60000){
        lastConfigurationWarning=now;
        console.warn('quick-master-live-config',{
          stripeKeyPresent:Boolean(settings.secretKey),
          stripeKeyFormat:/^(sk|rk)_live_/.test(settings.secretKey),
          signingSecretPresent:Boolean(settings.signingSecret),
          signingSecretFormat:settings.signingSecret.startsWith('whsec_'),
          pricesConfigured:settings.memberPrice.startsWith('price_')&&settings.creditPrice.startsWith('price_'),
        });
      }
      return Response.json({error:'Quick Master webhook is not configured.'},{status:503});
    }
    let event;
    try{
      if(Number(request.headers.get('content-length'))>1_000_000)return Response.json({error:'Webhook payload too large.'},{status:413});
      const payload=await request.text();
      if(Buffer.byteLength(payload)>1_000_000)return Response.json({error:'Webhook payload too large.'},{status:413});
      event=Stripe.webhooks.constructEvent(payload,request.headers.get('stripe-signature'),settings.signingSecret);
    }catch{return Response.json({error:'Invalid Stripe signature.'},{status:400});}
    if(event.livemode!==(settings.mode==='live'))return Response.json({error:'Unexpected Stripe mode.'},{status:400});
    try{
      await process({db:db(settings.mode),stripe:stripe(settings.secretKey),settings,event});
      return Response.json({received:true});
    }catch(e){
      console.error('mastering-billing-webhook-failed',{id:event.id,type:event.type,code:e.code||'unknown'});
      return Response.json({error:'Webhook processing failed. Retry delivery.'},{status:500});
    }
  };
}
export default createMasteringWebhook();
export const config={path:'/api/mastering-billing-webhook'};
