import {createHash,timingSafeEqual} from 'node:crypto';
import {createMemberSongBillingHandler} from './member-song-billing.mjs';
import {memberSongBillingRuntime} from '../lib/member-song-billing-config.mjs';

const previewOrigin='https://deploy-preview-35--mixedbyrashid.netlify.app';
const expiresAt=1796620675000;
const guard=Buffer.from('1daefe3539eef5718d2882171850f6ff9715b54c20edbafeba686d0d755b583d','hex');
const syntheticIdentity=Object.freeze({id:'qm-qa-mixmaster-pr35-checkout-v1',email:'test-checkout-only@example.test'});
const notFound=()=>Response.json({error:'Not found.'},{status:404,headers:{'cache-control':'no-store'}});
const genuineTestSettings=()=>{
 const c=memberSongBillingRuntime();
 return c.mode==='test'&&/^([rs]k)_test_/.test(c.secretKey)&&/^price_[A-Za-z0-9]+$/.test(c.priceId)
   &&c.webhookReady&&c.portalAvailable&&c.taxMode==='none'&&c.taxResolved?c:null;
};
const handler=createMemberSongBillingHandler({
 authenticate:async()=>syntheticIdentity,
 // Only this exact-host + context + expiry + challenge protected route can
 // exercise checkout while ordinary publicly reachable preview sales stay off.
 settings:()=>{const c=genuineTestSettings();return c?{...c,salesAvailable:true}:{mode:null};},
});

export default async request=>{
 // Review host, Context and runtime independently; a branch deploy or any
 // live settings must remain unable to reach the alternate synthetic auth.
 if((Netlify.env.get('CONTEXT')||Netlify.env.get('PORTAL_CONTEXT'))!=='deploy-preview'
   ||new URL(request.url).origin!==previewOrigin||Date.now()>=expiresAt)return notFound();
 const a=request.headers.get('authorization')||'';
 if(!/^Bearer [a-f0-9]{64}$/.test(a)
   ||!timingSafeEqual(createHash('sha256').update(a.slice(7)).digest(),guard))return notFound();
 if(!genuineTestSettings())return Response.json({error:'Sandbox checkout configuration not ready.'},{status:503,headers:{'cache-control':'no-store'}});
 return handler(request);
};
export const config={path:'/api/preview-mix-master-checkout-qa'};
