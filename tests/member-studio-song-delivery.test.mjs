import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {createMemberStudioRequestsHandler} from '../netlify/functions/member-studio-requests.mjs';
import {createStudioSongsHandler} from '../netlify/functions/member-studio-songs.mjs';
import {requestMemberStudio} from '../netlify/lib/member-studio-requests.mjs';
import {approveManualMemberStudio} from '../netlify/lib/member-studio-manual-approval.mjs';
import {makeGoogleStudioBlockVerifier,makeGoogleStudioConflictReader,makeGoogleStudioRequestCodeLookup,studioCalendarRequestCode} from '../netlify/lib/member-studio-google-calendar.mjs';

test('Studio member lifecycle rejects conflicts, then delivers exactly one verified pair privately',async t=>{
 const pg=new PGlite();
 t.after(()=>pg.close());
 for(const file of ['010_member_studio_requests','014_member_studio_calendar_proof','017_member_studio_song_delivery','017_member_studio_song_delivery'])
  await pg.exec(await readFile(new URL('../db/'+file+'.sql',import.meta.url),'utf8'));
 const db={begin:cb=>pg.transaction(tr=>cb(async(p,...v)=>(await tr.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v)).rows))};
 // Studio request list also supports a direct query, as it does with postgres.js.
 const query=async(p,...v)=>(await pg.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v)).rows;
 const dbFn=Object.assign(query,db);
 const start='2026-08-03T15:00:00.000Z',end='2026-08-03T17:00:00.000Z',buffered='2026-08-03T17:30:00.000Z',now='2026-08-01T15:00:00.000Z';
 const slot={action:'request',start,end,requestKey:randomUUID()};
 const occupancy={id:'retail-test',status:'confirmed',start:{dateTime:start},end:{dateTime:end}};
 let events=[occupancy];
 const calendar={calendarId:'synthetic@example.test',getAccessToken:async()=>'sandbox',
  fetchImpl:async url=>{const id=url.pathname.split('/').at(-1);
   if(id==='events')return Response.json({items:events});
   return Response.json(events.find(e=>e.id===id)||{},{status:events.some(e=>e.id===id)?200:404});
  }};
 const config={mode:'test',enabled:true,songsEnabled:true,reviewEnabled:true,ownerIds:['owner'],
  checkSharedCalendar:makeGoogleStudioConflictReader(calendar),verifyBusyBlock:makeGoogleStudioBlockVerifier(calendar),lookUpBlock:makeGoogleStudioRequestCodeLookup(calendar)};
 const terms=()=>async(_sql,{memberId})=>({id:'paid-term',memberId,active:true,paid:true,tier:'studio',startsAt:'2026-07-20T00:00:00Z',endsAt:'2026-08-20T00:00:00Z'});
 let actor='member';
 const user=async()=>({id:actor});
 const origin=x=>{if(x.headers.get('origin')!=='https://fixture.example.test')throw Object.assign(new Error(),{statusCode:403});};
 const requests=createMemberStudioRequestsHandler({runtime:()=>config,user,origin,db:()=>dbFn,terms,
  requestSlot:(db,a)=>requestMemberStudio(db,{...a,trusted:{...a.trusted,now}}),
  approve:(db,a)=>approveManualMemberStudio(db,{...a,trusted:{...a.trusted,now}})});
 const store=new Map();
 const key=f=>f.songId+'/'+f.fileId;
 const storage={presignUpload:async f=>({url:'https://sandbox.example.test/'+key(f),headers:{'if-none-match':'*'}}),
  verifiedSource:async f=>store.get(key(f))||null,
  presignSourceDownload:async(f,s)=>({url:'https://sandbox.example.test/'+key(f),headers:{'if-match':s.etag}})};
 const songs=createStudioSongsHandler({configFromRuntime:()=>config,user,origin,db:()=>dbFn,storage:()=>storage});
 const call=async(fn,body,{as='member',view='',outsider=false}={})=>{
  actor=as;
  const r=await fn(new Request('https://fixture.example.test/api'+view,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',
   origin:outsider?'https://elsewhere.example.test':'https://fixture.example.test'},...(body?{body:JSON.stringify(body)}:{})}));
  return [r.status,await r.json()];
 };
 assert.deepEqual(await call(requests,slot),[409,{code:'studio_conflict'}]);
 events=[];
 const [saved,requested]=await call(requests,slot);
 assert.equal(saved,201);assert.equal(requested.request.studioReserved,false);
 const sessionId=requested.request.id;
 const add={action:'register',sessionId,title:'Studio Test Song',attested:true};
 assert.equal((await call(songs,add))[0],403);
 assert.equal((await call(songs,add,{as:'owner'}))[0],409);
 const approve={action:'approve',requestId:sessionId};
 assert.equal((await call(requests,approve,{as:'owner'}))[0],409);
 events=[{id:'studio-test-proof',summary:studioCalendarRequestCode(sessionId),status:'confirmed',start:{dateTime:start},end:{dateTime:buffered}},occupancy];
 assert.equal((await call(requests,approve,{as:'owner'}))[0],409);
 events.pop();
 const [confirmed,value]=await call(requests,approve,{as:'owner'});
 assert.equal(confirmed,200);assert.equal(value.request.studioReserved,true);
 assert.equal((await call(requests,{action:'complete',requestId:sessionId,attestSessionOccurred:true},{as:'owner'}))[0],200);
 assert.equal((await call(songs,{...add,attested:false},{as:'owner'}))[0],422);
 const [registered,work]=await call(songs,add,{as:'owner'});
 assert.equal(registered,200);assert.ok(work.id);
 assert.equal((await call(songs,{...add,title:'  STUDIO  TEST SONG '},{as:'owner'}))[1].id,work.id);
 assert.deepEqual((await call(songs,null,{as:'unrelated'}))[1],{songs:[]});
 assert.equal((await call(songs,null,{view:'?view=owner'}))[0],403);
 assert.equal((await call(songs,{action:'files',workId:work.id},{as:'unrelated'}))[0],404);
 assert.equal((await call(songs,{action:'files',workId:work.id},{outsider:true}))[0],403);
 const makeReserve=stage=>({action:'reserve',workId:work.id,stage,name:stage+'.wav',size:204,requestId:randomUUID()});
 assert.equal((await call(songs,makeReserve('master'),{as:'owner'}))[0],409);
 assert.equal((await call(songs,makeReserve('mix')))[0],403);
 const put=async stage=>{
  const reserve=makeReserve(stage);
  const [code,res]=await call(songs,reserve,{as:'owner'});assert.equal(code,200);assert.ok(res.fileId);
  const publication={action:'publish',workId:work.id,fileId:res.fileId};
  assert.equal((await call(songs,publication,{as:'owner'}))[0],422);
  store.set(work.id+'/'+res.fileId,{etag:'valid-'+res.fileId,bytes:Buffer.alloc(204,23)});
  assert.equal((await call(songs,publication,{as:'owner'}))[0],200);
  assert.equal((await call(songs,reserve,{as:'owner'}))[1].published,true);
  return res.fileId;
 };
 const mix=await put('mix');
 assert.equal((await call(songs,{action:'approve_mix',workId:work.id,fileId:mix},{as:'owner'}))[0],403);
 assert.equal((await call(songs,{action:'approve_mix',workId:work.id,fileId:mix}))[0],200);
 assert.equal((await call(songs,makeReserve('mix'),{as:'owner'}))[0],409);
 const master=await put('master');
 assert.equal((await call(songs,makeReserve('master'),{as:'owner'}))[0],409);
 const [download,link]=await call(songs,{action:'download',workId:work.id,fileId:master});
 assert.equal(download,200);assert.equal(link.headers['if-match'],'valid-'+master);
 assert.equal((await call(songs,{action:'download',workId:work.id,fileId:master},{as:'unrelated'}))[0],404);
 store.set(work.id+'/'+master,{etag:'changed'});
 assert.equal((await call(songs,{action:'download',workId:work.id,fileId:master}))[0],409);
 assert.equal((await pg.query('SELECT count(*)::int total FROM member_studio_song_claims')).rows[0].total,1);
});
