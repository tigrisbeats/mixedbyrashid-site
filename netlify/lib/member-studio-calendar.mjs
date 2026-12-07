import { STUDIO_MEMBERSHIP_LIMITS } from './member-studio-policy.mjs';

const calendlyHost=/^https:\/\/api\.calendly\.com\/users\/[A-Za-z0-9_-]+$/;
const civilTimestamp=/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
const stamp=value=>typeof value==='string'&&civilTimestamp.test(value)?Date.parse(value):NaN;
const mins=STUDIO_MEMBERSHIP_LIMITS.bufferMinutes*60_000;
const unknown=()=>({kind:'unavailable'});

// Credentials and host come exclusively from the server adapter; callers cannot override endpoint.
export function makeCalendlyStudioConflictReader({serverToken,hostUri,fetchImpl=fetch}={}){
  return async ({start,end})=>{
    const a=Date.parse(start), b=Date.parse(end);
    if(typeof serverToken!=='string'||!serverToken.trim()||!calendlyHost.test(hostUri)||
       !Number.isFinite(a)||!Number.isFinite(b)||b<=a||b-a>4*60*60_000)return unknown();
    const url=new URL('https://api.calendly.com/user_busy_times');
    url.searchParams.set('user',hostUri);
    url.searchParams.set('start_time',new Date(a-mins).toISOString());
    url.searchParams.set('end_time',new Date(b+mins).toISOString());
    try{
      const r=await fetchImpl(url,{method:'GET',headers:{Authorization:'Bearer '+serverToken,Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(4500)});
      if(!r.ok)return unknown();
      const {collection,pagination}=await r.json();
      if(!Array.isArray(collection)||pagination?.next_page||pagination?.next_page_token)return unknown();
      for(const busy of collection){
        if(!busy||!['calendly','reserved','external'].includes(busy.type))return unknown();
        const start=stamp(busy.start_time),end=stamp(busy.end_time);
        const bufferedStart=busy.buffered_start_time==null?start:stamp(busy.buffered_start_time);
        const bufferedEnd=busy.buffered_end_time==null?end:stamp(busy.buffered_end_time);
        if(![start,end,bufferedStart,bufferedEnd].every(Number.isFinite)||end<=start||bufferedStart>start||bufferedEnd<end)return unknown();
        // Take the wider buffer; do not add the same buffer twice.
        if(a<Math.max(end+mins,bufferedEnd)&&b>Math.min(start-mins,bufferedStart))return {kind:'busy'};
      }
      return {kind:'no_conflict_seen'};
    }catch{return unknown();}
  };
}
