import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {retailStudioHandler,stripeInvoiceLink} from '../netlify/functions/retail-studio-booking.mjs';
const migration=await readFile(new URL('../db/019_retail_studio_requests.sql',import.meta.url),'utf8');
const request=b=>new Request('https://example.test/api/retail-studio-booking',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});
const invoice='https://invoice.stripe.com/i/acct_example/live_faketoken';
const start='2027-01-08T20:00:00.000Z',end='2027-01-08T22:00:00.000Z';
test('only live hosted Stripe invoice links are released',()=>{
 assert.equal(stripeInvoiceLink(invoice+'?s=ap'),invoice);
 for(const rejected of [invoice.replace('live_','test_'),invoice.replace('invoice.stripe.com','invoice.stripe.com.evil.example'),invoice+'?next=elsewhere',invoice.replace('acct_example','user@acct_example'),null])
  assert.equal(stripeInvoiceLink(rejected),null);
});
test('guest confirms a real slot first; only the exact owner and verified calendar hold can release payment',async()=>{
 const db=new PGlite();
 try{
  await db.exec(migration);await db.exec(migration);
  const query=(p,...v)=>db.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v).then(r=>r.rows);
  let identity='client',kind='unavailable';
  const h=retailStudioHandler({database:()=>query,identity:async()=>({id:identity}),authorize:u=>u.id==='owner',
   mutation:()=>{}, now:()=>Date.parse('2027-01-07T19:00:00Z'),
   openings:async()=>Response.json({openings:[{start,end}]}),verify:async()=>({kind,eventId:'calendar_1'})});
  assert.equal((await h(request({action:'request',start:'2027-01-07T22:00:00Z',name:'Tester',email:'test@example.invalid',hours:2}))).status,400);
  assert.equal((await h(request({action:'request',start:'2027-01-09T22:00:00Z',name:'Tester',email:'test@example.invalid',hours:2}))).status,409);
  const res=await h(request({action:'request',start,name:'Tester',email:'test@example.invalid',hours:2}));
  assert.equal(res.status,201);
  const data=await res.json();
  assert.equal(data.deposit,6000);assert.equal(data.checkout,undefined);
  const [record]=await query`select id,access_hash from retail_studio_requests`;
  assert.notEqual(record.access_hash,data.access);
  assert.equal((await h(request({action:'queue'}))).status,404);
  assert.equal((await h(request({action:'status',access:data.access.replace(/^./,data.access[0]==='X'?'Y':'X')}))).status,404);
  assert.equal((await h(request({action:'approve',invoice,id:record.id}))).status,404);
  identity='owner';
  assert.equal((await h(request({action:'approve',invoice,id:record.id}))).status,409);
  kind='verified';
  assert.equal((await h(request({action:'approve',invoice,id:record.id}))).status,200);
  const confirmed=await (await h(request({action:'status',access:data.access}))).json();
  assert.equal(confirmed.checkout,invoice);
  assert.equal(confirmed.status,'ready');
  assert.equal(confirmed.email,undefined);
 }finally{await db.close();}
});
