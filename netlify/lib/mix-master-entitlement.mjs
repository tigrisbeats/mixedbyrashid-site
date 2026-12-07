const SONG_LIMIT=10;
export const bundleType='mix_master_five_membership';
const validUUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const id=(value)=>typeof value==='string'?value:value?.id;
const matchesMode=(obj,mode)=>['test','live'].includes(mode)&&obj?.livemode===(mode==='live');
const iso=(secs)=>new Date(secs*1000).toISOString();

// Authoritative Stripe objects only. Checkout flags or caller-submitted data do
// not justify creating a cycle. Validate that the paid invoice covers the
// current subscription item period, not an older invoice or a proration.
export function verifiedMixMasterCycle(subscription,account,expectedPrice,now=Math.floor(Date.now()/1000)){
 const sub=subscription, mode=account?.mode;
 if(!matchesMode(sub,mode)||!expectedPrice||!/^price_/.test(expectedPrice)
    ||!/^sub_/.test(sub.id||'')||id(sub.customer)!==account.stripe_customer_id
    ||sub.metadata?.service!==bundleType||sub.metadata?.identity_id!==account.user_id
    ||sub.status!=='active'||sub.collection_method!=='charge_automatically'
    ||sub.items?.has_more||sub.items?.data?.length!==1)return null;
 const item=sub.items.data[0],price=item.price,start=item.current_period_start,end=item.current_period_end;
 if(item.quantity!==1||!/^si_/.test(item.id||'')||!matchesMode(price,mode)||price.id!==expectedPrice
    ||price.unit_amount!==10000||price.currency!=='usd'||price.type!=='recurring'
    ||price.billing_scheme!=='per_unit'||price.recurring?.interval!=='month'
    ||price.recurring.interval_count!==1||price.recurring.usage_type!=='licensed'
    ||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=end||start>now||end<=now)return null;
 const invoice=sub.latest_invoice;
 if(!matchesMode(invoice,mode)||!/^in_/.test(invoice.id||'')||id(invoice.customer)!==account.stripe_customer_id
    ||invoice.status!=='paid'||invoice.currency!=='usd'||invoice.amount_paid!==10000
    ||invoice.collection_method!=='charge_automatically'||invoice.lines?.has_more
    ||id(invoice.parent?.subscription_details?.subscription)!==sub.id)return null;
 const covered=(invoice.lines?.data||[]).some((line)=>{
   const info=line.parent?.subscription_item_details;
   return id(info?.subscription_item)===item.id&&info.proration===false
      &&id(line.pricing?.price_details?.price)===expectedPrice&&line.currency==='usd'
      &&line.quantity===1&&line.period?.start===start&&line.period?.end===end;
 });
 return covered?{subscriptionId:sub.id,invoiceId:invoice.id,cycleStart:iso(start),cycleEnd:iso(end)}:null;
}

// Caller must already hold the authoritative quick_master_accounts row lock
// and reconcile a CURRENT Stripe customer snapshot inside its signed webhook
// transaction. This sees the same subscription risk holds as Quick Master.
export async function reconcileMixMasterCycles(q,account,subscriptions,expectedPrice,now){
 if(!Array.isArray(subscriptions))throw new TypeError('A complete subscription snapshot is required.');
 const {mode,user_id:userId}=account;
 await q`UPDATE mix_master_cycles SET eligible=false WHERE mode=${mode} AND user_id=${userId} AND eligible`;
 if(!expectedPrice)return null;
 const candidates=[];
 for(const subscription of subscriptions){
   const paid=verifiedMixMasterCycle(subscription,account,expectedPrice,now);
   if(!paid)continue;
   const [held]=await q`SELECT 1 FROM quick_master_subscription_holds WHERE mode=${mode} AND stripe_subscription_id=${paid.subscriptionId}`;
   if(!held)candidates.push(paid);
 }
 // A conflicting duplicate subscription never creates a second allowance.
 if(candidates.length!==1)return null;
 const c=candidates[0];
 const [row]=await q`INSERT INTO mix_master_cycles (mode,user_id,stripe_subscription_id,stripe_invoice_id,cycle_start,cycle_end,eligible)
  VALUES (${mode},${userId},${c.subscriptionId},${c.invoiceId},${c.cycleStart},${c.cycleEnd},true)
  ON CONFLICT (mode,stripe_subscription_id,cycle_start) DO UPDATE SET eligible=true
  WHERE mix_master_cycles.user_id=EXCLUDED.user_id
  AND mix_master_cycles.stripe_invoice_id=EXCLUDED.stripe_invoice_id
  AND mix_master_cycles.cycle_end=EXCLUDED.cycle_end
  RETURNING id,cycle_start,cycle_end`;
 return row??null;
}

export async function mixMasterAllowance(q,mode,userId){
 const [cycle]=await q`SELECT c.id,c.cycle_start,c.cycle_end,(SELECT count(*)::integer FROM mix_master_song_claims s WHERE s.cycle_id=c.id) used
  FROM mix_master_cycles c WHERE c.mode=${mode} AND c.user_id=${userId} AND c.eligible
  AND c.cycle_start <= now() AND c.cycle_end > now()
  AND NOT EXISTS (SELECT 1 FROM quick_master_subscription_holds h WHERE h.mode=c.mode AND h.stripe_subscription_id=c.stripe_subscription_id)`;
 return cycle?{...cycle,remaining:Math.max(0,SONG_LIMIT-cycle.used)}:null;
}

// This is server-side only. canonicalSongId MUST be supplied by a trusted
// intake path for a song owned by the authenticated caller; never expose it
// as a free-form client property or use audio filenames as identifiers.
export async function claimMixMasterPairInTransaction(q,{mode,userId,canonicalSongId,requestId}){
 if (!validUUID.test(requestId||'')||!validUUID.test(canonicalSongId||''))return {allowed:false,reason:'invalid_request'};
   const [owner]=await q`SELECT user_id FROM quick_master_accounts WHERE mode=${mode} AND user_id=${userId} FOR UPDATE`;
   if(!owner)return {allowed:false,reason:'membership_required'};
   const [previous]=await q`SELECT id,cycle_id,canonical_song_id FROM mix_master_song_claims
      WHERE mode=${mode} AND user_id=${userId} AND client_request_id=${requestId}`;
   if(previous)return previous.canonical_song_id===canonicalSongId.toLowerCase()
      ?{allowed:true,claimId:previous.id,cycleId:previous.cycle_id,replay:true}
      :{allowed:false,reason:'request_conflict'};
   const [existingSong]=await q`SELECT id,cycle_id FROM mix_master_song_claims
      WHERE mode=${mode} AND user_id=${userId} AND canonical_song_id=${canonicalSongId}`;
   if(existingSong)return {allowed:true,claimId:existingSong.id,cycleId:existingSong.cycle_id,replay:true};
   const allowance=await mixMasterAllowance(q,mode,userId);
   if(!allowance)return {allowed:false,reason:'membership_required'};
   if(!allowance.remaining)return {allowed:false,reason:'cycle_limit'};
   const [claim]=await q`INSERT INTO mix_master_song_claims (cycle_id,mode,user_id,client_request_id,canonical_song_id)
      VALUES (${allowance.id},${mode},${userId},${requestId},${canonicalSongId}) RETURNING id`;
   return {allowed:true,claimId:claim.id,cycleId:allowance.id,remaining:allowance.remaining-1,replay:false};
}

export function claimMixMasterPair(db,input){
 return db.begin(q=>claimMixMasterPairInTransaction(q,input));
}
