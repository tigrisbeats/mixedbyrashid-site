const endpoint='/api/member-studio-songs';
const owner=new URLSearchParams(location.search).get('view')==='owner';
const panel=document.getElementById('studio-songs');
const root=document.getElementById('studio-songs-list');
const status=document.getElementById('studio-songs-status');
const say=m=>status.textContent=m;
let ready=false;
let busy=false;
const el=(tag,content,cls='')=>{const node=document.createElement(tag);if(cls)node.className=cls;if(content)node.textContent=content;return node;};
const button=(label,fn)=>{const b=el('button',label,'btn secondary');b.type='button';b.onclick=fn;return b;};
async function api(data){
 const r=await fetch(endpoint+(owner?'?view=owner':''),{cache:'no-store',credentials:'same-origin',
  ...(data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})});
 if(!r.ok){const d=await r.json().catch(()=>({}));throw Object.assign(new Error(d.error||'Could not update this Studio song.'),{code:r.status});}
 return r.json();
}
async function run(job,label,rerender=true){
 if(busy)return;busy=true;say(label);
 try{await job();if(rerender)await refreshStudioSongs();say('Done.');}
 catch(e){say(e.message||'Could not update this Studio song. Please try again.');}
 finally{busy=false;}
}
export function studioSongRegistration(sessionId){
 if(!ready||!owner)return null;
 const form=el('form');const title=el('input');title.required=true;title.maxLength=160;title.name='songTitle';title.placeholder='Song title';
 const label=el('label','Song title');label.append(title);
 const attest=el('input');attest.type='checkbox';attest.required=true;
 const proof=el('label','I verified that this song was recorded during this member session.');proof.prepend(attest);
 const submit=el('button','Add included song','btn secondary');submit.type='submit';
 form.append(label,proof,submit);
 form.onsubmit=e=>{e.preventDefault();run(async()=>{await api({action:'register',sessionId,title:title.value,attested:attest.checked});form.reset();},'Verifying song…');};
 return form;
}
async function download(song,f){
 let target=null;
 if(typeof window.showSaveFilePicker==='function'){
  try{target=await window.showSaveFilePicker({suggestedName:f.name});}
  catch(e){if(e.name==='AbortError')return;throw e;}
 }
 const link=await api({action:'download',workId:song.id,fileId:f.id});
 const r=await fetch(link.url,{credentials:'omit',headers:link.headers});
 if(!r.ok)throw Error('The private link expired. Try Download again.');
 if(target&&r.body){
  const destination=await target.createWritable();
  await r.body.pipeTo(destination);
  return;
 }
 const url=URL.createObjectURL(await r.blob());
 const anchor=el('a');anchor.href=url;anchor.download=f.name;document.body.append(anchor);anchor.click();anchor.remove();
 setTimeout(()=>URL.revokeObjectURL(url),60_000);
}
function uploadForm(song,stage){
 const form=el('form');const input=el('input');input.type='file';input.accept='.wav,.wave,.aif,.aiff,.flac,.mp3,.m4a';input.required=true;
 const name=stage==='mix'?'Mix':'Final master';
 const label=el('label',name+' audio file');label.append(input);
 const b=el('button','Upload and publish '+name.toLowerCase(),'btn secondary');b.type='submit';form.append(label,b);
 let attempt=null;
 form.onsubmit=e=>{e.preventDefault();const file=input.files[0];if(!file)return;
  if(!attempt||attempt.file!==file)attempt={file,id:crypto.randomUUID()};
  run(async()=>{
   const reserved=await api({action:'reserve',workId:song.id,stage,name:file.name,size:file.size,requestId:attempt.id});
   if(!reserved.published){
    const r=await fetch(reserved.url,{method:'PUT',body:file,headers:reserved.headers,credentials:'omit'});
    if(!r.ok&&r.status!==412)throw Error('Audio upload failed. Try again.');
    await api({action:'publish',workId:song.id,fileId:reserved.fileId});
   }
  },'Uploading '+name.toLowerCase()+'…');
 };
 return form;
}
async function showSong(song,card){
 const d=await api({action:'files',workId:song.id});card.replaceChildren();
 for(const f of d.files){
  const p=el('p',f.stage==='mix'?f.state==='approved'?'Mix approved: ':'Mix awaiting approval: ':'Final master: ');
  p.append(el('span',f.name),button('Download',()=>run(()=>download(song,f),'Preparing private download…',false)));
  if(!owner&&f.stage==='mix'&&f.state==='published')p.append(button('Approve this mix',()=>{
   if(window.confirm('Approve this mix so mastering can begin?'))run(()=>api({action:'approve_mix',workId:song.id,fileId:f.id}),'Saving mix approval…');
  }));
  card.append(p);
 }
 if(!d.files.length)card.append(el('p','No audio delivered yet.'));
 if(d.canUploadMix&&owner)card.append(uploadForm(song,'mix'));
 if(d.canUploadMaster&&owner)card.append(uploadForm(song,'master'));
}
let expanded=new Set();
export async function refreshStudioSongs(){
 let d;
 try{d=await api();}catch(e){if(e.code===503||e.code===401){ready=false;panel.hidden=true;return;}throw e;}
 ready=true;panel.hidden=false;root.replaceChildren();
 if(!d.songs.length)root.append(el('p','No included songs to show yet.'));
 for(const song of d.songs){
  const card=el('article');card.append(el('h3',song.title));
  const files=el('div');
  card.append(button('View audio and status',()=>{expanded.add(song.id);run(()=>showSong(song,files),'Checking this song…',false);}),files);
  if(expanded.has(song.id))try{await showSong(song,files)}catch(e){files.append(el('p',e.message))}
  root.append(card);
 }
}
