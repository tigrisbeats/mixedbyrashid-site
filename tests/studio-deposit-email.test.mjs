import test from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {depositEmailConfig,deliverStudioDepositEmail,studioDepositEmail} from '../netlify/lib/studio-deposit-email.mjs';
test('mail requires an explicit production setting and dedicated credential',()=>{
 const env={CONTEXT:'production',STUDIO_BOOKING_EMAIL_ENABLED:'true',STUDIO_BOOKING_GMAIL_APP_PASSWORD:'abcd efgh ijkl mnop'};
 assert.deepEqual(depositEmailConfig(k=>env[k]),{password:'abcdefghijklmnop'});
 assert.equal(depositEmailConfig(k=>k==='CONTEXT'?'deploy-preview':env[k]),null);
 assert.equal(depositEmailConfig(k=>k==='STUDIO_BOOKING_EMAIL_ENABLED'?undefined:env[k]),null);
});
test('one approved unpaid deposit sends at most one correctly addressed mail',async()=>{
 const pg=new PGlite();
 try{
  for(const name of ['019_retail_studio_requests','020_retail_studio_account','021_retail_deposit_email','023_retail_studio_checkout']){
   await pg.exec(await readFile(new URL('../db/'+name+'.sql',import.meta.url),'utf8'));
  }
  const run=(p,...v)=>pg.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v).then(r=>r.rows);
  const id='f7ae947c-2910-4191-8b86-c5c065fdb738';
  await run`INSERT INTO retail_studio_requests (id,access_hash,customer_name,customer_email,starts_at,ends_at,session_hours,status,staff_id,calendar_event_id,invoice_url,account_user_id,deposit_email_queued_at)
   VALUES (${id},repeat('a',64),'Client','client@example.invalid',date_trunc('second',now())+interval '2 days',date_trunc('second',now())+interval '2 days 2 hours',2,'ready','owner','calendar','https://invoice.stripe.com/i/acct_sample/live_sample','client',now())`;
  const sent=[];
  const options={db:()=>run,config:()=>({password:'fake'}),send:async(_settings,mail)=>{sent.push(mail);return true;}};
  assert.equal(await deliverStudioDepositEmail(id,{...options,config:()=>null}),'disabled');
  const results=await Promise.all([deliverStudioDepositEmail(id,options),deliverStudioDepositEmail(id,options)]);
  assert.deepEqual(results.sort(),['sent','unchanged']);
  assert.equal(sent.length,1);assert.equal(sent[0].to,'client@example.invalid');
  assert.equal(sent[0].from.address,'tigrisbeats@gmail.com');
  assert.equal(sent[0].from.name,'MixedByRashid.Netlify.app');
  assert.match(sent[0].text,/\$60 deposit/);
  assert.match(sent[0].text,/client#studio-bookings/);
  assert.doesNotMatch(sent[0].text,/live_sample/);
 }finally{await pg.close();}
});
