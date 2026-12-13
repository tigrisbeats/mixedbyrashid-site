import test from 'node:test';
import assert from 'node:assert/strict';
import {placeRetailCalendarHold,retailCalendarWriter} from '../netlify/lib/retail-studio-calendar-hold.mjs';
const id='4383ee19-19d3-4328-9589-c68a522a02c8',starts_at='2027-02-01T20:00:00.000Z',ends_at='2027-02-01T22:00:00.000Z';
const row={id,starts_at,ends_at};
const clock=()=>Date.parse('2027-01-31T00:00:00Z');
function fake({busy=false, verifyConflict=false}={}){
 let current=null,writes=0,reads=0;
 const config={calendarId:'studio@example.invalid',getAccessToken:async()=>'fixture-token'};
 const conflict={id:'another_event',status:'confirmed',start:{dateTime:starts_at},end:{dateTime:ends_at}};
 const fetchImpl=async(input,opts)=>{
  const url=new URL(input); assert.equal(url.host,'www.googleapis.com');assert.match(url.pathname,/studio%40example\.invalid/);
  if(opts.method==='POST'){
   const body=JSON.parse(opts.body);
   assert.equal(body.start.dateTime,starts_at);
   assert.equal(body.end.dateTime,'2027-02-01T22:30:00.000Z');
   assert.equal(body.transparency,'opaque');
   assert.equal(body.attendees,undefined);
   assert.equal(body.extendedProperties.private.mbrBooking,id);
   assert.equal(url.searchParams.get('sendUpdates'),'none');
   current={...body,status:'confirmed'};writes++;return Response.json(current);
  }
  reads++;
  if(url.pathname.endsWith('/events'))return Response.json({items:current?(verifyConflict?[current,conflict]:[current]):busy?[conflict]:[]});
  return current?Response.json(current):Response.json({}, {status:404});
 };
 return {tryHold:()=>placeRetailCalendarHold(row,{config,fetchImpl,now:clock}),counts:()=>({reads,writes})};
}
test('calendar writer is disabled without the explicit production switch',()=>{
 assert.equal(retailCalendarWriter(k=>k==='CONTEXT'?'production':null),null);
});
test('writer verifies one private calendar hold through the cleanup buffer and reuses it',async()=>{
 const {tryHold,counts}=fake();
 assert.equal((await tryHold()).kind,'verified');
 assert.equal((await tryHold()).kind,'verified');
 assert.equal(counts().writes,1);
});
test('writer leaves busy times alone, and fails closed on a late external conflict',async()=>{
 const booked=fake({busy:true});
 assert.equal((await booked.tryHold()).kind,'busy');
 assert.equal(booked.counts().writes,0);
 const race=fake({verifyConflict:true});
 assert.equal((await race.tryHold()).kind,'conflict');
 assert.equal(race.counts().writes,1);
});
