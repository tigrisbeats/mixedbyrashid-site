import { createPrivateKey,sign } from 'node:crypto';
const CALENDAR_ORIGIN='https://www.googleapis.com';
const TOKEN_URL='https://oauth2.googleapis.com/token';
const SCOPE='https://www.googleapis.com/auth/calendar.events.readonly';
const fields='id,status,transparency,start(date,dateTime),end(date,dateTime)';
const unavailable=()=>({kind:'unavailable'});
const conflict=()=>({kind:'conflict'});
const eventIdOk=x=>typeof x==='string'&&/^[\w-]{1,1024}$/.test(x);
const calendarOk=x=>typeof x==='string'&&x.length<=320&&/^[^@\s/]+@[^@\s/]+$/.test(x);
const time=x=>typeof x==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(x)?Date.parse(x):NaN;
const opaque=e=>e?.status!=='cancelled'&&e?.transparency!=='transparent';
const iso=ms=>new Date(ms).toISOString();
const isAllDay=e=>/^\d{4}-\d\d-\d\d$/.test(e?.start?.date)&&/^\d{4}-\d\d-\d\d$/.test(e?.end?.date)&&e.end.date>e.start.date;

export function makeGoogleStudioBlockVerifier({calendarId,getAccessToken,fetchImpl=fetch}={}){
 return async ({provider,eventId,startsAt,endsAt,checkFrom,checkTo}={})=>{
  const [a,b,from,to]=[startsAt,endsAt,checkFrom,checkTo].map(time);
  if(provider!=='google-calendar'||!calendarOk(calendarId)||!eventIdOk(eventId)||typeof getAccessToken!=='function'||
     ![a,b,from,to].every(Number.isFinite)||b<=a||a-from!==1800000||to-b!==1800000)return unavailable();
  try{
   const signal=AbortSignal.timeout(8000);
   const token=await getAccessToken({signal});
   if(typeof token!=='string'||!token.trim())return unavailable();
   const base=CALENDAR_ORIGIN+'/calendar/v3/calendars/'+encodeURIComponent(calendarId)+'/events';
   const get=new URL(base+'/'+encodeURIComponent(eventId));get.searchParams.set('fields',fields);
   const list=new URL(base);
   for(const [key,value] of Object.entries({timeMin:iso(from),timeMax:iso(to),singleEvents:'true',showDeleted:'false',
     maxResults:'2500',fields:'nextPageToken,items('+fields+')'}))list.searchParams.set(key,value);
   const options={method:'GET',headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal};
   const [direct,query]=await Promise.all([fetchImpl(get,options),fetchImpl(list,options)]);
   if(!direct.ok||!query.ok)return unavailable();
   const [event,page]=await Promise.all([direct.json(),query.json()]);
   if(event?.id!==eventId||event.status!=='confirmed'||!opaque(event)||
      time(event.start?.dateTime)!==a||time(event.end?.dateTime)!==to)return unavailable();
   if(!page||page.nextPageToken||!Array.isArray(page.items))return unavailable();
   let found=false;
   for(const item of page.items){
    if(!item||!eventIdOk(item.id))return unavailable();
    if(item.id===eventId){
     if(found||item.status!=='confirmed'||!opaque(item)||time(item.start?.dateTime)!==a||time(item.end?.dateTime)!==to)return unavailable();
     found=true;continue;
    }
    if(!opaque(item))continue;
    // Google filtered all-day events in the source calendar zone; treat any matching opaque
    // all-day block as a conflict rather than interpreting civil midnight in the server zone.
    if(isAllDay(item))return conflict();
    const x=time(item.start?.dateTime),y=time(item.end?.dateTime);
    if(!Number.isFinite(x)||!Number.isFinite(y)||y<=x)return unavailable();
    if(x<to&&y>from)return conflict();
   }
   return found?{kind:'verified',provider,eventId,busy:true,conflictFree:true,
    sessionStartsAt:iso(a),sessionEndsAt:iso(b),blockStartsAt:iso(a),blockEndsAt:iso(to)}:unavailable();
  }catch{return unavailable();}
 };
}

