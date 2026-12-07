import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {memberSongDeliveryHandler} from '../netlify/functions/member-song-delivery.mjs';
import {memberSongStaffHandler,resolveMemberSongStaff} from '../netlify/functions/member-song-staff.mjs';
import {lockClaimedProject} from '../netlify/lib/member-song-staff-store.mjs';

const owner='exact-verified-owner',origin='https://preview.example.test',url=origin+'/api/member-song-staff';
const get=()=>new Request(url);
const input=(data,requestOrigin=origin)=>new Request(url,{method:'POST',headers:{origin:requestOrigin},body:JSON.stringify(data)});
const verify=r=>{if(r.headers.get('origin')!==origin)throw Object.assign(new Error('Request origin is not allowed.'),{statusCode:403})};
const getSettings=()=>({mode:'test',enabled:true,ownerId:owner});

async function fixture(){
 const engine=new PGlite();
 const q=(conn)=>(part,...values)=>conn.query(part.reduce((s,p,i)=>s+(i?'$'+i:'')+p,''),values).then(x=>x.rows);
 const db=q(engine);db.begin=fn=>engine.transaction(tx=>fn(q(tx)));
 for(const f of ['001_portal.sql','007_quick_master.sql','008_mix_master_cycle.sql','009_mix_master_intake.sql','012_member_r2_uploads.sql','015_member_song_staff_audit.sql','016_member_song_delivery.sql'])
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


test('publish and approve an immutable mix, then deliver one protected master',async()=>{
 const {engine,db}=await fixture();
 try{
  const p=await project(engine,'deliver','test'),other=await project(engine,'outside','test');
  let etag=p.f.etag,uploaded=false;
  const r2={presignUpload:async f=>({url:'https://preview.test/'+f.fileId,headers:{},expires_in:600}),
   verifiedSource:async f=>uploaded?{id:f.fileId,size:f.size,etag}:null,
   presignSourceDownload:async (_,s)=>({url:'https://preview.test/download',headers:{'if-match':s.etag}})};
  const route=id=>memberSongDeliveryHandler({settings:getSettings,verify,identity:async()=>({id,roles:['admin']}),db:()=>db,r2:()=>r2});
  const send=(id,action,data={})=>route(id)(input({project_id:p.pid,action,...data}));
  const staff=memberSongStaffHandler({getSettings,verifyOrigin:verify,identity:async()=>({id:owner}),db:()=>db,storage:()=>r2});
  const stage=(action)=>staff(input({project_id:p.pid,action,request_id:randomUUID()}));
  const mix={stage:'mixing',name:'preview mix.wav',size:512,request_id:randomUUID()};
  assert.equal((await send(other.uid,'reserve',mix)).status,403);
  assert.equal((await send(p.uid,'reserve',mix)).status,403);
  assert.equal((await send(owner,'reserve',mix)).status,409);
  assert.equal((await stage('start_mix')).status,200);
  const upload=await send(owner,'reserve',mix);assert.equal(upload.status,200);
  const {file_id}=await upload.json();
  assert.equal((await send(owner,'publish',{file_id})).status,422);
  assert.equal((await send(p.uid,'download',{file_id})).status,404);
  uploaded=true;
  assert.equal((await send(owner,'publish',{file_id})).status,200);
  assert.equal((await send(other.uid,'download',{file_id})).status,404);
  assert.equal((await send(p.uid,'download',{file_id})).status,200);
  assert.equal((await stage('start_master')).status,409);
  assert.equal((await send(other.uid,'approve_mix',{file_id})).status,404);
  assert.equal((await send(p.uid,'approve_mix',{file_id})).status,200);
  assert.equal((await stage('start_master')).status,200);
  const final=await send(owner,'reserve',{...mix,stage:'mastering',name:'final.wav',request_id:randomUUID()}).then(x=>x.json());
  assert.equal((await send(owner,'publish',{file_id:final.file_id})).status,200);
  assert.equal((await send(p.uid,'download',{file_id:final.file_id})).status,200);
  const ordered=await engine.query("SELECT state FROM mix_master_member_projects WHERE id=$1",[p.pid]);
  assert.equal(ordered.rows[0].state,'complete');
  assert.equal((await engine.query('SELECT count(*)::int AS n FROM portal_orders')).rows[0].n,0);
  etag='"a123456789abcdef0123456789abcdef"';
  assert.equal((await send(p.uid,'download',{file_id:final.file_id})).status,409);
  await engine.query("INSERT INTO quick_master_subscription_holds(mode,stripe_subscription_id,reason,event_id) VALUES('test',$1,'charge.refunded','evt_done')",[p.sid]);
  assert.equal((await send(p.uid,'files')).status,409);
  assert.equal((await send(other.uid,'files')).status,404);
 }finally{await engine.close();}
});
