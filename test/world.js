// Simulated rooms for rooms.test.js. Real bridge.js, peerjs.min.js, sync.js, movie.js, words.js, app.js in separate vm contexts; fake clock, DOM, network, signalling server, mpv.
const vm=require('vm'),fs=require('fs'),cp=require('child_process')
const R=require('path').join(__dirname,'..')
// REVISION=<commit> runs the tests against older code.
const src=f=>process.env.REVISION?cp.execFileSync('git',['-C',R,'show',process.env.REVISION+':src/'+f],{encoding:'utf8'}):fs.readFileSync(R+'/src/'+f,'utf8')
class World{
  constructor(){this.t=1000;this.q=[];this.n=0;this.pages=[];this.server=new Server(this);this.pcs=new Map();this.blocked=new Set()}
  at(d,fn,every){const e={at:this.t+Math.max(0,d),fn,every,n:++this.n,id:this.n};this.q.push(e);return e.id}
  clear(id){this.q=this.q.filter(e=>e.id!==id)}
  async run(ms){const end=this.t+ms;for(;;){let b=null;for(const e of this.q)if(!b||e.at<b.at||(e.at===b.at&&e.n<b.n))b=e;if(!b||b.at>end)break
    this.t=Math.max(this.t,b.at);if(b.every){b.at=this.t+b.every;b.n=++this.n}else this.q.splice(this.q.indexOf(b),1)
    try{b.fn()}catch(e){this.err(e)};await new Promise(setImmediate)}this.t=end}
  err(e){this.errors=this.errors||[];this.errors.push(`${(this.t/1000).toFixed(1)} ${e.stack.split('\n').slice(0,3).join(' | ')}`)}
  path(a,b){return a.online&&b.online&&!this.blocked.has([a.name,b.name].sort().join())}
}
class Server{constructor(w){this.w=w;this.c=new Map();this.queue=new Map();w.at(0,()=>this.prune(),1000)}
  open(ws,id,token){if(!ws.page.online){this.w.at(4000,()=>ws.fail());return}
    const old=this.c.get(id);if(old&&old.token!==token){this.w.at(50,()=>{ws.onopen?.();ws.recv({type:'ID-TAKEN',payload:{msg:'taken'}})});return}
    this.c.set(id,{ws,token,beat:this.w.t});ws.id=id;this.w.at(60,()=>{ws.readyState=1;ws.onopen?.();ws.recv({type:'OPEN'});for(const m of this.queue.get(id)?.m||[])ws.recv(m);this.queue.delete(id)})}
  msg(ws,m){const c=this.c.get(ws.id);if(!c||c.ws!==ws||!ws.page.online)return;c.beat=this.w.t;if(m.type==='HEARTBEAT')return;m.src=ws.id
    this.w.at(40,()=>{const d=this.c.get(m.dst);if(d)d.ws.recv(m);else{if(!this.queue.has(m.dst))this.queue.set(m.dst,{at:this.w.t,m:[]});this.queue.get(m.dst).m.push(m)}})}
  gone(ws){const c=this.c.get(ws.id);if(c&&c.ws===ws)this.c.delete(ws.id)}
  prune(){for(const[id,c]of this.c)if(this.w.t-c.beat>60000)this.c.delete(id)
    for(const[id,q]of this.queue)if(this.w.t-q.at>=5000){for(const s of new Set(q.m.map(m=>m.src)))this.c.get(s)?.ws.recv({type:'EXPIRE',src:id,dst:s});this.queue.delete(id)}}
}
function makeWS(w,page){return class{constructor(url){const u=new URL(url.replace(/\s/g,''));this.page=page;this.readyState=0;page.ws=this;w.server.open(this,u.searchParams.get('id'),u.searchParams.get('token'))}
  send(s){w.server.msg(this,JSON.parse(s))}
  recv(m){if(page.online)w.at(40,()=>this.readyState<2&&this.onmessage?.({data:JSON.stringify(m)}))}
  fail(){if(this.readyState>1)return;this.readyState=3;this.onclose?.({})}
  close(){this.readyState=3;w.server.gone(this)}}}
