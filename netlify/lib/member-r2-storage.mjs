import {GetObjectCommand,HeadObjectCommand,PutObjectCommand,S3Client} from '@aws-sdk/client-s3';
import {getSignedUrl} from '@aws-sdk/s3-request-presigner';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const audioExtension=/\.(wav|wave|aif|aiff|flac|mp3|m4a)$/i;
export const maxSourceFileBytes=2_000_000_000;
export const maxProjectSourceBytes=5_000_000_000;
export const maxSourceFiles=128;
export const r2UploadTtlSeconds=600;

const invalid=()=>Object.assign(new Error('Invalid audio source.'),{statusCode:422});
const unavailable=()=>Object.assign(new Error('Membership audio storage is unavailable.'),{statusCode:503});

export function cleanSourceName(value){
 if(typeof value!=='string'||/[\p{Cc}\p{Cf}/\\]/u.test(value))throw invalid();
 const name=value.trim().normalize('NFC');
 if(!name||Buffer.byteLength(name)>180||!audioExtension.test(name))throw invalid();
 return name;
}

export function r2Config(mode,get){
 if(!['test','live'].includes(mode))throw unavailable();
 const prefix='MIX_MASTER_'+mode.toUpperCase()+'_R2_';
 const read=(name)=>String(get(prefix+name)||'').trim();
 const [account,bucket,accessKeyId,secretAccessKey]=['ACCOUNT_ID','BUCKET','ACCESS_KEY_ID','SECRET_ACCESS_KEY'].map(read);
 if(!/^[a-f0-9]{32}$/i.test(account)||!/^mixedbyrashid-member-(preview|live)[a-z0-9-]*$/.test(bucket)
   ||!bucket.startsWith('mixedbyrashid-member-'+(mode==='live'?'live':'preview'))
   ||!accessKeyId||!secretAccessKey)throw unavailable();
 return {mode,account,bucket,accessKeyId,secretAccessKey};
}

function keyFor(mode,namespace,songId,fileId){
 if(!UUID.test(songId||'')||!UUID.test(fileId||''))throw invalid();
 return namespace+'/v1/'+mode+'/'+songId.toLowerCase()+'/'+fileId.toLowerCase();
}

function fileInfo(mode,namespace,record){
 if(!Number.isSafeInteger(record?.size)||record.size<1||record.size>maxSourceFileBytes)throw invalid();
 return {
  key:keyFor(mode,namespace,record.songId,record.fileId),
  name:cleanSourceName(record.name),
  size:record.size,
 };
}

export function createMemberR2Storage(cfg,{client,sign=getSignedUrl,namespace='source'}={}){
 if(!['source','delivery','studio-delivery'].includes(namespace))throw unavailable();
 const {mode,account,bucket,accessKeyId,secretAccessKey}=cfg;
 const s3=client||new S3Client({
  endpoint:'https://'+account+'.r2.cloudflarestorage.com',region:'auto',forcePathStyle:true,
  credentials:{accessKeyId,secretAccessKey},requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED',
 });
 return {
  // Caller must first reserve this server-generated file ID and size against
  // the exact member and their unsubmitted draft, under a transaction lock.
  async presignUpload(record){
   const {key,size}=fileInfo(mode,namespace,record);
   const cmd=new PutObjectCommand({Bucket:bucket,Key:key,ContentLength:size,ContentType:'application/octet-stream',IfNoneMatch:'*'});
   const url=await sign(s3,cmd,{
    expiresIn:r2UploadTtlSeconds,
    signableHeaders:new Set(['content-type','content-length','if-none-match']),
   });
   return {url,headers:{'content-type':'application/octet-stream','if-none-match':'*'},expires_in:r2UploadTtlSeconds};
  },
  async verifiedSource(record){
   const {key,name,size}=fileInfo(mode,namespace,record);
   let head;
   try{head=await s3.send(new HeadObjectCommand({Bucket:bucket,Key:key}));}
   catch(e){if(e?.$metadata?.httpStatusCode===404)return null;throw unavailable();}
   if(head.ContentLength!==size||typeof head.ETag!=='string'||!/^"[a-f0-9]{32}"$/i.test(head.ETag))throw invalid();
   return {id:record.fileId,name,size,key,etag:head.ETag,provider:'r2'};
  },
  // Caller must authorize this exact snapshot against the queued project before signing.
  async presignSourceDownload(record,snapshot){
   const {key,name,size}=fileInfo(mode,namespace,record);
   if(snapshot?.key!==key||snapshot?.id!==record.fileId||snapshot?.size!==size||!/^"[a-f0-9]{32}"$/i.test(snapshot?.etag||''))throw invalid();
   const head=await this.verifiedSource(record);
   if(!head||head.etag!==snapshot.etag)throw invalid();
   const attr=encodeURIComponent(name).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16));
   return sign(s3,new GetObjectCommand({Bucket:bucket,Key:key,IfMatch:snapshot.etag,
    ResponseContentDisposition:"attachment; filename*=UTF-8''"+attr,ResponseContentType:'application/octet-stream'}),
    {expiresIn:120,signableHeaders:new Set(['if-match'])}).then(url=>({url,headers:{'if-match':snapshot.etag}}));
  },
 };
}
