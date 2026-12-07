import { randomUUID } from 'node:crypto';
import { memberStudioRequest, studioSongEntitlement } from './member-studio-policy.mjs';

const fail=code=>({ok:false,code});
const id=v=>typeof v==='string'&&v.trim()===v&&v.length>=1&&v.length<=160;
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const iso=value=>new Date(value).toISOString();
const validDate=value=>typeof value==='string'&&Number.isFinite(Date.parse(value));
const eligible=ctx=>id(ctx?.memberId)&&ctx?.paidTerm?.memberId===ctx.memberId&&ctx.paidTerm.tier==='studio'
  &&ctx.paidTerm.active===true&&ctx.paidTerm.paid===true&&id(ctx.paidTerm.id)
  &&validDate(ctx.paidTerm.startsAt)&&validDate(ctx.paidTerm.endsAt);
const authorizedOwner=ctx=>ctx?.role==='owner'&&id(ctx.ownerId);
const requestView=r=>({id:r.id,status:r.status,start:iso(r.starts_at),end:iso(r.ends_at),minutes:r.minutes,studioReserved:false});
const policyRow=r=>({start:iso(r.starts_at),end:iso(r.ends_at),status:r.status});
const lockResource=sql=>sql`select id from member_studio_resource where id=1 for update`;

// Caller must construct trusted from authenticated Identity + reconciled server-side paid term.
// The request body is only used for start/end/retry key. Never pass body as trusted.
export async function requestMemberStudio(db,{input,trusted,checkSharedCalendar,resolvePaidTerm}={}){
  if(!id(trusted?.memberId)||typeof resolvePaidTerm!=='function')return fail('active_paid_studio_term_required');
  if(!uuid(input?.requestKey))return fail('invalid_request_key');
  const now=trusted.now??new Date();
  if(!Number.isFinite(+new Date(now)))return fail('invalid_time');
  const start=Date.parse(input.start),end=Date.parse(input.end);
  return db.begin(async sql=>{
    await lockResource(sql);
    let paidTerm;
    try{paidTerm=await resolvePaidTerm(sql,{memberId:trusted.memberId,lock:true});}
    catch{return fail('paid_term_unavailable');}
    if(!eligible({memberId:trusted.memberId,paidTerm}))return fail('active_paid_studio_term_required');
    const termStart=Date.parse(paidTerm.startsAt);
    if(+new Date(now)<termStart||Number.isFinite(start)&&start<termStart)return fail('outside_paid_term');
    const proposed={start:input.start,end:input.end,now:iso(now),paidUntil:iso(paidTerm.endsAt)};
    const checked=memberStudioRequest(proposed);
    if(!checked.ok)return checked;
    const [prior]=await sql`
      select id,status,starts_at,ends_at,minutes from member_studio_requests
      where member_id=${trusted.memberId} and request_key=${input.requestKey}::uuid`;
    if(prior)return +new Date(prior.starts_at)===start&&+new Date(prior.ends_at)===end
      ? {ok:true,replayed:true,request:requestView(prior)}:fail('request_key_conflict');
    // The shared reader is mandatory. It mitigates, but cannot atomically exclude cross-channel booking races.
    if(typeof checkSharedCalendar!=='function')return fail('studio_calendar_unavailable');
    let snapshot;
    try{snapshot=await checkSharedCalendar({start:input.start,end:input.end});}catch{return fail('studio_calendar_unavailable');}
    if(snapshot?.kind==='busy')return fail('studio_conflict');
    if(snapshot?.kind!=='no_conflict_seen')return fail('studio_calendar_unavailable');
    // Include previous/following Dallas day via timestamps: buffers can cross midnight.
    const venues=await sql`
      select starts_at,ends_at,status from member_studio_requests
      where resource_id=1 and status in ('requested','confirmed','completed')
      and starts_at < ${input.end}::timestamptz + interval '30 minutes'
      and ends_at > ${input.start}::timestamptz - interval '30 minutes'`;
    const own=await sql`
      select starts_at,ends_at,status from member_studio_requests
      where member_id=${trusted.memberId} and service_week=${checked.weekStart}::date
        and status in ('requested','confirmed','completed')`;
    const final=memberStudioRequest({...proposed,memberBookings:own.map(policyRow),studioBookings:venues.map(policyRow)});
    if(!final.ok)return final;
    const [row]=await sql`
      insert into member_studio_requests
        (id,member_id,paid_term_id,paid_through,request_key,starts_at,ends_at,service_date,service_week,minutes)
      values (${randomUUID()}::uuid,${trusted.memberId},${paidTerm.id},${proposed.paidUntil}::timestamptz,
        ${input.requestKey}::uuid,${input.start}::timestamptz,${input.end}::timestamptz,${final.serviceDate}::date,${final.weekStart}::date,${final.minutes})
      returning id,status,starts_at,ends_at,minutes`;
    return {ok:true,replayed:false,request:requestView(row)};
  });
}

