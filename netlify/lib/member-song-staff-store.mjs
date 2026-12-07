import {intakeUUID} from './member-song-intake.mjs';
import {cleanSourceName,maxSourceFileBytes} from './member-r2-storage.mjs';
const err=(statusCode,message)=>Object.assign(new Error(message),{statusCode});
const validUUID=v=>typeof v==='string'&&intakeUUID.test(v);
const validMode=v=>['test','live'].includes(v);

function publicAudio(f){
 if(f?.provider!=='r2'||!validUUID(f.id)||!Number.isSafeInteger(f.size)||f.size<1||f.size>maxSourceFileBytes)return null;
 try{return {id:f.id,name:cleanSourceName(f.name),size:f.size};}catch{return null;}
}
const filesFor=manifest=>Array.isArray(manifest)?manifest.map(publicAudio).filter(Boolean):[];
const staffShape=p=>({id:p.id,song_id:p.song_id,title:p.title,state:p.state,mix_state:p.mix_state,master_state:p.master_state,created_at:p.created_at,
 on_hold:p.on_hold,sources:p.on_hold?[]:filesFor(p.source_manifest)});

export async function memberSongStaffQueue(q,mode,{view='active',offset=0}={}){
 if(!['active','history'].includes(view)||!Number.isSafeInteger(offset)||offset<0||offset>100000)throw err(400,'Invalid work queue view.');
 if(!validMode(mode))throw err(503,'Member production queue unavailable.');
 const rows=await q`SELECT p.id,p.song_id,d.title,p.state,p.created_at,p.source_manifest,m.state mix_state,a.state master_state,
    EXISTS(SELECT 1 FROM quick_master_subscription_holds h WHERE h.mode=c.mode AND h.stripe_subscription_id=c.stripe_subscription_id) AS on_hold
   FROM mix_master_member_projects p
   JOIN mix_master_song_drafts d ON d.id=p.song_id AND d.mode=p.mode AND d.user_id=p.user_id
   JOIN mix_master_song_claims x ON x.id=p.claim_id AND x.mode=p.mode AND x.user_id=p.user_id AND x.canonical_song_id=p.song_id
   JOIN mix_master_cycles c ON c.id=x.cycle_id AND c.mode=x.mode AND c.user_id=x.user_id
   JOIN mix_master_member_stages m ON m.project_id=p.id AND m.stage='mixing'
   JOIN mix_master_member_stages a ON a.project_id=p.id AND a.stage='mastering'
   WHERE p.mode=${mode} AND d.state='queued'
     AND ((${view}='active' AND p.state IN ('queued','in_progress')) OR (${view}='history' AND p.state='complete'))
   ORDER BY CASE WHEN ${view}='active' THEN extract(epoch from p.created_at) ELSE -extract(epoch from p.created_at) END,p.id
   LIMIT 51 OFFSET ${offset}`;
 return {projects:rows.slice(0,50).map(staffShape),next_offset:rows.length>50&&offset<100000?offset+50:null};
}

export async function lockClaimedProject(q,mode,projectId,{expectedUserId=null}={}){
 if(!validMode(mode)||!validUUID(projectId))throw err(400,'Invalid member project.');
 if(expectedUserId!==null&&(typeof expectedUserId!=='string'||!expectedUserId||expectedUserId.length>160))throw err(404,'Member project not found.');
 const [lookup]=await q`SELECT user_id FROM mix_master_member_projects WHERE id=${projectId} AND mode=${mode}
  AND (${expectedUserId}::text IS NULL OR user_id=${expectedUserId}::text)`;
 if(!lookup)throw err(404,'Member project not found.');
 // Standard lock order: webhook and intake use this exact account lock.
 const [acct]=await q`SELECT user_id FROM quick_master_accounts WHERE mode=${mode} AND user_id=${lookup.user_id} FOR UPDATE`;
 if(!acct)throw err(404,'Member project not found.');
 const [p]=await q`SELECT p.id,p.song_id,d.title,p.state,p.user_id,p.created_at,p.source_manifest,m.state mix_state,a.state master_state,
    EXISTS(SELECT 1 FROM quick_master_subscription_holds h WHERE h.mode=c.mode AND h.stripe_subscription_id=c.stripe_subscription_id) AS on_hold
   FROM mix_master_member_projects p
   JOIN mix_master_song_drafts d ON d.id=p.song_id AND d.mode=p.mode AND d.user_id=p.user_id
   JOIN mix_master_song_claims x ON x.id=p.claim_id AND x.mode=p.mode AND x.user_id=p.user_id AND x.canonical_song_id=p.song_id
   JOIN mix_master_cycles c ON c.id=x.cycle_id AND c.mode=x.mode AND c.user_id=x.user_id
   JOIN mix_master_member_stages m ON m.project_id=p.id AND m.stage='mixing'
   JOIN mix_master_member_stages a ON a.project_id=p.id AND a.stage='mastering'
   WHERE p.id=${projectId} AND p.mode=${mode} AND p.user_id=${lookup.user_id} AND d.state='queued'
   FOR UPDATE OF p,m,a`;
 if(!p)throw err(404,'Member project not found.');
 if(p.on_hold||p.state==='canceled')throw err(409,'This member project is held or canceled.');
 return p;
}

