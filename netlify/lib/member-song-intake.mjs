import {claimMixMasterPairInTransaction,mixMasterAllowance} from './mix-master-entitlement.mjs';
import {cleanSourceName,maxProjectSourceBytes,maxSourceFileBytes,maxSourceFiles} from './member-r2-storage.mjs';
export const intakeUUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const jsonTitle=(v)=>typeof v==='string'?v.normalize('NFKC').replace(/\s+/g,' ').trim():'';
const fail=(status,message)=>Object.assign(new Error(message),{statusCode:status});
const presentDraft=(r)=>({id:r.id,title:r.title,state:r.state,created_at:r.created_at,upload_started:Boolean(r.provider_request_id)});
const presentProject=(r)=>({id:r.id,song_id:r.song_id,state:r.state,funding:'membership',created_at:r.created_at});
const openDraftLimit=15;

async function lockAccount(q,mode,userId){
 const [account]=await q`SELECT user_id FROM quick_master_accounts WHERE mode=${mode} AND user_id=${userId} FOR UPDATE`;
 if(!account)throw fail(403,'An active Mix + Master membership is required.');
}
async function lockedDraft(q,mode,userId,id){
 const [r]=await q`SELECT * FROM mix_master_song_drafts WHERE id=${id} AND mode=${mode} AND user_id=${userId} FOR UPDATE`;
 if(!r||r.state==='discarded')throw fail(404,'Song draft not found.');
 return r;
}
async function available(q,mode,userId){
 const allowance=await mixMasterAllowance(q,mode,userId);
 if(!allowance)throw fail(403,'An active Mix + Master membership is required.');
 if(!allowance.remaining)throw fail(409,'All ten song pairs for this billing cycle have been used.');
 return allowance;
}
const publicAllowance=a=>a?{remaining:a.remaining,used:a.used,cycle_start:a.cycle_start,cycle_end:a.cycle_end}:null;