// Owner reviews may decline a request. Approval/completion requires the missing authoritative booking integration.
export async function declineMemberStudio(db,{requestId,trusted}={}){
  if(!authorizedOwner(trusted))return fail('owner_required');
  if(!uuid(requestId))return fail('invalid_request_id');
  return db.begin(async sql=>{
    await lockResource(sql);
    const [row]=await sql`
      update member_studio_requests set status='declined', reviewed_by=${trusted.ownerId}, reviewed_at=now()
      where id=${requestId}::uuid and status='requested' returning id,status,starts_at,ends_at,minutes`;
    return row?{ok:true,request:requestView(row)}:fail('not_pending');
  });
}

export async function verifyMemberStudioSong(db,{sessionId,songId,recordedDuringIncludedSession,trusted}={}){
  if(!authorizedOwner(trusted))return fail('owner_required');
  if(!uuid(sessionId)||!id(songId)||recordedDuringIncludedSession!==true)return fail('song_not_verified');
  return db.begin(async sql=>{
    const [session]=await sql`select member_id from member_studio_requests where id=${sessionId}::uuid and status='completed' for update`;
    if(!session)return fail('no_covered_session');
    await sql`
      insert into member_studio_verified_roster (session_id,member_id,song_id,verified_by)
      values (${sessionId}::uuid,${session.member_id},${songId},${trusted.ownerId}) on conflict (session_id,song_id) do nothing`;
    return {ok:true};
  });
}

// One claim per recorded song/member, covering the pair together. No outside-track or browser attestation.
export async function claimMemberStudioSong(db,{sessionId,songId,trusted}={}){
  if(!id(trusted?.memberId)||!uuid(sessionId)||!id(songId))return fail('no_song_entitlement');
  const memberId=trusted.memberId;
  return db.begin(async sql=>{
    const [session]=await sql`
      select id, member_id, status from member_studio_requests where id=${sessionId}::uuid for update`;
    if(!session)return fail('no_covered_session');
    const roster=await sql`select verified_by from member_studio_verified_roster where session_id=${sessionId}::uuid and member_id=${memberId} and song_id=${songId}`;
    const entitlement=studioSongEntitlement({userId:memberId,songId,
      session:{id:session.id,userId:session.member_id,status:session.status,source:'studio_membership'},
      roster:roster.map(r=>({sessionId,songId,verifiedBy:r.verified_by,recordedDuringSession:true}))});
    if(!entitlement.ok)return entitlement;
    const [claim]=await sql`
      insert into member_studio_song_claims (session_id,member_id,song_id)
      values (${sessionId}::uuid,${memberId},${songId}) on conflict (member_id,song_id) do nothing
      returning song_id`;
    return claim?entitlement:fail('no_song_entitlement');
  });
}

// Owner attests the operational cancellation by removing the prior Busy
// block, then the server independently verifies the release. The slot and
// weekly quota stay reserved unless that proof is definitive.
export async function cancelMemberStudio(db,{requestId,trusted,verifyRelease}={}){
 if(!authorizedOwner(trusted))return fail('owner_required');
 if(!uuid(requestId))return fail('invalid_request_id');
 if(typeof verifyRelease!=='function')return fail('studio_calendar_unavailable');
 const now=trusted.now??new Date();
 if(!Number.isFinite(+new Date(now)))return fail('invalid_time');
 return db.begin(async sql=>{
  await lockResource(sql);
  const [row]=await sql`SELECT id,status,starts_at,ends_at,minutes,calendar_provider,calendar_event_id,calendar_verified_at,canceled_at
   FROM member_studio_requests WHERE id=${requestId}::uuid FOR UPDATE`;
  if(row?.status==='declined'&&row.canceled_at)return {ok:true,replayed:true,request:{...requestView(row),status:'canceled'}};
  if(row?.status!=='confirmed'||!row.calendar_event_id||!row.calendar_verified_at||+new Date(row.starts_at)<=+new Date(now))return fail('not_cancelable');
  let proof;
  try{proof=await verifyRelease({eventId:row.calendar_event_id,provider:row.calendar_provider,startsAt:iso(row.starts_at),endsAt:iso(row.ends_at)});}
  catch{return fail('studio_calendar_unavailable');}
  if(proof?.kind==='still_busy')return fail('calendar_block_still_busy');
  if(proof?.kind!=='released'||proof.eventId!==row.calendar_event_id)return fail('studio_calendar_unavailable');
  const [saved]=await sql`UPDATE member_studio_requests SET status='declined',canceled_at=now(),canceled_by=${trusted.ownerId}
   WHERE id=${requestId}::uuid AND status='confirmed' RETURNING id,status,starts_at,ends_at,minutes`;
  return saved?{ok:true,request:{...requestView(saved),status:'canceled'}}:fail('not_cancelable');
 });
}
