import {masteringRuntimeConfig} from './mastering-config.mjs';
const clean=x=>String(x||'').trim();
export function resolveStudioBilling(base,c={}){
 const mode=base.mode,secretKey=clean(c.secretKey||base.secretKey),signingSecret=clean(c.signingSecret),
  priceId=clean(c.priceId),portalId=clean(c.portalId||base.portalConfiguration);
 const stripeReady=['test','live'].includes(mode)&&new RegExp('^(sk|rk)_'+mode+'_').test(secretKey);
 const webhookReady=Boolean(stripeReady&&/^price_[A-Za-z0-9]+$/.test(priceId)&&signingSecret.startsWith('whsec_')&&c.webhookEnabled==='true');
 const portalAvailable=Boolean(stripeReady&&/^bpc_[A-Za-z0-9]+$/.test(portalId));
 const ownerReviewedReady=c.calendarReady==='true'&&c.bookingVerified==='true'&&c.ownerReviewEnabled==='true'&&c.songWorkflowVerified==='true';
 const taxResolved=c.taxResolved==='true'&&c.taxMode==='none';
 const salesAvailable=Boolean(webhookReady&&portalAvailable&&ownerReviewedReady&&taxResolved&&c.salesEnabled==='true');
 return {mode,secretKey,signingSecret,priceId,portalId,webhookReady,portalAvailable,ownerReviewedReady,taxResolved,salesAvailable};
}
export function studioBillingRuntime(){
 const base=masteringRuntimeConfig();
 const prefix=base.mode==='test'?'STUDIO_MEMBER_TEST_':base.mode==='live'?'STUDIO_MEMBER_LIVE_':null;
 if(!prefix)return resolveStudioBilling(base);
 const env=k=>Netlify.env.get(prefix+k);
 return resolveStudioBilling(base,{secretKey:env('STRIPE_KEY'),signingSecret:env('SIGNING_SECRET'),priceId:env('PRICE_ID'),
  portalId:env('PORTAL_CONFIG_ID'),webhookEnabled:env('WEBHOOK_ENABLED'),salesEnabled:env('BILLING_ENABLED'),
  calendarReady:env('CALENDAR_READY'),bookingVerified:env('BOOKING_WORKFLOW_VERIFIED'),
  ownerReviewEnabled:env('OWNER_REVIEW_ENABLED'),songWorkflowVerified:env('RECORDED_SONG_WORKFLOW_VERIFIED'),
  taxResolved:env('TAX_TREATMENT_RESOLVED'),taxMode:env('TAX_MODE'),
 });
}
