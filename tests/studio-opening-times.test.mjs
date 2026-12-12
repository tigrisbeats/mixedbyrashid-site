import test from 'node:test';
import assert from 'node:assert/strict';
import {createStudioOpenings} from '../netlify/functions/studio-opening-times.mjs';

const request=(date,hours=6)=>new Request('https://example.test/api/studio-opening-times?'+new URLSearchParams({date,hours}));
function fixture({at='2026-12-17T20:00:00Z',items=[],page={},fail=false}={}){
 const calls=[];
 const handler=createStudioOpenings({
  now:()=>Date.parse(at), calendar:()=>({id:'studio@example.test',token:async()=>'fixture-token'}),
  fetchImpl:async(url)=>{calls.push(url);return Response.json({accessRole:'reader',items,...page},{status:fail?503:200});},
 });
 return {handler,calls};
}
test('the full session fits working hours and starts at least 24 real hours later',async()=>{
 const {handler,calls}=fixture();
 const expected={openings:[{start:'2026-12-18T20:00:00.000Z',end:'2026-12-19T02:00:00.000Z'}]};
 const res=await handler(request('2026-12-18'));
 assert.equal(res.headers.get('cache-control'),'no-store');
 assert.deepEqual(await res.json(),expected);
 assert.deepEqual(await (await handler(request('2026-12-18',7))).json(),{openings:[]});
 assert.deepEqual(await (await handler(request('2026-12-19'))).json(),{openings:[]});
 assert.deepEqual(await (await fixture({at:'2026-12-17T20:00:01Z'}).handler(request('2026-12-18'))).json(),{openings:[]});
 assert.equal(calls.length,1);
 assert.doesNotMatch(calls[0].searchParams.get('fields'),/summary|attendees|location|description/);
});
test('busy times include a 30-minute buffer but private events never leave the server',async()=>{
 const event={status:'confirmed',start:{dateTime:'2026-12-18T18:00:00Z'},end:{dateTime:'2026-12-18T19:45:00Z'},summary:'private'};
 for(const items of [[event],[{status:'confirmed',start:{date:'2026-12-18'},end:{date:'2026-12-19'}}]]){
  assert.deepEqual(await (await fixture({items}).handler(request('2026-12-18'))).json(),{openings:[]});
 }
 for(const items of [[{...event,transparency:'transparent'}],[{...event,end:{dateTime:'2026-12-18T19:30:00Z'}}]]){
  assert.equal((await (await fixture({items}).handler(request('2026-12-18'))).json()).openings.length,1);
 }
});
test('provider errors or incomplete data do not look like either open or fully booked',async()=>{
 for(const config of [{fail:true},{page:{nextPageToken:'next'}},{page:{accessRole:'freeBusyReader'}},{items:[{status:'confirmed'}]}]){
  assert.equal((await fixture(config).handler(request('2026-12-18'))).status,503);
 }
 assert.equal((await fixture().handler(request('2026-02-30'))).status,400);
});
test('Dallas daylight saving offset is used for dates in summer',async()=>{
 const {handler}=fixture({at:'2026-07-02T18:00:00Z'});
 const data=await (await handler(request('2026-07-03'))).json();
 assert.equal(data.openings[0].start,'2026-07-03T19:00:00.000Z');
});
