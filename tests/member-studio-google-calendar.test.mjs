import test from 'node:test';
import assert from 'node:assert/strict';
import {makeGoogleStudioBlockVerifier,makeGoogleCalendarReadToken} from '../netlify/lib/member-studio-google-calendar.mjs';
const calendarId='studio-test@group.calendar.google.com';
const args={provider:'google-calendar',eventId:'event-a',startsAt:'2026-12-09T16:00:00Z',
 endsAt:'2026-12-09T18:00:00Z',checkFrom:'2026-12-09T15:30:00Z',checkTo:'2026-12-09T18:30:00Z'};
const event=(id,start,end,extra={})=>({id,status:'confirmed',start:{dateTime:start},end:{dateTime:end},...extra});
const match=event(args.eventId,args.startsAt,args.checkTo);
const verify=(direct,page)=>makeGoogleStudioBlockVerifier({calendarId,getAccessToken:async()=>'synthetic-access-token',fetchImpl:async(url,opts)=>{
 assert.equal(url.origin,'https://www.googleapis.com');
 assert.ok(url.pathname.includes(encodeURIComponent(calendarId)));
 assert.equal(opts.method,'GET');
 assert.equal(opts.headers.Authorization,'Bearer synthetic-access-token');
 assert.equal(opts.redirect,'error');
 assert.doesNotMatch(url.searchParams.get('fields'),/summary|description|attendees|location/i);
 if(url.pathname.endsWith('/'+args.eventId))return Response.json(direct);
 assert.equal(url.searchParams.get('singleEvents'),'true');
 assert.equal(url.searchParams.get('timeMin'),'2026-12-09T15:30:00.000Z');
 assert.equal(url.searchParams.get('timeMax'),'2026-12-09T18:30:00.000Z');
 return Response.json(page);
}});
test('matches an exact opaque event and its trailing buffer in get plus list',async()=>{
 const adjacent=event('adjacent','2026-12-09T14:00:00Z',args.checkFrom);
 const transparent=event('transparent',args.startsAt,args.endsAt,{transparency:'transparent'});
 const answer=await verify(match,{items:[adjacent,transparent,match]})(args);
 assert.equal(answer.kind,'verified');assert.equal(answer.eventId,args.eventId);
 assert.equal(answer.blockEndsAt,'2026-12-09T18:30:00.000Z');
});
test('fails closed on mismatch, missing proof, pagination, unsafe id or transparent/canceled chosen block',async()=>{
 const list={items:[match]};
 for(const [direct,p] of [[match,{items:[match],nextPageToken:'more'}],[match,{items:[]}],
 [match,{items:[match,match]}],[{...match,status:'cancelled'},list],[{...match,transparency:'transparent'},list],
 [event(args.eventId,args.startsAt,args.endsAt),list]])assert.equal((await verify(direct,p)(args)).kind,'unavailable');
 assert.equal((await verify(match,list)({...args,eventId:'../not-real'})).kind,'unavailable');
});
test('rejects overlapping opaque events in both buffer edges and opaque all-day blocks',async()=>{
 for(const overlapping of [event('before','2026-12-09T15:29:00Z','2026-12-09T15:31:00Z'),
 event('after','2026-12-09T18:29:00Z','2026-12-09T19:30:00Z'),
 {id:'all-day',status:'confirmed',start:{date:'2026-12-09'},end:{date:'2026-12-10'}}])
 assert.equal((await verify(match,{items:[match,overlapping]})(args)).kind,'conflict');
});
test('refreshes using only Google OAuth and rejects mixed/write scopes',async()=>{
 const scope='https://www.googleapis.com/auth/calendar.events.readonly';
 let calls=0;
 const opts={clientId:'test-client',clientSecret:'test-secret',refreshToken:'test-refresh'};
 const token=makeGoogleCalendarReadToken({...opts,fetchImpl:async (url,x)=>{
  calls++;assert.equal(url,'https://oauth2.googleapis.com/token');assert.equal(x.body.get('grant_type'),'refresh_token');
  assert.equal(x.redirect,'error');assert.equal(x.body.get('refresh_token'),'test-refresh');
  return Response.json({access_token:'test-access',expires_in:3600,token_type:'Bearer',scope});
 }});
 assert.equal(await token(),'test-access');assert.equal(await token(),'test-access');assert.equal(calls,1);
 const broad=makeGoogleCalendarReadToken({...opts,fetchImpl:async()=>Response.json({access_token:'x',expires_in:3600,
 token_type:'Bearer',scope:scope+' https://www.googleapis.com/auth/calendar.events'})});
 assert.equal(await broad(),null);
});
