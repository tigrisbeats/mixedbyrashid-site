import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {makeGoogleStudioReleaseVerifier} from '../netlify/lib/member-studio-google-calendar.mjs';
import {requestMemberStudio,cancelMemberStudio} from '../netlify/lib/member-studio-requests.mjs';
import {approveManualMemberStudio} from '../netlify/lib/member-studio-manual-approval.mjs';

const start='2027-01-04T15:00:00.000Z',end='2027-01-04T17:00:00.000Z',now='2027-01-01T12:00:00.000Z';
const ref={provider:'google-calendar',eventId:'studio_verification_fixture',startsAt:start,endsAt:end};
test('Calendar release is fail-closed and checks the exact event and readable calendar',async()=>{
 const event={id:ref.eventId,status:'confirmed'};
 let direct=Response.json(event), listed=Response.json({items:[event],accessRole:'reader'});
 const verify=makeGoogleStudioReleaseVerifier({calendarId:'fixture@example.test',getAccessToken:async()=>'sandbox',
  fetchImpl:async url=>url.pathname.endsWith('/events')?listed.clone():direct.clone()});
 assert.deepEqual(await verify(ref),{kind:'still_busy'});
 direct=Response.json({},{status:404});listed=Response.json({items:[]});
 assert.deepEqual(await verify(ref),{kind:'unavailable'});
 listed=Response.json({items:[],accessRole:'reader',nextPageToken:'more'});
 assert.deepEqual(await verify(ref),{kind:'unavailable'});
 listed=Response.json({items:[],accessRole:'reader'});
 assert.deepEqual(await verify(ref),{kind:'released',eventId:ref.eventId});
 direct=Response.json({id:ref.eventId,status:'cancelled'});listed=Response.json({items:[event],accessRole:'reader'});
 assert.deepEqual(await verify(ref),{kind:'still_busy'});
 direct=Response.json({id:'other_fixture',status:'cancelled'});listed=Response.json({items:[],accessRole:'reader'});
 assert.deepEqual(await verify(ref),{kind:'unavailable'});
});
test('A verified owner cancellation releases the slot exactly once, not before the old Busy block is gone',async t=>{
 const pg=new PGlite();t.after(()=>pg.close());
 for(const f of ['010_member_studio_requests','014_member_studio_calendar_proof','018_member_studio_cancellation'])
  await pg.exec(await readFile(new URL('../db/'+f+'.sql',import.meta.url),'utf8'));
 const db={begin:cb=>pg.transaction(tr=>cb(async(p,...v)=>(await tr.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v)).rows))};
 const term=async(_sql,{memberId})=>({id:'term',memberId,tier:'studio',paid:true,active:true,
  startsAt:'2026-12-01T00:00:00Z',endsAt:'2027-02-01T00:00:00Z'});
 const ask=memberId=>requestMemberStudio(db,{input:{start,end,requestKey:randomUUID()},trusted:{memberId,now},resolvePaidTerm:term,checkSharedCalendar:async()=>({kind:'no_conflict_seen'})});
 const first=await ask('a');assert.equal(first.ok,true);
 const requestId=first.request.id;
 const trusted={role:'owner',ownerId:'owner01',now,calendarProvider:'google-calendar'};
 const a=await approveManualMemberStudio(db,{trusted,input:{requestId,calendarEventId:ref.eventId},resolvePaidTerm:term,
  verifyBusyBlock:async x=>({kind:'verified',provider:x.provider,eventId:x.eventId,busy:true,conflictFree:true,
   sessionStartsAt:x.startsAt,sessionEndsAt:x.endsAt,blockStartsAt:x.startsAt,blockEndsAt:x.checkTo})});
 assert.equal(a.ok,true);
 const cancel=(kind,who=trusted,eventId=ref.eventId)=>cancelMemberStudio(db,{requestId,trusted:who,verifyRelease:async()=>({kind,eventId})});
 assert.equal((await cancel('released',{role:'member',now})).code,'owner_required');
 assert.equal((await cancel('still_busy')).code,'calendar_block_still_busy');
 assert.equal((await cancel('released',trusted,'another')).code,'studio_calendar_unavailable');
 assert.equal((await ask('b')).code,'studio_conflict');
 const gone=await cancel('released');assert.equal(gone.request.status,'canceled');assert.equal(gone.request.studioReserved,false);
 assert.equal((await cancel('released')).replayed,true);
 assert.equal((await ask('b')).ok,true);
 const [row]=(await pg.query('select canceled_at,canceled_by,calendar_event_id from member_studio_requests where id=$1',[requestId])).rows;
 assert.ok(row.canceled_at);assert.equal(row.canceled_by,'owner01');assert.equal(row.calendar_event_id,ref.eventId);
});
