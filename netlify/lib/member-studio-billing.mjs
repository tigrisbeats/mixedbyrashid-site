import {createHash} from 'node:crypto';
import {ensureAndLock,lockByCustomer} from './mastering-access-db.mjs';
import {studioType,reconcileStudioPaidTerms,currentStudioPaidTerm} from './member-studio-terms.mjs';

const id=x=>typeof x==='string'?x:x?.id;
const modeMatches=(x,mode)=>['test','live'].includes(mode)&&x?.livemode===(mode==='live');
const hash=(...parts)=>createHash('sha256').update(parts.join(':')).digest('hex');
const terminal=new Set(['canceled','incomplete_expired']);
const subscriptionEvents=new Set(['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted','customer.subscription.paused','customer.subscription.resumed']);
const invoiceEvents=new Set(['invoice.paid','invoice.payment_failed']);
const checkoutEvents=new Set(['checkout.session.completed','checkout.session.async_payment_succeeded']);
const riskEvents=new Set(['charge.refunded','charge.dispute.created','radar.early_fraud_warning.created']);
const rootPath='/memberships/';

export function validStudioPrice(p,c){
 return modeMatches(p,c.mode)&&p.id===c.priceId&&p.active===true&&p.currency==='usd'&&p.unit_amount===50000
 &&p.type==='recurring'&&p.billing_scheme==='per_unit'&&p.recurring?.interval==='month'
 &&p.recurring.interval_count===1&&p.recurring.usage_type==='licensed'&&!p.recurring.trial_period_days
;
}
export function validStudioBillingPortal(p,c){
 return modeMatches(p,c.mode)&&p.id===c.portalId&&p.active===true
  &&p.features?.payment_method_update?.enabled===true&&p.features?.subscription_cancel?.enabled===true
  &&p.features.subscription_cancel.mode==='at_period_end'&&p.features?.subscription_update?.enabled!==true;
}
const ownedStudio=(s,a,c)=>modeMatches(s,c.mode)&&id(s.customer)===a.stripe_customer_id
  &&s.metadata?.identity_id===a.user_id&&s.metadata?.service===studioType;

async function studioBillingAccount(db,userId,c){
 const [a]=await db`SELECT stripe_customer_id FROM quick_master_accounts a
   WHERE a.mode=${c.mode} AND a.user_id=${userId} AND a.stripe_customer_id IS NOT NULL
   AND (EXISTS(SELECT 1 FROM member_studio_checkout_state s WHERE s.mode=a.mode AND s.member_id=a.user_id)
     OR EXISTS(SELECT 1 FROM member_studio_paid_terms t WHERE t.mode=a.mode AND t.member_id=a.user_id))`;
 return a??null;
}
export async function readStudioBillingState(db,userId,c){
 const a=await studioBillingAccount(db,userId,c);
 const term=await currentStudioPaidTerm(db,{mode:c.mode,memberId:userId});
 return {sales_available:c.salesAvailable,can_manage:Boolean(a&&c.portalAvailable),membership_active:Boolean(term),paid_through:term?.endsAt??null,deposit_required:false,booking_is_owner_reviewed:true};
}
async function studioList(stripe,a,c){
 const rows=await stripe.subscriptions.list({customer:a.stripe_customer_id,status:'all',limit:100,expand:['data.latest_invoice']});
 if(rows.has_more||!Array.isArray(rows.data))throw new Error('Requires a complete current Stripe subscription snapshot.');
 return rows.data.filter(s=>ownedStudio(s,a,c));
}

