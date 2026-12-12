import {dispatchPendingStudioDepositEmails} from '../lib/studio-deposit-email.mjs';
// Netlify only invokes scheduled production functions internally.
export default async ()=>{
 await dispatchPendingStudioDepositEmails();
 return new Response(null,{status:204});
};
export const config={schedule:'*/15 * * * *'};
