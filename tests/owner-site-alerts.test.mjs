import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {ownerAlertEmail,recordSiteSignup,dispatchOwnerSiteAlerts} from '../netlify/lib/owner-site-alerts.mjs';
const migration=await readFile(new URL('../db/022_owner_site_alerts.sql',import.meta.url),'utf8');
test('only new verified activity queues owner alerts and no delivery is repeated',async()=>{
 const pg=new PGlite();
 try{
  await pg.exec(`
   CREATE TABLE retail_studio_requests(id text,status text,deposit_paid_at timestamptz);
   CREATE TABLE member_studio_requests(id text,status text);
   CREATE TABLE portal_orders(id text,service text,payment_status text,paid_at timestamptz,stripe_checkout_session_id text);
   CREATE TABLE mix_master_member_projects(id text,mode text);
   CREATE TABLE mix_master_cycles(mode text,stripe_invoice_id text);
   CREATE TABLE member_studio_paid_terms(mode text,stripe_invoice_id text);
   CREATE TABLE quick_master_credits(mode text,stripe_session_id text);
   CREATE TABLE quick_master_accounts(mode text,user_id text,member_until timestamptz);
   INSERT INTO retail_studio_requests VALUES('old','requested',null);
  `);
  await pg.exec(migration);await pg.exec(migration);
  await pg.exec(`
   INSERT INTO retail_studio_requests VALUES('new','requested',null);
   UPDATE retail_studio_requests SET deposit_paid_at=now() WHERE id='new';
   UPDATE retail_studio_requests SET deposit_paid_at=now() WHERE id='new';
   INSERT INTO member_studio_requests VALUES('member','requested');
   INSERT INTO portal_orders VALUES('master','mastering','pending',null,'cs_live_example');
   UPDATE portal_orders SET payment_status='paid',paid_at=now() WHERE id='master';
   INSERT INTO portal_orders VALUES('test','mastering','paid',now(),'cs_test_example');
   INSERT INTO mix_master_member_projects VALUES('queued','live'),('sandbox','test');
   INSERT INTO mix_master_cycles VALUES('live','in_mix'),('test','in_sandbox');
   INSERT INTO member_studio_paid_terms VALUES('live','in_studio');
   INSERT INTO quick_master_credits VALUES('live','cs_live_quick');
   INSERT INTO quick_master_accounts VALUES('live','id',null);
   UPDATE quick_master_accounts SET member_until=now()+interval '1 month';
   UPDATE quick_master_accounts SET member_until=member_until;
  `);
  const sql=(p,...v)=>pg.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v).then(r=>r.rows);
  const mock={db:()=>sql,get:k=>k==='CONTEXT'?'production':k==='STUDIO_OWNER_ALERTS_EMAIL_SINCE'?'2026-01-01T00:00:00Z':null};
  await recordSiteSignup({id:'client',email:'new@example.invalid'},mock);
  await recordSiteSignup({id:'other',email:'NEW@example.invalid'},mock);
  const rows=await sql`SELECT kind FROM owner_site_alerts ORDER BY kind`;
  assert.deepEqual(rows.map(r=>r.kind),['mastering','member_mastering','member_recording','payment_bundle','payment_deposit','payment_lab','payment_quick','payment_studio','recording','signup']);
  const sent=[];
  const opts={...mock,config:()=>({password:'fake'}),send:async(_settings,email)=>{sent.push(email);return true;}};
  assert.equal(await dispatchOwnerSiteAlerts({...opts,get:()=>undefined}),0);
  assert.equal(await dispatchOwnerSiteAlerts(opts),8);
  assert.equal(await dispatchOwnerSiteAlerts(opts),2);
  assert.equal(await dispatchOwnerSiteAlerts(opts),0);
  assert.equal(new Set(sent.map(x=>x.messageId)).size,10);
  assert(sent.every(x=>x.to==='tigrisbeats@gmail.com'&&!x.text.includes('example.invalid')));
  assert.match(ownerAlertEmail({kind:'payment_studio',created_at:new Date(),seq:1}).text,/\$500\/month/);
 }finally{await pg.close();}
});
