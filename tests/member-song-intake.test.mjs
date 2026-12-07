import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {createMemberSongIntakeHandler} from '../netlify/functions/member-song-intake.mjs';
import {verifySourceManifest,resolveSongIntakeConfig,memberSongStorage} from '../netlify/lib/member-song-storage.mjs';

function openDb(){
 const engine=new PGlite();
 const wrap=source=>(parts,...values)=>source.query(parts.reduce((s,x,i)=>s+(i?'$'+i:'')+x,''),values).then(r=>r.rows);
 const db=wrap(engine);db.begin=fn=>engine.transaction(tx=>fn(wrap(tx)));
 return {engine,db};
}
const member='owner-verified', origin='https://example.test';
const url=origin+'/api/member-song-intake';
const bodyRequest=(body,requestOrigin=origin)=>new Request(url,{method:'POST',headers:{origin:requestOrigin,'content-type':'application/json'},body:JSON.stringify(body)});
const testMode=()=>({enabled:true,mode:'test'});
const verifyOrigin=request=>{if(request.headers.get('origin')!==origin)throw Object.assign(new Error('Request origin is not allowed.'),{statusCode:403})};
test('private provider validation rejects foreign path, oversized files and non-audio-only intake',()=>{
 const songFolder='/Some member folder/Acquired/Source',name='track.wav';
 const valid={'.tag':'file',path_lower:songFolder.toLowerCase()+'/'+name,name,size:10,rev:'ca23',id:'id:test-a'};
 assert.deepEqual(verifySourceManifest([valid],{songFolder}),[{id:valid.id,revision:valid.rev,name,size:10}]);
 assert.throws(()=>verifySourceManifest([{...valid,path_lower:'/another/account/track.wav'}],{songFolder}),/Untrusted/);
 assert.throws(()=>verifySourceManifest([{...valid,size:3*1024**3}],{songFolder}),/cannot be accepted/);
 assert.throws(()=>verifySourceManifest([{...valid,name:'track.zip'}],{songFolder}),/at least one supported audio/);
 assert.throws(()=>verifySourceManifest(Array.from({length:129},()=>valid),{songFolder}),/project limit/);
});
test('separate mode-scoped intake switches, identity required, origin checked before DB, no provider fallback',async()=>{
 assert.deepEqual(resolveSongIntakeConfig({context:'deploy-preview',enabled:'true',staffReady:'true',storageVerified:'true'}),{mode:'test',enabled:true,provider:'dropbox'});
 assert.equal(resolveSongIntakeConfig({context:'production',enabled:'true',staffReady:'false',storageVerified:'true'}).enabled,false);
 assert.equal(resolveSongIntakeConfig({context:'branch-deploy',enabled:'true',staffReady:'true',storageVerified:'true'}).enabled,false);
 const db=()=>assert.fail('DB not permitted');
 const unauthorized=createMemberSongIntakeHandler({settings:testMode,getIdentity:async()=>null,db,verifyOrigin});
 assert.equal((await unauthorized(new Request(url))).status,401);
 assert.equal((await unauthorized(bodyRequest({action:'create_draft'},'https://unrelated.test'))).status,403);
 const notReady=createMemberSongIntakeHandler({settings:()=>({mode:'test',enabled:false}),getIdentity:async()=>({id:member}),db,verifyOrigin});
 assert.equal((await notReady(new Request(url))).status,503);
 assert.throws(()=>memberSongStorage(null),/unavailable/);
});

