import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {syncRetailStudioInvoice} from '../netlify/lib/retail-studio-invoices.mjs';
import {retailStudioHandler,stripeInvoiceLink} from '../netlify/functions/retail-studio-booking.mjs';
const migration=await readFile(new URL('../db/019_retail_studio_requests.sql',import.meta.url),'utf8');
const emailMigration=await readFile(new URL('../db/021_retail_deposit_email.sql',import.meta.url),'utf8');
const checkoutMigration=await readFile(new URL('../db/023_retail_studio_checkout.sql',import.meta.url),'utf8');
const accounts=await readFile(new URL('../db/020_retail_studio_account.sql',import.meta.url),'utf8');
const request=b=>new Request('https://example.test/api/retail-studio-booking',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});
const invoice='https://invoice.stripe.com/i/acct_example/live_faketoken';
const start='2027-01-08T20:00:00.000Z',end='2027-01-08T22:00:00.000Z';
test('only live hosted Stripe invoice links are released',()=>{
 assert.equal(stripeInvoiceLink(invoice+'?s=ap'),invoice);
 for(const rejected of [invoice.replace('live_','test_'),invoice.replace('invoice.stripe.com','invoice.stripe.com.evil.example'),invoice+'?next=elsewhere',invoice.replace('acct_example','user@acct_example'),null])
  assert.equal(stripeInvoiceLink(rejected),null);
});
test('account owns its request, verified owner releases payment, and a matching Stripe event confirms the booking',async()=>{
 const db=new PGlite();
 try{
  await db.exec(migration);await db.exec(accounts);await db.exec(accounts);await db.exec(emailMigration);await db.exec(checkoutMigration);
  await db.exec('create table member_studio_requests(member_id text,status text,canceled_at timestamptz,calendar_verified_at timestamptz)');
  const query=(p,...v)=>db.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v).then(r=>r.rows);
  let identity='client',kind='unavailable';
  const h=retailStudioHandler({database:()=>query,identity:async()=>({id:identity,email:'test@example.invalid'}),authorize:u=>u.id==='owner',
   mutation:()=>{}, now:()=>Date.parse('2027-01-07T19:00:00Z'),
   openings:async()=>Response.json({openings:[{start,end}]}),verify:async()=>({kind,eventId:'calendar_1'})});
  assert.equal((await h(request({action:'request',start:'2027-01-07T22:00:00Z',name:'Tester',email:'test@example.invalid',hours:2}))).status,400);
  assert.equal((await h(request({action:'request',start:'2027-01-09T22:00:00Z',name:'Tester',email:'test@example.invalid',hours:2}))).status,409);
  const res=await h(request({action:'request',start,name:'Tester',email:'test@example.invalid',hours:2}));
  assert.equal(res.status,201);
  const data=await res.json();
  assert.equal(data.deposit,6000);assert.equal(data.checkout,undefined);
  const [record]=await query`select id,access_hash from retail_studio_requests`;
  assert.equal(data.access,undefined);assert.equal(data.id,record.id);
  assert.equal((await h(request({action:'queue'}))).status,404);
  identity='other';
  assert.equal((await h(request({action:'status',id:record.id}))).status,404);
  assert.equal((await (await h(request({action:'history'}))).json()).confirmed,0);
  identity='client';
  assert.equal((await h(request({action:'approve',invoice,id:record.id}))).status,404);
  identity='owner';
  assert.equal((await h(request({action:'approve',invoice,id:record.id}))).status,409);
  kind='verified';
  assert.equal((await h(request({action:'approve',invoice,id:record.id}))).status,200);
  identity='client';
  const confirmed=await (await h(request({action:'status',id:data.id}))).json();
  assert.equal(confirmed.checkout,invoice);
  assert.equal(confirmed.status,'ready');
  assert.equal(confirmed.email,undefined);
  assert.equal((await (await h(request({action:'history'}))).json()).confirmed,0);
  const event={type:'invoice.payment_succeeded',data:{object:{object:'invoice',id:'in_testinvoice',livemode:true,
   hosted_invoice_url:invoice+'?s=ap',billing_reason:'manual',collection_method:'send_invoice',status:'paid',
   customer_email:'test@example.invalid',currency:'usd',amount_paid:6000,amount_remaining:0,status_transitions:{paid_at:1760000000}}}};
  assert.deepEqual(await syncRetailStudioInvoice({...event,type:'invoice.paid'},'live',()=>query),{ignored:true});
  assert.deepEqual(await syncRetailStudioInvoice({...event,data:{object:{...event.data.object,amount_paid:1}}},'live',()=>query),{ignored:true});
  assert.deepEqual(await syncRetailStudioInvoice({...event,data:{object:{...event.data.object,customer_email:'other@example.invalid'}}},'live',()=>query),{ignored:true});
  await syncRetailStudioInvoice(event,'live',()=>query);
  await syncRetailStudioInvoice(event,'live',()=>query);
  const paid=await (await h(request({action:'status',id:data.id}))).json();
  assert.equal(paid.status,'paid');assert.equal(paid.checkout,undefined);
  assert.equal((await (await h(request({action:'history'}))).json()).confirmed,1);
  const guestToken='A'.repeat(43);
  const {createHash,randomUUID}=await import('node:crypto');
  const guestId=randomUUID(),hash=createHash('sha256').update(guestToken).digest('hex');
  await query`INSERT INTO retail_studio_requests(id,access_hash,customer_name,customer_email,starts_at,ends_at,session_hours)
    VALUES (${guestId},${hash},'Guest','test@example.invalid',${start},${end},2)`;
  const claimed=await (await h(request({action:'claim',access:guestToken}))).json();
  assert.equal(claimed.id,guestId);
  assert.equal((await h(request({action:'status',access:guestToken}))).status,404);
 }finally{await db.close();}
});
