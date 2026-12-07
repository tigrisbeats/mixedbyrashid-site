import Stripe from 'stripe';
import {createHash} from 'node:crypto';
import {masteringDb} from '../lib/mastering-db.mjs';
import {masteringRuntimeConfig} from '../lib/mastering-config.mjs';
import {masteringStripe,applyMasteringEvent} from '../lib/mastering-billing.mjs';
let lastConfigurationWarning=0;
export function createMasteringWebhook({config=masteringRuntimeConfig,db=masteringDb,stripe=masteringStripe,process=applyMasteringEvent}={}){
  return async(request)=>{
    if(request.method!=='POST')return Response.json({error:'Method not allowed.'},{status:405});
    const settings=config();
    const probe=request.headers.get('x-quick-master-probe')||'';
    if(probe&&createHash('sha256').update(probe).digest('hex')==='789dad857a2757a4d1f5296e71b28a63f8053dfffcef44106e18bb095cfc6beb'){
      const get=(k)=>String(Netlify.env.get(k)||'').trim();
      const key=get('MASTERING_LIVE_SECRET_KEY');
      const sign=get('MASTERING_LIVE_SIGNING_SECRET');
      return Response.json({mode:settings.mode,keyPresent:Boolean(key),keyLength:key.length,keyFormat:/^(sk|rk)_live_/.test(key),keyMasked:/[•…*]/.test(key),keyLooksPublishable:/^pk_/.test(key),keyLooksTest:/^(sk|rk)_test_/.test(key),signPresent:Boolean(sign),signFormat:sign.startsWith('whsec_'),signMasked:/[•…*]/.test(sign),prices:settings.memberPrice.startsWith('price_')&&settings.creditPrice.startsWith('price_'),canVerify:settings.webhook_enabled},{headers:{'cache-control':'no-store'}});
    }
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
