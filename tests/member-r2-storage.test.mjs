import test from 'node:test';
import assert from 'node:assert/strict';
import {createMemberR2Storage,cleanSourceName,r2Config,maxSourceFileBytes} from '../netlify/lib/member-r2-storage.mjs';

const cfg={mode:'test',account:'f'.repeat(32),bucket:'mixedbyrashid-member-preview-private',accessKeyId:'test-key',secretAccessKey:'test-secret'};
const file={songId:'33a2249f-6670-47df-8ae4-ca87f2a03641',fileId:'63d287ce-94c3-42c4-9deb-35efdb1ea16e',name:'Main vocal.wav',size:256};
const etag='"'+'c'.repeat(32)+'"';

test('preview only reads its dedicated credentials and rejects a live bucket',()=>{
 const values={ACCOUNT_ID:cfg.account,BUCKET:cfg.bucket,ACCESS_KEY_ID:cfg.accessKeyId,SECRET_ACCESS_KEY:cfg.secretAccessKey};
 assert.deepEqual(r2Config('test',key=>values[key.replace('MIX_MASTER_TEST_R2_','')]),cfg);
 assert.throws(()=>r2Config('test',key=>key.endsWith('BUCKET')?'mixedbyrashid-member-live-private':values[key.replace('MIX_MASTER_TEST_R2_','')]),{statusCode:503});
});
test('presigned upload binds exact path and size and forbids overwrite',async()=>{
 const storage=createMemberR2Storage(cfg);
 const data=await storage.presignUpload(file);
 const url=new URL(data.url);
 assert.equal(url.origin,'https://'+cfg.account+'.r2.cloudflarestorage.com');
 assert.equal(url.pathname,'/'+cfg.bucket+'/source/v1/test/'+file.songId+'/'+file.fileId);
 const signed=url.searchParams.get('X-Amz-SignedHeaders').split(';');
 for(const header of ['content-length','content-type','if-none-match'])assert(signed.includes(header));
 assert.equal(url.searchParams.get('X-Amz-Expires'),'600');
 assert.equal(data.headers['if-none-match'],'*');
 await assert.rejects(()=>storage.presignUpload({...file,size:maxSourceFileBytes+1}),{statusCode:422});
 await assert.rejects(()=>storage.presignUpload({...file,fileId:'../refund'}),{statusCode:422});
});
test('only exact provider-confirmed immutable manifests can be downloaded',async()=>{
 let head={ETag:etag,ContentLength:256};const calls=[];
 const storage=createMemberR2Storage(cfg,{client:{send:async()=>head},sign:async(_,command,opts)=>{calls.push({command,opts});return 'https://example.test';}});
 const snapshot=await storage.verifiedSource(file);
 assert.equal(snapshot.provider,'r2');assert.equal(snapshot.size,256);
 assert.equal((await storage.presignSourceDownload(file,snapshot)).headers['if-match'],etag);
 assert.equal(calls[0].command.input.IfMatch,etag);
 assert.equal(calls[0].opts.expiresIn,120);
 await assert.rejects(()=>storage.presignSourceDownload({...file,fileId:file.songId},snapshot),{statusCode:422});
 head={...head,ContentLength:255};
 await assert.rejects(()=>storage.verifiedSource(file),{statusCode:422});
 assert.throws(()=>cleanSourceName('../scan.wav'),{statusCode:422});
});
