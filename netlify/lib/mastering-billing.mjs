import Stripe from 'stripe';
import {createHash} from 'node:crypto';
import {ensureAndLock,lockByCustomer,claimEvent,accessState} from './mastering-access-db.mjs';
export const memberType='quick_master_membership';
export const creditType='quick_master_credit';
const returnPath='/mastering-lab/';
const sha=(...xs)=>createHash('sha256').update(xs.join(':')).digest('hex');
const id=(x)=>typeof x==='string'?x:x?.id;
const modeMatches=(x,mode)=>x?.livemode===(mode==='live');
const period=(x,s)=>x.current_period_end??s.current_period_end;
const terminal=new Set(['canceled','incomplete_expired']);
const checkoutEvents=new Set(['checkout.session.completed','checkout.session.async_payment_succeeded']);
const subscriptionEvents=new Set(['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted','customer.subscription.paused','customer.subscription.resumed','invoice.paid','invoice.payment_failed']);
const riskEvents=new Set(['charge.dispute.created','charge.refunded','radar.early_fraud_warning.created']);
export const masteringStripe=(key)=>new Stripe(key,{timeout:8000,maxNetworkRetries:0});

export function validPrice(price,settings,type,{checkActive=false}={}) {
  if (!modeMatches(price,settings.mode)||price?.currency!=='usd'||(checkActive&&!price.active))return false;
  if(checkActive&&settings.tax_enabled){
    const expected=type===memberType?settings.memberTaxCode:settings.creditTaxCode;
    if(price.tax_behavior!=='inclusive'||!expected||id(price.product?.tax_code)!==expected)return false;
  }
  if(type===memberType) return price.id===settings.memberPrice&&price.unit_amount===2000&&price.type==='recurring'
    &&price.recurring?.interval==='month'&&price.recurring.interval_count===1
    &&price.billing_scheme==='per_unit'&&price.recurring.usage_type==='licensed';
  return type===creditType&&price.id===settings.creditPrice&&price.unit_amount===1000&&price.type==='one_time'&&price.billing_scheme==='per_unit';
}
function matchingSubscription(s,settings,account) {
  const item=s.items?.data?.[0];
  return modeMatches(s,settings.mode)&&id(s.customer)===account.stripe_customer_id
    &&s.metadata?.service===memberType&&s.metadata?.identity_id===account.user_id
    &&s.items?.data?.length===1&&!s.items.has_more&&item.quantity===1&&validPrice(item.price,settings,memberType);
}
export function paidMembershipEnd(s,settings,account) {
  if(!matchingSubscription(s,settings,account)||s.status!=='active'||s.collection_method!=='charge_automatically')return null;
  const invoice=s.latest_invoice;
  if(!modeMatches(invoice,settings.mode)||invoice.status!=='paid'||invoice.currency!=='usd'
    ||invoice.amount_paid<2000||id(invoice.customer)!==account.stripe_customer_id
    ||id(invoice.parent?.subscription_details?.subscription??invoice.subscription)!==s.id)return null;
  const term=period(s.items.data[0],s);
  if(!Number.isSafeInteger(term)||term<=Math.floor(Date.now()/1000))return null;
  return new Date(term*1000);
}
export function paidCredit(s,settings,account){
  const line=s.line_items?.data?.[0];
  return modeMatches(s,settings.mode)&&id(s.customer)===account.stripe_customer_id&&s.client_reference_id===account.user_id
    &&s.metadata?.service===creditType&&s.metadata?.identity_id===account.user_id&&s.mode==='payment'
    &&s.status==='complete'&&s.payment_status==='paid'&&s.currency==='usd'&&s.amount_total===1000
    &&s.line_items?.data?.length===1&&!s.line_items.has_more&&line.quantity===1&&validPrice(line.price,settings,creditType)
    &&/^pi_/.test(id(s.payment_intent)||'');
}
async function memberSubscriptions(stripe,settings,account){
  const subscriptions = await stripe.subscriptions.list({customer:account.stripe_customer_id,status:'all',limit:100,expand:['data.latest_invoice']});
  if (subscriptions.has_more) throw new Error('Customer subscription history requires manual review.');
  return subscriptions.data.filter(s=>matchingSubscription(s,settings,account));
}
async function refreshMember(q,stripe,settings,account){
  let until=null;
  for(const s of await memberSubscriptions(stripe,settings,account)){
    const end=paidMembershipEnd(s,settings,account);
    if(!end)continue;
    const [held]=await q`SELECT 1 FROM quick_master_subscription_holds WHERE mode=${settings.mode} AND stripe_subscription_id=${s.id}`;
    if(!held&&(!until||end>until))until=end;
  }
  await q`UPDATE quick_master_accounts SET member_until=${until} WHERE mode=${settings.mode} AND user_id=${account.user_id}`;
}

