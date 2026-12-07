import {assertDropboxReady,dropboxRpc,ensureDropboxFolder,createDropboxFileRequest} from './dropbox.mjs';
import {DROPBOX_PLUS_FILE_REQUEST_MAX_BYTES,PROJECT_UPLOAD_LIMIT_BYTES} from './storage-rules.mjs';

export function resolveSongIntakeConfig(values={}){
 const mode=values.context==='production'?'live':values.context==='deploy-preview'?'test':null;
 const enabled=Boolean(mode&&values.enabled==='true'&&values.staffReady==='true'&&values.storageVerified==='true');
 const provider=values.provider==='r2'?'r2':'dropbox';
 return {mode,enabled:enabled&&(mode!=='live'||provider==='r2'),provider};
}
export function memberSongConfig(){
 const env=k=>Netlify.env.get(k);
 const context=env('CONTEXT')||env('PORTAL_CONTEXT');
 const mode=context==='production'?'live':context==='deploy-preview'?'test':null;
 const prefix=mode==='test'?'MIX_MASTER_TEST_':'MIX_MASTER_LIVE_';
 return resolveSongIntakeConfig({context,enabled:env(prefix+'INTAKE_ENABLED'),staffReady:env(prefix+'STAFF_WORKFLOW_VERIFIED'),storageVerified:env(prefix+'STORAGE_VERIFIED'),provider:env(prefix+'STORAGE_PROVIDER')});
}
function trustedProviderURL(value){
 try{
  const url=new URL(value);
  return url.protocol==='https:'&&['www.dropbox.com','dropbox.com'].includes(url.hostname)
    &&!url.username&&!url.password&&!url.port&&url.pathname.startsWith('/request/')?url.href:null;
 }catch{return null;}
}
export function verifySourceManifest(entries,{songFolder}){
 if(!Array.isArray(entries)||typeof songFolder!=='string'||!songFolder.startsWith('/'))throw new Error('Private storage not verified.');
 const files=[];let bytes=0;
 for(const e of entries){
  if(e?.['.tag']!=='file')continue;
  const path=String(e.path_lower||''),name=String(e.name||'').slice(0,255);
  if(!path.startsWith(songFolder.toLowerCase()+'/')||path.slice(songFolder.length+1).includes('/'))throw new Error('Untrusted audio path.');
  if(!/\.(wav|wave|aif|aiff|flac|mp3|m4a)$/i.test(name))continue;
  if(!/^id:[A-Za-z0-9_-]+$/.test(e.id||'')||!/^[a-f0-9]+$/i.test(e.rev||'')
    ||!Number.isSafeInteger(e.size)||e.size<1||e.size>DROPBOX_PLUS_FILE_REQUEST_MAX_BYTES){
    throw Object.assign(new Error('An uploaded audio file cannot be accepted.'),{statusCode:422});
  }
  bytes+=e.size;
  if(bytes>PROJECT_UPLOAD_LIMIT_BYTES||files.length>=128)throw Object.assign(new Error('Source files exceed the project limit.'),{statusCode:422});
  files.push({id:e.id,revision:e.rev,name,size:e.size,...(/^[0-9a-f]{64}$/.test(e.content_hash||'')?{hash:e.content_hash}:{})});
 }
 if(!files.length)throw Object.assign(new Error('Upload at least one supported audio file before submitting the song.'),{statusCode:422});
 return files;
}
async function explicitSandboxToken(fetchImpl){
 // Never fall back to generic Dropbox credentials in a deploy preview.
 const env=k=>String(Netlify.env.get(k)||'').trim();
 const appKey=env('MIX_MASTER_TEST_DROPBOX_APP_KEY'),appSecret=env('MIX_MASTER_TEST_DROPBOX_APP_SECRET'),refresh=env('MIX_MASTER_TEST_DROPBOX_REFRESH_TOKEN');
 if(!appKey||!appSecret||!refresh||refresh===env('DROPBOX_REFRESH_TOKEN'))throw Object.assign(new Error('Dedicated preview storage credentials are missing.'),{statusCode:503});
 const response=await fetchImpl('https://api.dropboxapi.com/oauth2/token',{method:'POST',headers:{Authorization:'Basic '+Buffer.from(appKey+':'+appSecret).toString('base64'),'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:refresh})});
 if(!response.ok)throw new Error('Private preview storage authorization failed.');
 const {access_token:token}=await response.json();
 if(!token)throw new Error('Private preview storage unavailable.');
 return token;
}
export function memberSongStorage(mode,fetchImpl=fetch){
 if(!['test','live'].includes(mode))throw Object.assign(new Error('Private membership storage is unavailable.'),{statusCode:503});
 if(mode==='live')assertDropboxReady();
 const opts=async()=>({fetchImpl,...(mode==='test'?{accessToken:await explicitSandboxToken(fetchImpl)}:{})});
 const base='/MixedByRashid Member Intake',namespace=base+'/'+mode;
 const pathFor=songId=>namespace+'/'+songId+'/Source';
 return {
  async open(songId){
   const options=await opts(),destination=pathFor(songId);
   for(const path of [base,namespace,namespace+'/'+songId,destination])await ensureDropboxFolder(path,options);
   // Retry recovery: use the already-created capability if DB commit failed
   // after Dropbox accepted the request. Neither these capabilities nor the
   // provider's project path are supplied by the browser.
   let page=await dropboxRpc('file_requests/list_v2',{limit:100},options),match;
   for(let count=0;count<8;count++){
    match=page.file_requests?.find(r=>r.is_open&&r.destination?.toLowerCase()===destination.toLowerCase());
    if(match||!page.has_more)break;
    if(count===7)throw new Error('Private upload request list needs reconciliation.');
    page=await dropboxRpc('file_requests/list/continue',{cursor:page.cursor},options);
   }
   const result=match||await createDropboxFileRequest({title:'Membership song source upload',destination,description:'Send audio stems for your member song draft.'},options);
   const url=trustedProviderURL(result.url);
   if(!url||!result.id)throw new Error('Private provider did not return an upload capability.');
   return {id:result.id,url};
  },
  async sources(songId){
   const songFolder=pathFor(songId);
   const res=await dropboxRpc('files/list_folder',{path:songFolder,recursive:false,include_deleted:false,limit:129},await opts());
   if(res.has_more)throw Object.assign(new Error('Source folder has too many uploaded entries.'),{statusCode:422});
   return verifySourceManifest(res.entries,{songFolder});
  },
  async close(requestId){
   await dropboxRpc('file_requests/update',{id:requestId,open:false},await opts());
  },
 };
}
