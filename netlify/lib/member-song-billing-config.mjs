import {masteringRuntimeConfig} from './mastering-config.mjs';
import {memberSongConfig} from './member-song-storage.mjs';

export function resolveMemberSongBilling(base,intake,config={}){
 const mode=base.mode;
 const secretKey=String(config.secretKey||base.secretKey||'').trim();
 const signingSecret=String(config.signingSecret||'').trim();
 const priceId=String(config.priceId||'').trim();
 const portalId=String(config.portalId||base.portalConfiguration||'').trim();
 const taxMode=config.taxMode;
 const taxCode=String(config.taxCode||'').trim();
 const stripeReady=['test','live'].includes(mode)&&new RegExp('^(sk|rk)_'+mode+'_').test(secretKey);
 const priceReady=/^price_[A-Za-z0-9]+$/.test(priceId);
 const portalAvailable=Boolean(stripeReady&&/^bpc_[A-Za-z0-9]+$/.test(portalId));
 const webhookReady=Boolean(stripeReady&&priceReady&&signingSecret.startsWith('whsec_')&&config.webhookEnabled==='true');
 const taxResolved=Boolean(config.taxResolved==='true'&&(taxMode==='none'||(taxMode==='inclusive'&&config.taxRegistration==='true'&&/^txcd_\d+$/.test(taxCode))));
 const salesAvailable=Boolean(webhookReady&&portalAvailable&&intake.mode===mode&&intake.enabled&&config.salesEnabled==='true'&&taxResolved);
 return {mode,secretKey,signingSecret,priceId,portalId,taxMode,taxCode,taxResolved,portalAvailable,webhookReady,salesAvailable};
}

export function memberSongBillingRuntime(){
 const base=masteringRuntimeConfig();
 const prefix=base.mode==='test'?'MIX_MASTER_TEST_':base.mode==='live'?'MIX_MASTER_LIVE_':null;
 if(!prefix)return resolveMemberSongBilling(base,{}, {});
 const env=name=>Netlify.env.get(prefix+name);
 return resolveMemberSongBilling(base,memberSongConfig(),{
  secretKey:env('STRIPE_KEY'),signingSecret:env('SIGNING_SECRET'),priceId:env('PRICE_ID'),portalId:env('PORTAL_CONFIG_ID'),
  taxMode:env('TAX_MODE'),taxCode:env('TAX_CODE'),taxResolved:env('TAX_TREATMENT_RESOLVED'),
  taxRegistration:env('TAX_REGISTRATION_CONFIRMED'),salesEnabled:env('BILLING_ENABLED'),webhookEnabled:env('WEBHOOK_ENABLED'),
 });
}
