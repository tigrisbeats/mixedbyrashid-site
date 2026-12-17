import {portalUser,verifyPortalMutation} from '../lib/auth.mjs';
import {masteringDb} from '../lib/mastering-db.mjs';
import {guardMasteringSales} from '../lib/mastering-catalog.mjs';
import {masteringRuntimeConfig} from '../lib/mastering-config.mjs';
import {masteringStripe,createMasteringBillingSession} from '../lib/mastering-billing.mjs';
import {hasComplimentaryMastering} from '../lib/mastering-comp-access.mjs';
const json=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});
export function createMasteringMembershipHandler({config=masteringRuntimeConfig,user=portalUser,verifyOrigin=verifyPortalMutation,db=masteringDb,stripe=masteringStripe,manage=createMasteringBillingSession,authorizeSales=async s=>s}={}){
  return async(request)=>{
    if(request.method!=='POST')return json(405,{error:'Method not allowed.'});
    try{
      verifyOrigin(request);
      const identity=await user();
      let settings=config();
      const body=await request.json().catch(()=>null);
      const action=body?.action;
      if(!['checkout','portal','buy_credit'].includes(action))return json(400,{error:'Unsupported billing action.'});
      if(action!=='portal' && hasComplimentaryMastering(settings,identity))
        return json(409,{error:'Quick Master exports are already included with your account.'});
      if(action!=='portal')settings=await authorizeSales(settings);
      const available=action==='portal'?settings.portal_available:action==='checkout'?settings.checkout_available:settings.credit_checkout_available;
      if(!available)return json(503,{error:'Quick Master billing is not available right now.'});
      const {status,error,url}=await manage({db:db(settings.mode),stripe:stripe(settings.secretKey),settings,identity,action,origin:new URL(request.url).origin});
      return json(status||200,error?{error}:{url});
    }catch(e){
      if([401,403].includes(e.statusCode))return json(e.statusCode,{error:e.statusCode===401?'Sign in to use Quick Master.':'Request origin is not allowed.'});
      console.error('mastering-billing-unavailable',{code:e.code||'unknown'});
      return json(503,{error:'Could not open Quick Master billing. Try again shortly.'});
    }
  };
}
export default createMasteringMembershipHandler({authorizeSales:guardMasteringSales});
export const config={path:'/api/mastering-membership'};
