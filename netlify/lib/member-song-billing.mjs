import {createHash} from 'node:crypto';
import {ensureAndLock,lockByCustomer} from './mastering-access-db.mjs';
import {bundleType,reconcileMixMasterCycles,mixMasterAllowance} from './mix-master-entitlement.mjs';

const id=x=>typeof x==='string'?x:x?.id;
const modeMatches=(x,mode)=>['test','live'].includes(mode)&&x?.livemode===(mode==='live');
const hash=(...parts)=>createHash('sha256').update(parts.join(':')).digest('hex');
const terminal=new Set(['canceled','incomplete_expired']);
const subscriptionEvents=new Set(['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted','customer.subscription.paused','customer.subscription.resumed']);
const invoiceEvents=new Set(['invoice.paid','invoice.payment_failed']);
const checkoutEvents=new Set(['checkout.session.completed','checkout.session.async_payment_succeeded']);
const riskEvents=new Set(['charge.refunded','charge.dispute.created','radar.early_fraud_warning.created']);
const rootPath='/memberships/';

export function validBundlePrice(p,c){
 return modeMatches(p,c.mode)&&p.id===c.priceId&&p.active===true&&p.currency==='usd'&&p.unit_amount===10000
 &&p.type==='recurring'&&p.billing_scheme==='per_unit'&&p.recurring?.interval==='month'
 &&p.recurring.interval_count===1&&p.recurring.usage_type==='licensed'&&!p.recurring.trial_period_days
 &&(c.taxMode!=='inclusive'||(p.tax_behavior==='inclusive'&&p.product?.tax_code===c.taxCode));
}
export function validBundlePortal(p,c){
 return modeMatches(p,c.mode)&&p.id===c.portalId&&p.active===true
  &&p.features?.payment_method_update?.enabled===true&&p.features?.subscription_cancel?.enabled===true
  &&p.features.subscription_cancel.mode==='at_period_end'&&p.features?.subscription_update?.enabled!==true;
}
const ownedBundle=(s,a,c)=>modeMatches(s,c.mode)&&id(s.customer)===a.stripe_customer_id
  &&s.metadata?.identity_id===a.user_id&&s.metadata?.service===bundleType;

export async function readMemberBillingState(db,userId,c){
 const [a]=await db`SELECT stripe_customer_id IS NOT NULL AS linked FROM quick_master_accounts WHERE mode=${c.mode} AND user_id=${userId}`;
 const allowance=await mixMasterAllowance(db,c.mode,userId);
 return {sales_available:c.salesAvailable,can_manage:Boolean(a?.linked&&c.portalAvailable),membership_active:Boolean(allowance),remaining:allowance?.remaining??null};
}
async function bundleList(stripe,a,c){
 const rows=await stripe.subscriptions.list({customer:a.stripe_customer_id,status:'all',limit:100,expand:['data.latest_invoice']});
 if(rows.has_more||!Array.isArray(rows.data))throw new Error('Requires a complete current Stripe subscription snapshot.');
 return rows.data.filter(s=>ownedBundle(s,a,c));
}

