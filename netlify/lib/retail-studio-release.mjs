import {appRetailHoldId,removeRetailCalendarHold} from './retail-studio-calendar-hold.mjs';
import {closeRetailCheckout} from './retail-studio-checkout.mjs';

// Persist the Checkout freeze before touching either provider. Retries never reopen payment.
export async function releaseUnpaidRetailHold(sql,id,staff,{
 close=closeRetailCheckout,remove=removeRetailCalendarHold,
}={}){
 const [row]=await sql`UPDATE retail_studio_requests SET
    deposit_release_started_at=COALESCE(deposit_release_started_at,now()),
    deposit_release_staff_id=COALESCE(deposit_release_staff_id,${staff})
   WHERE id=${id} AND status='ready' AND invoice_url IS NULL AND invoice_voided_at IS NULL
    AND deposit_paid_at IS NULL AND starts_at>now()
   RETURNING id,calendar_event_id,starts_at,ends_at,session_hours,deposit_checkout_session_id`;
 if(!row)return 'not_available';
 const payment=await close(sql,row);
 if(payment!=='closed')return payment;
 const manual=row.calendar_event_id!==appRetailHoldId(row.id);
 if(!manual&&!await remove(row))return 'calendar_retry';
 const updated=await sql`UPDATE retail_studio_requests SET status='declined',deposit_released_at=now(),
   deposit_release_manual_calendar=${manual}
   WHERE id=${id} AND status='ready' AND invoice_url IS NULL AND deposit_release_started_at IS NOT NULL
    AND deposit_paid_at IS NULL
   RETURNING id`;
 return updated.length?(manual?'manual_calendar':'released'):'not_available';
}
