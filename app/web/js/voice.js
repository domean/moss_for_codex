'use strict'
;(()=>{
 const panel=$('#voicePanel'),entry=$('#voiceEntry'),status=$('#voiceStatus'),hint=$('#voiceHint')
 const start=$('#voiceStart'),stop=$('#voiceStop'),mute=$('#voiceMute'),cut=$('#voiceCut')
 const options=$('#voiceOptions'),devices=$('#voiceDevices'),insert=$('#voiceInsert')
 const mic=$('#voiceInput'),speaker=$('#voiceOutput'),words=$('#voiceWords'),level=$('#voiceLevel')
 const media=navigator.mediaDevices
 const intro='开始后，麦克风音频将发送到实时语音服务，可能消耗额度。使用独立临时对话，转写可插入草稿。'
 let live=null,rows=[],owner='',epoch=0
 function unavailable(){
   if(!state.ready)return '等待连接 Codex。'
   if(state.meta?.readOnly||state.meta?.archived)return '请先切换到可编辑的会话。'
   if(!state.voiceTransport)return '当前 Codex 版本或账户不支持实时语音。'
   if(!media?.getUserMedia||!globalThis.AudioContext)return '当前环境无法使用麦克风。'
   if(state.voiceTransport==='webrtc'&&!globalThis.RTCPeerConnection)return '当前环境不支持实时通话。'
   return ''
 }
 function sync(){
   if(panel.hidden)return
   if(owner!==id||epoch!==state.accountEpoch){hide();return}
   const reason=unavailable()
   if(live&&reason){finish(live,reason);return}
   start.disabled=!!reason
   if(!live&&reason)hint.textContent=reason
   else if(!live&&status.textContent==='实时语音')hint.textContent=intro
   insert.disabled=input.readOnly||submitting
 }
 function controls(){
   const active=!!live
   entry.setAttribute('aria-expanded',String(!panel.hidden))
   start.hidden=active
   stop.hidden=!active
   mute.hidden=cut.hidden=devices.hidden=level.hidden=!live?.connected
   mute.textContent=live?.muted?'开麦':'静音'
   mute.setAttribute('aria-pressed',String(!!live?.muted))
   if(!active)options.hidden=true
   sync()
 }
 function hide(){
   panel.hidden=true
   if(live)finish(live)
   words.replaceChildren()
   rows=[]
   words.hidden=insert.hidden=true
   controls()
 }
 entry.onclick=()=>{
   if(!panel.hidden)return hide()
   panel.hidden=false
   owner=id
   epoch=state.accountEpoch
   status.textContent='实时语音'
   hint.textContent=intro
   controls()
 }
 $('#voiceHide').onclick=hide
 function transcript({role,text,done}){
   let row=rows.findLast(item=>item.role===role&&!item.done)
   if(!row){
     const last=rows.at(-1)
     if(done&&last?.role===role&&last.text===text)return
     const line=make('div'),content=make('span')
     if(role==='user')line.dataset.user=''
     line.append(make('b',role==='user'?'我':'MOSS'),content)
     words.append(line)
     row={role,text:'',content}
     rows.push(row)
     if(rows.length>120)rows.shift().content.parentNode.remove()
   }
   row.text=(done?text:row.text+text).slice(-16000)
   row.done=done
   row.content.textContent=row.text
   words.hidden=false
   words.scrollTop=words.scrollHeight
   insert.hidden=!rows.some(item=>item.role==='user'&&item.done&&!item.inserted)
 }
 insert.onclick=()=>{
   if(owner!==id||input.readOnly||submitting)return
   const pending=rows.filter(row=>row.role==='user'&&row.done&&!row.inserted)
   const text=pending.map(row=>row.text).join('\n')
   if(!text)return
   const prefix=input.value&&!input.value.endsWith('\n')?'\n':''
   if(input.value.length+prefix.length+text.length>input.maxLength)return warn('语音文字过长，请选取需要的内容复制。')
   input.value+=prefix+text
   for(const row of pending)row.inserted=true
   insert.hidden=true
   input.dispatchEvent(new Event('input',{bubbles:true}))
   input.focus()
 }
 function call(s,operation,fields={}){
   return rpc('voice',{key:s.key,id:s.owner,accountEpoch:s.epoch,operation,...fields})
 }
 function release(stream){
   stream?.getTracks().forEach(track=>track.stop())
 }
 function silence(s){
   if(s.item)s.blocked=s.item
   for(const node of s.sources)node.stop()
   s.sources.clear()
   s.nextTime=0
 }
 function finish(s,message=''){
   if(!s||live!==s)return
   live=null
   clearTimeout(s.deadline)
   clearInterval(s.meter)
   clearTimeout(s.disconnected)
   release(s.stream)
   s.peer?.close()
   silence(s)
   s.output.pause()
   s.output.srcObject=null
   s.capture?.port.close()
   s.context?.close().catch(()=>{})
   s.queue.length=0
   for(const row of rows)row.done=true
   insert.hidden=!rows.some(row=>row.role==='user'&&!row.inserted)
   if(s.requested)call(s,'stop').catch(()=>{})
   status.textContent=message?'语音已停止':'语音已结束'
   hint.textContent=message
   controls()
 }
 function reason(error){
   const errors={
     NotAllowedError:'麦克风访问被拒绝，请检查 Windows 麦克风隐私设置。',
     NotFoundError:'未找到可用麦克风，请连接设备后重试。',
     OverconstrainedError:'所选设备已不可用，请重新选择。',
     NotReadableError:'无法读取麦克风，请检查设备占用。',
     TimeoutError:'语音连接超时，请重新开始。'
   }
   return errors[error.name]||error.message||'语音连接失败。'
 }
 async function acquire(s,deviceId){
   if(window.mossNativeWindow){
     const host=await window.mossNativeWindow('window',{op:'microphone'})
     if(!host.microphone)throw Error('请重启 MOSS 以加载新版麦克风授权。')
   }
   if(s!==live)return
   const stream=await media.getUserMedia({video:false,audio:{echoCancellation:true,noiseSuppression:true,
     channelCount:1,...(deviceId?{deviceId:{exact:deviceId}}:{})}})
   if(s!==live){release(stream);return}
   const track=stream.getAudioTracks()[0]
   if(!track){release(stream);throw Error('没有可用的音频输入。')}
   track.enabled=!s.muted
   let source
   try{
     source=s.context.createMediaStreamSource(stream)
     if(s.sender)await s.sender.replaceTrack(track)
     if(s!==live){release(stream);return}
     source.connect(s.analyser)
     if(s.capture)source.connect(s.capture)
   }catch(error){release(stream);throw error}
   s.source?.disconnect()
   release(s.stream)
   s.stream=stream
   s.source=source
   s.track=track
   s.inputId=deviceId||''
   track.onended=()=>{if(s.track===track)finish(s,'麦克风已断开，请重新连接。')}
 }
 async function listDevices(s){
   if(!media.enumerateDevices)return
   const list=await media.enumerateDevices()
   if(s!==live)return
   for(const [select,kind,selected] of [[mic,'audioinput',s.inputId],[speaker,'audiooutput',s.output.sinkId]]){
     const items=list.filter(d=>d.kind===kind&&d.deviceId&&d.deviceId!=='default')
     select.replaceChildren(new Option('系统默认',''),...items.map((d,i)=>new Option(d.label||'设备 '+(i+1),d.deviceId)))
     select.value=items.some(d=>d.deviceId===selected)?selected:''
   }
   speaker.disabled=!s.output.setSinkId
 }
 devices.onclick=()=>{
   options.hidden=!options.hidden
   if(!options.hidden)listDevices(live).catch(()=>warn('设备列表暂不可用。'))
 }
 media?.addEventListener('devicechange',()=>{
   if(live?.connected)listDevices(live).catch(()=>{})
 })
 mic.onchange=async()=>{
   const s=live
   if(!s||mic.disabled)return
   mic.disabled=true
   try{await acquire(s,mic.value)}
   catch(error){if(live===s)hint.textContent=reason(error)}
   finally{
     mic.disabled=false
     if(live===s)listDevices(s).catch(()=>{})
   }
 }
 speaker.onchange=async()=>{
   const s=live
   if(!s)return
   try{await s.output.setSinkId(speaker.value)}
   catch{if(live===s){speaker.value=s.output.sinkId;hint.textContent='无法切换扬声器，已保留当前输出。'}}
 }
 mute.onclick=()=>{
   if(!live?.track)return
   live.muted=!live.muted
   live.track.enabled=!live.muted
   status.textContent=live.muted?'麦克风已静音':'正在聆听'
   controls()
 }
 cut.onclick=()=>{
   if(!live)return
   silence(live)
   if(live.channel?.readyState==='open'){
     live.output.muted=true
     live.channel.send(JSON.stringify({type:'response.cancel'}))
     live.channel.send(JSON.stringify({type:'output_audio_buffer.clear'}))
   }
 }
 stop.onclick=()=>finish(live)
 async function play(s,stream){
   s.output.srcObject=stream
   try{await s.output.play()}
   catch{finish(s,'无法播放语音，请检查输出设备。')}
 }
 async function prepareRTC(s){
   const peer=s.peer=new RTCPeerConnection()
   s.channel=peer.createDataChannel('oai-events')
   s.channel.onmessage=event=>{
     if(live!==s||!s.output.muted)return
     let type
     try{type=JSON.parse(event.data).type}catch{return}
     if(type==='response.created'||type==='output_audio_buffer.started')s.output.muted=false
   }
   s.sender=peer.addTrack(s.track,s.stream)
   peer.ontrack=event=>{
     if(s===live&&event.track.kind==='audio')void play(s,new MediaStream([event.track]))
   }
   peer.onconnectionstatechange=()=>{
     clearTimeout(s.disconnected)
     if(peer.connectionState==='connected')connected(s)
     if(peer.connectionState==='failed'||peer.connectionState==='closed')finish(s,'语音连接已断开。')
     if(peer.connectionState==='disconnected')s.disconnected=setTimeout(()=>finish(s,'语音网络中断。'),5000)
   }
   await peer.setLocalDescription(await peer.createOffer())
   return peer.localDescription.sdp
 }
 async function flush(s){
   if(s.sending)return
   s.sending=true
   try{
     while(s===live&&s.queue.length){
       const bytes=new Uint8Array(s.queue.shift())
       const data=btoa(String.fromCharCode(...bytes))
       const reply=await call(s,'append',{sequence:s.sequence,audio:{data,numChannels:1,sampleRate:24000,samplesPerChannel:bytes.length/2}})
       if(reply.next!==++s.sequence)throw Error('语音分片响应异常。')
     }
   }catch(error){finish(s,reason(error))}
   finally{s.sending=false}
 }
 async function preparePCM(s){
   if(s.context.sampleRate!==24000||!s.context.audioWorklet)throw Error('当前环境不支持实时音频处理。')
   await s.context.audioWorklet.addModule('js/voice-capture.js')
   if(s!==live)return
   const capture=s.capture=new AudioWorkletNode(s.context,'moss-voice',{channelCount:1,channelCountMode:'explicit',numberOfOutputs:0})
   capture.onprocessorerror=()=>finish(s,'麦克风音频处理失败。')
   capture.port.onmessage=({data})=>{
     if(s!==live||!s.connected||s.muted)return
     if(s.queue.length>=24)return finish(s,'语音上传过慢，请检查连接。')
     s.queue.push(data)
     void flush(s)
   }
   s.source.connect(capture)
   s.destination=s.context.createMediaStreamDestination()
 }
 function outputPCM(s,{audio,item}){
   if(item&&s.blocked===item)return
   const time=Math.max(s.nextTime,s.context.currentTime)
   if(time-s.context.currentTime>12)throw Error('语音播放延迟过长。')
   s.item=item
   if(!s.output.srcObject)void play(s,s.destination.stream)
   const samples=atob(audio.data)
   const buffer=s.context.createBuffer(1,samples.length/2,audio.sampleRate)
   const values=buffer.getChannelData(0)
   for(let i=0;i<values.length;i++){
     const value=samples.charCodeAt(i*2)|(samples.charCodeAt(i*2+1)<<8)
     values[i]=(value<<16>>16)/32768
   }
   const node=s.context.createBufferSource()
   node.buffer=buffer
   node.connect(s.destination)
   node.onended=()=>s.sources.delete(node)
   s.sources.add(node)
   node.start(time)
   s.nextTime=time+buffer.duration
 }
 function connected(s){
   if(live!==s||s.connected)return
   clearTimeout(s.deadline)
   s.connected=true
   status.textContent='正在聆听'
   hint.textContent=''
   controls()
   const samples=new Uint8Array(s.analyser.fftSize)
   s.meter=setInterval(()=>{
     s.analyser.getByteTimeDomainData(samples)
     const peak=samples.reduce((v,n)=>Math.max(v,Math.abs(n-128)),0)
     level.style.setProperty('--level',s.muted?0:Math.min(1,peak/48))
   },100)
 }
 async function listen(s){
   while(s===live){
     const data=await call(s,'poll')
     for(const event of data.events){
       if(live!==s)return
       if(event.type==='end')return finish(s,event.message)
       if(event.type==='answer')await s.peer.setRemoteDescription({type:'answer',sdp:event.sdp})
       if(event.type==='started'&&!s.peer)connected(s)
       if(event.type==='transcript')transcript(event)
       if(event.type==='audio')outputPCM(s,event)
       if(event.type==='interrupt')silence(s)
     }
   }
 }
 start.onclick=async()=>{
   if(live||unavailable())return
   const s=live={key:crypto.randomUUID(),owner:id,epoch:state.accountEpoch,output:new Audio(),
     mode:state.voiceTransport,queue:[],sequence:0,sources:new Set(),nextTime:0}
   status.textContent='正在打开麦克风'
   hint.textContent=''
   controls()
   s.deadline=setTimeout(()=>finish(s,'语音连接超时，请重试。'),20000)
   try{
     s.context=new AudioContext({sampleRate:24000})
     s.analyser=s.context.createAnalyser()
     await s.context.resume()
     await acquire(s)
     if(s!==live)return
     status.textContent='正在连接语音'
     const sdp=s.mode==='webrtc'?await prepareRTC(s):await preparePCM(s)
     if(s!==live)return
     s.requested=true
     await call(s,'start',{mode:s.mode,confirmed:true,cwd,sdp})
     if(s===live)await listen(s)
   }catch(error){finish(s,reason(error))}
 }
 window.mossVoice={sync,end:()=>finish(live)}
 document.addEventListener('moss:conversation',hide)
 document.addEventListener('moss:usage',()=>finish(live))
 document.addEventListener('moss:extensions',()=>finish(live))
 document.addEventListener('visibilitychange',()=>{
   if(document.hidden)finish(live,'窗口已隐藏，麦克风已关闭。')
 })
 window.addEventListener('pagehide',()=>finish(live))
})()