test('verified private sources redeem one paired claim exactly once, under identity and 10-song cycle',async()=>{
 const {engine,db}=openDb();
 try{
  await engine.exec(await readFile('db/001_portal.sql','utf8'));
  for(const f of ['007_quick_master.sql','008_mix_master_cycle.sql','009_mix_master_intake.sql'])await engine.exec(await readFile('db/'+f,'utf8'));
  await engine.query("INSERT INTO quick_master_accounts(mode,user_id,stripe_customer_id) VALUES('test',$1,'cus_owner'),('test','other-owner','cus_other'),('live',$1,'cus_live')",[member]);
  await engine.query("INSERT INTO mix_master_cycles(mode,user_id,stripe_subscription_id,stripe_invoice_id,cycle_start,cycle_end,eligible) VALUES('test',$1,'sub_test','in_test',now()-interval '1 day',now()+interval '20 days',true)",[member]);
  let sourceReady=false,opens=0,closes=0;
  const storage={
   async open(song){opens++;return {id:'request-'+song,url:'https://www.dropbox.com/request/'+song}},
   async sources(song){return sourceReady?[{id:'id:track-'+song,revision:'a1',name:'stems.wav',size:32}]:[]},
   async close(){closes++}
  };
  const endpoint=(id=member,mode='test')=>createMemberSongIntakeHandler({settings:()=>({mode,enabled:true}),getIdentity:async()=>({id,email:'identical@example.test'}),db:()=>db,makeStorage:()=>storage,verifyOrigin});
  const post=(body,id,mode)=>endpoint(id,mode)(bodyRequest(body));
  const list=(id,mode)=>endpoint(id,mode)(new Request(url)).then(r=>r.json());
  const key=randomUUID();
  assert.equal((await post({action:'create_draft',request_id:key,title:'A song',user_id:member},'other-owner')).status,403);
  assert.equal((await post({action:'create_draft',request_id:key,title:'A song'},member,'live')).status,403);
  const created=await post({action:'create_draft',request_id:key,title:'A song',song_id:randomUUID()});
  assert.equal(created.status,201);
  const {draft}=await created.json(),song_id=draft.id;
  assert.match(song_id,/^[0-9a-f-]+$/);
  assert.equal((await list()).allowance.remaining,10);
  const retry=await post({action:'create_draft',request_id:key,title:'A song'});
  assert.equal((await retry.json()).draft.id,song_id);
  assert.equal((await post({action:'create_draft',request_id:key,title:'changed'})).status,409);
  assert.equal((await post({action:'open_upload',song_id},'other-owner')).status,404);
  assert.equal((await post({action:'redeem',song_id,request_id:randomUUID()})).status,422);
  const upload=await Promise.all([post({action:'open_upload',song_id}),post({action:'open_upload',song_id})]);
  assert.equal(opens,1);assert(upload.every(r=>[200,201].includes(r.status)));
  const uploadBodies=await Promise.all(upload.map(r=>r.json()));assert.equal(uploadBodies[0].upload_url,uploadBodies[1].upload_url);
  assert(!JSON.stringify(await list()).includes('dropbox.com/request'));
  assert.equal((await post({action:'redeem',song_id,request_id:randomUUID()})).status,422);
  assert.equal((await list()).allowance.remaining,10);
  sourceReady=true;
  const req={action:'redeem',song_id,request_id:randomUUID()};
  const claims=await Promise.all([post(req),post(req)]);assert(claims.some(r=>r.status===201));
  const replies=await Promise.all(claims.map(r=>r.json()));assert.equal(replies[0].project.id,replies[1].project.id);
  assert.equal(replies[0].project.funding,'membership');
  const status=await list();assert.equal(status.allowance.remaining,9);
  assert.equal(status.projects[0].mix_state,'queued');assert.equal(status.projects[0].master_state,'blocked');
  assert.deepEqual((await list('other-owner')).projects,[]);
  assert.equal((await post({action:'discard',song_id})).status,409);
  assert.equal((await post({action:'open_upload',song_id})).status,409);
  assert.equal((await engine.query('SELECT COUNT(*)::int n FROM portal_orders')).rows[0].n,0);
  assert.equal((await engine.query('SELECT COUNT(*)::int n FROM mix_master_song_claims')).rows[0].n,1);
  assert.equal((await engine.query("SELECT COUNT(*)::int n FROM mix_master_member_stages")).rows[0].n,2);
  assert(closes>=1);assert.equal((await engine.query("SELECT COUNT(*)::int n FROM mix_master_intake_outbox WHERE event_kind='close_upload_request' AND processed_at IS NOT NULL")).rows[0].n,1);
  assert.equal((await engine.query("SELECT COUNT(*)::int n FROM mix_master_intake_outbox WHERE event_kind='pair_queued'")).rows[0].n,1);
  assert.equal((await engine.query("SELECT source_manifest FROM mix_master_member_projects")).rows[0].source_manifest[0].revision,'a1');
 }finally{await engine.close();}
});

test('direct uploads are scoped to the paid draft, capped, replay-safe, and verified before redemption',async()=>{
 const {engine,db}=openDb();
 try{
  for(const f of ['007_quick_master.sql','008_mix_master_cycle.sql','009_mix_master_intake.sql','012_member_r2_uploads.sql'])await engine.exec(await readFile('db/'+f,'utf8'));
  await engine.query("INSERT INTO quick_master_accounts(mode,user_id) VALUES('test',$1),('test','intruder')",[member]);
  await engine.query("INSERT INTO mix_master_cycles(mode,user_id,stripe_subscription_id,stripe_invoice_id,cycle_start,cycle_end,eligible) VALUES('test',$1,'sub_direct','in_direct',now()-interval '1 day',now()+interval '20 days',true)",[member]);
  let ready=false;
  const storage={presignUpload:async f=>({url:'https://example.test/'+f.fileId,headers:{},expires_in:600}),verifiedSource:async f=>ready?{id:f.fileId,name:f.name,size:f.size,provider:'r2'}:null};
  const endpoint=(id=member)=>createMemberSongIntakeHandler({settings:()=>({mode:'test',enabled:true,provider:'r2'}),getIdentity:async()=>({id}),db:()=>db,makeR2Storage:()=>storage,verifyOrigin});
  const send=(input,id)=>endpoint(id)(bodyRequest(input));
  const draft=await send({action:'create_draft',title:'Scoped',request_id:randomUUID()}).then(r=>r.json());
  assert(draft.draft);
  const song_id=draft.draft.id;
  const plan={action:'reserve_r2_upload',song_id,request_id:randomUUID(),name:'track.wav',size:2_000_000_000};
  assert.equal((await send(plan,'intruder')).status,404);
  const first=await send(plan).then(r=>r.json());assert(first.file_id);
  const retry=await send(plan).then(r=>r.json());assert.equal(first.file_id,retry.file_id);
  assert.equal((await send({...plan,size:128})).status,409);
  assert.equal((await send({...plan,request_id:randomUUID(),name:'b.wav'})).status,200);
  assert.equal((await send({...plan,request_id:randomUUID(),name:'c.wav'})).status,422);
  assert.equal((await send({action:'open_upload',song_id})).status,400);
  const redeem={action:'redeem',song_id,request_id:randomUUID()};
  assert.equal((await send(redeem)).status,422);
  assert.equal((await engine.query('SELECT count(*)::int AS n FROM mix_master_song_claims')).rows[0].n,0);
  ready=true;
  assert.equal((await send(redeem)).status,201);
  assert.equal((await send(redeem)).status,200);
  assert.equal((await send({...plan,request_id:randomUUID()})).status,409);
  const row=(await engine.query('SELECT source_manifest FROM mix_master_member_projects')).rows[0];
  assert.equal(row.source_manifest.length,2);
  assert(row.source_manifest.every(f=>f.provider==='r2'));
 }finally{await engine.close();}
});