export async function createMasteringBillingSession({db,stripe,settings,identity,action,origin}){
  const forMember=action==='checkout';
  const forCredit=action==='buy_credit';
  const type=forMember?memberType:creditType;
  return db.begin(async q=>{
    let a=await ensureAndLock(q,settings.mode,identity.id);
    if(action==='portal'){
      if(!a.stripe_customer_id)return {status:404,error:'You do not have a billing account yet.'};
      const portal=await stripe.billingPortal.sessions.create({
        customer:a.stripe_customer_id,configuration:settings.portalConfiguration,return_url:origin+returnPath,
      });
      if(!portal.url)throw new Error('Missing billing portal URL.');
      return {url:portal.url};
    }
    if(forCredit){
      const access=await accessState(q,settings.mode,identity.id,settings);
      if(access.member_active)return {status:409,error:'Quick Master is already included in your membership.'};
      if(access.free_remaining||access.paid_remaining)return {status:409,error:'Use your available Quick Master exports before buying another.'};
    }
    const price=await stripe.prices.retrieve(forMember?settings.memberPrice:settings.creditPrice,settings.tax_enabled?{expand:['product']}:{});
    if(!validPrice(price,settings,type,{checkActive:true}))return {status:503,error:'This price is not available yet.'};
    if(!a.stripe_customer_id){
      const created=await stripe.customers.create({email:identity.email||undefined,metadata:{identity_id:identity.id,purpose:'quick_master'}},
        {idempotencyKey:'qm-customer-'+sha(settings.mode,identity.id)});
      if(!modeMatches(created,settings.mode))throw new Error('Unexpected Stripe mode.');
      a={...a,stripe_customer_id:created.id};
      await q`UPDATE quick_master_accounts SET stripe_customer_id=${created.id} WHERE mode=${settings.mode} AND user_id=${a.user_id}`;
    }
    if(forMember&&(await memberSubscriptions(stripe,settings,a)).some(s=>!terminal.has(s.status))){
      return {status:409,error:'A membership already exists. Open Manage billing for details.'};
    }
    const previousId=forMember?a.membership_checkout_id:a.credit_checkout_id;
    if(previousId){
      const session=await stripe.checkout.sessions.retrieve(previousId);
      if(!modeMatches(session,settings.mode)||id(session.customer)!==a.stripe_customer_id||session.metadata?.identity_id!==a.user_id
        ||session.metadata?.service!==type)throw new Error('Existing checkout does not match the account.');
      if(session.status==='open'&&session.url){
        if(Boolean(session.automatic_tax?.enabled)!==Boolean(settings.tax_enabled))return {status:409,error:'A checkout with older settings is still open. Try again once it expires.'};
        return {url:session.url};
      }
      // Do not offer a second Checkout while a payment is settling or its webhook is pending.
      if(session.status==='complete'&&forMember){
        const subscriptionId=id(session.subscription);
        const subscription=subscriptionId?await stripe.subscriptions.retrieve(subscriptionId):null;
        if(!subscription||!matchingSubscription(subscription,settings,a)||!terminal.has(subscription.status))
          return {status:409,error:'A membership already exists or is settling. Open Manage billing for details.'};
      }
      if(session.status==='complete'&&forCredit){
        if(session.payment_status==='paid'){
          const [credited]=await q`SELECT 1 FROM quick_master_credits WHERE mode=${settings.mode} AND stripe_session_id=${session.id}`;
          if(!credited)return {status:409,error:'Your last Quick Master credit is still being added. Try again shortly.'};
        }else{
          const intentId=id(session.payment_intent);
          const intent=intentId?await stripe.paymentIntents.retrieve(intentId):null;
          if(!intent||!['canceled','requires_payment_method'].includes(intent.status))
            return {status:409,error:'Your last Quick Master payment is still settling.'};
        }
      }
    }
    const hash=sha(settings.mode,a.user_id,action,previousId||'first');
    const meta={service:type,identity_id:a.user_id};
    const suffix=hash.slice(0,8).replace(/[0-9a-f]/g,x=>String.fromCharCode(97+parseInt(x,16)));
    const query=forMember?'membership':'credit';
    const session=await stripe.checkout.sessions.create({
      mode:forMember?'subscription':'payment',
      integration_identifier:'quick_master_'+suffix,
      customer:a.stripe_customer_id,client_reference_id:a.user_id,metadata:meta,
      line_items:[{price:price.id,quantity:1}],
      ...(settings.tax_enabled?{automatic_tax:{enabled:true},billing_address_collection:'required',customer_update:{address:'auto'}}:{}),
      ...(forMember?{subscription_data:{metadata:meta}}:{payment_intent_data:{metadata:meta}}),
      success_url:origin+returnPath+'?'+query+'=success',
      cancel_url:origin+returnPath+'?'+query+'=cancel',
    },{idempotencyKey:'qm-checkout-'+hash});
    if(!modeMatches(session,settings.mode)||!session.url)throw new Error('Could not open checkout.');
    if(forMember)await q`UPDATE quick_master_accounts SET membership_checkout_id=${session.id} WHERE mode=${settings.mode} AND user_id=${a.user_id}`;
    else await q`UPDATE quick_master_accounts SET credit_checkout_id=${session.id} WHERE mode=${settings.mode} AND user_id=${a.user_id}`;
    return {url:session.url};
  });
}

