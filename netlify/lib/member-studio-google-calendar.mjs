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
