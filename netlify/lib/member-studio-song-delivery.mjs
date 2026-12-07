import {createHash} from 'node:crypto';
import {cleanSourceName,maxSourceFileBytes} from './member-r2-storage.mjs';

const invalid=(statusCode,message)=>Object.assign(new Error(message),{statusCode});
const uuid=x=>typeof x==='string'&&/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(x);
const stages=['mix','master'];
const visible=new Set(['published','approved']);
const uploadActions=new Set(['reserve','publish']);
const normalizedTitle=x=>{
 if(typeof x!=='string'||/[\p{Cc}\p{Cf}]/u.test(x))throw invalid(422,'Enter a valid song title.');
 const title=x.normalize('NFKC').trim().replace(/\s+/gu,' ');
 if(!title||Buffer.byteLength(title)>160)throw invalid(422,'Enter a shorter song title.');
 return title;
};
const object=(p,f)=>({songId:p.id,fileId:f.id,name:f.file_name,size:Number(f.file_size)});
const ready=(files,stage)=>stage==='mix'?!files.some(f=>f.stage==='mix'&&f.state==='approved')
 :files.some(f=>f.stage==='mix'&&f.state==='approved')&&!files.some(f=>f.stage==='master'&&f.state==='published');

export async function registerStudioSong(db,{ownerId,sessionId,title,attested}={}){
 if(!ownerId)throw invalid(403,'Only the studio owner can verify recorded songs.');
 if(!uuid(sessionId)||attested!==true)throw invalid(422,'Confirm the song was recorded at this completed session.');
 title=normalizedTitle(title);
 const songId=createHash('sha256').update(title.toLocaleLowerCase('en-US')).digest('hex');
 return db.begin(async q=>{
  const [session]=await q`SELECT member_id FROM member_studio_requests
   WHERE id=${sessionId}::uuid AND status='completed' AND completed_at IS NOT NULL
    AND calendar_verified_at IS NOT NULL AND calendar_event_id IS NOT NULL FOR UPDATE`;
  if(!session)throw invalid(409,'Only a verified, completed member session can include a song.');
  const memberId=session.member_id;
  const [prior]=await q`SELECT id,title,session_id FROM member_studio_song_work WHERE member_id=${memberId} AND song_id=${songId}`;
  if(prior){
   if(prior.session_id!==sessionId)throw invalid(409,'This member already has that song title. Use a distinct title for a different recording.');
   return {id:prior.id,title:prior.title,replayed:true};
  }
  await q`INSERT INTO member_studio_verified_roster(session_id,member_id,song_id,verified_by)
   VALUES(${sessionId},${memberId},${songId},${ownerId}) ON CONFLICT(session_id,song_id) DO NOTHING`;
  const [claimed]=await q`INSERT INTO member_studio_song_claims(session_id,member_id,song_id)
   VALUES(${sessionId},${memberId},${songId}) ON CONFLICT(member_id,song_id) DO NOTHING RETURNING session_id`;
  if(!claimed)throw invalid(409,'This member already has an included pair for that recording.');
  const [work]=await q`INSERT INTO member_studio_song_work(session_id,member_id,song_id,title)
   VALUES(${sessionId},${memberId},${songId},${title}) RETURNING id,title`;
  return work;
 });
}

export async function listStudioSongs(db,{userId,owner=false}){
 if(!userId)throw invalid(401,'Sign in to view your songs.');
 return db.begin(async q=>{
  const rows=owner
   ?await q`SELECT id,session_id,title,member_id FROM member_studio_song_work ORDER BY created_at DESC LIMIT 100`
   :await q`SELECT id,session_id,title FROM member_studio_song_work WHERE member_id=${userId} ORDER BY created_at DESC LIMIT 100`;
  return {songs:rows};
 });
}

