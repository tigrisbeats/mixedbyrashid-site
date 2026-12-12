import {getDb} from './db.mjs';

export function stripeInvoiceLink(value){
 if(typeof value!=='string'||value.length>450)return null;
 try{
  const u=new URL(value.trim());
  if(u.origin!=='https://invoice.stripe.com'||u.username||u.password||u.hash||
   !/^\/i\/acct_[A-Za-z0-9]+\/live_[A-Za-z0-9_=-]+$/.test(u.pathname)||
   [...u.searchParams].some(([key,value])=>key!=='s'||!/^[A-Za-z0-9_-]{1,24}$/.test(value)))return null;
  return u.origin+u.pathname;
 }catch{return null;}
}
export async function syncRetailStudioInvoice(event,mode,db=getDb){
 if(mode!=='live'||!['invoice.payment_succeeded','invoice.voided'].includes(event.type))return {ignored:true};
 const invoice=event.data?.object;
 const link=stripeInvoiceLink(invoice?.hosted_invoice_url);
 if(!link||invoice.livemode!==true||invoice.object!=='invoice'||invoice.billing_reason!=='manual'||
    invoice.collection_method!=='send_invoice'||typeof invoice.id!=='string'||!/^in_[A-Za-z0-9]+$/.test(invoice.id))return {ignored:true};
 const sql=db();
 const [row]=await sql`SELECT id,customer_email,session_hours,stripe_invoice_id FROM retail_studio_requests WHERE invoice_url=${link} AND status='ready'`;
 if(!row||(row.stripe_invoice_id&&row.stripe_invoice_id!==invoice.id))return {ignored:true};
 if(event.type==='invoice.voided'){
  if(invoice.status!=='void')return {ignored:true};
  await sql`UPDATE retail_studio_requests SET stripe_invoice_id=${invoice.id},invoice_voided_at=COALESCE(invoice_voided_at,now())
    WHERE id=${row.id} AND invoice_url=${link} AND deposit_paid_at IS NULL AND (stripe_invoice_id IS NULL OR stripe_invoice_id=${invoice.id})`;
  return {studio_invoice:true};
 }
 const expected=row.session_hours*3000;
 const paidAt=invoice.status_transitions?.paid_at;
 if(invoice.status!=='paid'||invoice.currency!=='usd'||invoice.amount_paid!==expected||invoice.amount_remaining!==0||
    typeof invoice.customer_email!=='string'||invoice.customer_email.trim().toLowerCase()!==row.customer_email.toLowerCase()||
    !Number.isSafeInteger(paidAt)||paidAt<1||paidAt>Math.floor(Date.now()/1000)+300)return {ignored:true};
 await sql`UPDATE retail_studio_requests SET stripe_invoice_id=${invoice.id},deposit_paid_at=COALESCE(deposit_paid_at,${new Date(paidAt*1000).toISOString()})
   WHERE id=${row.id} AND invoice_url=${link} AND invoice_voided_at IS NULL AND (stripe_invoice_id IS NULL OR stripe_invoice_id=${invoice.id})`;
 return {studio_invoice:true};
}
