import {lockClaimedProject} from './member-song-staff-store.mjs';
import {cleanSourceName,maxSourceFileBytes} from './member-r2-storage.mjs';
const uuid=v=>typeof v==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(v);
const fail=(statusCode,message)=>Object.assign(new Error(message),{statusCode});
const getAsset=async(q,project,id)=>{
 if(!uuid(id))throw fail(400,'A valid file ID is required.');
 const [a]=await q`SELECT id,stage,file_name,file_size,state,etag FROM mix_master_delivery_assets
 WHERE project_id=${project} AND id=${id} FOR UPDATE`;
 if(!a)throw fail(404,'That project file is unavailable.');
 return a;
};
const record=(p,a)=>({songId:p.id,fileId:a.id,name:a.file_name,size:Number(a.file_size)});
const uploadAllowed=(p,stage)=>p.state==='in_progress'&&(stage==='mixing'&&p.mix_state==='in_progress'&&p.master_state==='blocked'||
 stage==='mastering'&&p.mix_state==='approved'&&p.master_state==='in_progress');
export async function memberSongDelivery(db,{mode,userId,ownerId,storage,body}){
 const {action,project_id:projectId}=body;
 const ownerAction=['reserve','publish'].includes(action);
 if(!ownerAction&&!['files','download','approve_mix'].includes(action))throw fail(400,'Unknown delivery action.');
 if(ownerAction&&userId!==ownerId)throw fail(403,'Only the studio owner can deliver audio.');
 return db.begin(async q=>{
  const p=await lockClaimedProject(q,mode,projectId,ownerAction?{}:{expectedUserId:userId});
  if(action==='files'){
   const rows=await q`SELECT id,stage,file_name,state FROM mix_master_delivery_assets
     WHERE project_id=${p.id} AND state IN ('published','approved') ORDER BY published_at DESC`;
   return {files:rows.map(x=>({id:x.id,stage:x.stage,name:x.file_name,state:x.state})),mix_state:p.mix_state,master_state:p.master_state};
  }
  if(action==='reserve'){
   const {stage,name,size,request_id:requestId}=body;
   if(!['mixing','mastering'].includes(stage)||!uuid(requestId)||!Number.isInteger(size)||size<1||size>maxSourceFileBytes)throw fail(422,'Invalid delivery reservation.');
   const title=cleanSourceName(name);
   let [a]=await q`SELECT id,stage,file_name,file_size,state FROM mix_master_delivery_assets
    WHERE project_id=${p.id} AND request_id=${requestId}`;
   if(a&&(a.stage!==stage||a.file_name!==title||Number(a.file_size)!==size||a.state==='superseded'))throw fail(409,'This upload request can no longer be used.');
   if(a&&['published','approved'].includes(a.state))return {file_id:a.id,published:true};
   if(!uploadAllowed(p,stage))throw fail(409,'This stage is not ready to receive a delivery.');
   if(!a){
    const [{count}]=await q`SELECT count(*)::int AS count FROM mix_master_delivery_assets WHERE project_id=${p.id}`;
    if(count>=20)throw fail(409,'The delivery file limit was reached.');
    [a]=await q`INSERT INTO mix_master_delivery_assets(project_id,stage,request_id,file_name,file_size)
      VALUES(${p.id},${stage},${requestId},${title},${size}) RETURNING id,stage,file_name,file_size,state`;
   }
   return {file_id:a.id,...await storage.presignUpload(record(p,a))};
  }
  const a=await getAsset(q,p.id,body.file_id);
  if(action==='publish'){
   if(['published','approved'].includes(a.state))return {published:true,replayed:true};
   if(a.state!=='reserved'||!uploadAllowed(p,a.stage))throw fail(409,'This stage cannot publish another delivery.');
   const media=await storage.verifiedSource(record(p,a));
   if(!media)throw fail(422,'Upload this file before publishing it.');
   await q`UPDATE mix_master_delivery_assets SET state='superseded' WHERE project_id=${p.id} AND stage=${a.stage} AND state='published'`;
   await q`UPDATE mix_master_delivery_assets SET state='published',etag=${media.etag},published_at=now() WHERE id=${a.id}`;
   if(a.stage==='mastering'){
    await q`UPDATE mix_master_member_stages SET state='delivered' WHERE project_id=${p.id} AND stage='mastering' AND state='in_progress'`;
    await q`UPDATE mix_master_member_projects SET state='complete' WHERE id=${p.id} AND state='in_progress'`;
   }
   return {published:true};
  }
  if(!['published','approved'].includes(a.state))throw fail(404,'That project file is unavailable.');
  if(action==='download'){
   const snapshot=await storage.verifiedSource(record(p,a));
   if(!snapshot||snapshot.etag!==a.etag)throw fail(409,'That private file could not be verified.');
   return await storage.presignSourceDownload(record(p,a),snapshot);
  }
  if(a.stage!=='mixing')throw fail(409,'Only a mix can be approved.');
  if(a.state==='approved'&&p.mix_state==='approved')return {approved:true,replayed:true};
  if(!uploadAllowed(p,'mixing'))throw fail(409,'This mix is not awaiting approval.');
  await q`UPDATE mix_master_delivery_assets SET state='approved' WHERE id=${a.id} AND state='published'`;
  await q`UPDATE mix_master_member_stages SET state='approved' WHERE project_id=${p.id} AND stage='mixing' AND state='in_progress'`;
  return {approved:true};
 });
}
