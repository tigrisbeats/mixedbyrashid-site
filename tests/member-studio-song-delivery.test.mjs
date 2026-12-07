import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import postgres from 'postgres';
import {DeleteObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {createMemberR2Storage,r2Config} from '../netlify/lib/member-r2-storage.mjs';
import {sandboxDatabaseMatches} from '../netlify/lib/mastering-config.mjs';
import {createMemberStudioRequestsHandler} from '../netlify/functions/member-studio-requests.mjs';
import {createStudioSongsHandler} from '../netlify/functions/member-studio-songs.mjs';
import {requestMemberStudio} from '../netlify/lib/member-studio-requests.mjs';
import {approveManualMemberStudio} from '../netlify/lib/member-studio-manual-approval.mjs';
import {makeGoogleStudioBlockVerifier,makeGoogleStudioConflictReader,makeGoogleStudioRequestCodeLookup,studioCalendarRequestCode} from '../netlify/lib/member-studio-google-calendar.mjs';

test('Studio member lifecycle rejects conflicts, then delivers exactly one verified pair privately',async t=>{
 const pg=new PGlite();
 t.after(()=>pg.close());
 for(const file of ['010_member_studio_requests','014_member_studio_calendar_proof','017_member_studio_song_delivery','017_member_studio_song_delivery','018_member_studio_cancellation'])
  await pg.exec(await readFile(new URL('../db/'+file+'.sql',import.meta.url),'utf8'));
 const db={begin:cb=>pg.transaction(tr=>cb(async(p,...v)=>(await tr.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v)).rows))};
 // Studio request list also supports a direct query, as it does with postgres.js.
 const query=async(p,...v)=>(await pg.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v)).rows;
 const dbFn=Object.assign(query,db);
 await exercise(dbFn,{mock:true});
});
async function exercise(dbFn,{actualStorage,uploadActual,assertActualDownload,mock=false}={}){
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
 const storage=actualStorage??{presignUpload:async f=>({url:'https://sandbox.example.test/'+key(f),headers:{'if-none-match':'*'}}),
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
  const bytes=Buffer.alloc(204,23);
  if(mock)store.set(work.id+'/'+res.fileId,{etag:'valid-'+res.fileId,bytes});
  else await uploadActual(res,work.id,bytes);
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
 assert.equal(download,200);
 if(mock)assert.equal(link.headers['if-match'],'valid-'+master);
 else await assertActualDownload(link,Buffer.alloc(204,23));
 assert.equal((await call(songs,{action:'download',workId:work.id,fileId:master},{as:'unrelated'}))[0],404);
 if(mock){
  store.set(work.id+'/'+master,{etag:'changed'});
  assert.equal((await call(songs,{action:'download',workId:work.id,fileId:master}))[0],409);
 }
 const [row]=await dbFn`SELECT count(*)::int total FROM member_studio_song_claims WHERE session_id=${sessionId}`;
 assert.equal(row.total,1);
}
const hosted=process.env.STUDIO_HOSTED_QA==='1';
test('Hosted private rehearsal uses sandbox Neon and Cloudflare R2 without keeping any test rows or objects',{skip:!hosted,timeout:70_000},async()=>{
 if(process.env.CONTEXT!=='deploy-preview'||process.env.DEPLOY_PRIME_URL!=='https://deploy-preview-35--mixedbyrashid.netlify.app')
  throw new Error('This verification only runs in the approved Preview 35.');
 const url=process.env.MASTERING_TEST_DATABASE_URL, host=process.env.MASTERING_TEST_DB_HOST;
 if(!sandboxDatabaseMatches(url,host)||sandboxDatabaseMatches(process.env.DATABASE_URL,host))
  throw new Error('The dedicated preview database was not verified.');
 const r2=r2Config('test',key=>process.env[key]);
 const client=new S3Client({
  endpoint:'https://'+r2.account+'.r2.cloudflarestorage.com',region:'auto',forcePathStyle:true,
  credentials:{accessKeyId:r2.accessKeyId,secretAccessKey:r2.secretAccessKey},requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED',
 });
 const actualStorage=createMemberR2Storage(r2,{client,namespace:'studio-delivery'});
 const created=new Set();
 const sql=postgres(url,{max:1,idle_timeout:10,ssl:'require',connect_timeout:10,prepare:false});
 const expectedRollback=new Error('Success. Roll back all synthetic rows.');
 let passed=false;
 try{
  await sql.begin(async tr=>{
   await tr`SET LOCAL statement_timeout='30s'`;
   const db=Object.assign((p,...v)=>tr(p,...v),{begin:fn=>tr.savepoint(fn)});
   await exercise(db,{actualStorage,
    uploadActual:async(res,workId,bytes)=>{
     const filename='studio-delivery/v1/test/'+workId+'/'+res.fileId;
     if(!/^studio-delivery\/v1\/test\/[a-f0-9-]{36}\/[a-f0-9-]{36}$/.test(filename))throw new Error('Unsafe object test key.');
     created.add(filename);
     const r=await fetch(res.url,{method:'PUT',headers:res.headers,body:bytes,signal:AbortSignal.timeout(12000),redirect:'error'});
     assert.equal(r.ok,true,'sandbox signed PUT');
     const duplicate=await fetch(res.url,{method:'PUT',headers:res.headers,body:bytes,signal:AbortSignal.timeout(12000),redirect:'error'});
     assert.equal(duplicate.status,412,'sandbox signed PUT cannot overwrite');
    },
    assertActualDownload:async(link,bytes)=>{
     const r=await fetch(link.url,{headers:link.headers,signal:AbortSignal.timeout(12000),redirect:'error'});
     assert.equal(r.ok,true,'sandbox conditional signed GET');
     assert.deepEqual(Buffer.from(await r.arrayBuffer()),bytes,'sandbox byte-exact download');
    },
   });
   throw expectedRollback;
  });
 }catch(e){
  if(e!==expectedRollback){
   // Do not print responses, URLs, SQL parms, or provider errors from a public build.
   if(e.code==='ERR_ASSERTION'&&typeof e.message==='string'&&/^sandbox (?:conditional|signed|byte)/.test(e.message))throw new Error('A private sandbox storage check failed.');
   throw new Error('Hosted Studio verification did not pass. Code: '+(typeof e.code==='string'&&/^[A-Z0-9_]{1,30}$/.test(e.code)?e.code:'UNCLASSIFIED')+'.');
  }
  passed=true;
 }finally{
  try{
   for(const Key of created)await client.send(new DeleteObjectCommand({Bucket:r2.bucket,Key}),{abortSignal:AbortSignal.timeout(8000)});
  }catch{throw new Error('A synthetic preview audio object needs manual cleanup.');}
  finally{client.destroy();await sql.end({timeout:5});}
 }
 assert.equal(passed,true,'Synthetic fixture completed and was rolled back.');
 console.log('MBR_STUDIO_HOSTED_REHEARSAL PASS_SANDBOX_DB_R2_ROLLED_BACK');
});
