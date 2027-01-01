'use strict'
const fs=require('node:fs'),path=require('node:path')
const {randomUUID,createHash}=require('node:crypto')
const {setTimeout:delay}=require('node:timers/promises')

// Limit restoration to project outputs whose location is known in this protocol.
const kinds={
 AGENTS_MD:['项目说明','AGENTS.md'],
 SKILLS:['技能','.agents/skills'],
 COMMANDS:['命令转技能','.agents/skills'],
 SUBAGENTS:['子代理','.codex/agents'],
 HOOKS:['自动钩子','.codex/hooks.json'],
 MCP_SERVER_CONFIG:['MCP 服务','.codex/config.toml']
}
const inputs=['CLAUDE.md','.mcp.json','.claude/CLAUDE.md','.claude/skills','.claude/commands',
 '.claude/agents','.claude/settings.json','.claude/settings.local.json']
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const outputs=types=>[...new Set(types.map(type=>kinds[type][1]))].sort()
function location(root,key){
 const parts=key.split('/')
 if(parts.some(part=>!part||part==='.'||part==='..'||/[:\\\0]/.test(part)))throw Error('迁移路径无效。')
 let current=root
 for(const part of parts){
   current=path.join(current,part)
   const stat=fs.lstatSync(current,{throwIfNoEntry:false})
   if(stat?.isSymbolicLink()||stat?.isFile()&&stat.nlink>1)throw Error('配置中含有链接，请先手动核对。')
 }
 return current
}
function snapshot(root,paths){
 const files=Object.create(null)
 let count=0,size=0
 function read(key){
   const file=location(root,key),stat=fs.lstatSync(file,{throwIfNoEntry:false})
   if(!stat)return
   if(++count>2000||key.split('/').length>30)throw Error('迁移内容过多，请缩小项目范围。')
   if(stat.isDirectory()){
     for(const child of fs.readdirSync(file).sort())read(key+'/'+child)
     return
   }
   if(!stat.isFile()||(size+=stat.size)>16*1024*1024)throw Error('迁移仅支持合计 16 MB 以内的普通文件。')
   files[key]=fs.readFileSync(file).toString('base64')
 }
 for(const item of paths)read(item)
 return files
}
function atomic(file,data){
 fs.mkdirSync(path.dirname(file),{recursive:true})
 const temporary=file+'.'+randomUUID()+'.tmp'
 try{
   fs.writeFileSync(temporary,data,{flag:'wx',mode:0o600})
   fs.renameSync(temporary,file)
 }finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary)}
}
function documents(file){
 if(!fs.existsSync(file))return null
 const data=JSON.parse(fs.readFileSync(file,'utf8'))
 if(!Array.isArray(data.types)||!data.types.length||data.types.some(type=>!Object.hasOwn(kinds,type))||
   !data.before||typeof data.before!=='object'||!data.version||
   data.integrity!==digest([data.types,data.before,data.version]))throw Error('迁移备份格式异常，请检查本机备份。')
 return data
}
function safeKeys(paths,files){
 for(const name of Object.keys(files)){
   if(!paths.some(key=>name===key||(['.codex/agents','.agents/skills'].includes(key)&&name.startsWith(key+'/'))))
     throw Error('恢复路径超出迁移范围。')
 }
}
function changes(before,after){
 return [...new Set([...Object.keys(before),...Object.keys(after)])].filter(key=>before[key]!==after[key])
}
function rewrite(root,from,to){
 for(const key of changes(from,to)){
   const file=location(root,key)
   if(to[key]===undefined)fs.unlinkSync(file)
   else atomic(file,Buffer.from(to[key],'base64'))
 }
}
function compatible(file,root){
 const data=documents(file)
 if(!data)return {available:false}
 const paths=outputs(data.types)
 const current=snapshot(root,paths)
 safeKeys(paths,data.before)
 return {available:digest(current)===data.after,version:data.version,count:data.count,created:data.created}
}
function restore(file,root,q){
 const data=documents(file)
 if(!data||q.confirmed!==true||q.version!==data.version)throw Error('请重新确认恢复点。')
 const paths=outputs(data.types),current=snapshot(root,paths)
 if(digest(current)!==data.after)throw Error('迁移后的文件已修改，无法自动恢复。')
 safeKeys(paths,data.before)
 try{
   rewrite(root,current,data.before)
   if(digest(snapshot(root,paths))!==digest(data.before))throw Error('恢复结果无法验证。')
 }catch(error){
   rewrite(root,snapshot(root,paths),current)
   throw error
 }
 fs.unlinkSync(file)
 return {restored:true,count:data.count}
}
async function detect(b,root){
 const before=digest(snapshot(root,inputs))
 const result=await b.rpc('externalAgentConfig/detect',{cwds:[root],includeHome:false,maxSessions:0})
 if(!Array.isArray(result.items))throw Error('未收到迁移清单。')
 const items=result.items.filter(item=>Object.hasOwn(kinds,item.itemType)&&
   typeof item.cwd==='string'&&path.resolve(item.cwd).toLowerCase()===root.toLowerCase())
 const types=[...new Set(items.map(item=>item.itemType))]
 if(digest(snapshot(root,inputs))!==before)throw Error('读取期间源文件已变化，请重新检测。')
 const version=digest([root,items,before,snapshot(root,outputs(types))])
 const rows=types.map(type=>{
   const names=[]
   for(const item of items.filter(i=>i.itemType===type)){
     for(const array of Object.values(item.details||{})){
       if(Array.isArray(array))for(const obj of array){
         if(typeof obj?.name==='string')names.push(obj.name.slice(0,100))
       }
     }
   }
   return {type,title:kinds[type][0],target:kinds[type][1],names:names.slice(0,40)}
 })
 return {items,rows,version,excluded:result.items.length-items.length}
}
function storeResult(root,file,pending,record,history){
 const after=snapshot(root,outputs(record.types)),count=changes(record.before,after).length
 const failed=history.failures?.length||0,success=history.successes?.length||0
 if(count)atomic(file,JSON.stringify({...record,count,after:digest(after)}))
 fs.unlinkSync(pending)
 return {count,failed,success}
}
async function completion(b,id){
 const history=await b.rpc('externalAgentConfig/import/readHistories')
 return history.data?.find(item=>item.importId===id)
}
function available(b,q){
 if((b.accountEpoch||0)!==q.accountEpoch||b.running.size||b.starting.size||b.remote?.active||
    b.skillWriting||b.pluginChanging||b.voice||b.settingsChanging||b.terminalJobs?.size)
   throw Error('请等待任务与配置变更完成，核对当前账户后重试。')
 if(q.id&&(b.threads.get(q.id)?.readOnly||b.threads.get(q.id)?.archived))throw Error('请在可编辑会话中迁移。')
}
async function action(b,q,dir,cwd){
 const root=fs.realpathSync(cwd)
 if(path.parse(root).root===root||!fs.statSync(root).isDirectory())throw Error('请选择具体项目目录。')
 const base=path.join(dir,'imports',digest(root.toLowerCase()))
 const writing=['apply','restore'].includes(q.operation)
 if(!writing&&!fs.existsSync(base))return processImport(b,q,root,base)
 fs.mkdirSync(base,{recursive:true})
 const lock=path.join(base,'operation.lock')
 let fd
 try{
   fd=fs.openSync(lock,'wx')
 }catch(error){
   if(error.code==='EEXIST')throw Error('此项目正被另一个窗口处理，请稍后重试。')
   throw error
 }
 b.migrating=writing
 try{
   return await processImport(b,q,root,base)
 }finally{
   b.migrating=false
   fs.closeSync(fd)
   fs.unlinkSync(lock)
 }
}
async function processImport(b,q,root,base){
 const tools=b.contract?.tools||{}
 const file=path.join(base,'previous.json'),pending=path.join(base,'pending.json')
 if(q.operation==='inspect'){
   const record=documents(pending)
   if(record){
     if(!record.importId||!tools.migrate)throw Error('上次迁移结果待核对，请检查本地迁移备份。')
     const result=await completion(b,record.importId)
     if(!result)throw Error('正在等待上次迁移的完成记录，请稍后刷新。')
     if(record.observed!==digest(snapshot(root,outputs(record.types))))
       throw Error('导入中断后文件状态发生变化，请手动核对迁移备份。')
     if(fs.existsSync(pending))storeResult(root,file,pending,record,result)
   }
   return {root,backup:compatible(file,root)}
 }
 if(fs.existsSync(pending))throw Error('项目有未核对的迁移，请刷新状态。')
 if(q.operation==='detect'&&tools.detect){
   const {rows,excluded,version}=await detect(b,root)
   b.importTicket={version,root,expires:Date.now()+180000}
   return {root,rows,excluded,version}
 }
 available(b,q)
 if(q.operation==='restore'){
   const result=restore(file,root,q)
   b.skillRevision=(b.skillRevision||0)+1
   b.rev++
   return result
 }
 if(q.operation!=='apply'||!tools.migrate||q.confirmed!==true)throw Error('请先确认迁移范围。')
 const ticket=b.importTicket
 b.importTicket=null
 if(!ticket||ticket.root!==root||ticket.version!==q.version||ticket.expires<=Date.now())throw Error('请重新检测配置。')
 const {items,version}=await detect(b,root)
 if(ticket.version!==version)throw Error('源或目标文件已变化，请重新检测。')
 if(!Array.isArray(q.types)||!q.types.length||q.types.some(t=>!items.some(item=>item.itemType===t)))
   throw Error('请选择清单中的配置类型。')
 available(b,q)
 const types=[...new Set(q.types)],before=snapshot(root,outputs(types))
 const record={types,before,version:randomUUID(),created:Date.now()}
 record.integrity=digest([types,before,record.version])
 fs.mkdirSync(base,{recursive:true})
 fs.writeFileSync(pending,JSON.stringify(record),{flag:'wx',mode:0o600})
 const migrationItems=items.filter(item=>types.includes(item.itemType))
 try{
   const result=await b.rpc('externalAgentConfig/import',{migrationItems})
   if(!result.importId)throw Error('迁移编号无效。')
   record.importId=result.importId
   atomic(pending,JSON.stringify(record))
 }catch(error){
   if(!record.importId&&!/超时|断开|连接中断|退出/.test(error.message)&&digest(snapshot(root,outputs(types)))===digest(before))fs.unlinkSync(pending)
   throw Error('迁移结果未确认，请检查项目和备份后再继续。')
 }
 for(let n=0;n<25;n++){
   await delay(n===0?100:400)
   const result=await completion(b,record.importId)
   if(result){
     b.skillRevision=(b.skillRevision||0)+1
     b.rev++
     return storeResult(root,file,pending,record,result)
   }
 }
 record.observed=digest(snapshot(root,outputs(types)))
 atomic(pending,JSON.stringify(record))
 return {pending:true}
}
module.exports={action}
