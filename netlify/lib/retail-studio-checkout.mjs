import Stripe from 'stripe';
import {createHash} from 'node:crypto';
import {getDb} from './db.mjs';
import {paymentRuntimeConfig} from './runtime-config.mjs';
import {studioDepositCents} from './portal-rules.mjs';

const site='https://mixedbyrashid.netlify.app';
export const retailStudioPurpose='retail_studio_deposit_v1';
const ready=r=>r.context==='production'&&r.mode==='live'&&r.checkoutEnabled&&r.checkoutConfigured&&r.webhookEnabled&&r.webhookConfigured;
export function retailCheckoutRuntime(){
 if(!globalThis.Netlify?.env)return {};
 const r=paymentRuntimeConfig();
 const dedicated=String(Netlify.env.get('STUDIO_RETAIL_STRIPE_LIVE_KEY')||'').trim();
 const allowed=Netlify.env.get('STUDIO_RETAIL_AUTO_CHECKOUT_ENABLED')==='true';
 return {...r,checkoutConfigured:allowed&&/^rk_live_/.test(dedicated),secretKey:dedicated};
}
export const retailCheckoutAvailable=()=>ready(retailCheckoutRuntime());
const checkoutId=/^cs_live_[A-Za-z0-9]+$/;
const requestId=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const lower=s=>typeof s==='string'?s.trim().toLowerCase():null;
function checkoutUrl(s){
 try{const url=new URL(s);return url.origin==='https://checkout.stripe.com'&&!url.username&&!url.password?url.href:null;}catch{return null;}
}
const paymentMatches=(s,row)=>s?.object==='checkout.session'&&s.livemode===true&&checkoutId.test(s.id)&&
 s.metadata?.purpose===retailStudioPurpose&&s.metadata?.booking_id===row.id&&s.client_reference_id===row.id&&
 s.mode==='payment'&&s.currency==='usd'&&s.amount_total===studioDepositCents(row.session_hours);
