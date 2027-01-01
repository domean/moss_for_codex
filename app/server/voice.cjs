'use strict'
const path=require('node:path')
const {randomUUID}=require('node:crypto')
const prefix='thread/realtime/'
const maxEvents=384
const maxBytes=3*1024*1024

function transport(bridge){
 const c=bridge.contract
 if(!c?.realtime)return ''
 if(bridge.account?.type==='chatgpt')return c.voiceRTC?'webrtc':''
 return c.voicePCM?'websocket':''
}

function validateAudio(audio){
 if(audio?.sampleRate!==24000||audio.numChannels!==1||typeof audio.data!=='string'||
    !audio.data.length||audio.data.length>128000||audio.data.length%4||
    !/^[a-zA-Z0-9+/]+={0,2}$/.test(audio.data))throw Error('语音分片格式异常。')
 const bytes=Buffer.from(audio.data,'base64')
 if(bytes.length%2||!bytes.length||bytes.toString('base64')!==audio.data||
    (audio.samplesPerChannel!=null&&audio.samplesPerChannel!==bytes.length/2))throw Error('语音采样长度不匹配。')
 return {sampleRate:24000,numChannels:1,data:audio.data,samplesPerChannel:bytes.length/2}
}

class VoiceSession{
 constructor(bridge,query,mode){
   this.bridge=bridge
   this.key=query.key
   this.owner=query.id
   this.epoch=query.accountEpoch
   this.mode=mode
   this.events=[]
   this.bytes=0
   this.next=0
   this.touch()
 }
 touch(){
   clearTimeout(this.timer)
   this.timer=setTimeout(()=>this.stop(),20000)
   this.timer.unref()
 }
 emit(event){
   if(this.stopping||this.ended)return
   this.bytes+=Buffer.byteLength(JSON.stringify(event))
   if(this.events.length>=maxEvents||this.bytes>maxBytes){
     this.events=[]
     this.end('语音接收过慢，已断开连接。')
     return
   }
   this.events.push(event)
   this.wake?.()
 }
 end(message){
   if(this.ended||this.stopping)return
   this.ended=true
   this.events.push({type:'end',message})
   this.wake?.()
   this.release()
 }
 release(){
   if(this.releasing)return this.releasing
   this.releasing=this.cleanup().catch(()=>{})
   return this.releasing
 }
 async cleanup(){
   const b=this.bridge
   if(this.opening)await this.opening.catch(()=>{})
   if(!this.threadId||b.stopped)return
   const params={threadId:this.threadId}
   if(this.sent&&!this.closed)await b.rpc(prefix+'stop',params).catch(()=>{})
   await b.rpc('thread/unsubscribe',params).catch(()=>{})
 }
 stop(){
   this.stopping=true
   this.wake?.()
   clearTimeout(this.timer)
   if(this.bridge.voice===this)this.bridge.voice=null
   return this.release()
 }
 async open(cwd,sdp){
   const {thread}=await this.bridge.rpc('thread/start',{
     cwd,sandbox:'read-only',approvalPolicy:'never',ephemeral:true
   })
   this.threadId=thread?.id
   if(!this.threadId||!thread.ephemeral)throw Error('当前版本无法建立临时语音会话。')
   if(this.stopping||this.ended)return
   const transport=this.mode==='webrtc'?{type:'webrtc',sdp}:{type:'websocket'}
   this.sent=true
   await this.bridge.rpc(prefix+'start',{
     threadId:this.threadId,outputModality:'audio',transport,voiceSessionId:randomUUID(),
     includeStartupContext:false,clientManagedHandoffs:true,
     prompt:'请进行语音对话，跟随用户的语言简短回答。不要委派后台任务或执行命令。'
   })
 }
 async poll(){
   if(this.wake)throw Error('上次语音接收尚未完成。')
   if(!this.events.length&&!this.stopping){
     await new Promise(resolve=>{
       const timer=setTimeout(resolve,1500)
       this.wake=()=>{clearTimeout(timer);resolve()}
     })
     this.wake=null
   }
   if(this.stopping)return {events:[{type:'end'}]}
   const events=this.events
   this.events=[]
   this.bytes=0
   if(this.ended)this.stop()
   return {events}
 }
 async append(query){
   if(this.mode!=='websocket'||!this.started||this.ended||this.stopping)throw Error('语音连接尚未就绪。')
   if(this.writing||query.sequence!==this.next)throw Error('语音顺序中断，请重新连接。')
   const audio=validateAudio(query.audio)
   this.writing=true
   try{
     await this.bridge.rpc(prefix+'appendAudio',{threadId:this.threadId,audio})
     this.next++
     return {next:this.next}
   }catch(error){
     this.end('音频发送中断。')
     throw error
   }finally{this.writing=false}
 }
 notify(name,p){
   if(this.ended||this.stopping||!this.threadId||p.threadId!==this.threadId)return
   if(name==='error'){
     const auth=/api key|auth|login|unauthorized|401|403/i.test(p.message)
     return this.end(auth?'当前账号无法使用实时语音，请检查登录状态和语音权限。':'实时语音连接失败，请检查网络和服务可用性。')
   }
   if(name==='closed'){
     this.closed=true
     return this.end('语音连接已结束。')
   }
   if(name==='sdp'&&this.mode==='webrtc'&&typeof p.sdp==='string'){
     this.emit({type:'answer',sdp:p.sdp})
   }
   if(name==='started'&&!this.started){
     this.started=true
     this.emit({type:'started'})
   }
   if(!this.started)return
   if(name==='itemAdded'&&p.item?.type==='input_audio_buffer.speech_started')this.emit({type:'interrupt'})
   if(name==='outputAudio/delta'&&this.mode==='websocket'){
     try{this.emit({type:'audio',audio:validateAudio(p.audio),item:p.audio.itemId||''})}
     catch{this.end('收到无法播放的音频。')}
   }
   // Flat and item-level notifications describe the same segments.
   if((name==='transcript/delta'||name==='transcript/done')&&['user','assistant'].includes(p.role)){
     const done=name==='transcript/done',text=done?p.text:p.delta
     if(typeof text==='string'&&text)this.emit({type:'transcript',role:p.role,text,done})
   }
 }
}

