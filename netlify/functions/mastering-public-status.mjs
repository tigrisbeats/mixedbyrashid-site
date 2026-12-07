import {masteringRuntimeConfig} from '../lib/mastering-config.mjs';
import {verifyMasteringCatalog} from '../lib/mastering-catalog.mjs';
import {masteringDb} from '../lib/mastering-db.mjs';
const reply=(v,status=200)=>Response.json(v,{status,headers:{'cache-control':'no-store'}});
export function createMasteringPublicStatus({config=masteringRuntimeConfig, db=masteringDb,verify=verifyMasteringCatalog}={}){
 return async (request)=>{
  if(request.method!=='GET')return reply({error:'Method not allowed.'},405);
  const flags={free_exports_available:false,paid_enrollment_open:false,billing_catalog_verified:false};
  try{
   const settings=config();
   if(!settings.enabled)return reply(flags);
   const sql=db(settings.mode);
   await sql`SELECT a.user_id FROM quick_master_accounts a, quick_master_exports e, quick_master_credits c, quick_master_payment_holds h WHERE FALSE`;
   const catalog=await verify(settings);
   return reply({free_exports_available:true,paid_enrollment_open:Boolean(catalog&&(settings.checkout_available||settings.credit_checkout_available)),billing_catalog_verified:catalog});
  }catch{return reply(flags,503)}
 };
}
export default createMasteringPublicStatus();
export const config={path:'/api/mastering-public-status'};
