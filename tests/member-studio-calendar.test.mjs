import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCalendlyStudioConflictReader } from '../netlify/lib/member-studio-calendar.mjs';
import { requestMemberStudio } from '../netlify/lib/member-studio-requests.mjs';
const hostUri='https://api.calendly.com/users/fake_host';
const serverToken='test_only';
const interval={start:'2027-03-15T10:00:00-05:00',end:'2027-03-15T12:00:00-05:00'};
const block=(start,end,extra={})=>({type:'external',start_time:'2027-03-15T'+start+'Z',end_time:'2027-03-15T'+end+'Z',...extra});
const reader=collection=>makeCalendlyStudioConflictReader({hostUri,serverToken,fetchImpl:async(url,opt)=>{
  assert.equal(url.origin,'https://api.calendly.com');
  assert.equal(url.pathname,'/user_busy_times');
  assert.equal(url.searchParams.get('user'),hostUri);
  assert.equal(url.searchParams.get('start_time'),'2027-03-15T14:30:00.000Z');
  assert.equal(url.searchParams.get('end_time'),'2027-03-15T17:30:00.000Z');
  assert.equal(opt.headers.Authorization,'Bearer test_only');
  assert.equal(opt.redirect,'error');
  return Response.json({collection});
}});
test('supports external, reserved and Calendly conflicts, exact buffer boundary and widened provider buffers',async()=>{
  assert.equal((await reader([])(interval)).kind,'no_conflict_seen');
  assert.equal((await reader([block('13:00:00','14:30:00')])(interval)).kind,'no_conflict_seen');
  assert.equal((await reader([block('13:00:00','14:31:00')])(interval)).kind,'busy');
  assert.equal((await reader([block('17:29:00','17:50:00',{type:'reserved'})])(interval)).kind,'busy');
  assert.equal((await reader([block('13:00:00','14:00:00',{type:'calendly',buffered_end_time:'2027-03-15T15:01:00Z'})])(interval)).kind,'busy');
});
test('fails closed for wrong hosts, malformed data, server refusal or pagination',async()=>{
  for(const output of [Response.json({collection:[],pagination:{next_page:'cursor'}}),Response.json({collection:[{}]}),Response.json({}, {status:403})]){
    const read=makeCalendlyStudioConflictReader({hostUri,serverToken,fetchImpl:async()=>output});
    assert.equal((await read(interval)).kind,'unavailable');
  }
  let fetched=false;
  const read=makeCalendlyStudioConflictReader({hostUri:'https://calendar.example/users/wrong',serverToken,fetchImpl:async()=>{fetched=true}});
  assert.equal((await read(interval)).kind,'unavailable');assert.equal(fetched,false);
});
test('the request service does not write when shared authority is absent, failed, or busy',async()=>{
  const trusted={memberId:'a',now:'2027-03-10T12:00:00Z',paidTerm:{memberId:'a',id:'test',tier:'studio',active:true,paid:true,startsAt:'2027-03-01T00:00:00Z',endsAt:'2027-04-01T00:00:00Z'}};
  const db={begin:fn=>fn(async(strings)=>{
    const q=strings.join(' ');
    assert.doesNotMatch(q,/insert/i);
    return [];
  })};
  const input={...interval,requestKey:'f9ae2e6e-2111-4692-91e4-7d004177f52d'};
  const resolvePaidTerm=async (_sql,params)=>{assert.equal(params.lock,true);return trusted.paidTerm};
  assert.equal((await requestMemberStudio(db,{input,trusted,resolvePaidTerm})).code,'studio_calendar_unavailable');
  assert.equal((await requestMemberStudio(db,{input,trusted,resolvePaidTerm,checkSharedCalendar:async()=>{throw Error('unavailable')}})).code,'studio_calendar_unavailable');
  assert.equal((await requestMemberStudio(db,{input,trusted,resolvePaidTerm,checkSharedCalendar:async()=>({kind:'busy'})})).code,'studio_conflict');
});