function makePC(w,page){let N=0;const PC=class{
  constructor(c){this.pid=page.name+'#'+(++N)+'.'+w.n;this.page=page;this.signalingState='stable';this.iceConnectionState='new';this.connectionState='new';this.senders=[];w.pcs.set(this.pid,this);page.pcs.add(this)}
  createDataChannel(l){return this.dc={label:l,readyState:'connecting',bufferedAmount:0,out:[],L:{},addEventListener(n,f){this.L[n]=f},send:d=>this._send(d),pc:this}}
  addTrack(t,s){const x={track:t,stream:s,async replaceTrack(n){if(x.closed)throw Object.assign(Error('closed'),{name:'InvalidStateError'});x.track=n}};this.senders.push(x);return x}
  getSenders(){return this.senders} async getStats(){return new Map()}
  async createOffer(){return{type:'offer',sdp:this.pid}} async createAnswer(){return{type:'answer',sdp:this.pid}}
  async setLocalDescription(d){this.ld=d;this._try()} async setRemoteDescription(d){this.other=w.pcs.get(d.sdp);if(this.other&&this.other.senders.length){const st=new page.ctx.MediaStream(this.other.senders.map(s=>s.track));st.from=this.other;w.at(1,()=>{this.ontrack?.({streams:[st]})})}this._try()}
  async addIceCandidate(){}
  _try(){const o=this.other;if(!o||o.other!==this||!this.ld||!o.ld||this.up)return;this.up=o.up=true;this.down=w.t
    this.timer=w.at(200,()=>this._tick(),500);this._tick()}
  _tick(){const o=this.other;if(this.dead||o.dead){w.clear(this.timer);return}
    if(w.path(this.page,o.page)){this.down=w.t;for(const p of[this,o])if(p.iceConnectionState!=='connected'){p.iceConnectionState=p.connectionState='connected';p.oniceconnectionstatechange?.()}
      if(this.dc||o.dc){for(const[p,q]of[[this,o],[o,this]])if(!p.dc){p.dc=p.createDataChannel(q.dc.label);p.ondatachannel?.({channel:p.dc})}
        for(const p of[this,o])if(p.dc&&p.dc.readyState==='connecting'){p.dc.readyState='open';w.at(40,()=>p.dc.onopen?.())}
        for(const p of[this,o])p._flush()}}
    else{const d=w.t-this.down;for(const p of[this,o]){const s=d>25000?'failed':d>5000?'disconnected':p.iceConnectionState;if(!p.dead&&p.iceConnectionState!==s){p.iceConnectionState=p.connectionState=s;p.oniceconnectionstatechange?.()}}}}
  _send(d){this.dc.out.push(d);this._flush()}
  _flush(){const o=this.other;if(!w.path(this.page,o.page))return;for(const d of this.dc.out.splice(0))w.at(40,()=>{if(!o.dead)o.dc.L.message?.({data:d})})}
  close(){if(this.dead)return;if(this.dc)this._flush2();this.dead=true;this.signalingState='closed';this.senders.forEach(s=>s.closed=true);page.pcs.delete(this);const o=this.other
    if(o&&w.path(this.page,o.page))w.at(45,()=>{if(!o.dead){if(o.dc){o.dc.readyState='closed';o.dc.onclose?.()}}})}
  _flush2(){if(this.other&&this.up)this._flush()}
};return PC}
class El{constructor(page,tag){this.page=page;this.tag=tag;this.kids=[];this.attrs={};this.hidden=false;this.value='';this.style={setProperty(){}};this.dataset={};this.clientWidth=1180;this.clientHeight=760;this.scrollHeight=this.scrollTop=0;this.offsetTop=690;const s=this.cls=new Set();this.classList={add:(...a)=>a.forEach(x=>s.add(x)),remove:(...a)=>a.forEach(x=>s.delete(x)),toggle:(x,f)=>{f=f===undefined?!s.has(x):f;f?s.add(x):s.delete(x)},contains:x=>s.has(x)}}
  set textContent(v){this.kids=[];this.text=String(v)} get textContent(){return (this.text||'')+this.kids.map(k=>typeof k==='string'?k:k.textContent).join('|')}
  append(...k){for(const x of k){this.kids.push(x);if(x instanceof El)x.parent=this;if(this.id==='messages')this.page.say('CHAT '+x.textContent)}}
  replaceChildren(...k){this.kids=k} remove(){if(this.parent)this.parent.kids=this.parent.kids.filter(x=>x!==this)}
  get childElementCount(){return this.kids.length} get firstChild(){return this.kids[0]}
  setAttribute(k,v){this.attrs[k]=String(v)} getAttribute(k){return this.attrs[k]??null}
  querySelector(){return this.sub=this.sub||new El(this.page,'x')} closest(){return null} matches(){return false} 
  getBoundingClientRect(){return{x:0,y:0,width:1180,height:760,left:0,top:0,right:1180,bottom:760}} focus(){} blur(){} addEventListener(n,f){this['on'+n]=f} getContext(){return{fillRect(){}}}
  captureStream(){return new this.page.ctx.MediaStream([new Track('video','black')])} async play(){}}
