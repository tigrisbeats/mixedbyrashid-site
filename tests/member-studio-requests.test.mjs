import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {requestMemberStudio as requestWithCalendar,declineMemberStudio,verifyMemberStudioSong,claimMemberStudioSong} from '../netlify/lib/member-studio-requests.mjs';
const requestMemberStudio=(db,args)=>requestWithCalendar(db,{checkSharedCalendar:async()=>({kind:'no_conflict_seen'}),resolvePaidTerm:async()=>args.trusted?.paidTerm,...args});
const now='2026-08-01T10:00:00Z';
const who=(memberId='a', extras={})=>({memberId,now,paidTerm:{id:'term-'+memberId,memberId,tier:'studio',paid:true,active:true,startsAt:'2026-07-01T00:00:00Z',endsAt:'2026-09-01T00:00:00Z',...extras}});
const owner={role:'owner',ownerId:'owner-01'};
const slot=(day,a,b,requestKey=randomUUID())=>({start:`2026-08-${day}T${a}:00-05:00`,end:`2026-08-${day}T${b}:00-05:00`,requestKey});
const migration=await readFile(new URL('../db/010_member_studio_requests.sql',import.meta.url),'utf8');
async function setup(fn){
 const engine=new PGlite();
 try{
  await engine.exec(migration);
  await engine.exec(migration);
  const db={begin:cb=>engine.transaction(tr=>cb(async (p,...v)=> (await tr.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v)).rows))};
  await fn(db,engine);
 }finally{await engine.close();}
}
test('trusted paid studio term, date, notice and structured browser input',()=>setup(async db=>{
 const input=slot('03','10:00','12:00');
 assert.equal((await requestMemberStudio(db,{input:{...input,memberId:'a',paidTerm:who().paidTerm}})).code,'active_paid_studio_term_required');
 for(const errors of [{memberId:'x'},{tier:'mix_master'},{paid:false},{active:false}])assert.equal((await requestMemberStudio(db,{input,trusted:who('a',errors)})).code,'active_paid_studio_term_required');
 assert.equal((await requestMemberStudio(db,{input,trusted:who('a',{endsAt:'2026-08-03T16:00:00Z'})})).code,'outside_paid_term');
 assert.equal((await requestMemberStudio(db,{input:slot('01','10:00','12:00'),trusted:who()})).code,'minimum_notice');
 assert.equal((await requestMemberStudio(db,{input:{...input,end:'2026-08-04T00:30:00-05:00', start:'2026-08-03T22:30:00-05:00'},trusted:who()})).code,'crosses_local_day');
 const saved=await requestMemberStudio(db,{input,trusted:who()});
 assert.equal(saved.request.status,'requested');
 assert.equal(saved.request.studioReserved,false);
 assert.equal((await requestMemberStudio(db,{input,trusted:who()})).request.id,saved.request.id);
 assert.equal((await requestMemberStudio(db,{input:{...input,start:'2026-08-03T09:00:00-05:00'},trusted:who()})).code,'request_key_conflict');
}));
test('overlap competition, buffers, member daily and Dallas weekly caps, owner refusal',()=>setup(async db=>{
 const both=await Promise.all([requestMemberStudio(db,{input:slot('03','08:00','10:00'),trusted:who()}),requestMemberStudio(db,{input:slot('03','08:00','10:00'),trusted:who('b')})]);
 assert.equal(both.filter(x=>x.ok).length,1);assert.equal(both.find(x=>!x.ok).code,'studio_conflict');
 const active=both[0].ok?'a':'b';
 const doAsk=i=>requestMemberStudio(db,{input:i,trusted:who(active)});
 assert.equal((await requestMemberStudio(db,{input:slot('03','10:29','12:29'),trusted:who('c')})).code,'studio_conflict');
 assert.equal((await doAsk(slot('03','10:30','12:30'))).ok,true);
 assert.equal((await doAsk(slot('03','14:00','16:00'))).code,'daily_cap');
 assert.equal((await doAsk(slot('04','10:00','12:00'))).ok,true);
 assert.equal((await doAsk(slot('05','10:00','12:00'))).ok,true);
 assert.equal((await doAsk(slot('09','10:00','12:00'))).code,'weekly_day_cap');
 assert.equal((await doAsk(slot('10','10:00','12:00'))).ok,true);
 const first=both.find(x=>x.ok).request.id;
 assert.equal((await declineMemberStudio(db,{requestId:first,trusted:who()})).code,'owner_required');
 assert.equal((await declineMemberStudio(db,{requestId:first,trusted:owner})).request.status,'declined');
 assert.equal((await requestMemberStudio(db,{input:slot('03','08:00','10:00'),trusted:who('z')})).ok,true);
}));
test('owner-verified roster from completed included sessions only, one pair per verified song',()=>setup(async (db,engine)=>{
 const result=await requestMemberStudio(db,{input:slot('03','09:00','11:00'),trusted:who()});
 const sessionId=result.request.id;
 const req={sessionId,songId:'song-01',recordedDuringIncludedSession:true};
 assert.equal((await verifyMemberStudioSong(db,{...req,trusted:who()})).code,'owner_required');
 assert.equal((await verifyMemberStudioSong(db,{...req,trusted:owner})).code,'no_covered_session');
 await engine.query("update member_studio_requests set status='completed', reviewed_by='owner-01', reviewed_at=starts_at, completed_at=ends_at where id=$1",[sessionId]);
 assert.equal((await claimMemberStudioSong(db,{...req,trusted:who()})).code,'song_not_verified');
 assert.equal((await verifyMemberStudioSong(db,{...req,recordedDuringIncludedSession:false,trusted:owner})).code,'song_not_verified');
 assert.equal((await verifyMemberStudioSong(db,{...req,trusted:owner})).ok,true);
 assert.equal((await claimMemberStudioSong(db,{...req,trusted:who('outsider')})).code,'no_covered_session');
 const claims=await Promise.all([claimMemberStudioSong(db,{...req,trusted:who()}),claimMemberStudioSong(db,{...req,trusted:who()})]);
 assert.equal(claims.filter(x=>x.ok).length,1);
 assert.deepEqual(claims.find(x=>x.ok).includes,['mix','master']);
}));
