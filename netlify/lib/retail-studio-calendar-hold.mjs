import {makeGoogleRetailCalendarHoldToken,makeGoogleStudioBlockVerifier,makeGoogleStudioConflictReader,studioCalendarRequestCode}
 from './member-studio-google-calendar.mjs';

const env=key=>globalThis.Netlify?.env?.get(key);
const half=30*60000;
const iso=ms=>new Date(ms).toISOString();
export function retailCalendarWriter(get=env){
 const s=k=>get('STUDIO_MEMBER_LIVE_GOOGLE_'+k);
 if((get('CONTEXT')||get('PORTAL_CONTEXT'))!=='production'||get('STUDIO_RETAIL_GOOGLE_AUTO_HOLD')!=='true'||
    s('SHARED_STUDIO_CALENDAR_CONFIRMED')!=='true')return null;
 const calendarId=s('CALENDAR_ID'),clientEmail=s('SERVICE_ACCOUNT_EMAIL'),privateKey=s('SERVICE_ACCOUNT_PRIVATE_KEY');
 if(!calendarId||!clientEmail||!privateKey)return null;
 return {calendarId,getAccessToken:makeGoogleRetailCalendarHoldToken({clientEmail,privateKey})};
}
export const appRetailHoldId=id=>studioCalendarRequestCode(id)?'mbr'+id.toLowerCase().replaceAll('-',''):null;
export async function placeRetailCalendarHold(row,{
 config=retailCalendarWriter(),fetchImpl=fetch,now=Date.now,
}={}){
 if(!config||!/^([^@\s/]+)@([^@\s/]+)$/.test(config.calendarId))return {kind:'unavailable'};
 const {calendarId,getAccessToken}=config;
 const title=studioCalendarRequestCode(row.id);
 const start=Date.parse(row.starts_at),end=Date.parse(row.ends_at);
 if(!title||!Number.isFinite(start)||!Number.isFinite(end)||start<=now()||end<=start||end-start>12*3600000)return {kind:'unavailable'};
 // A stable, Google-compatible event ID makes a timed-out approval safe to retry.
 const eventId=appRetailHoldId(row.id);
 const verify=()=>makeGoogleStudioBlockVerifier({calendarId,getAccessToken,fetchImpl})({
  provider:'google-calendar',eventId,startsAt:iso(start),endsAt:iso(end),checkFrom:iso(start-half),checkTo:iso(end+half)
 });
 const conflict=makeGoogleStudioConflictReader({calendarId,getAccessToken,fetchImpl,maxDurationMs:12*3600000});
 try{
  const signal=AbortSignal.timeout(5000),token=await getAccessToken({signal});
  if(!token)return {kind:'unavailable'};
  const headers={Authorization:'Bearer '+token,Accept:'application/json'};
  const base='https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calendarId)+'/events';
  const direct=await fetchImpl(base+'/'+eventId+'?fields=id,summary,extendedProperties', {headers,signal,redirect:'error'});
  const isOwn=event=>event?.id===eventId&&event.summary===title&&event.extendedProperties?.private?.mbrBooking===row.id;
  if(direct.ok)return isOwn(await direct.json())?verify():{kind:'unavailable'};
  if(direct.status!==404)return {kind:'unavailable'};
  const seen=await conflict({start:iso(start),end:iso(end)});
  if(seen.kind!=='no_conflict_seen')return seen;
  const inserted=await fetchImpl(base+'?sendUpdates=none',{method:'POST',headers:{...headers,'Content-Type':'application/json'},signal:AbortSignal.timeout(5000),redirect:'error',
   body:JSON.stringify({id:eventId,summary:title,visibility:'private',transparency:'opaque',start:{dateTime:iso(start)},end:{dateTime:iso(end+half)},
     reminders:{useDefault:false},extendedProperties:{private:{mbrBooking:row.id}}})});
  if(!inserted.ok||!isOwn(await inserted.json()))return {kind:'unavailable'};
  // Don't release payment merely because Google accepted the insert. Verify the slot too.
  return verify();
 }catch{return {kind:'unavailable'};}
}

export async function removeRetailCalendarHold(row,{config=retailCalendarWriter(),fetchImpl=fetch}={}){
 const id=appRetailHoldId(row.id);
 if(!config||!id||row.calendar_event_id!==id)return false;
 const {calendarId,getAccessToken}=config;
 if(!/^[^@\s/]+@[^@\s/]+$/.test(calendarId))return false;
 try{
  const signal=AbortSignal.timeout(5500);
  const token=await getAccessToken({signal});
  if(!token)return false;
  const headers={Authorization:'Bearer '+token,Accept:'application/json'};
  const base='https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(calendarId)+'/events';
  const eventUrl=base+'/'+id;
  const get=await fetchImpl(eventUrl+'?fields=id,status,summary,etag,start,end,extendedProperties,attendees',{headers,signal,redirect:'error'});
  if([404,410].includes(get.status)){
   const check=await fetchImpl(base+'?fields=accessRole&maxResults=1',{headers,signal,redirect:'error'});
   return check.ok&&['writer','owner'].includes((await check.json()).accessRole);
  }
  if(!get.ok)return false;
  const event=await get.json();
  if(event?.id!==id)return false;
  if(event.status==='cancelled')return true;
  if(event.extendedProperties?.private?.mbrBooking!==row.id||event.summary!==studioCalendarRequestCode(row.id)||
     Date.parse(event.start?.dateTime)!==Date.parse(row.starts_at)||Date.parse(event.end?.dateTime)!==Date.parse(row.ends_at)+half||
     typeof event.etag!=='string'||!/^"[^"\r\n]+"$/.test(event.etag)||event.attendees?.length)return false;
  const result=await fetchImpl(eventUrl+'?sendUpdates=none',{method:'DELETE',headers:{...headers,'If-Match':event.etag},signal,redirect:'error'});
  return result.status===204;
 }catch{return false;}
}
