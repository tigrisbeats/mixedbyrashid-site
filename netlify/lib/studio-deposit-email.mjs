import {getDb} from './db.mjs';
import {studioDepositCents} from './portal-rules.mjs';

export const depositEmailSender='tigrisbeats@gmail.com';
const site='https://mixedbyrashid.netlify.app';
const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:0});
const dallasDate=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',weekday:'long',month:'long',day:'numeric',year:'numeric'});
const dallasTime=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',hour:'numeric',minute:'2-digit'});

export function studioDepositEmail(row){
 const start=new Date(row.starts_at),end=new Date(row.ends_at);
 const deposit=dollars.format(studioDepositCents(row.session_hours)/100);
 const link=site+'/client#studio-bookings';
 return {
  from:{name:'MixedByRashid.Netlify.app',address:depositEmailSender},
  to:row.customer_email,
  subject:'Your MixedByRashid studio deposit is ready',
  text:`Your studio time is available: ${dallasDate.format(start)}, ${dallasTime.formatRange(start,end)} CT. Sign in to My Studio Bookings to pay your ${deposit} deposit and secure the session. The remaining balance is due at the session.\n\n${link}`,
  messageId:`<studio-deposit-${row.id}@mixedbyrashid.netlify.app>`,
  disableFileAccess:true,disableUrlAccess:true,
 };
}

export function depositEmailConfig(get=key=>globalThis.Netlify?.env?.get(key)){
 const production=(get('CONTEXT')||get('PORTAL_CONTEXT'))==='production';
 const password=String(get('STUDIO_BOOKING_GMAIL_APP_PASSWORD')||'').replace(/\s/g,'');
 return production&&get('STUDIO_BOOKING_EMAIL_ENABLED')==='true'&&/^[a-z0-9]{16}$/i.test(password)?{password}:null;
}
export async function sendFromStudio(config,mail){
 const {default:nodemailer}=await import('nodemailer');
 const client=nodemailer.createTransport({
  host:'smtp.gmail.com',port:465,secure:true,
  auth:{user:depositEmailSender,pass:config.password},
  connectionTimeout:4000,greetingTimeout:4000,socketTimeout:5500,
 });
 try{
  const delivery=await client.sendMail(mail);
  return delivery?.accepted?.length===1&&delivery.accepted[0].toLowerCase()===mail.to.toLowerCase();
 }finally{client.close();}
}

export async function deliverStudioDepositEmail(id,{db=getDb,config=depositEmailConfig,send=sendFromStudio}={}){
 const settings=config();
 if(!settings)return 'disabled';
 const sql=db();
 // Claim once before external delivery. A timeout or a crash must not send twice.
 const [row]=await sql`UPDATE retail_studio_requests SET deposit_email_attempted_at=now()
  WHERE id=${id} AND status='ready' AND starts_at>now() AND (invoice_url IS NOT NULL OR account_user_id IS NOT NULL)
    AND account_user_id IS NOT NULL AND deposit_paid_at IS NULL AND invoice_voided_at IS NULL AND deposit_release_started_at IS NULL
    AND deposit_email_queued_at>now()-interval '24 hours' AND deposit_email_attempted_at IS NULL
  RETURNING id,customer_email,starts_at,ends_at,session_hours,invoice_url,account_user_id`;
 if(!row)return 'unchanged';
 let accepted=false;
 try{
  if(typeof row.customer_email==='string'&&row.customer_email.length<=254&&/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(row.customer_email))
   accepted=await send(settings,studioDepositEmail(row));
 }catch{/* No sensitive addresses, credentials, or links in logs. */}
 if(accepted){
  await sql`UPDATE retail_studio_requests SET deposit_email_sent_at=now() WHERE id=${id}`;
  return 'sent';
 }
 await sql`UPDATE retail_studio_requests SET deposit_email_failed_at=now() WHERE id=${id}`;
 return 'needs_review';
}

export async function dispatchPendingStudioDepositEmails(){
 if(!depositEmailConfig())return 0;
 const sql=getDb();
 const rows=await sql`SELECT id FROM retail_studio_requests WHERE status='ready' AND starts_at>now()
   AND account_user_id IS NOT NULL AND deposit_paid_at IS NULL AND invoice_voided_at IS NULL AND deposit_release_started_at IS NULL AND deposit_email_queued_at>now()-interval '24 hours'
   AND deposit_email_attempted_at IS NULL ORDER BY deposit_email_queued_at LIMIT 5`;
 const results=await Promise.allSettled(rows.map(row=>deliverStudioDepositEmail(row.id)));
 return results.filter(x=>x.status==='fulfilled'&&x.value==='sent').length;
}
