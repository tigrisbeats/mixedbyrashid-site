export const studioType='studio_monthly_membership';
const modeMatches=(obj,mode)=>['test','live'].includes(mode)&&obj?.livemode===(mode==='live');
const id=x=>typeof x==='string'?x:x?.id;
const isoDate=value=>new Date(value).toISOString();
const bySeconds=seconds=>isoDate(seconds*1000);
export function verifiedStudioPaidTerm(s,account,expectedPrice,now=Math.floor(Date.now()/1000)){
 const mode=account?.mode;
 if(!modeMatches(s,mode)||!/^price_/.test(expectedPrice||'')||!/^cus_/.test(account.stripe_customer_id||'')
    ||!/^sub_/.test(s.id||'')||id(s.customer)!==account.stripe_customer_id
    ||s.metadata?.identity_id!==account.user_id||s.metadata?.service!==studioType
    ||s.status!=='active'||s.collection_method!=='charge_automatically'
    ||s.items?.has_more||s.items?.data?.length!==1)return null;
 const item=s.items.data[0],p=item?.price,start=item?.current_period_start,end=item?.current_period_end;
 if(!/^si_/.test(item?.id||'')||item.quantity!==1||!modeMatches(p,mode)||p.id!==expectedPrice||p.unit_amount!==50000
    ||p.currency!=='usd'||p.type!=='recurring'||p.billing_scheme!=='per_unit'||p.recurring?.interval!=='month'
    ||p.recurring.interval_count!==1||p.recurring.usage_type!=='licensed'
    ||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end||start>now||end<=now)return null;
 const i=s.latest_invoice;
 if(!modeMatches(i,mode)||!/^in_/.test(i.id||'')||id(i.customer)!==account.stripe_customer_id
    ||i.status!=='paid'||i.amount_paid!==50000||i.currency!=='usd'||i.collection_method!=='charge_automatically'
    ||id(i.parent?.subscription_details?.subscription)!==s.id||!Array.isArray(i.lines?.data)||i.lines.has_more)return null;
 const line=i.lines.data.find(x=>id(x.parent?.subscription_item_details?.subscription_item)===item.id
   &&x.parent.subscription_item_details.proration===false&&id(x.pricing?.price_details?.price)===expectedPrice
   &&x.quantity===1&&x.currency==='usd'&&x.period?.start===start&&x.period?.end===end);
 return line?{subscriptionId:s.id,invoiceId:i.id,startsAt:bySeconds(start),endsAt:bySeconds(end)}:null;
}

// Caller holds the account row lock in the signed, isolated Stripe webhook.
export async function reconcileStudioPaidTerms(q,account,subscriptions,expectedPrice,now){
 if(!Array.isArray(subscriptions))throw new Error('A complete current Stripe snapshot is required.');
 const {mode,user_id:memberId}=account;
 await q`UPDATE member_studio_paid_terms SET active=false WHERE mode=${mode} AND member_id=${memberId} AND active`;
 const accepted=[];
 for(const s of subscriptions){
  const term=verifiedStudioPaidTerm(s,account,expectedPrice,now);
  if(!term)continue;
  const [held]=await q`SELECT 1 FROM quick_master_subscription_holds WHERE mode=${mode} AND stripe_subscription_id=${term.subscriptionId}`;
  if(!held)accepted.push(term);
 }
 if(accepted.length!==1)return null;
 const t=accepted[0];
 const [row]=await q`INSERT INTO member_studio_paid_terms(mode,member_id,stripe_subscription_id,stripe_invoice_id,starts_at,ends_at,active)
  VALUES(${mode},${memberId},${t.subscriptionId},${t.invoiceId},${t.startsAt},${t.endsAt},true)
  ON CONFLICT(mode,stripe_subscription_id,starts_at) DO UPDATE SET active=true
  WHERE member_studio_paid_terms.member_id=EXCLUDED.member_id
    AND member_studio_paid_terms.stripe_invoice_id=EXCLUDED.stripe_invoice_id
    AND member_studio_paid_terms.ends_at=EXCLUDED.ends_at
  RETURNING id,starts_at,ends_at`;
 return row??null;
}

export async function currentStudioPaidTerm(q,{mode,memberId,lock=false}={}){
 if(!['test','live'].includes(mode)||typeof memberId!=='string'||!memberId||memberId.length>160)return null;
 if(lock){
  // FOR UPDATE must run within the SAME transaction as the reservation/status
  // change. It serializes holds or revocations with requests/approval.
  const [a]=await q`SELECT user_id FROM quick_master_accounts WHERE mode=${mode} AND user_id=${memberId} FOR UPDATE`;
  if(!a)return null;
 }
 const [row]=await q`SELECT id,starts_at,ends_at FROM member_studio_paid_terms t
   WHERE mode=${mode} AND member_id=${memberId} AND active AND starts_at<=now() AND ends_at>now()
   AND NOT EXISTS (SELECT 1 FROM quick_master_subscription_holds h WHERE h.mode=t.mode AND h.stripe_subscription_id=t.stripe_subscription_id)`;
 if(!row)return null;
 return {id:row.id,memberId,tier:'studio',paid:true,active:true,startsAt:isoDate(row.starts_at),endsAt:isoDate(row.ends_at)};
}

// For booked-term revalidation at staff confirmation; never accept paidTermId
// or booking times from a browser as trusted data. Use the saved request row.
export async function studioTermCoversRequest(q,{mode,memberId,paidTermId,start,end,lock=true}={}){
 const from=+new Date(start),to=+new Date(end);
 if(start==null||end==null||!Number.isFinite(from)||!Number.isFinite(to)||from>=to)return null;
 const term=await currentStudioPaidTerm(q,{mode,memberId,lock});
 return term&&term.id===paidTermId&&+new Date(term.startsAt)<=from&&+new Date(term.endsAt)>=to?term:null;
}

// Adapter for the member request and owner reviewed calendar approval services.
// Bind mode from trusted server context, never the request body.
export function studioPaidTermResolver(mode){
 return async (tx,{memberId,paidTermId,lock=true}={})=>{
  const term=await currentStudioPaidTerm(tx,{mode,memberId,lock});
  return term&&(paidTermId===undefined||term.id===paidTermId)?term:null;
 };
}
