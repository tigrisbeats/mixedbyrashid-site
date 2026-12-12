import {createHash} from 'node:crypto';
import {getDb} from './db.mjs';
import {depositEmailConfig,sendFromStudio,depositEmailSender} from './studio-deposit-email.mjs';

const site='https://mixedbyrashid.netlify.app';
export const ownerAlertTypes=Object.freeze({
 recording:['New recording request','/owner/recording/'],
 member_recording:['New Studio member recording request','/studio-membership/?view=owner'],
 mastering:['New paid mastering request','/admin'],
 member_mastering:['Mix + Master member submitted a song','/member-work/'],
 payment_mix:['Mixing order paid','/admin'],
 payment_studio:['Studio membership payment confirmed','$500/month plan'],
 payment_lab:['Mastering Lab membership payment confirmed','$20/month plan'],
 payment_bundle:['Mix + Master membership payment confirmed','$100/month plan'],
 payment_quick:['Quick Master payment confirmed','$10 per export'],
 payment_deposit:['Recording deposit paid','/owner/recording/'],
 signup:['New account created','/owner/'],
});
export function ownerAlertView(row){
 if(!Object.hasOwn(ownerAlertTypes,row?.kind))return null;
 const [title,context]=ownerAlertTypes[row.kind];
 return {title,path:context.startsWith('/')?context:'/owner/',detail:context.startsWith('/')?null:context,at:new Date(row.created_at).toISOString()};
}
export function ownerAlertEmail(row){
 const entry=ownerAlertView(row);
 if(!entry)return null;
 return {
  from:{name:'MixedByRashid.Netlify.app',address:depositEmailSender},to:depositEmailSender,
  subject:'MixedByRashid: '+entry.title,
  text:entry.title+(entry.detail?' ('+entry.detail+')':'')+'.\n\nOpen your private owner dashboard: '+site+'/owner/',
  messageId:'<owner-site-alert-'+row.seq+'@mixedbyrashid.netlify.app>',
  disableFileAccess:true,disableUrlAccess:true,
 };
}
const runtime=k=>globalThis.Netlify?.env?.get(k);
export async function recordSiteSignup(user,{db=getDb,get=runtime}={}){
 if((get('CONTEXT')||get('PORTAL_CONTEXT'))!=='production'||!user?.id||!user.email)return;
 const source=createHash('sha256').update(String(user.email).trim().toLowerCase()).digest('hex');
 try{await db()`INSERT INTO owner_site_alerts(kind,source_key) VALUES('signup',${source}) ON CONFLICT DO NOTHING`;}
 catch{/* An alert issue must not prevent account creation. */}
}
export async function dispatchOwnerSiteAlerts({db=getDb,get=runtime,config=depositEmailConfig,send=sendFromStudio}={}){
 const settings=config(get);
 const activation=get('STUDIO_OWNER_ALERTS_EMAIL_SINCE');
 if(!settings||!activation||!Number.isFinite(Date.parse(activation)))return 0;
 const sql=db();
 // Internal schedule only. Claim before sending; don't repeat an uncertain delivery.
 const rows=await sql`UPDATE owner_site_alerts SET email_attempted_at=now() WHERE seq IN (
   SELECT seq FROM owner_site_alerts WHERE email_attempted_at IS NULL AND created_at>=${activation}
    AND created_at>now()-interval '24 hours' ORDER BY seq LIMIT 8 FOR UPDATE SKIP LOCKED
  ) RETURNING seq,kind,created_at`;
 const results=await Promise.allSettled(rows.map(async row=>{
  const mail=ownerAlertEmail(row);
  if(!mail||!await send(settings,mail))return false;
  await sql`UPDATE owner_site_alerts SET email_sent_at=now() WHERE seq=${row.seq}`;
  return true;
 }));
 return results.filter(x=>x.status==='fulfilled'&&x.value).length;
}
