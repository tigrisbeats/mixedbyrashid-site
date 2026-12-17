import {watchAccess,canExport,authorizeExport} from './access.mjs?v=special-ticket-1';
import {masteringSettings,measure,db,wav,audioInfo,finish} from './dsp.mjs';
const $=id=>document.getElementById(id);
const ids=['file','demo','file-name','render','strength','status','play','original','mastered','seek','time','match','download','save-wav','stats'];
const el=Object.fromEntries(ids.map(id=>[id,$(id)]));
const AC=window.AudioContext||window.webkitAudioContext, OAC=window.OfflineAudioContext||window.webkitOfflineAudioContext;
let exportAttempt=null,exportBusy=false,exportAttempts=new Map(),savedWavUrl;
let mix,master,ctx,nodes=[],gains=[],base=0,cue=0,raf,active=false,busy=false,mode=0,name='',mixStats,masterStats,locked=false;
const arr=b=>Array.from({length:b.numberOfChannels},(_,j)=>b.getChannelData(j));
const label=txt=>el.status.textContent=txt;
const clock=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
const duration=()=>mix?.duration||0;
const pos=()=>active?Math.min(duration(),base+Math.max(0,ctx.currentTime-cue)):base;
function controls(){
 for(const id of ['file','demo'])el[id].disabled=busy||exportBusy;
 for(const r of document.querySelectorAll('[name=preset]'))r.disabled=busy||exportBusy;
 el.render.disabled=busy||exportBusy||!mix;el.strength.disabled=busy||exportBusy;
 for(const id of ['play','seek'])el[id].disabled=busy||!mix;
 for(const id of ['original','mastered','match'])el[id].disabled=busy||!master;
 el.download.disabled=busy||exportBusy||!master||!canExport(exportAttempt);
 el.original.setAttribute('aria-pressed',String(mode===0));el.mastered.setAttribute('aria-pressed',String(mode===1));
}
function show(){const t=pos();if(!locked)el.seek.value=t;el.time.textContent=clock(t)+' / '+clock(duration())}
function halt(t=pos()){for(const n of nodes){n.onended=null;try{n.stop();n.disconnect()}catch{}}for(const g of gains)g.disconnect();nodes=[];gains=[];active=false;base=t;cancelAnimationFrame(raf);el.play.textContent='Play';show()}
function levels(){
 const m=[1,1];
 if(master&&el.match.checked&&mixStats.rms>1e-8&&masterStats.rms>1e-8){
 const quiet=Math.min(mixStats.rms,masterStats.rms);m[0]=quiet/mixStats.rms;m[1]=quiet/masterStats.rms;
 }
 gains.forEach((g,i)=>g.gain.setTargetAtTime(i===mode?m[i]:0,ctx.currentTime,.006));
}
async function play(){
 if(!mix||busy)return;
 try{ctx??=new AC();await ctx.resume();if(active)return;
 if(base>=duration()-.05)base=0;cue=ctx.currentTime+.018;active=true;
 for(const b of [mix,master].filter(Boolean)){const n=ctx.createBufferSource(),g=ctx.createGain();n.buffer=b;g.gain.value=0;n.connect(g).connect(ctx.destination);nodes.push(n);gains.push(g);n.start(cue,base)}
 nodes[0].onended=()=>halt(0);levels();el.play.textContent='Pause';
 const step=()=>{show();if(active)raf=requestAnimationFrame(step)};step();
 }catch{halt();label('Playback didn’t start. Try pressing Play again.')}
}
function forgetDownload(){if(savedWavUrl)URL.revokeObjectURL(savedWavUrl);savedWavUrl=null;el['save-wav'].hidden=true;el['save-wav'].removeAttribute('href');}
function clear(){halt(0);forgetDownload();exportAttempt=null;exportAttempts=new Map();mix=master=mixStats=masterStats=null;mode=0;el.seek.max=1;el['file-name'].textContent='';el.stats.textContent='';show()}
function load(b,filename){
 const stats=measure(arr(b));if(stats.rms<1e-7)throw Error('This audio file is silent. Choose a mix with audible audio.');
 mix=b;mixStats=stats;name=filename;el.seek.max=duration();el['file-name'].textContent=filename+' · '+clock(duration())+' · '+b.sampleRate/1000+' kHz';
 label('Ready. Choose a sound and press Master this mix.');show();
}
el.file.addEventListener('change',async()=>{
 const file=el.file.files[0]; el.file.value=''; if(!file)return;
 clear();busy=true;controls();label('Reading audio on this device…');
 try{
 if(!OAC)throw Error('This browser does not support local audio processing.');
 if(file.size>100000000)throw Error('This file exceeds 100 MB. Choose a smaller file.');
 const raw=await file.arrayBuffer(), info=audioInfo(raw);
 if(info.rate>96000&&window.innerWidth<650)throw Error('On this device, export at 44.1 or 48 kHz for best results.');
 const decoder=new OAC(1,1,info.rate);let audio;
 try{audio=await decoder.decodeAudioData(raw)}catch{throw Error('Couldn’t decode this file. Try a standard WAV or MP3.')}
 if(audio.duration>480||audio.length*audio.numberOfChannels>24000000)throw Error('This mix is too long at its sample rate. Choose a shorter file.');
 if(audio.numberOfChannels>2)throw Error('Choose a mono or stereo audio file.');
 load(audio,file.name);
 }catch(e){label(e instanceof Error?e.message:'Couldn’t read the audio. Try a standard WAV or MP3.')}
 finally{busy=false;controls()}
});
el.demo.addEventListener('click',()=>{
 clear();
 try{if(!OAC)throw Error('This browser does not support local audio processing.');
 const sr=44100,b=new OAC(2,1,sr).createBuffer(2,sr*8,sr);
 for(let j=0;j<2;j++){const a=b.getChannelData(j);let seed=31415+j;
  for(let i=0;i<a.length;i++){const t=i/sr,k=t%.5,h=t%.25,bar=Math.floor(t/2), root=[49,58.27,43.65,51.91][bar%4];seed=(Math.imul(seed,1664525)+1013904223)>>>0;const noise=seed/2147483648-1;
   const kick=.35*Math.sin(2*Math.PI*(51*k+1.9*(1-Math.exp(-k*50))))*Math.exp(-k*21),snare=(Math.floor(t/.5)%2)*noise*.12*Math.exp(-k*25),hat=noise*.032*Math.exp(-h*50),bass=.19*(Math.sin(t*root*2*Math.PI)+.24*Math.sin(t*root*4*Math.PI))*(.66+.34*Math.cos(k*4*Math.PI)),pad=.028*Math.sin(2*Math.PI*t*root*(8+j*.014))*Math.sin(Math.PI*k*2);
   a[i]=(kick+snare+hat+bass+pad)*Math.min(1,(8-t)*14,t*80);
  }}
 load(b,'MixedByRashid demo beat.wav');}catch(e){label(e.message||'Couldn’t generate the demo on this browser.')}controls();
});
el.render.addEventListener('click',async()=>{
 if(!mix||busy||exportBusy)return;
 halt();forgetDownload();busy=true;exportAttempt=null;mode=0;master=null;masterStats=null;el.stats.textContent='';controls();label('Mastering on this device…');
 try{
 const radio=document.querySelector('[name=preset]:checked'),choice=radio.value,strength=el.strength.value,p=masteringSettings(choice,strength),c=new OAC(mix.numberOfChannels,mix.length,mix.sampleRate),src=c.createBufferSource();src.buffer=mix;
 const hp=c.createBiquadFilter(),low=c.createBiquadFilter(),mid=c.createBiquadFilter(),high=c.createBiquadFilter();
 hp.type='highpass';hp.frequency.value=27;hp.Q.value=.707;low.type='lowshelf';low.frequency.value=p.lowHz??155;low.gain.value=p.low;high.type='highshelf';high.frequency.value=p.highHz??3900;high.gain.value=p.high;
 mid.type='peaking';mid.frequency.value=p.midHz??1000;mid.Q.value=.85;mid.gain.value=p.mid;
 src.connect(hp).connect(low).connect(mid).connect(high).connect(c.destination);src.start();
 const filtered=await c.startRendering(), ch=finish(arr(filtered),mix.sampleRate,p);
 ch.forEach((raw,i)=>filtered.copyToChannel(raw,i));master=filtered;masterStats=measure(ch);mode=1;
 const renderKey=choice+':'+strength;
 if(!exportAttempts.has(renderKey))exportAttempts.set(renderKey,{id:null,sent:false});
 exportAttempt=exportAttempts.get(renderKey);
 el.stats.textContent=radio.parentElement.querySelector('b').textContent+' · '+el.strength.selectedOptions[0].text+' · '+db(masterStats.peak).toFixed(1)+' dBFS sample peak · 24-bit WAV';
 label('Master ready. Play and switch between Original and Mastered.');
 }catch{label('Mastering failed. Try a shorter WAV or another browser.')}
 finally{busy=false;controls()}
});
for (const input of [...document.querySelectorAll('[name=preset]'),el.strength]) input.addEventListener('change',()=>{if(master)label('Press Master this mix to apply your new settings. Your previous master is still available.');});
el.play.addEventListener('click',()=>active?halt():play());
['original','mastered'].forEach((id,i)=>el[id].addEventListener('click',()=>{mode=i;controls();levels()}));
el.match.addEventListener('change',levels);
el.seek.addEventListener('pointerdown',()=>{locked=true});
el.seek.addEventListener('input',()=>{const t=+el.seek.value, was=active;halt(t);if(was&&t<duration())play()});
for(const e of ['pointerup','pointercancel','change','blur'])el.seek.addEventListener(e,()=>{locked=false;show()});
el.download.addEventListener('click',async()=>{
 if(!master||exportBusy||!canExport(exportAttempt))return;
 exportBusy=true;controls();label('Preparing your 24-bit WAV…');
 let url;
 try{
  const filename=name.replace(/\.(?:wave?|mp3)$/i,'')+' - MixedByRashid Master.wav';
  url=URL.createObjectURL(new Blob([wav(arr(master),master.sampleRate)],{type:'audio/wav'}));
  exportAttempt.id??=crypto.randomUUID();
  await authorizeExport(exportAttempt);
  forgetDownload();savedWavUrl=url;url=null;
  const a=el['save-wav'];a.href=savedWavUrl;a.download=filename;a.hidden=false;a.click();
  label('Mastered WAV ready. If the download didn’t start, tap Save this WAV again. It won’t use another credit.');
 }catch(e){label(e.message||'Couldn’t download this WAV.')}
 finally{if(url)URL.revokeObjectURL(url);exportBusy=false;controls()}
});
controls();watchAccess(controls);