export async function createStudioBillingSession({db,stripe,c,user,action,origin}){
 if(action!=='checkout'&&action!=='portal')return {status:400,error:'Unsupported membership billing action.'};
 if(action==='checkout'&&!c.salesAvailable)return {status:503,error:'Studio sales are not available.'};
 if(action==='portal'&&!c.portalAvailable)return {status:503,error:'Membership management is not available.'};
 const portal=await stripe.billingPortal.configurations.retrieve(c.portalId);
 if(!validStudioBillingPortal(portal,c))return {status:503,error:'Membership management has not been verified.'};
 if(action==='portal'){
   const a=await studioBillingAccount(db,user.id,c);
   if(!a?.stripe_customer_id)return {status:404,error:'You do not have a billing account yet.'};
   const session=await stripe.billingPortal.sessions.create({customer:a.stripe_customer_id,configuration:c.portalId,return_url:origin+rootPath});
   if(!session.url)throw new Error('Missing billing portal URL.');
   return {url:session.url};
 }
 const price=await stripe.prices.retrieve(c.priceId);
 if(!validStudioPrice(price,c))return {status:503,error:'The Studio price has not been verified.'};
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
  const plans=await studioList(stripe,a,c);
  if(plans.some(sub=>!terminal.has(sub.status)))return {status:409,error:'You already have a Studio membership. Use Manage membership.'};
  const [state]=await q`SELECT stripe_session_id FROM member_studio_checkout_state WHERE mode=${c.mode} AND member_id=${user.id}`;
  if(state){
   const prior=await stripe.checkout.sessions.retrieve(state.stripe_session_id);
   if(!modeMatches(prior,c.mode)||id(prior.customer)!==a.stripe_customer_id||prior.metadata?.service!==studioType
    ||prior.metadata?.identity_id!==a.user_id||prior.mode!=='subscription')throw new Error('Checkout owner does not match.');
   if(prior.status==='open'&&prior.url){
    if(prior.metadata?.price_id!==price.id||Boolean(prior.automatic_tax?.enabled)!==false)
      return {status:409,error:'Your earlier checkout has different billing settings. Try after it expires.'};
    return {url:prior.url};
   }
   if(prior.status==='complete'){
    const ended=plans.find(p=>p.id===id(prior.subscription));
    if(!ended||!terminal.has(ended.status))return {status:409,error:'Your earlier payment is still settling.'};
   }
  }
  const key=hash(c.mode,user.id,state?.stripe_session_id||'first',price.id,'none');
  const suffix=key.slice(0,8).replace(/[0-9a-f]/g,x=>String.fromCharCode(97+parseInt(x,16)));
  const meta={service:studioType,identity_id:a.user_id,price_id:price.id};
  const session=await stripe.checkout.sessions.create({mode:'subscription',integration_identifier:'member_studio_'+suffix,
   customer:a.stripe_customer_id,client_reference_id:a.user_id,metadata:meta,subscription_data:{metadata:meta},
   line_items:[{price:price.id,quantity:1}],automatic_tax:{enabled:false},
   success_url:origin+rootPath+'?studio_membership=success',cancel_url:origin+rootPath+'?studio_membership=cancel',
  },{idempotencyKey:'member-studio-'+key});
  if(!modeMatches(session,c.mode)||id(session.customer)!==a.stripe_customer_id||!session.url)throw new Error('Unusable checkout.');
  await q`INSERT INTO member_studio_checkout_state(mode,member_id,stripe_session_id) VALUES(${c.mode},${a.user_id},${session.id})
   ON CONFLICT(mode,member_id) DO UPDATE SET stripe_session_id=EXCLUDED.stripe_session_id,updated_at=now()`;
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
export async function applyStudioBillingEvent({event,db,stripe,c}){
 const t=event?.type,o=event?.data?.object,eid=event?.id;
 if(!eid||!modeMatches(event,c.mode)||!o)return;
 const checkout=checkoutEvents.has(t), lifecycle=subscriptionEvents.has(t), invoice=invoiceEvents.has(t), risk=riskEvents.has(t);
 if(!checkout&&!lifecycle&&!invoice&&!risk)return;
 if((checkout||lifecycle)&&o.metadata?.service!==studioType)return;
 if(checkout&&(o.mode!=='subscription'||o.payment_status!=='paid'||o.status!=='complete'))return;
 if(invoice&&!eventSubscription(o))return;
 if(invoice&&o.parent?.subscription_details?.metadata?.service&&o.parent.subscription_details.metadata.service!==studioType)return;
 const details=risk?await riskFor(stripe,event,c):null;
 const customer=risk?details?.customer:id(o.customer);
 if(!customer)return;
 await db.begin(async q=>{
   const a=await lockByCustomer(q,c.mode,customer);
   if(!a||((checkout||lifecycle)&&o.metadata?.identity_id!==a.user_id))return;
   const [receipt]=await q`INSERT INTO member_studio_billing_events(mode,stripe_event_id) VALUES(${c.mode},${eid})
    ON CONFLICT DO NOTHING RETURNING stripe_event_id`;
   if(!receipt)return;
   const plans=await studioList(stripe,a,c);
   if(risk){
    const affected=await riskSubscriptionIds(stripe,details,a);
    for(const sub of plans.filter(s=>affected.includes(s.id)))await q`INSERT INTO quick_master_subscription_holds
       (mode,stripe_subscription_id,reason,event_id) VALUES(${c.mode},${sub.id},${t},${eid}) ON CONFLICT DO NOTHING`;
   }
   await reconcileStudioPaidTerms(q,a,plans,c.priceId);
 });
}
