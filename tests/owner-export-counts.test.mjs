import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {PGlite} from '@electric-sql/pglite';
import {consumeExport} from '../netlify/lib/mastering-access-db.mjs';
import {countQuickMasterExports,createOwnerWorkspace} from '../netlify/functions/owner-workspace.mjs';

const owner={id:'owner'};
const hit=(query='')=>new Request('https://example.test/api/owner-workspace'+query);
test('counts live export grants, not repeated saves or sandbox usage, and returns no individual data',async()=>{
 const db=new PGlite();
 const use=ctx=>(parts,...vals)=>ctx.query(parts.map((v,i)=>i?'$'+i+v:v).join(''),vals).then(x=>x.rows);
 const q=use(db);
 q.begin=fn=>db.transaction(tx=>fn(use(tx)));
 try{
  await db.exec(await readFile('db/007_quick_master.sql','utf8'));
  assert.deepEqual(await countQuickMasterExports(q),{total:0,recent:0,free:0,paid:0,member:0});
  const key=randomUUID();
  await consumeExport(q,'live','live-free',key,{});
  await consumeExport(q,'live','live-free',key,{});
  await consumeExport(q,'test','sandbox',randomUUID(),{});
  await q`INSERT INTO quick_master_accounts (mode,user_id,member_until) VALUES ('live','live-member',now()+interval '1 day')`;
  await consumeExport(q,'live','live-member',randomUUID(),{});
  await q`INSERT INTO quick_master_exports (mode,user_id,request_id,grant_type,created_at)
        VALUES ('live','live-free',${randomUUID()},'paid',now()),('live','live-free',${randomUUID()},'free',now()-interval '31 days')`;
  assert.deepEqual(await countQuickMasterExports(q),{total:4,recent:3,free:1,paid:1,member:1});
 }finally{await db.close();}
});

test('only the owner can get aggregate counts; an unavailable counter does not block the dashboard',async()=>{
 let user,called=0,broken=false;
 const handler=createOwnerWorkspace({identity:async()=>user,authorize:u=>u.id===owner.id,db:()=>({}),
  summary:async()=>({open_member_projects:2}), exportSummary:async()=>{
   called++;
   if(broken)throw Error('Test unavailable');
   return {total:0,recent:0,free:0,paid:0,member:0};
  }});
 for(const [actor,status] of [[null,401],[{id:'customer'},404]]){
  user=actor;const response=await handler(hit());
  assert.equal(response.status,status);assert.equal((await response.json()).quick_master_exports,undefined);
 }
 user=owner;
 await handler(hit('?view=shortcut'));assert.equal(called,0);
 let response=await handler(hit());assert.equal(response.headers.get('cache-control'),'private, no-store');
 assert.equal((await response.json()).quick_master_exports.total,0);
 broken=true;
 response=await handler(hit());
 const data=await response.json();
 assert.equal(response.status,200);assert.equal(data.quick_master_exports,null);assert.equal(data.overview.open_member_projects,2);
});

test('owner dashboard entry presents zero as zero and missing counts as unavailable',async()=>{
 const script=await readFile('owner/owner.mjs','utf8');
 const html=await readFile('owner/index.html','utf8');
 assert.match(html,/WAVs prepared for download/);
 for(const summary of [{total:4,recent:3,free:0,paid:1,member:2},null]){
  const make=()=>({append(){},replaceChildren(){}}), doc=new Map();
  for(const [,id] of html.matchAll(/id="([^"]+)"/g))doc.set(id,make());
  const workspaces=[{key:'members',path:'/member-work/'},{key:'studio',path:'/studio-membership/?view=owner'},{key:'direct',path:'/admin'}];
  await runInNewContext('(async()=>{'+script+'})()',{
   document:{getElementById:id=>doc.get(id),createElement:make},
   fetch:async path=>{assert.equal(path,'/api/owner-workspace');return {ok:true,json:async()=>({workspaces,quick_master_exports:summary})}}
  });
  assert.equal(doc.get('owner-view').hidden,false);
  assert.equal(doc.get('export-counts').hidden,!summary);
  if(summary){
   assert.equal(doc.get('export-free').textContent,'0');
   assert.equal(doc.get('export-recent').textContent,'3');
  }else assert.match(doc.get('export-count-status').textContent,/unavailable/);
 }
});