export async function createBundleBillingSession({db,stripe,c,user,action,origin}){
 if(action!=='checkout'&&action!=='portal')return {status:400,error:'Unsupported membership billing action.'};
 if(action==='checkout'&&!c.salesAvailable)return {status:503,error:'Mix + Master sales are not available.'};
 if(action==='portal'&&!c.portalAvailable)return {status:503,error:'Membership management is not available.'};
 const portal=await stripe.billingPortal.configurations.retrieve(c.portalId);
 if(!validBundlePortal(portal,c))return {status:503,error:'Membership management has not been verified.'};
 if(action==='portal'){
   const [a]=await db`SELECT stripe_customer_id FROM quick_master_accounts WHERE mode=${c.mode} AND user_id=${user.id}`;
   if(!a?.stripe_customer_id)return {status:404,error:'You do not have a billing account yet.'};
   const session=await stripe.billingPortal.sessions.create({customer:a.stripe_customer_id,configuration:c.portalId,return_url:origin+rootPath});
   if(!session.url)throw new Error('Missing billing portal URL.');
   return {url:session.url};
 }
 const price=await stripe.prices.retrieve(c.priceId,c.taxMode==='inclusive'?{expand:['product']}:{});
 if(!validBundlePrice(price,c))return {status:503,error:'The Mix + Master price has not been verified.'};
 return db.begin(async q=>{
  let a=await ensureAndLock(q,c.mode,user.id);
  if(!a.stripe_customer_id){
   // Same mapping + idempotency namespace as the Quick Master customer.
   const customer=await stripe.customers.create({email:user.email||undefined,metadata:{identity_id:user.id,purpose:'quick_master'}},
     {idempotencyKey:'qm-customer-'+hash(c.mode,user.id)});
   if(!/^cus_/.test(customer.id||'')||!modeMatches(customer,c.mode))throw new Error('Unexpected Stripe customer.');
   a={...a,stripe_customer_id:customer.id};
   await q`UPDATE quick_master_accounts SET stripe_customer_id=${customer.id} WHERE mode=${c.mode} AND user_id=${user.id}`;
  }
  const plans=await bundleList(stripe,a,c);
  if(plans.some(sub=>!terminal.has(sub.status)))return {status:409,error:'You already have a Mix + Master membership. Use Manage membership.'};
  const [state]=await q`SELECT stripe_session_id FROM mix_master_checkout_state WHERE mode=${c.mode} AND user_id=${user.id}`;
  if(state){
   const prior=await stripe.checkout.sessions.retrieve(state.stripe_session_id);
   if(!modeMatches(prior,c.mode)||id(prior.customer)!==a.stripe_customer_id||prior.metadata?.service!==bundleType
    ||prior.metadata?.identity_id!==a.user_id||prior.mode!=='subscription')throw new Error('Checkout owner does not match.');
   if(prior.status==='open'&&prior.url){
    if(prior.metadata?.price_id!==price.id||Boolean(prior.automatic_tax?.enabled)!==(c.taxMode==='inclusive'))
      return {status:409,error:'Your earlier checkout has different billing settings. Try after it expires.'};
    return {url:prior.url};
   }
   if(prior.status==='complete'){
    const ended=plans.find(p=>p.id===id(prior.subscription));
    if(!ended||!terminal.has(ended.status))return {status:409,error:'Your earlier payment is still settling.'};
   }
  }
  const key=hash(c.mode,user.id,state?.stripe_session_id||'first',price.id,c.taxMode);
  const suffix=key.slice(0,8).replace(/[0-9a-f]/g,x=>String.fromCharCode(97+parseInt(x,16)));
  const meta={service:bundleType,identity_id:a.user_id,price_id:price.id};
  const session=await stripe.checkout.sessions.create({mode:'subscription',integration_identifier:'mix_master_'+suffix,
   customer:a.stripe_customer_id,client_reference_id:a.user_id,metadata:meta,subscription_data:{metadata:meta},
   line_items:[{price:price.id,quantity:1}],automatic_tax:{enabled:c.taxMode==='inclusive'},
   ...(c.taxMode==='inclusive'?{billing_address_collection:'required',customer_update:{address:'auto'}}:{}),
   success_url:origin+rootPath+'?mixmaster=success',cancel_url:origin+rootPath+'?mixmaster=cancel',
  },{idempotencyKey:'mix-master-'+key});
  if(!modeMatches(session,c.mode)||id(session.customer)!==a.stripe_customer_id||!session.url)throw new Error('Unusable checkout.');
  await q`INSERT INTO mix_master_checkout_state(mode,user_id,stripe_session_id) VALUES(${c.mode},${a.user_id},${session.id})
   ON CONFLICT(mode,user_id) DO UPDATE SET stripe_session_id=EXCLUDED.stripe_session_id,updated_at=now()`;
  return {url:session.url};
 });
}

function eventSubscription(obj){
 return id(obj.parent?.subscription_details?.subscription??obj.subscription);
}
async function riskFor(stripe,event,c){
 const data=event.data.object;
 if(event.type==='charge.refunded'&&data.refunded!==true)return null;
 const charge=event.type==='charge.refunded'?data:await stripe.charges.retrieve(id(data.charge));
 if(!modeMatches(charge,c.mode)||!id(charge.customer)||!id(charge.payment_intent))return null;
 return {customer:id(charge.customer),payment:id(charge.payment_intent)};
}
async function riskSubscriptionIds(stripe,risk,a){
 const rows=await stripe.invoicePayments.list({payment:{type:'payment_intent',payment_intent:risk.payment},expand:['data.invoice'],limit:100});
 if(rows.has_more||!Array.isArray(rows.data))throw new Error('Requires complete current Stripe invoice payment history.');
 return rows.data.map(r=>r.invoice).filter(i=>id(i?.customer)===a.stripe_customer_id).map(eventSubscription).filter(Boolean);
}
export async function applyBundleEvent({event,db,stripe,c}){
 const t=event?.type,o=event?.data?.object,eid=event?.id;
 if(!eid||!modeMatches(event,c.mode)||!o)return;
 const checkout=checkoutEvents.has(t), lifecycle=subscriptionEvents.has(t), invoice=invoiceEvents.has(t), risk=riskEvents.has(t);
 if(!checkout&&!lifecycle&&!invoice&&!risk)return;
 if((checkout||lifecycle)&&o.metadata?.service!==bundleType)return;
 if(checkout&&(o.mode!=='subscription'||o.payment_status!=='paid'||o.status!=='complete'))return;
 if(invoice&&!eventSubscription(o))return;
 if(invoice&&o.parent?.subscription_details?.metadata?.service&&o.parent.subscription_details.metadata.service!==bundleType)return;
 const details=risk?await riskFor(stripe,event,c):null;
 const customer=risk?details?.customer:id(o.customer);
 if(!customer)return;
 await db.begin(async q=>{
   const a=await lockByCustomer(q,c.mode,customer);
   if(!a||((checkout||lifecycle)&&o.metadata?.identity_id!==a.user_id))return;
   const [receipt]=await q`INSERT INTO mix_master_billing_events(mode,stripe_event_id) VALUES(${c.mode},${eid})
    ON CONFLICT DO NOTHING RETURNING stripe_event_id`;
   if(!receipt)return;
   const plans=await bundleList(stripe,a,c);
   if(risk){
    const affected=await riskSubscriptionIds(stripe,details,a);
    for(const sub of plans.filter(s=>affected.includes(s.id)))await q`INSERT INTO quick_master_subscription_holds
       (mode,stripe_subscription_id,reason,event_id) VALUES(${c.mode},${sub.id},${t},${eid}) ON CONFLICT DO NOTHING`;
   }
   await reconcileMixMasterCycles(q,a,plans,c.priceId);
 });
}