export async function memberSongStaffSource(db,{mode,projectId,fileId,makeStorage}){
 if(!validUUID(fileId))throw err(400,'Invalid source file.');
 return db.begin(async q=>{
  const p=await lockClaimedProject(q,mode,projectId);
  const snapshot=Array.isArray(p.source_manifest)&&p.source_manifest.find(f=>f?.provider==='r2'&&f.id===fileId.toLowerCase());
  if(!snapshot||!publicAudio(snapshot))throw err(404,'Member source not found.');
  const [r]=await q`SELECT id,file_name,file_size FROM mix_master_r2_source_reservations
   WHERE id=${fileId} AND song_id=${p.song_id} AND mode=${mode} AND user_id=${p.user_id}`;
  if(!r||r.file_name!==snapshot.name||Number(r.file_size)!==snapshot.size)throw err(404,'Member source not found.');
  // The adapter re-HEADs the server-derived key and signs GET with If-Match.
  const cap=await makeStorage(mode).presignSourceDownload({songId:p.song_id,fileId:r.id,name:r.file_name,size:Number(r.file_size)},snapshot);
  return {file_id:r.id,url:cap.url,headers:cap.headers,expires_in:120};
 });
}

export async function memberSongStaffStart(db,{mode,projectId,ownerId,action,requestId}){
 if(!validUUID(requestId)||typeof ownerId!=='string'||!ownerId||ownerId.length>160
   ||!['start_mix','start_master'].includes(action))throw err(400,'Invalid stage request.');
 return db.begin(async q=>{
  const p=await lockClaimedProject(q,mode,projectId);
  const [prior]=await q`SELECT action,owner_id FROM mix_master_staff_actions WHERE project_id=${p.id} AND request_id=${requestId}`;
  if(prior){
   if(prior.action!==action||prior.owner_id!==ownerId)throw err(409,'This request key was used for a different stage action.');
   return {project:staffShape(p),replay:true};
  }
  if(!['queued','in_progress'].includes(p.state)||!filesFor(p.source_manifest).length)throw err(409,'Only queued R2 member projects can start.');
  if(action==='start_mix'){
   if(p.mix_state!=='queued'||p.master_state!=='blocked')throw err(409,'The mix is not queued.');
   await q`UPDATE mix_master_member_stages SET state='in_progress' WHERE project_id=${p.id} AND stage='mixing'`;
   p.mix_state='in_progress';
  }else{
   if(p.mix_state!=='approved'||!['queued','blocked'].includes(p.master_state))throw err(409,'An approved mix is required before mastering can start.');
   await q`UPDATE mix_master_member_stages SET state='in_progress' WHERE project_id=${p.id} AND stage='mastering'`;
   p.master_state='in_progress';
  }
  await q`UPDATE mix_master_member_projects SET state='in_progress' WHERE id=${p.id}`;
  p.state='in_progress';
  await q`INSERT INTO mix_master_staff_actions(project_id,request_id,owner_id,action) VALUES(${p.id},${requestId},${ownerId},${action})`;
  return {project:staffShape(p),replay:false};
 });
}
