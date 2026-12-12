import {dispatchOwnerSiteAlerts} from '../lib/owner-site-alerts.mjs';
import {dispatchPendingStudioDepositEmails} from '../lib/studio-deposit-email.mjs';
// Netlify only invokes scheduled production functions internally.
export default async ()=>{
 const results=await Promise.allSettled([dispatchPendingStudioDepositEmails(),dispatchOwnerSiteAlerts()]);
 if(results.some(r=>r.status==='rejected'))throw Error('Studio notification dispatch failed.');
 return new Response(null,{status:204});
};
export const config={schedule:'*/15 * * * *'};
