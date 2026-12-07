import {STUDIO_MEMBERSHIP_LIMITS} from './member-studio-policy.mjs';
const fail=code=>({ok:false,code});
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const known=v=>typeof v==='string'&&v===v.trim()&&v.length>0&&v.length<=255;
const t=v=>typeof v==='string'||v instanceof Date?+new Date(v):NaN;
const iso=v=>new Date(v).toISOString();
const buffer=STUDIO_MEMBERSHIP_LIMITS.bufferMinutes*60_000;
const view=(r,replayed)=>({ok:true,replayed,request:{id:r.id,status:r.status,start:iso(r.starts_at),end:iso(r.ends_at),studioReserved:true}});
// Trusted inputs come from authenticated owner Identity, reconciled paid tier, and independently
// identified busy event on the canonical linked calendar. Calendly busy intervals alone cannot
// establish the identity of an externally created event. Neither can an owner checkbox.
export async function approveManualMemberStudio(db,{input,trusted,resolvePaidTerm,verifyBusyBlock}={}){
 if(trusted?.role!=='owner'||!known(trusted.ownerId))return fail('owner_required');
 if(!uuid(input?.requestId)||!known(input?.calendarEventId))return fail('invalid_calendar_reference');
 if(typeof verifyBusyBlock!=='function'||typeof resolvePaidTerm!=='function'||!known(trusted.calendarProvider))return fail('studio_calendar_unavailable');
 const current=trusted.now??new Date();
 if(!Number.isFinite(t(current)))return fail('invalid_time');
 return db.begin(async sql=>{
  await sql`select id from member_studio_resource where id=1 for update`;
  const [row]=await sql`select * from member_studio_requests where id=${input.requestId}::uuid for update`;
  if(!row)return fail('not_pending');
  if(row.status==='confirmed')return row.calendar_event_id===input.calendarEventId&&row.calendar_provider===trusted.calendarProvider
    ?view(row,true):fail('already_confirmed');
  if(row.status!=='requested')return fail('not_pending');
  const a=t(row.starts_at),b=t(row.ends_at);
  if(a<=t(current))return fail('request_time_passed');
  const [used]=await sql`select id from member_studio_requests where calendar_provider=${trusted.calendarProvider} and calendar_event_id=${input.calendarEventId} limit 1`;
  if(used)return fail('calendar_event_already_used');
  const [conflict]=await sql`select id from member_studio_requests
    where id<>${row.id}::uuid and resource_id=1 and status in ('requested','confirmed','completed')
    and starts_at<${iso(b+buffer)}::timestamptz and ends_at>${iso(a-buffer)}::timestamptz limit 1`;
  if(conflict)return fail('studio_conflict');
  let term,evidence;
  try{term=await resolvePaidTerm(sql,{memberId:row.member_id,paidTermId:row.paid_term_id,lock:true});}catch{return fail('paid_term_unavailable');}
  if(term?.active!==true||term?.paid!==true||term.tier!=='studio'||term.memberId!==row.member_id||
     term.id!==row.paid_term_id||!(t(term.startsAt)<=t(current))||!(t(term.endsAt)>=b))return fail('active_paid_studio_term_required');
  try{evidence=await verifyBusyBlock({provider:trusted.calendarProvider,eventId:input.calendarEventId,
    startsAt:iso(a),endsAt:iso(b),checkFrom:iso(a-buffer),checkTo:iso(b+buffer)});}
  catch{return fail('studio_calendar_unavailable');}
  if(evidence?.kind!=='verified')return fail(evidence?.kind==='conflict'?'studio_conflict':'studio_calendar_unavailable');
  if(evidence.provider!==trusted.calendarProvider||evidence.eventId!==input.calendarEventId||evidence.busy!==true||
     evidence.conflictFree!==true||t(evidence.sessionStartsAt)!==a||t(evidence.sessionEndsAt)!==b||
     !(t(evidence.blockStartsAt)<=a)||!(t(evidence.blockEndsAt)>=b+buffer))return fail('calendar_block_mismatch');
  const [saved]=await sql`update member_studio_requests set status='confirmed',
    reviewed_by=${trusted.ownerId}, reviewed_at=now(), calendar_provider=${trusted.calendarProvider},
    calendar_event_id=${input.calendarEventId},calendar_verified_at=now()
    where id=${input.requestId}::uuid and status='requested' returning id,status,starts_at,ends_at`;
  return saved?view(saved,false):fail('not_pending');
 });
}
