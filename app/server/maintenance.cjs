'use strict'
const fs=require('node:fs'),path=require('node:path')
const {createHash,randomUUID}=require('node:crypto')
const {project}=require('./extensions.cjs')

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const knownMetrics=new Set(['app.requests.in_flight','app.requests.queued','core.threads.live'])
const classification=new Set(['bug','good','bad','other'])
function redact(value){
 return String(value||'').trim()
   .replace(/-----BEGIN [^\r\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\r\n]*PRIVATE KEY-----|$)/gi,'[私钥]')
   .replace(/\b(?:authorization|proxy-authorization|cookie|set-cookie)\s*:[^\r\n]*/gi,'[认证信息]')
   .replace(/(?:["']?(?:\b[\w-]*(?:secret|token|password|api[_-]?key|credential|passwd)|密码|密钥|令牌)["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\r\n,;]*)/gi,'[凭据]')
   .replace(/\b(?:bearer\s+[\w.~+/-]+=*|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{6,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/gi,'[凭据]')
   .replace(/\b(?:https?|wss?|file):\/\/[^\s<>"']+/gi,'[链接]')
   .replace(/(?:[a-z]:[\\/]|\\\\[^\\\s]+\\|\/(?:home|Users|private|mnt|var|tmp|root|opt)\/)[^\r\n"<>|]*/gi,'[路径]')
   .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,'[邮箱]')
   .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g,'[网络地址]')
   .replace(/\b[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b/gi,'[标识]')
   .replace(/\b[A-Za-z0-9_-]{32,}\b/g,'[长标识]')
}
function ticket(value){return {id:randomUUID(),end:Date.now()+120000,value}}
function consume(b,key,q){
 const draft=b[key]
 if(!draft||draft.id!==q.ticket||draft.end<=Date.now()||q.confirmed!==true)throw Error('请重新预览并确认。')
 b[key]=null
 return draft.value
}
function check(b,q){
 if((b.accountEpoch||0)!==q.accountEpoch||b.login||b.settingsChanging||!b.ready)throw Error('账户或连接已变化，请重新打开。')
}
async function diagnostics(b){
 const result=await b.rpc('server/diagnostics',{})
 const gauges={}
 for(const gauge of result.gauges||[]){
   if(knownMetrics.has(gauge.name)&&Number.isSafeInteger(gauge.value))gauges[gauge.name]=gauge.value
 }
 const bytes=result.process?.residentMemoryBytes??result.process?.physicalFootprintBytes
 const memory=Number.isSafeInteger(bytes)?Math.round(bytes/1048576):null
 return {gauges,memory,version:redact(b.version).slice(0,64)}
}
async function feedback(b,q,dir){
 const tools=b.contract.tools
 if(q.operation==='diagnostics'&&tools.diagnostics)return diagnostics(b)
 if(q.operation==='preview'){
   if(!classification.has(q.classification)||typeof q.reason!=='string'||!q.reason.trim()||q.reason.length>4000)
     throw Error('请填写不超过 4000 字的反馈内容。')
   const reason=redact(q.reason)
   const payload={classification:q.classification,reason,includeLogs:false}
   if(q.metrics===true&&tools.diagnostics){
     const data=await diagnostics(b)
     const fields={...data.gauges}
     if(data.memory!=null)fields.resident_mib=data.memory
     payload.tags=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,String(v)]))
   }
   check(b,q)
   b.feedbackDraft=ticket(payload)
   return {ticket:b.feedbackDraft.id,reason,metrics:payload.tags||{},classification:q.classification}
 }
 if(!['save','upload'].includes(q.operation)||!tools[q.operation])throw Error('当前版本不支持此反馈操作。')
 const payload=consume(b,'feedbackDraft',q)
 if(q.operation==='save'){
   const folder=path.join(dir,'feedback')
   fs.mkdirSync(folder,{recursive:true})
   const savePath=path.join(folder,'MOSS-'+randomUUID()+'.zip')
   const result=await b.rpc('feedback/save',{...payload,savePath})
   if(result.savedPath!==savePath||!fs.statSync(savePath).isFile())throw Error('未能核对保存结果。')
   return {savePath}
 }
 try{await b.rpc('feedback/upload',payload)}
 catch{throw Error('未收到提交确认，请核对反馈状态。')}
 return {sent:true}
}
function marketSource(raw){
 const value=typeof raw==='string'?raw.trim():''
 if(!value||value.length>2048||/[\x00-\x1f]/.test(value))throw Error('请输入市场地址或本机绝对路径。')
 if(/^[a-z]:[\\/]/i.test(value)){
   const source=fs.realpathSync(value)
   const manifest=['.agents/plugins/marketplace.json','.claude-plugin/marketplace.json']
     .map(name=>path.join(source,name)).find(file=>fs.existsSync(file))
   if(!manifest||fs.statSync(manifest).size>4194304)throw Error('目录内缺少可读取的市场清单。')
   const resolved=fs.realpathSync(manifest)
   if(path.relative(source,resolved).startsWith('..')||path.isAbsolute(path.relative(source,resolved)))throw Error('清单指向市场目录之外。')
   const contents=JSON.parse(fs.readFileSync(resolved,'utf8'))
   if(!contents?.name||typeof contents.name!=='string'||!Array.isArray(contents.plugins))throw Error('市场清单格式不受支持。')
   return {source,name:contents.name,manifest:digest(contents)}
 }
 let url
 try{url=new URL(value)}catch{throw Error('请提供 HTTPS 仓库地址或本地市场目录。')}
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname==='/')
   throw Error('请输入不含凭据和参数的 HTTPS 仓库地址。')
 return {source:url.href,name:'',manifest:''}
}
function safeSource(value){
 const source=String(value||'')
 if(/^[a-z]:[\\/]|^\\\\\?\\[a-z]:\\/i.test(source))return source.replace(/^\\\\\?\\/,'')
 try{
   const url=new URL(source)
   if(url.username||url.password||url.search||url.hash)return url.origin+'（已隐藏凭据）'
   return url.href
 }catch{return '来源信息受限'}
}
async function markets(b){
 const {config}=await b.rpc('config/read',{includeLayers:true})
 const raw=config?.marketplaces||{}
 // App Server returns an unordered map. Keep the fingerprint independent
 // of map iteration order while still checking every source field.
 const entries=Object.keys(raw).sort().map(name=>[name,raw[name]])
 const rows=entries.map(([name,entry])=>({
   name,source:safeSource(entry.source),git:entry.source_type==='git',ref:entry.ref||'',
   revision:String(entry.last_revision||'').slice(0,12),auto:entry.auto_update===true
 }))
 return {rows,version:digest(entries),enabled:config?.features?.plugins!==false}
}
async function marketplace(b,q){
 const tools=b.contract.tools
 if(!tools.markets)throw Error('当前版本不支持市场管理。')
 const before=await markets(b)
 check(b,q)
 if(q.operation==='markets')return before
 if(q.operation==='planMarket'){
   const op=q.change
   if(!['remove','upgrade','add'].includes(op)||!tools[op])throw Error('当前版本未提供此操作。')
   let fields,name,source,manifest
   if(op==='add'){
     const info=marketSource(q.source)
     source=info.source
     name=info.name
     manifest=info.manifest
     if(name&&before.rows.some(row=>row.name===name))throw Error('已存在同名市场，请先核对来源。')
     const ref=String(q.ref||'').trim()
     if(ref&&(manifest||!/^[a-z0-9][a-z0-9_./-]{0,140}$/i.test(ref)||ref.includes('..')))throw Error('请核对 Git 分支或标签。')
     fields={source,...(ref?{refName:ref}:{})}
   }else{
     const current=before.rows.find(row=>row.name===q.name)
     if(!current||q.version!==before.version)throw Error('市场配置已变化，请刷新。')
     if(op==='upgrade'&&!current.git)throw Error('本地目录无需更新。')
     name=current.name
     source=current.source
     fields={marketplaceName:name}
   }
   b.marketTicket=ticket({op,fields,manifest,version:before.version})
   return {ticket:b.marketTicket.id,name,source,ref:fields.refName||''}
 }
 if(q.operation!=='applyMarket')throw Error('未知市场操作。')
 const {op,fields,manifest,version}=consume(b,'marketTicket',q)
 if(before.version!==version||manifest&&marketSource(fields.source).manifest!==manifest)
   throw Error('市场来源或配置已变化，请重新确认。')
 if(b.pluginChanging||b.skillWriting||b.running.size||b.starting.size||b.remote?.active)throw Error('请等待当前任务或扩展修改完成。')
 b.pluginChanging=true
 try{
   const result=await b.rpc('marketplace/'+op,fields)
   check(b,q)
   if(result.errors?.length)throw Error('市场更新未完成，请检查仓库访问权限。')
   const after=await markets(b)
   const name=op==='add'?result.marketplaceName:fields.marketplaceName
   if(!name||after.rows.some(row=>row.name===name)!==(op!=='remove'))throw Error('市场状态尚未同步，请刷新核对。')
   b.skillRevision=(b.skillRevision||0)+1
   b.rev++
   return {...after,name,already:!!result.alreadyAdded}
 }finally{b.pluginChanging=false}
}
async function action(b,q,dir){
 check(b,q)
 if(b.maintenanceBusy)throw Error('请等待上一次维护操作完成。')
 b.maintenanceBusy=true
 try{
   let result
   if(q.section==='feedback')result=await feedback(b,q,dir)
   else if(q.section==='markets')result=await marketplace(b,q)
   else if(q.section==='migration')result=await require('./migration.cjs').action(b,q,dir,project(b,q))
   else throw Error('未知维护操作。')
   check(b,q)
   return result
 }catch(error){
   if(error.code||/https?:\/\/|[a-z]:[\\/]|[\r\n]/i.test(error.message))throw Error('操作未完成，请核对来源和访问权限。')
   throw Error(redact(error.message).slice(0,220))
 }finally{b.maintenanceBusy=false}
}
module.exports={action,redact}
