import { makeGoogleCalendarServiceAccountToken,makeGoogleCalendarReadToken } from '../lib/member-studio-google-calendar.mjs';

const zone='America/Chicago';
const dateFmt=new Intl.DateTimeFormat('sv-SE',{timeZone:zone});
const offsetFmt=new Intl.DateTimeFormat('en-US',{timeZone:zone,timeZoneName:'longOffset'});
const localDay=ms=>dateFmt.format(ms);
const minute=60000,dayMs=24*60*minute;
const iso=ms=>new Date(ms).toISOString();
// Extended-session request windows mirror the studio's Calendly working hours.
// Longer exceptions are confirmed directly instead of advertising a false opening.
const windows=[[],[[12,17],[19,24]],[[12,17],[19,24]],[[14,19],[22,24]],[[14,19],[22,24]],[[14,20],[22,24]],[]];
function localInstant(date,hour){
 const wall=Date.parse(date+'T00:00:00Z')+hour*60*minute;
 const offset=offsetFmt.formatToParts(wall).find(p=>p.type==='timeZoneName')?.value.match(/GMT([+-]\d\d):(\d\d)/);
 return offset ? wall-(Number(offset[1])*60+Math.sign(Number(offset[1]))*Number(offset[2]))*minute : NaN;
}
function liveCalendar(){
 const env=k=>Netlify.env.get(k);
 if((env('CONTEXT')||env('PORTAL_CONTEXT'))!=='production')return null;
 const s=k=>env('STUDIO_MEMBER_LIVE_GOOGLE_'+k);
 if(s('SHARED_STUDIO_CALENDAR_CONFIRMED')!=='true')return null;
 const id=s('CALENDAR_ID'),email=s('SERVICE_ACCOUNT_EMAIL'),key=s('SERVICE_ACCOUNT_PRIVATE_KEY');
 if(!id||!/^[^@\s/]+@[^@\s/]+$/.test(id))return null;
 if(email||key)return email&&key?{id,token:makeGoogleCalendarServiceAccountToken({clientEmail:email,privateKey:key})}:null;
 const clientId=s('CLIENT_ID'),clientSecret=s('CLIENT_SECRET'),refreshToken=s('REFRESH_TOKEN');
 return clientId&&clientSecret&&refreshToken?{id,token:makeGoogleCalendarReadToken({clientId,clientSecret,refreshToken})}:null;
}
const json=(body,status=200)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});
export function createStudioOpenings({calendar=liveCalendar,fetchImpl=fetch,now=Date.now}={}){
 return async request=>{
  if(request.method!=='GET')return json({},405);
  const params=new URL(request.url).searchParams, date=params.get('date')||'',hours=Number(params.get('hours'));
  const current=now(),civil=Date.parse(date+'T00:00:00Z');
  if(!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(civil)||iso(civil).slice(0,10)!==date||
     date<localDay(current)||date>localDay(current+30*dayMs)||!Number.isInteger(hours)||hours<6||hours>12)
    return json({},400);
  const options=[];
  for(const [from,to] of windows[new Date(civil).getUTCDay()]){
   for(let hour=from;hour+hours<=to;hour+=0.5){
    const start=localInstant(date,hour),end=localInstant(date,hour+hours);
    if(start>=current+dayMs&&end-start===hours*60*minute)options.push({start,end});
   }
  }
  if(!options.length)return json({openings:[]});
  try{
   const cfg=calendar();
   if(!cfg)return json({},503);
   const buffer=30*minute;
   const url=new URL('https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(cfg.id)+'/events');
   const entries={timeMin:iso(options[0].start-buffer),timeMax:iso(options.at(-1).end+buffer),singleEvents:'true',showDeleted:'false',maxResults:'2500',fields:'accessRole,nextPageToken,items(status,transparency,start(date,dateTime),end(date,dateTime))'};
   for(const [k,v] of Object.entries(entries))url.searchParams.set(k,v);
   const signal=AbortSignal.timeout(8000),token=await cfg.token({signal});
   if(!token)return json({},503);
   const res=await fetchImpl(url,{headers:{authorization:'Bearer '+token},redirect:'error',signal});
   if(!res.ok)return json({},503);
   const page=await res.json();
   if(!['reader','writer','owner'].includes(page?.accessRole)||page.nextPageToken||!Array.isArray(page.items))return json({},503);
   const busy=[];
   for(const event of page.items){
    if(!['confirmed','tentative','cancelled'].includes(event?.status))return json({},503);
    if(event.status==='cancelled'||event.transparency==='transparent')continue;
    // All-day entries are already range-filtered by Google in the calendar's own zone.
    if(event.start?.date&&event.end?.date)return json({openings:[]});
    const a=Date.parse(event.start?.dateTime),b=Date.parse(event.end?.dateTime);
    if(!Number.isFinite(a)||!Number.isFinite(b)||a>=b)return json({},503);
    busy.push([a,b]);
   }
   return json({openings:options.filter(({start,end})=>!busy.some(([a,b])=>start<b+buffer&&end+buffer>a))
    .map(({start,end})=>({start:iso(start),end:iso(end)}))});
  }catch{return json({},503);}
 };
}
export default createStudioOpenings();
export const config={path:'/api/studio-opening-times'};
