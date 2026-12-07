import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {createMemberR2Storage} from '../netlify/lib/member-r2-storage.mjs';
import {memberSongStaffHandler,resolveMemberSongStaff} from '../netlify/functions/member-song-staff.mjs';
import {lockClaimedProject} from '../netlify/lib/member-song-staff-store.mjs';

const owner='exact-verified-owner',origin='https://preview.example.test',url=origin+'/api/member-song-staff';
const get=()=>new Request(url);
const input=(data,requestOrigin=origin)=>new Request(url,{method:'POST',headers:{origin:requestOrigin},body:JSON.stringify(data)});
const verify=r=>{if(r.headers.get('origin')!==origin)throw Object.assign(new Error('Request origin is not allowed.'),{statusCode:403})};
const getSettings=()=>({mode:'test',enabled:true,ownerId:owner});

test('exact owner ID and context gates reject admin role, duplicate email and cross origin before DB or R2',async()=>{
 const opts={getSettings,verifyOrigin:verify,db:()=>assert.fail('DB was touched'),storage:()=>assert.fail('R2 was touched')};
 assert.equal(resolveMemberSongStaff('test',k=>k.endsWith('STAFF_OWNER_ID')?owner:'false').enabled,false);
 assert.equal(resolveMemberSongStaff('live',k=>({'MIX_MASTER_TEST_STAFF_OWNER_ID':owner,'MIX_MASTER_TEST_STAFF_API_ENABLED':'true'})[k]).enabled,false);
 assert.equal(resolveMemberSongStaff(null,()=>{throw new Error('must not read keys for unknown context')}).enabled,false);
 assert.equal((await memberSongStaffHandler({...opts,identity:async()=>null})(get())).status,401);
 assert.equal((await memberSongStaffHandler({...opts,identity:async()=>({id:'other-id',email:'owner@example.test',roles:['admin']})})(get())).status,403);
 assert.equal((await memberSongStaffHandler({...opts,identity:async()=>({id:owner}),getSettings:()=>({mode:'test',enabled:false})})(get())).status,503);
 assert.equal((await memberSongStaffHandler({...opts,identity:async()=>({id:owner})})(input({action:'source_download'},'https://outside.test'))).status,403);
});
async function fixture(){
 const engine=new PGlite();
 const q=(conn)=>(part,...values)=>conn.query(part.reduce((s,p,i)=>s+(i?'$'+i:'')+p,''),values).then(x=>x.rows);
 const db=q(engine);db.begin=fn=>engine.transaction(tx=>fn(q(tx)));
 for(const f of ['001_portal.sql','007_quick_master.sql','008_mix_master_cycle.sql','009_mix_master_intake.sql','012_member_r2_uploads.sql','015_member_song_staff_audit.sql'])
   await engine.exec(await readFile('db/'+f,'utf8'));
 return {engine,db};
}
async function project(engine,name,mode,manifest){
 const uid='identity-'+name, cid='cus_'+name, sid='sub_'+name, song=randomUUID(), file=randomUUID(), claim=randomUUID(), pid=randomUUID(), cycle=randomUUID();
 const storageKey='source/v1/'+mode+'/'+song+'/'+file, etag='"0123456789abcdef0123456789abcdef"';
 const f={id:file,name:'song.wav',size:512,provider:'r2',key:storageKey,etag};
 await engine.query('INSERT INTO quick_master_accounts(mode,user_id,stripe_customer_id) VALUES($1,$2,$3)',[mode,uid,cid]);
 // Completed payment already legitimately consumed a slot; an ordinary term
 // expiry does not erase the obligation to finish the accepted project.
 await engine.query("INSERT INTO mix_master_cycles(id,mode,user_id,stripe_subscription_id,stripe_invoice_id,cycle_start,cycle_end,eligible) VALUES($1,$2,$3,$4,$5,now()-interval '31 days',now()-interval '1 day',false)",[cycle,mode,uid,sid,'in_'+name]);
 await engine.query("INSERT INTO mix_master_song_claims(id,mode,user_id,cycle_id,client_request_id,canonical_song_id) VALUES($1,$2,$3,$4,$5,$6)",[claim,mode,uid,cycle,randomUUID(),song]);
 await engine.query("INSERT INTO mix_master_song_drafts(id,mode,user_id,draft_request_id,title,state) VALUES($1,$2,$3,$4,$5,'queued')",[song,mode,uid,randomUUID(),'Song '+name]);
 await engine.query('INSERT INTO mix_master_member_projects(id,song_id,mode,user_id,claim_id,source_manifest) VALUES($1,$2,$3,$4,$5,$6::jsonb)',[pid,song,mode,uid,claim,JSON.stringify(manifest||[f])]);
 await engine.query("INSERT INTO mix_master_member_stages(project_id,stage,state) VALUES($1,'mixing','queued'),($1,'mastering','blocked')",[pid]);
 await engine.query('INSERT INTO mix_master_r2_source_reservations(id,song_id,mode,user_id,request_id,file_name,file_size) VALUES($1,$2,$3,$4,$5,$6,$7)',[file,song,mode,uid,randomUUID(),f.name,f.size]);
 return {pid,file,song,uid,sid,f};
}