async function riskDetails(stripe,event,settings){
  const data=event.data.object;
  if(event.type==='charge.refunded'&&!data.refunded)return null;
  const charge=event.type==='charge.refunded'?data:await stripe.charges.retrieve(id(data.charge));
  if(!modeMatches(charge,settings.mode)||!id(charge.customer)||!id(charge.payment_intent))return null;
  return {payment:id(charge.payment_intent),customer:id(charge.customer)};
}
async function subscriptionForPayment(stripe,payment,account){
  const hits=await stripe.invoicePayments.list({payment:{type:'payment_intent',payment_intent:payment},expand:['data.invoice'],limit:100});
  if(hits.has_more)throw new Error('Unexpected Stripe invoice payment history.');
  return hits.data
    .map(r=>r.invoice)
    .filter(i=>i&&id(i.customer)===account.stripe_customer_id)
    .map(i=>id(i.parent?.subscription_details?.subscription??i.subscription))
    .filter(Boolean);
}

export async function applyMasteringEvent({event,db,stripe,settings}){
  const {type,data, id:eventId}=event;
  if(!checkoutEvents.has(type)&&!subscriptionEvents.has(type)&&!riskEvents.has(type))return;
  const object=data.object;
  if(checkoutEvents.has(type)&&![memberType,creditType].includes(object.metadata?.service))return;
  const risk=riskEvents.has(type)?await riskDetails(stripe,event,settings):null;
  const customer=risk?.customer||id(object.customer);
  if(!customer||(riskEvents.has(type)&&!risk))return;
  await db.begin(async q=>{
    const a=await lockByCustomer(q,settings.mode,customer);
    if(!a||!await claimEvent(q,settings.mode,eventId))return;
    if(checkoutEvents.has(type)&&object.metadata?.service===creditType){
      if(object.payment_status!=='paid')return;
      const session=await stripe.checkout.sessions.retrieve(object.id,{expand:['line_items.data.price']});
      if(!paidCredit(session,settings,a))return;
      await q`INSERT INTO quick_master_credits (mode,user_id,stripe_session_id,stripe_payment_intent_id)
        VALUES (${settings.mode},${a.user_id},${session.id},${id(session.payment_intent)}) ON CONFLICT DO NOTHING`;
      return;
    }
    if(risk){
      await q`INSERT INTO quick_master_payment_holds (mode,stripe_payment_intent_id,reason,event_id)
        VALUES (${settings.mode},${risk.payment},${type},${eventId}) ON CONFLICT DO NOTHING`;
      for(const sub of await subscriptionForPayment(stripe,risk.payment,a)) await q`INSERT INTO quick_master_subscription_holds
        (mode,stripe_subscription_id,reason,event_id) VALUES (${settings.mode},${sub},${type},${eventId}) ON CONFLICT DO NOTHING`;
    }
    if(settings.memberPrice)await refreshMember(q,stripe,settings,a);
  });
}
