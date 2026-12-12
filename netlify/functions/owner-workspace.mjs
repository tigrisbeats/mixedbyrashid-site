import {portalUser} from '../lib/auth.mjs';
import {getDb} from '../lib/db.mjs';
import {isWebsiteOwner} from '../lib/owner-workspace-access.mjs';

import {ownerAlertView} from '../lib/owner-site-alerts.mjs';

async function recentOwnerAlerts(q){
 const rows=await q`SELECT kind,created_at FROM owner_site_alerts ORDER BY seq DESC LIMIT 30`;
 return rows.map(ownerAlertView).filter(Boolean);
}

const headers={'cache-control':'private, no-store','x-robots-tag':'noindex, nofollow','referrer-policy':'no-referrer'};
const json=(status,body)=>Response.json(body,{status,headers});
async function counts(q){
 const [result]=await q`SELECT
  (SELECT count(*)::int FROM mix_master_member_projects WHERE mode='live' AND state IN ('queued','in_progress')) AS open_member_projects,
  (SELECT count(*)::int FROM member_studio_requests WHERE status='requested' AND starts_at>now()) AS pending_studio_requests,
  (SELECT count(*)::int FROM member_studio_requests WHERE status='confirmed' AND starts_at>now()) AS upcoming_studio_sessions`;
 return result??null;
}
// The existing credit ledger records an export once per authorized render, after
// the WAV is built. Read aggregates only: never return individual ledger rows.
export async function countQuickMasterExports(q){
 const [result]=await q`SELECT
  count(*)::int AS total,
  count(*) FILTER (WHERE created_at >= now() - interval '30 days')::int AS recent,
  count(*) FILTER (WHERE created_at >= now() - interval '30 days' AND grant_type='free')::int AS free,
  count(*) FILTER (WHERE created_at >= now() - interval '30 days' AND grant_type='paid')::int AS paid,
  count(*) FILTER (WHERE created_at >= now() - interval '30 days' AND grant_type='member')::int AS member
 FROM quick_master_exports WHERE mode='live'`;
 return result??null;
}
export function createOwnerWorkspace({identity=portalUser,authorize=isWebsiteOwner,db=getDb,summary=counts,exportSummary=countQuickMasterExports,alerts=recentOwnerAlerts}={}){
 return async request=>{
  if(request.method!=='GET')return json(405,{error:'Method not allowed.'});
  try{
   const user=await identity();
   if(!user?.id)return json(401,{error:'Authentication required.'});
   // No records or capability links go to an unauthorized visitor.
   if(!authorize(user))return json(404,{error:'Page not found.'});
   if(new URL(request.url).searchParams.get('view')==='shortcut')return json(200,{available:true,path:'/owner/'});
   const safely=async read=>{try{return await read(db());}catch{return null;}};
   const [overview,quickMasterExports,notifications]=await Promise.all([safely(summary),safely(exportSummary),safely(alerts)]);
   return json(200,{overview,quick_master_exports:quickMasterExports,notifications,workspaces:[
    {key:'members',path:'/member-work/'},
    {key:'studio',path:'/studio-membership/?view=owner'},
    {key:'direct',path:'/admin'},
   ]});
  }catch(e){return e?.statusCode===401?json(401,{error:'Authentication required.'}):json(503,{error:'Could not check access.'});}
 };
}
export default createOwnerWorkspace();
export const config={path:'/api/owner-workspace'};
