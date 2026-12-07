import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import {approveManualMemberStudio} from '../netlify/lib/member-studio-manual-approval.mjs';
import {requestMemberStudio} from '../netlify/lib/member-studio-requests.mjs';
const sqlLoader=(p)=>readFile(new URL(p,import.meta.url),'utf8');
const base=await sqlLoader('../../mixedbyrashid-studio-requests/db/009_member_studio_requests.sql');
const migration=await sqlLoader('../db/014_member_studio_calendar_proof.sql');
const now='2026-08-01T15:00:00Z',start='2026-08-03T15:00:00Z',end='2026-08-03T17:00:00Z';
const term={id:'studio-term',memberId:'member-a',tier:'studio',startsAt:'2026-07-15T00:00:00Z',endsAt:'2026-08-15T00:00:00Z',active:true,paid:true};
const owner={now,role:'owner',ownerId:'owner-x',calendarProvider:'linked-studio'};
const proof=async args=>({kind:'verified',provider:args.provider,eventId:args.eventId,busy:true,conflictFree:true,
 sessionStartsAt:args.startsAt,sessionEndsAt:args.endsAt,blockStartsAt:args.startsAt,blockEndsAt:args.checkTo});
async function fixture(fn){
 const pg=new PGlite();try{
  await pg.exec(base);await pg.exec(migration);await pg.exec(migration);
  const db={begin:cb=>pg.transaction(tr=>cb(async (p,...v)=>(await tr.query(p.reduce((a,b,i)=>a+(i?'$'+i:'')+b,''),v)).rows))};
  const req=await requestMemberStudio(db,{input:{start,end,requestKey:randomUUID()},trusted:{memberId:'member-a',now},resolvePaidTerm:async()=>term,checkSharedCalendar:async()=>({kind:'no_conflict_seen'})});
  assert.equal(req.ok,true);
  const opts={input:{requestId:req.request.id,calendarEventId:'calendar-event-a'},trusted:owner,resolvePaidTerm:async()=>term,verifyBusyBlock:proof};
  await fn(db,pg,opts);
 }finally{await pg.close();}
}
test('requires server owner and independently matched, nonconflicting and buffered calendar event',()=>fixture(async(db,pg,o)=>{
 for(const [opts,code] of [
  [{...o,trusted:{...owner,role:'member'}},'owner_required'],
  [{...o,verifyBusyBlock:undefined},'studio_calendar_unavailable'],
  [{...o,resolvePaidTerm:async()=>({...term,active:false})},'active_paid_studio_term_required'],
  [{...o,verifyBusyBlock:async()=>({kind:'conflict'})},'studio_conflict'],
  [{...o,verifyBusyBlock:async x=>({...await proof(x),eventId:'wrong'})},'calendar_block_mismatch'],
  [{...o,verifyBusyBlock:async x=>({...await proof(x),blockEndsAt:x.endsAt})},'calendar_block_mismatch'],
 ])assert.equal((await approveManualMemberStudio(db,opts)).code,code);
 assert.equal((await pg.query('select status from member_studio_requests')).rows[0].status,'requested');
}));
test('confirms only once and binds independent provider reference to the request',()=>fixture(async(db,pg,o)=>{
 const both=await Promise.all([approveManualMemberStudio(db,o),approveManualMemberStudio(db,o)]);
 assert.deepEqual(both.map(x=>x.replayed).sort(),[false,true]);
 assert.equal(both.every(x=>x.request?.studioReserved),true);
 const [row]=(await pg.query('select reviewed_by,calendar_provider,calendar_event_id,calendar_verified_at from member_studio_requests')).rows;
 assert.equal(row.reviewed_by,'owner-x');assert.equal(row.calendar_event_id,'calendar-event-a');assert.equal(row.calendar_provider,'linked-studio');assert.ok(row.calendar_verified_at);
 assert.equal((await approveManualMemberStudio(db,{...o,input:{...o.input,calendarEventId:'other'}})).code,'already_confirmed');
}));