// Use only with an OAuth grant created specifically for this read-only integration.
export function makeGoogleCalendarReadToken({clientId,clientSecret,refreshToken,fetchImpl=fetch}={}){
 let cached=null, expires=0;
 return async ({signal}={})=>{
  if(cached&&Date.now()<expires)return cached;
  if(![clientId,clientSecret,refreshToken].every(v=>typeof v==='string'&&v.trim()))return null;
  const body=new URLSearchParams({client_id:clientId,client_secret:clientSecret,refresh_token:refreshToken,grant_type:'refresh_token'});
  const r=await fetchImpl(TOKEN_URL,{method:'POST',body,redirect:'error',signal,headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'}});
  if(!r.ok)return null;
  const d=await r.json();
  // Google normally returns granted scopes here; fail closed if they differ or contain write grants.
  if(d.scope!==SCOPE||String(d.token_type).toLowerCase()!=='bearer'||typeof d.access_token!=='string'||
     !Number.isFinite(d.expires_in)||d.expires_in<=0)return null;
  cached=d.access_token;expires=Date.now()+Math.max(0,d.expires_in-90)*1000;
  return cached;
 };
}

// Use the read-only scope for all callers except the separate retail hold writer.
export function makeGoogleCalendarServiceAccountToken(options){
 return makeServiceAccountToken(options,SCOPE);
}
export function makeGoogleRetailCalendarHoldToken(options){
 return makeServiceAccountToken(options,'https://www.googleapis.com/auth/calendar.events');
}
function makeServiceAccountToken({clientEmail,privateKey,fetchImpl=fetch}={},scope){
 let key,cached=null,expires=0;
 if(typeof clientEmail==='string' && /^[a-z0-9._-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(clientEmail)
    && typeof privateKey==='string' && privateKey.length<=16384){
  try{
   const parsed=createPrivateKey(privateKey.replace(/\\n/g,'\n'));
   if(parsed.asymmetricKeyType==='rsa'&&parsed.asymmetricKeyDetails?.modulusLength>=2048)key=parsed;
  }catch{}
 }
 return async({signal}={})=>{
  if(!key)return null;
  if(cached&&Date.now()<expires)return cached;
  try{
   const iat=Math.floor(Date.now()/1000);
   const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
   const claims={iss:clientEmail,scope,aud:TOKEN_URL,iat,exp:iat+300};
   const data=encode({alg:'RS256',typ:'JWT'})+'.'+encode(claims);
   const assertion=data+'.'+sign('RSA-SHA256',Buffer.from(data),key).toString('base64url');
   const body=new URLSearchParams({grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer',assertion});
   const r=await fetchImpl(TOKEN_URL,{method:'POST',body,redirect:'error',
    signal:signal??AbortSignal.timeout(8000),headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'}});
   if(!r.ok)return null;
   const d=await r.json();
   if(String(d.token_type).toLowerCase()!=='bearer'||(d.scope!==undefined&&d.scope!==scope)||
      typeof d.access_token!=='string'||!/^[A-Za-z0-9._~-]+$/.test(d.access_token)||
      !Number.isInteger(d.expires_in)||d.expires_in<=0||d.expires_in>3600)return null;
   cached=d.access_token;expires=Date.now()+Math.max(0,d.expires_in-90)*1000;
   return cached;
  }catch{return null;}
 };
}

// Use only when the owner confirms this exact calendar is the one availability ledger for all channels.
// This is an occupancy-only screen before owner review, not Calendly bookability or a reservation.
export function makeGoogleStudioConflictReader({calendarId,getAccessToken,fetchImpl=fetch,maxDurationMs=14400000}={}){
 return async ({start,end}={})=>{
  const a=time(start),b=time(end);
  if(!calendarOk(calendarId)||typeof getAccessToken!=='function'||![a,b].every(Number.isFinite)||b<=a||b-a>maxDurationMs)return unavailable();
  const from=a-1800000,to=b+1800000;
  try{
   const signal=AbortSignal.timeout(8000),token=await getAccessToken({signal});
   if(typeof token!=='string'||!token.trim())return unavailable();
   const url=new URL(CALENDAR_ORIGIN+'/calendar/v3/calendars/'+encodeURIComponent(calendarId)+'/events');
   const params={timeMin:iso(from),timeMax:iso(to),singleEvents:'true',showDeleted:'false',maxResults:'2500',
    fields:'nextPageToken,items(status,transparency,start(date,dateTime),end(date,dateTime))'};
   for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);
   const r=await fetchImpl(url,{method:'GET',headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal});
   if(!r.ok)return unavailable();
   const page=await r.json();
   if(page?.nextPageToken||!Array.isArray(page?.items))return unavailable();
   for(const item of page.items){
    if(!item||!['confirmed','tentative','cancelled'].includes(item.status))return unavailable();
    if(!opaque(item))continue;
    if(isAllDay(item))return {kind:'busy'};
    const x=time(item.start?.dateTime),y=time(item.end?.dateTime);
    if(![x,y].every(Number.isFinite)||y<=x)return unavailable();
    if(x<to&&y>from)return {kind:'busy'};
   }
   return {kind:'no_conflict_seen'};
  }catch{return unavailable();}
 };
}

export function studioCalendarRequestCode(requestId){
 return typeof requestId==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(requestId)
  ?'MBR-STUDIO-'+requestId.toUpperCase():null;
}

// Optional ergonomic lookup. A code only discovers the exact provider event ID; it is NOT proof.
// Call makeGoogleStudioBlockVerifier with the returned ID and the trusted stored slot afterward.
export function makeGoogleStudioRequestCodeLookup({calendarId,getAccessToken,fetchImpl=fetch,maxDurationMs=14400000}={}){
 return async ({requestId,startsAt,endsAt}={})=>{
  const code=studioCalendarRequestCode(requestId),a=time(startsAt),b=time(endsAt);
  if(!calendarOk(calendarId)||typeof getAccessToken!=='function'||!code||
     ![a,b].every(Number.isFinite)||b<=a||b-a>maxDurationMs)return unavailable();
  try{
   const signal=AbortSignal.timeout(8000),token=await getAccessToken({signal});
   if(typeof token!=='string'||!token.trim())return unavailable();
   const url=new URL(CALENDAR_ORIGIN+'/calendar/v3/calendars/'+encodeURIComponent(calendarId)+'/events');
   const params={q:code,timeMin:iso(a-1800000),timeMax:iso(b+1800000),singleEvents:'true',showDeleted:'false',
    maxResults:'2500',fields:'nextPageToken,items(id,summary,status,transparency,start(dateTime),end(dateTime))'};
   for(const [k,v] of Object.entries(params))url.searchParams.set(k,v);
   const r=await fetchImpl(url,{method:'GET',headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal});
   if(!r.ok)return unavailable();
   const page=await r.json();
   if(page?.nextPageToken||!Array.isArray(page?.items))return unavailable();
   const hits=page.items.filter(x=>x?.summary===code&&x.status==='confirmed'&&opaque(x));
   if(hits.length!==1)return unavailable();
   const [hit]=hits;
   if(!eventIdOk(hit.id)||time(hit.start?.dateTime)!==a||time(hit.end?.dateTime)!==b+1800000)return unavailable();
   return {kind:'found',eventId:hit.id};
  }catch{return unavailable();}
 };
}

// For owner-approved cancellation, prove that the previously verified block is
// canceled or no longer appears on the same accessible calendar. Uncertainty
// must keep the reservation held. This code never writes to Google Calendar.
export function makeGoogleStudioReleaseVerifier({calendarId,getAccessToken,fetchImpl=fetch}={}){
 return async({provider,eventId,startsAt,endsAt}={})=>{
  const a=time(startsAt),b=time(endsAt);
  if(provider!=='google-calendar'||!calendarOk(calendarId)||!eventIdOk(eventId)||typeof getAccessToken!=='function'||
   !Number.isFinite(a)||!Number.isFinite(b)||b<=a)return unavailable();
  try{
   const signal=AbortSignal.timeout(8000), token=await getAccessToken({signal});
   if(typeof token!=='string'||!token.trim())return unavailable();
   const base=CALENDAR_ORIGIN+'/calendar/v3/calendars/'+encodeURIComponent(calendarId)+'/events';
   const direct=new URL(base+'/'+encodeURIComponent(eventId));direct.searchParams.set('fields','id,status');
   const list=new URL(base);
   for(const[k,v]of Object.entries({timeMin:iso(a-1800000),timeMax:iso(b+1800000),
    singleEvents:'true',showDeleted:'true',maxResults:'2500',fields:'accessRole,nextPageToken,items(id,status)'}))list.searchParams.set(k,v);
   const opts={method:'GET',headers:{Authorization:'Bearer '+token,Accept:'application/json'},redirect:'error',signal};
   const [event,page]=await Promise.all([fetchImpl(direct,opts),fetchImpl(list,opts)]);
   if(!page.ok)return unavailable();
   const events=await page.json();
   if(!['reader','writer','owner'].includes(events?.accessRole)||events.nextPageToken||!Array.isArray(events.items)||
     events.items.some(e=>!eventIdOk(e?.id)||!['confirmed','tentative','cancelled'].includes(e.status)))return unavailable();
   const hits=events.items.filter(e=>e.id===eventId);
   if(hits.length>1)return unavailable();
   if(hits.some(e=>e.status!=='cancelled'))return {kind:'still_busy'};
   if(event.ok){
    const e=await event.json();
    if(e.id!==eventId)return unavailable();
    if(e.status!=='cancelled')return ['confirmed','tentative'].includes(e.status)?{kind:'still_busy'}:unavailable();
   }else if(![404,410].includes(event.status))return unavailable();
   return {kind:'released',eventId};
  }catch{return unavailable();}
 };
}