export async function studioSongFiles(db,{userId,owner=false,storage,body}){
 if(!userId)throw invalid(401,'Sign in to view your songs.');
 const {action,workId}=body;
 if(!uuid(workId))throw invalid(422,'Invalid song identifier.');
 if(!['files','download','approve_mix','reserve','publish'].includes(action))throw invalid(400,'Unknown Studio action.');
 if(uploadActions.has(action)&&!owner)throw invalid(403,'Only the studio owner can deliver files.');
 return db.begin(async q=>{
  const [p]=await q`SELECT w.id,w.member_id FROM member_studio_song_work w
   JOIN member_studio_requests s ON s.id=w.session_id AND s.member_id=w.member_id
   WHERE w.id=${workId}::uuid AND s.status='completed' FOR UPDATE OF w`;
  if(!p||(!owner&&p.member_id!==userId))throw invalid(404,'Studio song not found.');
  if(action==='approve_mix'&&p.member_id!==userId)throw invalid(403,'Only the member can approve their mix.');
  const active=await q`SELECT id,stage,file_name,state FROM member_studio_song_files
   WHERE work_id=${p.id} AND state IN ('published','approved') ORDER BY published_at DESC`;
  if(action==='files')return {files:active.map(x=>({id:x.id,stage:x.stage,name:x.file_name,state:x.state})),canUploadMix:owner&&ready(active,'mix'),canUploadMaster:owner&&ready(active,'master')};
  if(action==='reserve'){
   const {stage,requestId,name,size}=body;
   if(!stages.includes(stage)||!uuid(requestId)||!Number.isSafeInteger(size)||size<1||size>maxSourceFileBytes)throw invalid(422,'Invalid audio file.');
   const title=cleanSourceName(name);
   let [f]=await q`SELECT id,stage,file_name,file_size,state FROM member_studio_song_files WHERE work_id=${p.id} AND request_id=${requestId}`;
   if(f&&(f.stage!==stage||f.file_name!==title||Number(f.file_size)!==size||f.state==='superseded'))throw invalid(409,'This file request cannot be reused.');
   if(f&&visible.has(f.state))return {fileId:f.id,published:true};
   if(!ready(active,stage))throw invalid(409,'This stage is not open. The member must approve the mix before mastering.');
   if(!f){
    const [{count}]=await q`SELECT count(*)::int AS count FROM member_studio_song_files WHERE work_id=${p.id}`;
    if(count>=20)throw invalid(409,'This song has reached its upload limit.');
    [f]=await q`INSERT INTO member_studio_song_files(work_id,stage,request_id,file_name,file_size)
      VALUES(${p.id},${stage},${requestId},${title},${size}) RETURNING id,file_name,file_size`;
   }
   return {fileId:f.id,...await storage.presignUpload(object(p,f))};
  }
  if(!uuid(body.fileId))throw invalid(422,'Invalid file identifier.');
  const [f]=await q`SELECT id,stage,file_name,file_size,state,etag FROM member_studio_song_files WHERE work_id=${p.id} AND id=${body.fileId}::uuid`;
  if(!f)throw invalid(404,'Studio song file not found.');
  if(action==='publish'){
   if(visible.has(f.state))return {published:true,replayed:true};
   if(f.state!=='reserved'||!ready(active,f.stage))throw invalid(409,'This delivery is no longer available.');
   const stored=await storage.verifiedSource(object(p,f));
   if(!stored)throw invalid(422,'Upload and verify the file before publishing.');
   await q`UPDATE member_studio_song_files SET state='superseded' WHERE work_id=${p.id} AND stage=${f.stage} AND state='published'`;
   await q`UPDATE member_studio_song_files SET state='published',etag=${stored.etag},published_at=now() WHERE id=${f.id}`;
   return {published:true};
  }
  if(!visible.has(f.state))throw invalid(404,'Studio song file not found.');
  if(action==='download'){
   const snapshot=await storage.verifiedSource(object(p,f));
   if(!snapshot||snapshot.etag!==f.etag)throw invalid(409,'The saved private file could not be verified.');
   return storage.presignSourceDownload(object(p,f),snapshot);
  }
  if(f.stage!=='mix')throw invalid(409,'Only a mix can be approved.');
  if(f.state==='approved')return {approved:true,replayed:true};
  await q`UPDATE member_studio_song_files SET state='approved',approved_at=now() WHERE id=${f.id} AND state='published'`;
  return {approved:true};
 });
}
