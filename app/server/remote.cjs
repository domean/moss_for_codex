'use strict'
const path=require('node:path')
const {randomUUID,createHash}=require('node:crypto')
const {collectPages}=require('./pages.cjs')

const text=(value,n=160)=>typeof value==='string'?value.slice(0,n):''
const signature=object=>createHash('sha256').update(JSON.stringify(object)).digest('hex')
function endpoint(value){
 let url
 try{url=new URL(value)}catch{throw Error('执行服务地址格式无效。')}
 const local=['127.0.0.1','[::1]'].includes(url.hostname)
 if(url.protocol!=='wss:'&&!(url.protocol==='ws:'&&local))
   throw Error('远程连接需要 wss://，仅本机回环地址可使用 ws://。')
 if(url.username||url.password||url.search||url.hash||value.length>2048)
   throw Error('请使用不含凭据、查询参数或片段的服务地址。')
 return url.href
}
function directory(value){
 if(typeof value!=='string'||value.length>2048||/[\x00-\x1f]/.test(value)||
    !/^(?:\/|[a-zA-Z]:[\\/])/.test(value)||value.split(/[\\/]/).includes('..'))
   throw Error('请填写目标设备上的绝对路径。')
 return value
}
function nativePath(uri){
 if(!uri)return ''
 try{
   const url=new URL(uri)
   if(url.protocol!=='file:'||url.host)return ''
   return directory(decodeURIComponent(url.pathname).replace(/^\/([a-zA-Z]:\/)/,'$1'))
 }catch{return ''}
}
function sameDirectory(a,b){
 if(typeof a!=='string'||typeof b!=='string')return false
 const normalize=value=>value.startsWith('/')?path.posix.resolve(value):path.win32.resolve(value).toLowerCase()
 return normalize(a)===normalize(b)
}
const required={status:'status',enable:'toggle',disable:'toggle',pair:'pair',claim:'pair',
 clients:'clients',revoke:'revoke',projects:'projects',inspect:'environment',add:'add',
 run:'tasks',cancel:'tasks',task:'tasks'}