test('queue safely signs only the owned project manifest and pins R2 GET to confirmed ETag',async()=>{
 const {engine,db}=await fixture();
 try{
  const a=await project(engine,'a','test'),b=await project(engine,'b','test'),live=await project(engine,'live','live');
  let heads=0,signed=0,actualEtag=a.f.etag;
  const storage=mode=>createMemberR2Storage({mode,account:'f'.repeat(32),bucket:'mixedbyrashid-member-preview-test'},{
   client:{send:async cmd=>{heads++;assert.equal(cmd.input.Key,a.f.key);return {ContentLength:a.f.size,ETag:actualEtag}}},
   sign:async (_,cmd,options)=>{signed++;assert.equal(cmd.input.Key,a.f.key);assert.equal(cmd.input.IfMatch,a.f.etag);assert.equal(options.expiresIn,120);return 'https://r2.example.test/short-lived'},
  });
  const route=memberSongStaffHandler({getSettings,verifyOrigin:verify,identity:async()=>({id:owner}),db:()=>db,storage});
  const response=await route(get());assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
  const queue=await response.json();assert.equal(queue.projects.length,2);assert(!JSON.stringify(queue).includes(live.pid));
  const source=queue.projects.find(p=>p.id===a.pid).sources[0];assert.deepEqual(source,{id:a.file,name:a.f.name,size:a.f.size});
  for(const hidden of [a.f.key,a.f.etag,a.uid,a.sid])assert(!JSON.stringify(queue).includes(hidden));
  const download=(project_id,file_id)=>route(input({action:'source_download',project_id,file_id,key:'outside',owner_id:'not-the-owner'}));
  assert.equal((await download(a.pid,b.file)).status,404);assert.equal((await download(live.pid,live.file)).status,404);assert.equal(heads,0);
  const cap=await download(a.pid,a.file);assert.equal(cap.status,200);assert.deepEqual(await cap.json(),{file_id:a.file,url:'https://r2.example.test/short-lived',headers:{'if-match':a.f.etag},expires_in:120});
  actualEtag='"a23456789abcdef0123456789abcdef0"';
  assert.equal((await download(a.pid,a.file)).status,422);assert.equal(signed,1);
  await engine.query("UPDATE mix_master_member_projects SET state='complete' WHERE id=$1",[b.pid]);
  const archive=await route(new Request(url+'?view=history'));
  assert.equal(archive.status,200);
  const archived=await archive.json();assert.equal(archived.next_offset,null);
  assert.deepEqual(archived.projects.map(p=>p.id),[b.pid]);
  assert.equal(archived.projects[0].sources.length,1);
  assert.deepEqual((await (await route(new Request(url+'?view=history&offset=1'))).json()).projects,[]);
  assert.equal((await route(new Request(url+'?view=history&offset=-1'))).status,400);
  await engine.query("INSERT INTO quick_master_subscription_holds(mode,stripe_subscription_id,reason,event_id) VALUES('test',$1,'charge.dispute.created','evt_fake')",[a.sid]);
  assert.equal((await download(a.pid,a.file)).status,409);assert.equal(heads,2);
  const held=(await (await route(get())).json()).projects.find(p=>p.id===a.pid);
  assert.equal(held.on_hold,true);assert.deepEqual(held.sources,[]);
 }finally{await engine.close();}
});

test('record authorized stage starts once, reject web-supplied approvals, preserve paid-cycle expiration fulfillment and refund holds',async()=>{
 const {engine,db}=await fixture();try{
  const a=await project(engine,'a','test'),b=await project(engine,'b','test');
  const route=memberSongStaffHandler({getSettings,verifyOrigin:verify,identity:async()=>({id:owner}),db:()=>db});
  const transact=(project_id,action,request_id=randomUUID())=>route(input({action,project_id,request_id,mix_state:'approved'}));
  assert.equal((await transact(a.pid,'start_master')).status,409);
  assert.equal((await transact(a.pid,'approve_mix')).status,400);
  const k=randomUUID();
  const r=await Promise.all([transact(a.pid,'start_mix',k),transact(a.pid,'start_mix',k)]);assert(r.every(x=>x.status===200));
  const results=await Promise.all(r.map(v=>v.json()));assert.equal(results.filter(x=>x.replay).length,1);assert(results.every(x=>x.project.mix_state==='in_progress'));
  assert.equal((await transact(a.pid,'start_master',k)).status,409);
  const claimed=await db.begin(q=>lockClaimedProject(q,'test',a.pid));assert.equal(claimed.user_id,a.uid);
  assert.equal((await transact(a.pid,'start_master')).status,409);
  // Simulates a trusted member-review receipt written by the separate
  // delivery module. No staff request above can write this value.
  await engine.query("UPDATE mix_master_member_stages SET state='approved' WHERE project_id=$1 AND stage='mixing'",[a.pid]);
  const started=await transact(a.pid,'start_master');assert.equal(started.status,200);assert.equal((await started.json()).project.master_state,'in_progress');
  await engine.query("INSERT INTO quick_master_subscription_holds(mode,stripe_subscription_id,reason,event_id) VALUES('test',$1,'charge.refunded','evt_other')",[b.sid]);
  assert.equal((await transact(b.pid,'start_mix')).status,409);
  await assert.rejects(db.begin(q=>lockClaimedProject(q,'test',b.pid,{expectedUserId:a.uid})),{statusCode:404});
  assert.equal((await engine.query('SELECT count(*)::integer n FROM mix_master_staff_actions')).rows[0].n,2);
  assert.equal((await engine.query('SELECT count(*)::integer n FROM portal_orders')).rows[0].n,0);
 }finally{await engine.close();}
});
