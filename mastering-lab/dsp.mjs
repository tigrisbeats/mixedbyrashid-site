export const presets={
 balanced:{low:1.2,high:1.2,threshold:-20,ratio:1.7,rms:-15.5},
 warm:{low:2.6,high:-1.8,threshold:-22,ratio:1.65,rms:-16.5},
 punch:{low:1.8,high:2.2,threshold:-21,ratio:2.5,rms:-13.5},
 vocal:{low:-.9,high:1.4,mid:2.2,midHz:1900,threshold:-22,ratio:1.9,rms:-15},
 airy:{low:-.55,high:2.8,highHz:6500,mid:-.7,midHz:450,threshold:-18,ratio:1.35,rms:-17},
 bass:{low:2.8,lowHz:105,high:.4,mid:-1.2,midHz:300,threshold:-19,ratio:1.65,rms:-15.5}
};
export function masteringSettings(preset,strength='standard'){
 const p=presets[preset]??presets.balanced;
 const factor=strength==='light'?.55:strength==='strong'?1.35:1;
 const shift=strength==='light'?-1.4:strength==='strong'?1.1:0;
 return {...p,low:p.low*factor,high:p.high*factor,mid:(p.mid??0)*factor,ratio:1+(p.ratio-1)*factor,threshold:p.threshold-shift*.65,rms:p.rms+shift};
}
const amp=d=>10**(d/20);
export const db=x=>20*Math.log10(Math.max(x,1e-10));
export function measure(ch){
 let sq=0,peak=0,n=0;
 for(const c of ch)for(let i=0;i<c.length;i++){const x=Number.isFinite(c[i])?c[i]:0;sq+=x*x;peak=Math.max(peak,Math.abs(x));n++}
 return {rms:Math.sqrt(sq/Math.max(n,1)),peak};
}
export function finish(ch,sr,p){
 const n=ch[0].length, out=ch.map(()=>new Float32Array(n));
 const attack=Math.exp(-1/(sr*.015)),release=Math.exp(-1/(sr*.15)),offset=amp(p.threshold);
 let env=0;
 for(let i=0;i<n;i++){
  let hit=0;for(const c of ch)hit=Math.max(hit,Math.abs(c[i]));
  const a=hit>env?attack:release;env=a*env+(1-a)*hit;
  const g=env>offset?(env/offset)**(1/p.ratio-1):1;
  for(let j=0;j<ch.length;j++)out[j][i]=ch[j][i]*g;
 }
 const m=measure(out), ceiling=amp(-1.2), gain=m.rms>1e-8?Math.min(amp(p.rms)/m.rms,amp(15)):1;
 // A smooth sample-peak ceiling, not a true-peak or LUFS meter.
 const knee=ceiling*.84, span=ceiling-knee;
 for(const c of out)for(let i=0;i<n;i++){
   const v=c[i]*gain,a=Math.abs(v);c[i]=a<=knee?v:Math.sign(v)*(knee+span*Math.tanh((a-knee)/span));
 }
 return out;
}
export function wav(ch,rate){
 const n=ch[0].length, bytes=3, channels=ch.length;
 const buffer=new ArrayBuffer(44+n*channels*bytes+(n*channels*bytes%2));
 const d=new DataView(buffer), str=(off,s)=>{for(let i=0;i<s.length;i++)d.setUint8(off+i,s.charCodeAt(i))};
 str(0,'RIFF');d.setUint32(4,buffer.byteLength-8,true);str(8,'WAVE');str(12,'fmt ');d.setUint32(16,16,true);
 d.setUint16(20,1,true);d.setUint16(22,channels,true);d.setUint32(24,rate,true);d.setUint32(28,rate*channels*bytes,true);
 d.setUint16(32,channels*bytes,true);d.setUint16(34,24,true);str(36,'data');d.setUint32(40,n*channels*bytes,true);
 for(let i=0,k=44;i<n;i++)for(const c of ch){
  const x=Math.max(-1,Math.min(1,c[i]||0)),q=Math.round(x*(x<0?8388608:8388607));d.setUint8(k++,q&255);d.setUint8(k++,(q>>>8)&255);d.setUint8(k++,(q>>>16)&255);
 }
 return buffer;
}
export function wavInfo(buf){
 const d=new DataView(buf), s=(o,n)=>Array.from({length:n},(_,i)=>String.fromCharCode(d.getUint8(o+i))).join('');
 if(d.byteLength<44||s(0,4)!=='RIFF'||s(8,4)!=='WAVE')throw Error('Choose a standard RIFF WAV file.');
 let rate,channels,align,format, data;
 for(let o=12;o+8<=d.byteLength;){
  const tag=s(o,4),n=d.getUint32(o+4,true),p=o+8;if(p+n>d.byteLength)throw Error('This WAV looks incomplete.');
  if(tag==='fmt '&&n>=16){format=d.getUint16(p,true);channels=d.getUint16(p+2,true);rate=d.getUint32(p+4,true);align=d.getUint16(p+12,true)}
  if(tag==='data')data=n;
  if(rate&&data!==undefined)break;
  o=p+n+(n%2);
 }
 if(![1,3,65534].includes(format)||![1,2].includes(channels)||rate<8000||rate>192000||!align||!data)throw Error('Use a mono or stereo PCM or float WAV (8–192 kHz).');
 if(data/align/rate>480||data/align*channels>24000000)throw Error('This mix is too long at its sample rate. Export a shorter mix or use 44.1/48 kHz.');
 return {rate,channels};
}

export function mp3Info(buf){
 const b=new Uint8Array(buf), rates=[44100,48000,32000];
 const hi=[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320], lo=[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
 function header(i){
  if(i+4>b.length||b[i]!==255||(b[i+1]&224)!==224)return null;
  const v=(b[i+1]>>3)&3, layer=(b[i+1]>>1)&3, bit=b[i+2]>>4, step=(b[i+2]>>2)&3;
  if(v===1||layer!==1||bit===0||bit===15||step===3)return null;
  const rate=rates[step]/(v===3?1:v===2?2:4), kb=(v===3?hi:lo)[bit], samples=v===3?1152:576;
  const size=Math.floor(samples/8*kb*1000/rate)+((b[i+2]>>1)&1);
  return {rate,channels:(b[i+3]>>6)===3?1:2,samples,size};
 }
 let start=0;
 if(b.length>=10&&b[0]===73&&b[1]===68&&b[2]===51){
  for(let i=6;i<10;i++)if(b[i]&128)throw Error('This MP3 has an invalid tag.');
  start=10+(b[6]<<21)+(b[7]<<14)+(b[8]<<7)+b[9];
 }
 for(let i=start;i+4<b.length&&i<start+65536;i++){
  const h=header(i), next=h&&header(i+h.size);
  if(!next||next.rate!==h.rate||i+h.size+next.size>b.length)continue;
  let frames=0, channels=h.channels;
  for(let j=i;j+4<=b.length;){
   const frame=header(j);if(!frame||frame.rate!==h.rate||j+frame.size>b.length)break;
   frames+=frame.samples;channels=Math.max(channels,frame.channels);j+=frame.size;
   if(frames>(481*h.rate)||frames*channels>24000000+2*h.rate)throw Error('This MP3 is too long at its sample rate. Choose a shorter file.');
  }
  return {rate:h.rate,channels};
 }
 throw Error('Choose a standard WAV or MP3 file.');
}
export function audioInfo(buf){
 const b=new Uint8Array(buf);
 return b[0]===82&&b[1]===73&&b[2]===70&&b[3]===70 ? wavInfo(buf) : mp3Info(buf);
}
