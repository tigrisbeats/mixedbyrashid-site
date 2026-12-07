import {createHash,randomUUID} from 'node:crypto';
import {S3Client,DeleteObjectCommand} from '@aws-sdk/client-s3';
import {masteringRuntimeConfig} from '../lib/mastering-config.mjs';
import {masteringDb} from '../lib/mastering-db.mjs';
import {memberSongMutation} from '../lib/member-song-intake.mjs';
import {memberSongStaffStart,memberSongStaffSource,memberSongStaffQueue} from '../lib/member-song-staff-store.mjs';
import {memberSongDelivery} from '../lib/member-song-delivery.mjs';
import {createMemberR2Storage,r2Config} from '../lib/member-r2-storage.mjs';
const hash='4dd49b73188fd5e63a72cdebdf4b8736ea5da9626af2619f91d8ba6ad60d1e00',expires=1796621148328;
const mode='test',key='qa-private-audio-'+hash.slice(0,12),owner=key+'-owner',outside=key+'-foreign';
const env=k=>Netlify.env.get(k);
const report=(body,status=200)=>Response.json(body,{status,headers:{'cache-control':'no-store'}});
const wav=Buffer.alloc(204);
wav.write('RIFF',0);wav.writeUInt32LE(196,4);wav.write('WAVEfmt ',8);
wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);
wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(160,40);
const assert=(ok)=>{if(!ok)throw new Error('QA invariant failed');};
async function put(cap){
 const r=await fetch(cap.url,{method:'PUT',headers:cap.headers,body:wav});
 assert(r.ok||r.status===412);
}
async function get(cap){
 const r=await fetch(cap.url,{headers:cap.headers});assert(r.ok);
 assert(Buffer.from(await r.arrayBuffer()).equals(wav));
}
export default async req=>{
 const url=new URL(req.url),probe=req.headers.get('x-mbr-qa')||'';
 if(url.hostname!=='deploy-preview-35--mixedbyrashid.netlify.app'||Date.now()>expires||req.method!=='POST'||
  createHash('sha256').update(probe).digest('hex')!==hash||masteringRuntimeConfig().mode!==mode)return report({},404);
 let where='config';
 try{
  const db=masteringDb(mode),cfg=r2Config(mode,env);
  const sources=createMemberR2Storage(cfg), delivery=createMemberR2Storage(cfg,{namespace:'delivery'});
  const callIntake=body=>memberSongMutation(db,{mode,userId:key,body,makeR2Storage:()=>sources});
  const deliver=(userId,body)=>memberSongDelivery(db,{mode,userId,ownerId:owner,storage:delivery,body});
  const step=url.searchParams.get('step');
  if(step==='intake'){
   where='synthetic fixture';
   await db`INSERT INTO quick_master_accounts(mode,user_id) VALUES(${mode},${key}) ON CONFLICT DO NOTHING`;
   await db`INSERT INTO mix_master_cycles(mode,user_id,stripe_subscription_id,stripe_invoice_id,cycle_start,cycle_end,eligible)
    VALUES(${mode},${key},${'sub_'+key},${'in_'+key},now()-interval '1 minute',now()+interval '1 day',true) ON CONFLICT DO NOTHING`;
   where='owner-scoped intake';
   const {body:{draft}}=await callIntake({action:'create_draft',title:'Synthetic WAV delivery QA',request_id:randomUUID()});
   const {body:cap}=await callIntake({action:'reserve_r2_upload',song_id:draft.id,request_id:randomUUID(),name:'Test voice.wav',size:wav.length});
   await put({url:cap.upload_url,headers:cap.headers});
   const id=randomUUID(),r=await callIntake({action:'redeem',song_id:draft.id,request_id:id});
   const replay=await callIntake({action:'redeem',song_id:draft.id,request_id:id});
   assert(r.status===201&&replay.body.project.id===r.body.project.id&&replay.body.replay===true);
   return report({sourceUploaded:true,oneClaimDespiteReplay:true});
  }
  if(step==='clean'){
   where='synthetic files cleanup';
   const assets=await db`SELECT r.song_id,r.id FROM mix_master_r2_source_reservations r WHERE r.mode=${mode} AND r.user_id=${key}`;
   const rows=await db`SELECT a.project_id,a.id FROM mix_master_delivery_assets a JOIN mix_master_member_projects p ON p.id=a.project_id WHERE p.mode=${mode} AND p.user_id=${key}`;
   const client=new S3Client({endpoint:'https://'+cfg.account+'.r2.cloudflarestorage.com',region:'auto',forcePathStyle:true,credentials:{accessKeyId:cfg.accessKeyId,secretAccessKey:cfg.secretAccessKey}});
   for(const k of [...assets.map(x=>'source/v1/test/'+x.song_id+'/'+x.id),...rows.map(x=>'delivery/v1/test/'+x.project_id+'/'+x.id)]){
    await client.send(new DeleteObjectCommand({Bucket:cfg.bucket,Key:k}));
   }
   await db`UPDATE mix_master_cycles SET eligible=false WHERE mode=${mode} AND user_id=${key}`;
   await db`UPDATE mix_master_member_projects SET state='canceled' WHERE mode=${mode} AND user_id=${key}`;
   await db`UPDATE mix_master_song_drafts SET state='discarded' WHERE mode=${mode} AND user_id=${key} AND state='draft'`;
   return report({syntheticObjectsRemoved:true,syntheticTestAccountDisabled:true});
  }
  const project=(await memberSongStaffQueue(db,mode)).projects.find(p=>p.title==='Synthetic WAV delivery QA');
  const [claimed]=await db`SELECT id FROM mix_master_member_projects WHERE mode=${mode} AND user_id=${key} ORDER BY created_at DESC LIMIT 1`;
  assert(claimed);
  const project_id=claimed.id;
  if(step==='mix'){
   where='staff source';
   assert(project&&project.id===project_id);
   const cap=await memberSongStaffSource(db,{mode,projectId:project_id,fileId:project.sources[0].id,makeStorage:()=>sources});await get(cap);
   const stage=async action=>memberSongStaffStart(db,{mode,projectId:project_id,ownerId:owner,action,requestId:randomUUID()});
   let denied=false;try{await stage('start_master')}catch(e){denied=e.statusCode===409;}assert(denied);
   where='publish mix';
   await stage('start_mix');
   const asset=await deliver(owner,{action:'reserve',project_id,stage:'mixing',name:'QA Mix.wav',size:wav.length,request_id:randomUUID()});
   await put(asset);await deliver(owner,{action:'publish',project_id,file_id:asset.file_id});
   where='member file isolation';
   denied=false;try{await deliver(outside,{action:'download',project_id,file_id:asset.file_id});}catch(e){denied=e.statusCode===404;}assert(denied);
   await get(await deliver(key,{action:'download',project_id,file_id:asset.file_id}));
   await deliver(key,{action:'approve_mix',project_id,file_id:asset.file_id});
   await stage('start_master');
   return report({sourceBytesMatched:true,foreignMemberBlocked:true,onlyApprovedMixStartedMastering:true});
  }
  if(step==='final'){
   where='publish final';
   const asset=await deliver(owner,{action:'reserve',project_id,stage:'mastering',name:'QA Final.wav',size:wav.length,request_id:randomUUID()});
   await put(asset);await deliver(owner,{action:'publish',project_id,file_id:asset.file_id});
   await get(await deliver(key,{action:'download',project_id,file_id:asset.file_id}));
   const files=await deliver(key,{action:'files',project_id});
   assert(files.master_state==='delivered'&&files.files.length===2);
   return report({finalBytesMatched:true,bothFilesVisible:true});
  }
  return report({},400);
 }catch(e){return report({ok:false,step:where,code:e?.code||e?.statusCode||e?.name||'unknown',constraint:e?.constraint_name||null},503);}
};
export const config={path:'/api/mbr-delivery-preview-qa'};