const changing=new Set(['enable','disable','pair','revoke','add','inspect','run','cancel'])
class Remote{
 constructor(b){
   this.b=b
   this.epoch=b.accountEpoch||0
   this.revision=0
   this.targets=new Map()
   this.used=new Set()
 }
 get active(){return !!this.job&&!this.job.done}
 check(){
   if(this.disposed||(this.b.accountEpoch||0)!==this.epoch)throw Error('账户已变化，请重新打开。')
 }
 async rpc(method,params){
   this.check()
   let result
   try{result=await this.b.rpc(method,params)}
   catch(error){
     if(/auth|login|sign.?in|401|403/i.test(error.message))throw Error('账户无权使用此功能，请检查登录和远程权限。')
     if(/not supported|unsupported|not enabled|unknown method/i.test(error.message))
       throw Error('当前服务未启用此功能。')
     // The upstream error may include a URL, pairing code or environment credential.
     throw Error('远程服务未确认操作结果，请刷新状态后核对。')
   }
   this.check()
   return result
 }
 change(){this.revision++;this.b.rev++}
 pages(method,params={}){
   return collectPages(page=>this.rpc(method,{...params,...page}),{maxPages:41})
 }
 host(raw){
   if(!raw?.installationId||!['disabled','connecting','connected','errored'].includes(raw.status))
     throw Error('远程控制状态不可用。')
   const {serverName,status,environmentId,installationId}=raw
   return {name:text(serverName)||'本机',status,environmentId:environmentId||'',
     version:signature([serverName,status,environmentId,installationId])}
 }
 async status(q){
   const host=this.host(await this.rpc('remoteControl/status/read'))
   if(q&&q.version!==host.version)throw Error('主机或连接状态已变化，请刷新后重新确认。')
   return host
 }
 async clients(environmentId){
   const rows=await this.pages('remoteControl/client/list',{environmentId})
   return rows.filter(row=>row?.clientId).map(row=>({
     id:row.clientId,name:text(row.displayName)||text(row.deviceModel)||'未命名设备',
     platform:[row.platform,row.osVersion,row.appVersion].map(v=>text(v,45)).filter(Boolean).join(' · '),
     seen:Number(row.lastSeenAt)||0,version:signature([row.clientId,row.displayName,row.deviceModel,row.platform])
   }))
 }
 async control(q){
   const op=q.operation
   if(op==='status')return this.status()
   const host=await this.status(q)
   if(op==='enable'||op==='disable'){
     if((op==='enable')!==['disabled','errored'].includes(host.status))throw Error('操作与当前主机状态不符。')
     this.pair=null
     return this.host(await this.rpc('remoteControl/'+op))
   }
   const environmentId=host.environmentId
   if(!environmentId||host.status!=='connected')throw Error('请等待远程控制连接成功。')
   if(op==='clients')return {rows:await this.clients(environmentId)}
   if(op==='revoke'){
     const row=(await this.clients(environmentId)).find(item=>item.id===q.client)
     if(!row||row.version!==q.clientVersion)throw Error('设备信息已变化，请刷新。')
     await this.rpc('remoteControl/client/revoke',{environmentId,clientId:row.id})
     return {}
   }
   if(op==='pair'){
     this.pair=null
     const response=await this.rpc('remoteControl/pairing/start',{manualCode:true})
     const {manualPairingCode,pairingCode,expiresAt}=response
     const end=expiresAt<1e12?expiresAt*1000:expiresAt
     if(response.environmentId!==environmentId||!manualPairingCode||!pairingCode||!Number.isFinite(end)||end<=Date.now())
       throw Error('未获得有效的手动配对码。')
     const ticket=randomUUID()
     this.pair={ticket,pairingCode,end,environmentId}
     clearTimeout(this.expiry)
     this.expiry=setTimeout(()=>{this.pair=null},Math.min(end-Date.now(),2147483647))
     this.expiry.unref()
     return {ticket,end,code:manualPairingCode}
   }
   const pair=this.pair
   if(!pair||pair.ticket!==q.ticket||pair.environmentId!==environmentId||pair.end<=Date.now()){
     this.pair=null
     throw Error('配对已过期，请重新生成。')
   }
   const {claimed}=await this.rpc('remoteControl/pairing/status',{pairingCode:pair.pairingCode})
   if(claimed)this.pair=null
   return {claimed:claimed===true}
 }
 async projects(){
   const rows=await this.pages('project/list')
   return {rows:rows.map(row=>({name:text(row.name),roots:(row.roots||[]).map(r=>r.path)
     .filter(p=>typeof p==='string'&&path.isAbsolute(p))}))}
 }
 async inspect(q){
   const environmentId=q.environmentId
   if(typeof environmentId!=='string'||!/^[a-zA-Z0-9][\w.-]{0,95}$/.test(environmentId))throw Error('环境 ID 可使用英文字母、数字、点、下划线和短横线。')
   const known=this.b.remoteLocations?.get(environmentId)
   if(known&&known.epoch!==this.epoch)throw Error('此环境属于先前账户，请重启 MOSS 后重新连接。')
   const status=async()=> (await this.rpc('environment/status',{environmentId})).status
   let current=await status()
   if(q.operation==='add'){
     if(current!=='unknown'||environmentId==='local'||known)throw Error('环境 ID 已在使用，请先检查现有环境。')
     const execServerUrl=endpoint(q.url)
     if(typeof q.token!=='string'||/[\x00-\x20\x7f]/.test(q.token)||q.token.length>8192)throw Error('令牌格式无效。')
     this.b.remoteLocations??=new Map()
     this.b.remoteLocations.set(environmentId,{epoch:this.epoch,host:new URL(execServerUrl).host})
     await this.rpc('environment/add',{environmentId,execServerUrl,connectTimeoutMs:8000,authBearerToken:q.token||undefined})
     current='pending'
   }
   const target={environmentId,status:current,host:this.b.remoteLocations?.get(environmentId)?.host||'',cwd:'',shell:''}
   this.targets.delete(environmentId)
   if(current==='unknown')return target
   const info=await this.rpc('environment/info',{environmentId})
   target.status=await status()
   target.shell=text(info.shell?.name)
   target.cwd=nativePath(info.cwd)
   target.version=signature(target)
   if(target.status==='ready'&&environmentId!=='local')this.targets.set(environmentId,target)
   return target
 }
 result(){
   if(!this.job)return {}
   const {key,environmentId,cwd,state,answer,diff,done}=this.job
   return {key,environmentId,cwd,state,answer,diff,done}
 }
 finish(job,state){
   if(job.done)return
   job.done=true
   job.state=state
   this.change()
   if(job.threadId&&!this.b.stopped)this.b.rpc('thread/unsubscribe',{threadId:job.threadId}).catch(()=>{})
 }
 async run(q){
   if(this.used.has(q.key)){
     if(q.key!==this.job?.key)throw Error('此任务已提交。')
     return this.result()
   }
   if(this.active)throw Error('请等待当前远程任务结束。')
   const target=this.targets.get(q.environmentId)
   if(!target||target.version!==q.version)throw Error('请先检查并确认目标设备。')
   if(typeof q.key!=='string'||!/^[0-9a-f-]{36}$/i.test(q.key)||typeof q.text!=='string'||!q.text.trim()||q.text.length>8000)
     throw Error('请核对任务内容。')
   const environmentId=target.environmentId,cwd=directory(q.cwd)
   const {status}=await this.rpc('environment/status',{environmentId})
   if(status!=='ready')throw Error('目标环境已断开，请重新检查。')
   const environments=[{environmentId,cwd}]
   const job=this.job={key:q.key,environmentId,cwd,state:'正在连接',answer:'',diff:'',done:false}
   this.used.add(q.key)
   this.change()
   try{
     const {thread}=await this.rpc('thread/start',{ephemeral:true,cwd:this.b.defaultCwd,
       environments,sandbox:'read-only',approvalPolicy:'on-request'})
     job.threadId=thread?.id
     const bound=thread?.environments
     if(!job.threadId||!thread.ephemeral||bound?.length!==1||bound[0].environmentId!==environmentId||
        !sameDirectory(bound[0].cwd,cwd))throw Error('远程目录或设备无法核实，任务已取消。')
     if(job.done||job.state!=='正在连接')throw Error('目标连接已变化，请重新检查。')
     const {turn}=await this.rpc('turn/start',{threadId:job.threadId,environments,
       approvalPolicy:'on-request',sandboxPolicy:{type:'readOnly'},input:[{type:'text',text:q.text.trim(),text_elements:[]}]})
     if(!turn?.id||job.turnId&&job.turnId!==turn.id)throw Error('无法核对远程任务编号。')
     job.turnId=turn.id
     if(!job.done)job.state='执行中'
     return this.result()
   }catch(e){
     this.finish(job,'连接异常，请核对远端状态')
     throw e
   }
 }
 async cancel(q){
   const job=this.job
   if(!this.active||!job.turnId||job.key!==q.key)throw Error('当前任务已变化。')
   await this.rpc('turn/interrupt',{threadId:job.threadId,turnId:job.turnId})
   if(!job.done)job.state='等待停止'
   return this.result()
 }
 notify(method,p){
   if(method==='remoteControl/status/changed'){
     if(p.status!=='connected')this.pair=null
     this.change()
     return true
   }
   const job=this.job
   if(!job?.threadId||job.threadId!==p.threadId)return false
   const turn=p.turnId||p.turn?.id
   if(job.done||turn&&job.turnId&&job.turnId!==turn)return true
   if(turn)job.turnId=turn
   if(method==='item/agentMessage/delta')job.answer=(job.answer+text(p.delta,80000)).slice(-80000)
   if(method==='item/completed'&&p.item?.type==='agentMessage'&&p.item.text)job.answer=text(p.item.text,80000)
   if(method==='turn/diff/updated')job.diff=text(p.diff,180000)
   if(method==='thread/environment/disconnected'&&p.environmentId===job.environmentId){
     this.targets.delete(job.environmentId)
     job.state='设备已断开，等待服务确认'
   }
   if(method==='turn/completed'){
     const label={completed:'已完成',interrupted:'已停止',failed:'执行失败'}
     this.finish(job,label[p.turn.status]||'已结束')
   }
   return true
 }
 disconnect(){
   this.disposed=true
   clearTimeout(this.expiry)
   this.pair=null
   if(this.active)this.finish(this.job,'连接中断，请核对远端状态')
 }
 async action(q){
   const op=q.operation
   if(!Object.hasOwn(required,op)||!this.b.contract?.remote?.[required[op]])throw Error('此版本未提供该远程功能。')
   if(q.accountEpoch!==this.epoch)throw Error('账户已切换，请重新打开。')
   if(op==='task')return this.result()
   if(!this.b.ready||this.b.settingsChanging||this.b.login||this.busy)throw Error('请等待连接或上一次操作完成。')
   if(changing.has(op)&&q.confirmed!==true)throw Error('请先确认远程操作。')
   this.busy=true
   try{
     if(op==='projects')return await this.projects()
     if(op==='inspect'||op==='add')return await this.inspect(q)
     if(op==='run')return await this.run(q)
     if(op==='cancel')return await this.cancel(q)
     return await this.control(q)
   }finally{this.busy=false}
 }
}
function action(b,q){
 b.remote??=new Remote(b)
 return b.remote.action(q)
}
module.exports={action}