const paid=s=>s?.status==='complete'&&s.payment_status==='paid'&&typeof s.payment_intent==='string'&&/^pi_/.test(s.payment_intent);
async function markPaid(sql,row,s){
 if(!paymentMatches(s,row)||!paid(s))return false;
 const results=await sql`UPDATE retail_studio_requests SET deposit_paid_at=COALESCE(deposit_paid_at,now())
  WHERE id=${row.id} AND status='ready' AND invoice_url IS NULL AND invoice_voided_at IS NULL
    AND deposit_checkout_session_id=${s.id} RETURNING id`;
 return results.length===1;
}
export async function syncRetailStudioCheckout(event,mode,db=getDb){
 if(mode!=='live'||event.livemode!==true||!['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type))return {ignored:true};
 const s=event.data?.object,id=s?.metadata?.booking_id;
 if(!requestId.test(id)||!checkoutId.test(s?.id)||!paid(s))return {ignored:true};
 const sql=db();
 const [row]=await sql`SELECT id,session_hours FROM retail_studio_requests
   WHERE id=${id} AND status='ready' AND invoice_url IS NULL AND deposit_checkout_session_id=${s.id}`;
 return row&&await markPaid(sql,row,s)?{studio_deposit:true}:{ignored:true};
}
function sessionParams(row,deadline){
 const path=site+'/book?booking='+row.id;
 const metadata={purpose:retailStudioPurpose,booking_id:row.id};
 const code=createHash('sha256').update(row.id+':'+deadline).digest().subarray(0,8);
 return {mode:'payment',integration_identifier:'mbr_studio_'+[...code].map(n=>String.fromCharCode(97+n%26)).join(''),
   client_reference_id:row.id,customer_email:row.customer_email,expires_at:deadline,
   adaptive_pricing:{enabled:false},automatic_tax:{enabled:false},
   line_items:[{quantity:1,price_data:{currency:'usd',unit_amount:studioDepositCents(row.session_hours),
     product_data:{name:'MixedByRashid Studio Deposit',description:'50% deposit for your approved '+row.session_hours+'-hour recording session. Balance due at the session.'}}}],
   metadata,payment_intent_data:{metadata},success_url:path+'&deposit=return',cancel_url:path};
}
export async function openRetailStudioCheckout(sql,id,accountId,{
 runtime=retailCheckoutRuntime,stripe=key=>new Stripe(key,{timeout:3500,maxNetworkRetries:0}),now=Date.now
}={}){
 for(let i=0;i<3;i++){
  const [row]=await sql`SELECT id,customer_email,session_hours,starts_at,invoice_url,deposit_paid_at,
    deposit_checkout_session_id,deposit_checkout_expires_at,deposit_release_started_at FROM retail_studio_requests
    WHERE id=${id} AND account_user_id=${accountId} AND status='ready' AND invoice_voided_at IS NULL AND starts_at>now()`;
  if(!row)return {status:'unavailable'};
  if(row.deposit_paid_at)return {status:'paid'};
  if(row.deposit_release_started_at)return {status:'unavailable'};
  if(row.invoice_url)return {status:'legacy'};
  const r=runtime();
  if(!ready(r))return {status:'offline'};
  const api=stripe(r.secretKey).checkout.sessions;
  const deadline=Number(row.deposit_checkout_expires_at||0);
  const current=Math.floor(now()/1000), next=Math.min(current+7200,Math.floor(Date.parse(row.starts_at)/1000)-900);
  if(row.deposit_checkout_session_id){
   const s=await api.retrieve(row.deposit_checkout_session_id);
   if(!paymentMatches(s,row))return {status:'offline'};
   if(paid(s))return await markPaid(sql,row,s)?{status:'paid'}:{status:'offline'};
   if(s.status==='complete')return {status:'processing'};
   if(s.status==='open'&&s.payment_status==='unpaid'&&s.expires_at>current&&checkoutUrl(s.url))return {status:'open',url:checkoutUrl(s.url)};
   if(s.status!=='expired')return {status:'offline'};
  }
  if(next<current+1920)return {status:'closed'};
  // Reserve a stable expiry before requesting Stripe. Concurrent clicks share one idempotency key.
  if(row.deposit_checkout_session_id||deadline<current+1860){
   await sql`UPDATE retail_studio_requests SET deposit_checkout_session_id=NULL,deposit_checkout_expires_at=${next}
     WHERE id=${id} AND status='ready' AND invoice_url IS NULL AND invoice_voided_at IS NULL AND deposit_paid_at IS NULL AND deposit_release_started_at IS NULL
       AND deposit_checkout_session_id IS NOT DISTINCT FROM ${row.deposit_checkout_session_id}
       AND deposit_checkout_expires_at IS NOT DISTINCT FROM ${row.deposit_checkout_expires_at}`;
   continue;
  }
  const s=await api.create(sessionParams(row,deadline),{idempotencyKey:'mbr-retail-'+row.id+'-'+deadline});
  if(!paymentMatches(s,row)||lower(s.customer_email)!==lower(row.customer_email)||s.status!=='open'||s.payment_status!=='unpaid'||s.expires_at!==deadline||!checkoutUrl(s.url))return {status:'offline'};
  const saved=await sql`UPDATE retail_studio_requests SET deposit_checkout_session_id=${s.id}
    WHERE id=${id} AND status='ready' AND invoice_url IS NULL AND invoice_voided_at IS NULL AND deposit_paid_at IS NULL AND deposit_release_started_at IS NULL
      AND deposit_checkout_expires_at=${deadline} AND (deposit_checkout_session_id IS NULL OR deposit_checkout_session_id=${s.id})
      AND starts_at>now() RETURNING id`;
  if(saved.length)return {status:'open',url:checkoutUrl(s.url)};
 }
 return {status:'offline'};
}

export async function closeRetailCheckout(sql,row,{
 runtime=retailCheckoutRuntime,stripe=key=>new Stripe(key,{timeout:3500,maxNetworkRetries:0})
}={}){
 // Session URLs are only returned after the session ID is committed to the same row.
 const id=row.deposit_checkout_session_id;
 if(!id)return 'closed';
 const r=runtime();
 if(!ready(r))return 'retry';
 const api=stripe(r.secretKey).checkout.sessions;
 try{
  let session=await api.retrieve(id);
  if(!paymentMatches(session,row)||session.id!==id)return 'retry';
  if(session.status==='open'&&session.payment_status==='unpaid'){
   try{session=await api.expire(id);}catch{session=await api.retrieve(id);}
  }
  if(!paymentMatches(session,row)||session.id!==id)return 'retry';
  if(paid(session))return await markPaid(sql,row,session)?'paid':'retry';
  if(session.status==='expired'&&session.payment_status==='unpaid'&&session.payment_intent==null)return 'closed';
  if(session.status==='complete'||session.payment_intent)return 'processing';
 }catch{/* Uncertainty must leave the calendar held. */}
 return 'retry';
}