export async function listMemberSongs(db,mode,userId){
 const allowance=await mixMasterAllowance(db,mode,userId);
 const drafts=await db`SELECT id,title,state,created_at,provider_request_id FROM mix_master_song_drafts
 WHERE mode=${mode} AND user_id=${userId} AND state<>'discarded' ORDER BY created_at DESC,id DESC LIMIT 50`;
 const projects=await db`SELECT p.id,p.song_id,p.state,p.created_at,
  (SELECT state FROM mix_master_member_stages WHERE project_id=p.id AND stage='mixing') AS mix_state,
  (SELECT state FROM mix_master_member_stages WHERE project_id=p.id AND stage='mastering') AS master_state
 FROM mix_master_member_projects p WHERE mode=${mode} AND user_id=${userId} ORDER BY p.created_at DESC,p.id DESC LIMIT 50`;
 return {allowance:publicAllowance(allowance),drafts:drafts.map(presentDraft),
   projects:projects.map(p=>({...presentProject(p),mix_state:p.mix_state,master_state:p.master_state}))};
}
export async function memberSongMutation(db,{mode,userId,body,makeStorage,makeR2Storage,ensureClosed}){
 const action=body?.action;
 if(!['create_draft','open_upload','reserve_r2_upload','redeem','discard'].includes(action))throw fail(400,'Unsupported song intake action.');
 const requestId=body.request_id, songId=body.song_id;
 if((action==='create_draft'||action==='redeem'||action==='reserve_r2_upload')&&(typeof requestId!=='string'||!intakeUUID.test(requestId)))throw fail(400,'A valid request ID is required.');
 if(action!=='create_draft'&&(typeof songId!=='string'||!intakeUUID.test(songId)))throw fail(400,'A valid song ID is required.');
 const title=jsonTitle(body.title);
 if(action==='create_draft'&&(!title||title.length>100||/[\u0000-\u001f\u007f]/.test(title)))throw fail(400,'Enter a song title between 1 and 100 characters.');
 const result=await db.begin(async q=>{
  // Lock ordering also used by subscription renewal/revocation: account,
  // then draft, then claim. A rejected storage check consumes no song slot.
  await lockAccount(q,mode,userId);
  if(action==='create_draft'){
   const [previous]=await q`SELECT * FROM mix_master_song_drafts WHERE mode=${mode} AND user_id=${userId} AND draft_request_id=${requestId}`;
   if(previous){
    if(previous.title!==title||previous.state==='discarded')throw fail(409,'This request ID was already used for a different draft.');
    return {body:{draft:presentDraft(previous),replay:true},status:200};
   }
   await available(q,mode,userId);
   const [{count}]=await q`SELECT count(*)::integer AS count FROM mix_master_song_drafts WHERE mode=${mode} AND user_id=${userId} AND state='draft'`;
   if(count>=openDraftLimit)throw fail(409,'Discard an unused song draft before starting another.');
   const [row]=await q`INSERT INTO mix_master_song_drafts(mode,user_id,draft_request_id,title) VALUES(${mode},${userId},${requestId},${title}) RETURNING *`;
   return {body:{draft:presentDraft(row),replay:false},status:201};
  }
  const draft=await lockedDraft(q,mode,userId,songId);
  if(action==='reserve_r2_upload'){
   if(!makeR2Storage)throw fail(400,'Direct upload is not available.');
   if(draft.state!=='draft'||draft.provider_request_id)throw fail(409,'This song is not accepting direct uploads.');
   await available(q,mode,userId);
   const name=cleanSourceName(body.name), size=body.size;
   if(!Number.isSafeInteger(size)||size<1||size>maxSourceFileBytes)throw fail(422,'This file is larger than the upload limit or empty.');
   let [reservation]=await q`SELECT id,file_name,file_size FROM mix_master_r2_source_reservations
     WHERE song_id=${draft.id} AND mode=${mode} AND user_id=${userId} AND request_id=${requestId}`;
   if(reservation&&(reservation.file_name!==name||Number(reservation.file_size)!==size))throw fail(409,'This request ID was already used for another file.');
   if(!reservation){
    const [{bytes,count}]=await q`SELECT COALESCE(sum(file_size),0)::text AS bytes,count(*)::int AS count
      FROM mix_master_r2_source_reservations WHERE song_id=${draft.id} AND mode=${mode} AND user_id=${userId}`;
    if(Number(bytes)+size>maxProjectSourceBytes||count>=maxSourceFiles)throw fail(422,'The song exceeds the source upload limits.');
    [reservation]=await q`INSERT INTO mix_master_r2_source_reservations(song_id,mode,user_id,request_id,file_name,file_size)
      VALUES(${draft.id},${mode},${userId},${requestId},${name},${size}) RETURNING id,file_name,file_size`;
   }
   const result=await makeR2Storage(mode).presignUpload({songId:draft.id,fileId:reservation.id,name,size});
   return {body:{file_id:reservation.id,upload_url:result.url,headers:result.headers,expires_in:result.expires_in},status:200};
  }
  if(action==='open_upload'){
   if(makeR2Storage)throw fail(400,'Use direct private uploads for this song.');
   if(draft.state!=='draft')throw fail(409,'This song is no longer accepting source uploads.');
   await available(q,mode,userId);
   if(draft.provider_request_url)return {body:{upload_url:draft.provider_request_url},status:200};
   const {id,url}=await makeStorage(mode).open(draft.id);
   await q`UPDATE mix_master_song_drafts SET provider_request_id=${id},provider_request_url=${url},updated_at=now() WHERE id=${draft.id}`;
   return {body:{upload_url:url},status:201};
  }
  if(action==='discard'){
   if(draft.state!=='draft')throw fail(409,'A submitted song cannot be discarded as a draft.');
   await q`UPDATE mix_master_song_drafts SET state='discarded',updated_at=now() WHERE id=${draft.id}`;
   if(draft.provider_request_id)await enqueueClose(q,draft.id);
   return {body:{discarded:true},status:200,requestToClose:draft.provider_request_id,songId:draft.id};
  }
  const [prior]=await q`SELECT canonical_song_id FROM mix_master_song_claims WHERE mode=${mode} AND user_id=${userId} AND client_request_id=${requestId}`;
  if(prior&&prior.canonical_song_id!==draft.id)throw fail(409,'This request ID was already used for another song.');
  if(draft.state==='queued'){
   const [existing]=await q`SELECT id,song_id,state,created_at FROM mix_master_member_projects WHERE mode=${mode} AND user_id=${userId} AND song_id=${draft.id}`;
   if(!existing)throw new Error('Queued song has no project.');
   return {body:{project:presentProject(existing),replay:true},status:200,requestToClose:draft.provider_request_id,songId:draft.id};
  }
  await available(q,mode,userId);
  let sources;
  if(makeR2Storage){
   if(draft.provider_request_id)throw fail(409,'This draft uses the previous upload method. Start a new draft.');
   const files=await q`SELECT id,file_name,file_size FROM mix_master_r2_source_reservations
     WHERE song_id=${draft.id} AND mode=${mode} AND user_id=${userId} ORDER BY created_at,id`;
   const storage=makeR2Storage(mode);
   sources=[];
   for(let i=0;i<files.length;i+=8){
    const chunk=await Promise.all(files.slice(i,i+8).map(f=>storage.verifiedSource({songId:draft.id,fileId:f.id,name:f.file_name,size:Number(f.file_size)})));
    if(chunk.some(f=>f===null))throw fail(422,'Finish the source uploads before submitting.');
    sources.push(...chunk);
   }
  }else{
   if(!draft.provider_request_id)throw fail(422,'Open the private upload and add your source audio first.');
   sources=await makeStorage(mode).sources(draft.id);
  }
  if(!Array.isArray(sources)||!sources.length)throw fail(422,'Add source audio before submitting the song.');
  const claim=await claimMixMasterPairInTransaction(q,{mode,userId,canonicalSongId:draft.id,requestId});
  if(!claim.allowed)throw fail(claim.reason==='membership_required'?403:409,'A song pair could not be reserved for this billing cycle.');
  const [project]=await q`INSERT INTO mix_master_member_projects(song_id,mode,user_id,claim_id,source_manifest)
   VALUES(${draft.id},${mode},${userId},${claim.claimId},${JSON.stringify(sources)}::text::jsonb) RETURNING id,song_id,state,created_at`;
  await q`INSERT INTO mix_master_member_stages(project_id,stage,state) VALUES
   (${project.id},'mixing','queued'),(${project.id},'mastering','blocked')`;
  await q`UPDATE mix_master_song_drafts SET state='queued',updated_at=now() WHERE id=${draft.id}`;
  await q`INSERT INTO mix_master_intake_outbox(song_id,event_kind) VALUES(${draft.id},'pair_queued') ON CONFLICT DO NOTHING`;
  if(draft.provider_request_id)await enqueueClose(q,draft.id);
  return {body:{project:presentProject(project),replay:false},status:201,requestToClose:draft.provider_request_id,songId:draft.id};
 });
 // The immutable source snapshot is recorded before returning. Any later
 // upload won't alter the order. Closing retries through the durable outbox.
 if(result.requestToClose&&ensureClosed)await ensureClosed(db,{id:result.requestToClose,songId:result.songId,mode}).catch(()=>{});
 return {status:result.status,body:result.body};
}
async function enqueueClose(q,songId){
 await q`INSERT INTO mix_master_intake_outbox(song_id,event_kind) VALUES(${songId},'close_upload_request') ON CONFLICT DO NOTHING`;
}
export async function settleSongRequestClosure(db,{id,songId,mode},makeStorage){
 const [pending]=await db`SELECT 1 FROM mix_master_intake_outbox o JOIN mix_master_song_drafts d ON d.id=o.song_id
  WHERE o.song_id=${songId} AND d.mode=${mode} AND d.provider_request_id=${id}
  AND d.state IN ('queued','discarded') AND o.event_kind='close_upload_request' AND o.processed_at IS NULL`;
 if(!pending)return;
 await makeStorage(mode).close(id);
 await db`UPDATE mix_master_intake_outbox SET processed_at=now()
 WHERE song_id=${songId} AND event_kind='close_upload_request' AND processed_at IS NULL`;
}
