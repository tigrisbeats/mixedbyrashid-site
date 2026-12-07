import {portalUser,verifyPortalMutation} from '../lib/auth.mjs';
import {masteringDb} from '../lib/mastering-db.mjs';
import {masteringStripe} from '../lib/mastering-billing.mjs';
import {studioBillingRuntime} from '../lib/member-studio-billing-config.mjs';
import {readStudioBillingState,createStudioBillingSession} from '../lib/member-studio-billing.mjs';
const json=(status,body)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});

export function createStudioBillingHandler({settings=studioBillingRuntime,verify=verifyPortalMutation,authenticate=portalUser,db=masteringDb,stripe=masteringStripe}={}){
 return async request=>{
  if(!['GET','POST'].includes(request.method))return json(405,{error:'Method not allowed.'});
  try{
   if(request.method==='POST')verify(request);
   const user=await authenticate();
   if(!user?.id)return json(401,{error:'Sign in to access membership billing.'});
   const c=settings();
   if(!['test','live'].includes(c.mode))return json(503,{error:'Studio billing is not available.'});
   if(request.method==='GET')return json(200,await readStudioBillingState(db(c.mode),user.id,c));
   if(Number(request.headers.get('content-length'))>8192)return json(413,{error:'Request too large.'});
   const text=await request.text();
   if(Buffer.byteLength(text)>8192)return json(413,{error:'Request too large.'});
   let action;
   try{action=JSON.parse(text)?.action;}catch{return json(400,{error:'Invalid JSON.'});}
   if(!['checkout','portal'].includes(action))return json(400,{error:'Unsupported membership billing action.'});
   if((action==='checkout'&&!c.salesAvailable)||(action==='portal'&&!c.portalAvailable))return json(503,{error:'Studio billing is not available.'});
   const result=await createStudioBillingSession({db:db(c.mode),stripe:stripe(c.secretKey),c,user,action,origin:new URL(request.url).origin});
   return json(result.status||200,result.url?{url:result.url}:{error:result.error});
  }catch(e){
   if(e.statusCode===401){
    // A guest can learn whether enrollment is open, never a member's payment or booking state.
    let enrollment=false;
    if(request.method==='GET')try{enrollment=settings().salesAvailable===true;}catch{}
    return json(401,{error:'Sign in to access membership billing.',enrollment_open:enrollment});
   }
   if(e.statusCode===403)return json(403,{error:'Request origin is not allowed.'});
   console.error('studio-member-billing-unavailable',{code:e.code||'unknown'});
   return json(503,{error:'Could not open Studio billing right now.'});
  }
 };
}
export default createStudioBillingHandler();
export const config={path:'/api/member-studio-billing',rateLimit:{action:'rate_limit',aggregateBy:['domain','ip'],windowSize:60,windowLimit:20}};
