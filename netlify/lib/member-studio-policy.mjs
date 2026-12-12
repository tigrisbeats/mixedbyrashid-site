const studioZone='America/Chicago';
const msMinute=60000;
const countable=new Set(['requested','confirmed','completed','late_canceled','no_show']);
const dateFmt=new Intl.DateTimeFormat('en-US',{timeZone:studioZone,year:'numeric',month:'2-digit',day:'2-digit'});
export const STUDIO_MEMBERSHIP_LIMITS=Object.freeze({maxMinutesPerDay:240,maxDaysPerWeek:3,minMinutes:120,noticeHours:24,bufferMinutes:30});
function dayKey(value){
  const parts=Object.fromEntries(dateFmt.formatToParts(value).map(x=>[x.type,x.value]));
  return parts.year+'-'+parts.month+'-'+parts.day;
}
function weekStart(day){
  const d=new Date(day+'T00:00:00Z');
  const sinceMonday=(d.getUTCDay()+6)%7;
  d.setUTCDate(d.getUTCDate()-sinceMonday);
  return d.toISOString().slice(0,10);
}
function time(v){
  if (typeof v!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/.test(v)) return null;
  const [year,month,day,hour,minute]=v.slice(0,16).split(/[-T:]/).map(Number);
  const civil=new Date(Date.UTC(year,month-1,day));
  if(civil.getUTCFullYear()!==year||civil.getUTCMonth()+1!==month||civil.getUTCDate()!==day||hour>23||minute>59)return null;
  const result=Date.parse(v);return Number.isFinite(result)?result:null;
}
const fail=(code)=>({ok:false,code});
export function memberStudioRequest({start,end,now,paidUntil,memberBookings=[],studioBookings=[]}={}){
  const from=time(start),to=time(end),current=time(now),until=time(paidUntil);
  if ([from,to,current,until].some(x=>x===null)||to<=from)return fail('invalid_time');
  if(current>=until||to>until)return fail('outside_paid_term');
  if(from<current+STUDIO_MEMBERSHIP_LIMITS.noticeHours*60*msMinute)return fail('minimum_notice');
  const minutes=(to-from)/msMinute;
  if(!Number.isInteger(minutes)||minutes<STUDIO_MEMBERSHIP_LIMITS.minMinutes||minutes>STUDIO_MEMBERSHIP_LIMITS.maxMinutesPerDay)return fail('invalid_duration');
  const serviceDate=dayKey(from),week=weekStart(serviceDate);
  if(dayKey(to-1)!==serviceDate)return fail('crosses_local_day');
  const venues=studioBookings.filter(x=>countable.has(x.status));
  const own=memberBookings.filter(x=>countable.has(x.status));
  for(const b of [...venues,...own]){
    const a=time(b.start),z=time(b.end);
    if(a===null||z===null||z<=a)return fail('invalid_existing_booking');
    const buffer=STUDIO_MEMBERSHIP_LIMITS.bufferMinutes*msMinute;
    if(from<z+buffer&&to+buffer>a)return fail('studio_conflict');
  }
  const weekDays=new Set([serviceDate]);
  let usedMinutes=0;
  for(const b of own){
    const a=time(b.start),z=time(b.end),date=dayKey(a);
    if(date===serviceDate)usedMinutes+=(z-a)/msMinute;
    if(weekStart(date)===week)weekDays.add(date);
  }
  if(usedMinutes+minutes>STUDIO_MEMBERSHIP_LIMITS.maxMinutesPerDay)return fail('daily_cap');
  if(weekDays.size>STUDIO_MEMBERSHIP_LIMITS.maxDaysPerWeek)return fail('weekly_day_cap');
  return {ok:true,minutes,serviceDate,weekStart:week,occupiedDays:weekDays.size,remainingMinutesForDay:STUDIO_MEMBERSHIP_LIMITS.maxMinutesPerDay-usedMinutes-minutes};
}

export function studioSongEntitlement({userId,songId,session,roster,alreadyRedeemed=false}={}){
  if(typeof userId!=='string'||typeof songId!=='string'||!session?.id||alreadyRedeemed)return fail('no_song_entitlement');
  if(session.userId!==userId||session.status!=='completed'||session.source!=='studio_membership')return fail('no_covered_session');
  const verified=Array.isArray(roster)&&roster.some(entry=>entry.sessionId===session.id&&entry.songId===songId&&entry.recordedDuringSession===true&&typeof entry.verifiedBy==='string'&&entry.verifiedBy.length>0);
  return verified?{ok:true,songId,includes:['mix','master']} : fail('song_not_verified');
}
