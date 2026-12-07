import {masteringStripe,validPrice,memberType,creditType} from './mastering-billing.mjs';
const cache=new Map();
export async function verifyMasteringCatalog(settings, makeStripe=masteringStripe) {
 const {mode,secretKey,memberPrice,creditPrice,portalConfiguration,tax_enabled,memberTaxCode,creditTaxCode}=settings;
 if(!settings.webhook_enabled||!memberPrice.startsWith('price_')||!creditPrice.startsWith('price_')||!portalConfiguration.startsWith('bpc_'))return false;
 const key=[mode,secretKey,memberPrice,creditPrice,portalConfiguration,tax_enabled,memberTaxCode,creditTaxCode].join('|');
 const existing=cache.get(key),now=Date.now();
 if(existing&&existing.until>now)return existing.promise;
 cache.clear();
 const promise=(async()=>{
  try{
   const stripe=makeStripe(secretKey);
   const opt=tax_enabled?{expand:['product']}:{};
   const [member,credit,portal]=await Promise.all([stripe.prices.retrieve(memberPrice,opt),stripe.prices.retrieve(creditPrice,opt),stripe.billingPortal.configurations.retrieve(portalConfiguration)]);
   return validPrice(member,settings,memberType,{checkActive:true})
    && validPrice(credit,settings,creditType,{checkActive:true})
    && portal.active===true && portal.livemode===(mode==='live')
    && portal.features?.subscription_cancel?.enabled===true
    && portal.features?.subscription_cancel?.mode==='at_period_end'
    && portal.features?.subscription_update?.enabled!==true;
  }catch{return false;}
 })();
 cache.set(key,{until:now+60000,promise});
 return promise;
}
export async function guardMasteringSales(settings,verify=verifyMasteringCatalog){
 if(!(settings.checkout_available||settings.credit_checkout_available))return settings;
 return await verify(settings)?settings:{...settings,checkout_available:false,credit_checkout_available:false};
}