class Track{constructor(kind,label){this.kind=kind;this.label=label;this.readyState='live';this.enabled=true}stop(){this.readyState='ended'}}
class Mpv{constructor(w,page){Object.assign(this,{w,page,serial:0,loaded:false,pause:true,pos:0,speed:1,seekEnd:0,seekTime:0.15,eof:false,dur:0,last:w.t});w.at(0,()=>this.step(),100)}
  step(){const dt=(this.w.t-this.last)/1000;this.last=this.w.t;if(this.loaded&&!this.pause&&this.w.t>=this.seekEnd){this.pos+=dt*this.speed;if(this.pos>=this.dur){this.pos=this.dur;this.eof=true}}
    this.page.emit('player',{serial:this.serial,loaded:this.loaded,paused:this.pause,pos:this.pos,speed:this.speed,moving:this.w.t<this.seekEnd,eof:this.eof,dropped:0,aspect:0})}
  order({serial,seek,paused,speed}){this.step();this.serial=serial;if(speed!=null)this.speed=speed;if(paused===true)this.pause=true;if(seek!=null){this.pos=seek;this.eof=false;this.seekEnd=this.w.t+this.seekTime*1000}if(paused===false)this.pause=false}}
function page(w,name,opt={}){
  const p={name,w,online:true,pcs:new Set(),out:[],el:{},L:{},tracks:[],gum:opt.gum||50,listeners:{}}
  p.say=s=>{const l=`${(w.t/1000-1).toFixed(1).padStart(6)} ${name}: ${s}`;p.out.push(l);if(w.verbose)console.log(l)}
  p.emit=(n,v)=>(p.L[n]||[]).forEach(f=>f({payload:v}))
  p.mpv=new Mpv(w,p)
  const make=(id)=>{const e=p.el[id]=new El(p,'#'+id);e.id=id;if(id==='people-btn')e.attrs['aria-pressed']='true';if(['room','chat-panel','settings'].includes(id))e.hidden=true;return e}
  const store={name,...opt.store}
  const g={console:{log(){},warn(){},error(){}},URL,URLSearchParams,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,Date,
    performance:{now:()=>w.t},setTimeout:(f,d)=>w.at(d||0,f),setInterval:(f,d)=>w.at(d,f,d),clearTimeout:i=>w.clear(i),clearInterval:i=>w.clear(i),
    requestAnimationFrame:f=>w.at(16,f),localStorage:{getItem:k=>store[k]??null,setItem:(k,v)=>{store[k]=String(v)}},
    crypto:require('crypto').webcrypto,ResizeObserver:class{observe(){}},addEventListener:(n,f)=>{(p.listeners[n]=p.listeners[n]||[]).push(f)},
    devicePixelRatio:1,matchMedia:()=>({addEventListener(){}}),navigator:{userAgent:opt.ua||'Mozilla/5.0 (Macintosh)',language:'en-US',mediaSession:{setActionHandler(){}},
      mediaDevices:{getUserMedia:c=>new Promise(ok=>w.at(c.audio?p.gum:(p.camDelay||p.gum),()=>{const t=new Track(c.audio?'audio':'video',c.audio?'MIC':'CAM');p.tracks.push(t);ok(new ctx.MediaStream([t]))}))}},
    document:{getElementById:id=>p.el[id]||make(id),createElement:t=>new El(p,t),querySelectorAll:()=>[],querySelector:()=>null,body:new El(p,'body'),documentElement:{}},
    AudioContext:class{createMediaStreamDestination(){return{stream:new ctx.MediaStream([new Track('audio','silence')])}}resume(){p.resumed=true}createAnalyser(){p.nodes=(p.nodes||0)+1;return{fftSize:0,getFloatTimeDomainData(){}}}createMediaStreamSource(){p.sources=(p.sources||0)+1;return{connect(){},disconnect(){p.sources--}}}},
    Audio:class extends El{constructor(){super(p,'audio')}},
    MediaStream:class{constructor(t=[]){if(t.some(x=>!x))throw new TypeError("Failed to construct 'MediaStream'");this.t=[...t]}getTracks(){return[...this.t]}getAudioTracks(){return this.t.filter(x=>x.kind==='audio')}getVideoTracks(){return this.t.filter(x=>x.kind==='video')}addTrack(x){this.t.push(x)}removeTrack(x){this.t=this.t.filter(y=>y!==x)}},
    RTCSessionDescription:class{constructor(d){Object.assign(this,d)}},RTCPeerConnection:makePC(w,p),WebSocket:makeWS(w,p),
    fetch:(u)=>new Promise((ok,no)=>w.at(80,()=>p.online?ok({status:200,ok:true,text:async()=>'id'+(++w.n)+'-'+name,json:async()=>({})}):no(new TypeError('Load failed')))),
    location:{hostname:'localhost',protocol:'https:'},
    __TAURI__:{event:{listen:(n,f)=>{(p.L[n]=p.L[n]||[]).push(f)}},core:{invoke:async(c,a)=>{if(c==='order')return p.mpv.order(a);if(c==='relays')return[];if(c==='allow')return true;if(c==='about')return{app:'2',system:'x',cpu:'y'};if(c==='copy'){p.clip=a.text;return}if(c==='close_movie'){p.mpv.loaded=false;return}
      if(c==='choose'){const m=p.pick;Object.assign(p.mpv,{loaded:true,pause:true,pos:0,eof:false,dur:m.duration});return{name:'x',duration:m.duration,video:{codec:'h264',width:1920,height:1080},audio:[],subtitles:[]}}return null}}}}
  g.window=g;g.self=g;g.globalThis=g
  const ctx=p.ctx=vm.createContext(g)
  for(const f of['bridge.js','peerjs.min.js','sync.js','movie.js','words.js','app.js'])vm.runInContext(src(f),ctx,{filename:f})
  p.js=s=>vm.runInContext(s,ctx)
  p.cmd=n=>p.js(`perform('${n}')`)
  p.create=()=>{p.el.name.value=name;p.js(`enter('acid-acre-acts',true)`)}
  p.join=()=>{p.el.name.value=name;p.js(`enter('acid-acre-acts',false)`)}
  p.open=d=>{p.pick={duration:d};p.cmd('open')}
  p.people=()=>p.js(`room?[...room.people.values()].map(x=>x.name+(x.data.open?'':'(not open)')):null`)
  p.room=()=>p.js(`!!room`)
  w.pages.push(p);return p}
process.on('unhandledRejection',e=>{(World.current||{err(){}}).err(e)})
module.exports={World,page}
