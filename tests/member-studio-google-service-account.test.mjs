import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,verify} from 'node:crypto';
import {makeGoogleCalendarServiceAccountToken,makeGoogleStudioConflictReader,makeGoogleStudioRequestCodeLookup,studioCalendarRequestCode} from '../netlify/lib/member-studio-google-calendar.mjs';
const email='studio-viewer@some-project.iam.gserviceaccount.com';
const scope='https://www.googleapis.com/auth/calendar.events.readonly';
const origin='https://oauth2.googleapis.com/token';
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const pem=privateKey.export({format:'pem',type:'pkcs8'}).toString();
test('service account JWT signs exact read-only scope with no impersonated user and caches the limited token',async()=>{
 let calls=0;
 const get=makeGoogleCalendarServiceAccountToken({clientEmail:email,privateKey:pem.replaceAll('\n','\\n'),fetchImpl:async(url,opts)=>{
  calls++;assert.equal(url,origin);assert.equal(opts.method,'POST');assert.equal(opts.redirect,'error');
  assert.equal(opts.body.get('grant_type'),'urn:ietf:params:oauth:grant-type:jwt-bearer');
  const [alg,payload,sig]=opts.body.get('assertion').split('.');
  const parse=x=>JSON.parse(Buffer.from(x,'base64url').toString());
  assert.equal(parse(alg).alg,'RS256');
  const c=parse(payload);assert.deepEqual(Object.keys(c).sort(),['aud','exp','iat','iss','scope']);
  assert.equal(c.iss,email);assert.equal(c.scope,scope);assert.equal(c.aud,origin);assert.equal(c.exp-c.iat,300);
  assert.ok(verify('RSA-SHA256',Buffer.from(alg+'.'+payload),publicKey,Buffer.from(sig,'base64url')));
  return Response.json({token_type:'Bearer',expires_in:3600,access_token:'synthetic-viewer-token'});
 }});
 assert.equal(await get(),'synthetic-viewer-token');assert.equal(await get(),'synthetic-viewer-token');assert.equal(calls,1);
});
test('fails closed on bad credential or broader returned scope',async()=>{
 let called=false;
 assert.equal(await makeGoogleCalendarServiceAccountToken({clientEmail:'ordinary@example.com',privateKey:pem,fetchImpl:async()=>{called=true}})(),null);
 assert.equal(called,false);
 assert.equal(await makeGoogleCalendarServiceAccountToken({clientEmail:email,privateKey:pem,fetchImpl:async()=>Response.json({token_type:'Bearer',expires_in:3600,access_token:'bad',scope:scope+' https://www.googleapis.com/auth/calendar'})})(),null);
});
test('Google occupancy-only fallback uses exact calendar, minimal fields and fails closed',async()=>{
 const calendarId='studio@group.calendar.google.com';
 const slot={start:'2027-01-01T18:00:00Z',end:'2027-01-01T20:00:00Z'};
 const evt=(start,end,extra={})=>({status:'confirmed',start:{dateTime:'2027-01-01T'+start+'Z'},end:{dateTime:'2027-01-01T'+end+'Z'},...extra});
 const read=page=>makeGoogleStudioConflictReader({calendarId,getAccessToken:async()=>'val',fetchImpl:async(url,opts)=>{
  assert.equal(url.origin,'https://www.googleapis.com');assert.ok(url.pathname.includes(encodeURIComponent(calendarId)));
  assert.equal(opts.method,'GET');assert.equal(url.searchParams.get('singleEvents'),'true');
  assert.equal(url.searchParams.get('timeMin'),'2027-01-01T17:30:00.000Z');assert.equal(url.searchParams.get('timeMax'),'2027-01-01T20:30:00.000Z');
  assert.doesNotMatch(url.searchParams.get('fields'),/id|summary|location|attendees/i);
  return Response.json(page);
 }});
 assert.equal((await read({items:[evt('16:00:00','17:30:00'),evt('19:00:00','20:00:00',{transparency:'transparent'})]})(slot)).kind,'no_conflict_seen');
 assert.equal((await read({items:[evt('20:29:00','21:00:00')]})(slot)).kind,'busy');
 assert.equal((await read({items:[],nextPageToken:'incomplete'})(slot)).kind,'unavailable');
});
test('request code discovers only one exact busy title, but never authorizes approval',async()=>{
 const requestId='3bd5c600-8d36-4930-b087-7a043cbbc0a0';
 const code='MBR-STUDIO-3BD5C600-8D36-4930-B087-7A043CBBC0A0';
 assert.equal(studioCalendarRequestCode(requestId),code);
 const request={requestId,startsAt:'2027-01-01T18:00:00Z',endsAt:'2027-01-01T20:00:00Z'};
 const exact={id:'block-a',summary:code,status:'confirmed',start:{dateTime:request.startsAt},end:{dateTime:'2027-01-01T20:30:00Z'}};
 const lookup=page=>makeGoogleStudioRequestCodeLookup({calendarId:'studio@group.calendar.google.com',getAccessToken:async()=>'val',fetchImpl:async(url,opts)=>{
  assert.equal(url.searchParams.get('q'),code);assert.equal(opts.method,'GET');
  assert.doesNotMatch(url.searchParams.get('fields'),/description|location|attendees/i);
  return Response.json(page);
 }});
 assert.deepEqual(await lookup({items:[exact,{...exact,id:'typo',summary:code+' extra'}]})(request),{kind:'found',eventId:'block-a'});
 assert.equal((await lookup({items:[exact,{...exact,id:'duplicate'}]})(request)).kind,'unavailable');
 assert.equal((await lookup({items:[{...exact,transparency:'transparent'}]})(request)).kind,'unavailable');
 assert.equal((await lookup({items:[exact],nextPageToken:'more'})(request)).kind,'unavailable');
});