async function settings(b,q){
 const writing=q.operation==='setVoice'
 if(!b.ready||b.settingsChanging||b.login||b.voiceChanging||b.voice)
   throw Error('请先结束语音并等待账户连接完成。')
 if(!b.contract?.voiceRead||b.account?.type!=='chatgpt')throw Error('请使用支持音色选择的 ChatGPT 账户。')
 function checkAccount(){
   if((b.accountEpoch||0)!==q.accountEpoch)throw Error('账户已变化，请重新读取。')
 }
 checkAccount()
 b.voiceChanging=true
 try{
   const {selected,voices}=await b.rpc('account/voiceSettings/read')
   checkAccount()
   if(typeof selected!=='string'||!Array.isArray(voices))throw Error('音色设置暂不可用。')
   const choices=voices.filter(v=>typeof v?.voice==='string'&&v.voice&&typeof v.name==='string')
     .map(v=>({value:v.voice,name:v.name,description:typeof v.description==='string'?v.description:''}))
   if(!choices.length)throw Error('此账户暂无可选音色。')
   if(!writing)return {selected,choices}
   if(q.confirmed!==true||!b.contract.voiceWrite||selected!==q.previous||!choices.some(v=>v.value===q.value))
     throw Error('音色设置已变化或未经确认，请重新读取。')
   if(selected!==q.value)await b.rpc('account/voiceSettings/write',{voice:q.value})
   checkAccount()
   return {selected:q.value,choices}
 }finally{b.voiceChanging=false}
}

async function action(b,q){
 const mode=transport(b)
 if(['readVoice','setVoice'].includes(q.operation))return settings(b,q)
 if(q.operation==='voices'){
   if(!b.contract?.voiceList)throw Error('当前版本无法读取音色。')
   const {voices}=await b.rpc(prefix+'listVoices',{})
   return {voices}
 }
 if(typeof q.key!=='string'||!/^[a-f0-9-]{36}$/i.test(q.key))throw Error('语音会话标识无效。')
 const current=b.voice
 if(q.operation==='stop'){
   if(current?.key===q.key)await current.stop()
   return {}
 }
 if(!b.ready||b.settingsChanging||b.login||q.accountEpoch!==(b.accountEpoch||0))throw Error('连接或账户已变化，请重新开始。')
 if(q.operation==='start'){
   if(!mode||mode!==q.mode||q.confirmed!==true)throw Error('请确认实时语音连接方式。')
   if(current||b.voiceChanging)throw Error('请先结束当前语音或等待音色设置完成。')
   if(typeof q.id!=='string')throw Error('会话编号无效。')
   const owner=q.id&&b.threads.get(q.id)
   if(q.id&&(!owner||owner.readOnly||owner.archived||!b.loaded.has(q.id)))throw Error('请先打开可编辑的会话。')
   if(mode==='webrtc'&&(typeof q.sdp!=='string'||q.sdp.length>65536||!q.sdp.startsWith('v=0')||!/^m=audio /m.test(q.sdp)))
     throw Error('语音连接参数无效。')
   const cwd=owner?.cwd||q.cwd||b.defaultCwd
   if(typeof cwd!=='string'||!path.isAbsolute(cwd))throw Error('请选择有效的工作目录。')
   const active=b.voice=new VoiceSession(b,q,mode)
   try{
     active.opening=active.open(cwd,q.sdp)
     await active.opening
     if(active.stopping)throw Error('语音连接已取消。')
     return {mode}
   }catch(error){
     active.stop()
     throw Error('无法建立语音会话，请核对登录状态和服务可用性。')
   }
 }
 if(!current||current.key!==q.key||current.owner!==q.id||current.epoch!==q.accountEpoch)
   throw Error('语音会话已结束。')
 current.touch()
 if(q.operation==='poll')return current.poll()
 if(q.operation==='append')return current.append(q)
 throw Error('未知语音操作。')
}
module.exports={action,transport}
