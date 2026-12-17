import {portalUser, verifyPortalMutation} from '../lib/auth.mjs';
import {masteringDb} from '../lib/mastering-db.mjs';
import {guardMasteringSales} from '../lib/mastering-catalog.mjs';
import {masteringRuntimeConfig} from '../lib/mastering-config.mjs';
import {accessState, consumeExport} from '../lib/mastering-access-db.mjs';
import {hasComplimentaryMastering} from '../lib/mastering-comp-access.mjs';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const json=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});
export function createMasteringAccessHandler({config=masteringRuntimeConfig, user=portalUser, origin=verifyPortalMutation, db=masteringDb,authorizeSales=async s=>s}={}) {
  return async(request)=>{
    try {
      if (!['GET','POST'].includes(request.method)) return json(405,{error:'Method not allowed.'});
      let settings=config();
      if (request.method==='POST') origin(request);
      const identity=await user();
      if (!settings.enabled) return json(503,{error:'Quick Master exports are not available yet.'});
      settings={...await authorizeSales(settings),complimentary:hasComplimentaryMastering(settings,identity)};
      if (request.method==='GET') return json(200,await accessState(db(settings.mode),settings.mode,identity.id,settings));
      const body=await request.json().catch(()=>null);
      if (typeof body?.request_id!=='string'||!uuid.test(body.request_id)) return json(400,{error:'A valid request ID is required.'});
      const result=await consumeExport(db(settings.mode),settings.mode,identity.id,body.request_id,settings);
      return json(result.allowed?200:403,result.allowed?result:{...result,error:'No Quick Master exports remaining.'});
    } catch (e) {
      if (e.statusCode===401) return json(401,{error:'Sign in to use Quick Master.'});
      if (e.statusCode===403) return json(403,{error:'Request origin is not allowed.'});
      console.error('mastering-access-unavailable',{code:e.code||'unknown'});
      return json(503,{error:'Could not verify Quick Master access.'});
    }
  };
}
export default createMasteringAccessHandler({authorizeSales:guardMasteringSales});
export const config={path:'/api/mastering-access'};
