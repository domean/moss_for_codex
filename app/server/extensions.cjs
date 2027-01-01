'use strict'
const path=require('node:path')
const {collectPages}=require('./pages.cjs')
const directoryKey=p=>path.resolve(p).toLowerCase()
const text=value=>typeof value==='string'?value:''
function project(bridge,{id,cwd}){
  const thread=id?bridge.threads.get(id):null
  if(id&&!thread)throw Error('请重新打开当前会话。')
  const dir=thread?.cwd||cwd||bridge.defaultCwd
  if(typeof dir!=='string'||!path.isAbsolute(dir)||dir.includes('\0'))throw Error('项目目录无效。')
  if(thread&&cwd&&directoryKey(dir)!==directoryKey(cwd))throw Error('项目已切换，请刷新扩展。')
  return path.resolve(dir)
}
async function listSkills(bridge,cwd,forceReload){
  if(!bridge.ready||!bridge.contract?.skills)throw Error('当前 Codex 未连接或不支持技能列表。')
  const response=await bridge.rpc('skills/list',{cwds:[cwd],forceReload})
  const entry=Array.isArray(response?.data)&&response.data.find(x=>typeof x?.cwd==='string'&&directoryKey(x.cwd)===directoryKey(cwd))
  if(!Array.isArray(entry?.skills)||!Array.isArray(entry.errors))throw Error('未收到当前项目的技能列表，请刷新。')
  const rows=entry.skills.map(s=>{
    if(!text(s?.name)||!text(s.path)||typeof s.enabled!=='boolean')throw Error('技能信息不完整，请检查 Codex 版本。')
    const info=s.interface
    return {name:s.name,path:s.path,enabled:s.enabled,scope:text(s.scope),plugin:text(s.pluginId),
      title:text(info?.displayName)||s.name,short:text(info?.shortDescription)||text(s.shortDescription),
      description:text(s.description),prompt:text(info?.defaultPrompt),
      tools:(Array.isArray(s.dependencies?.tools)?s.dependencies.tools:[]).map(t=>text(t?.value)).filter(Boolean)}
  })
  return {cwd,rows,revision:bridge.skillRevision||0,errors:entry.errors.map(e=>({path:text(e?.path),message:text(e?.message)})),
    canWrite:!!bridge.contract.skillWrite,canUse:!!bridge.contract.skillInput}
}
function exact(rows,ref){
  const matches=rows.filter(s=>s.path===ref.path&&s.name===ref.name)
  if(matches.length!==1)throw Error('技能已变化或不属于当前项目，请移除后重新选择。')
  return matches[0]
}
async function skills(bridge,q){
  const cwd=project(bridge,q)
  if(q.operation==='list')return listSkills(bridge,cwd,q.refresh===true)
  if(q.operation!=='toggle'||!bridge.contract?.skillWrite||typeof q.enabled!=='boolean'||!path.isAbsolute(text(q.path)))
    throw Error('无法修改技能状态。')
  if(bridge.skillWriting)throw Error('正在更新技能，请稍后再试。')
  bridge.skillWriting=true
  try{
    const skill=exact((await listSkills(bridge,cwd,true)).rows,q)
    if(skill.enabled===q.enabled)throw Error('技能状态已变化，请刷新。')
    if(project(bridge,q)!==cwd)throw Error('当前项目已变化。')
    const result=await bridge.rpc('skills/config/write',{path:skill.path,enabled:q.enabled})
    bridge.skillRevision=(bridge.skillRevision||0)+1
    bridge.rev++
    if(result?.effectiveEnabled!==q.enabled)throw Error('技能设置未生效，请刷新并检查共享配置。')
    const after=await listSkills(bridge,cwd,true)
    if(exact(after.rows,q).enabled!==q.enabled)throw Error('已提交设置，当前项目的技能状态尚未更新，请刷新。')
    return after
  }finally{bridge.skillWriting=false}
}
async function checkSkills(bridge,cwd,inputs){
  if(!bridge.contract?.skillInput)throw Error('当前 Codex 不支持原生技能引用。')
  const {rows}=await listSkills(bridge,cwd,true)
  const seen=new Set()
  for(const ref of inputs.filter(input=>input.type==='skill')){
    const skill=exact(rows,ref)
    if(!skill.enabled)throw Error('技能 $'+skill.name+' 已停用，请重新启用或移除引用。')
    if(seen.has(skill.path))throw Error('请移除重复的技能引用。')
    seen.add(skill.path)
  }
}

function pages(fetchPage){return collectPages(fetchPage,{limit:50,maxPages:200})}
function authLink(value){
  let url
  try{url=new URL(value)}catch{return null}
  if(url.username||url.password||!(url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(url.hostname)))return null
  return {origin:url.origin,url:url.href}
}
function loginCompleted(bridge,p){
  const login=bridge.mcpLogin
  if(!login||login.done||p.name!==login.name||p.threadId&&p.threadId!==login.threadId||
    (login.loginId&&p.loginId!==login.loginId)||login.expires<Date.now())return
  if(!login.started){login.early=p;return}
  login.done=true
  login.message=login.name+(p.success?' 授权成功。':' 授权未完成，请检查服务配置或重新登录。')
  bridge.mcpRevision=(bridge.mcpRevision||0)+1
  bridge.rev++
}
async function mcp(bridge,q){
  if(!bridge.ready||!bridge.contract?.mcp)throw Error('当前 Codex 未连接或不支持 MCP 服务列表。')
  const threadId=q.id||undefined
  if(threadId&&!bridge.loaded.has(threadId))throw Error('当前会话没有可用的 MCP 连接。请切换到可编辑的会话或新对话。')
  const params=threadId?{threadId}:{}
  const canReload=!!bridge.contract.mcpReload
  if(q.operation==='reload'){
    if(!canReload||q.confirmed!==true)throw Error('重新加载 MCP 服务需要确认。')
    if(bridge.running.size||bridge.starting.size||bridge.mcpReloading)throw Error('请等待任务结束后再重新加载 MCP 服务。')
    bridge.mcpReloading=true
    try{await bridge.rpc('config/mcpServer/reload',null)}finally{bridge.mcpReloading=false}
  }else if(!['list','login'].includes(q.operation))throw Error('未知 MCP 操作。')
  const servers=await pages(page=>bridge.rpc('mcpServerStatus/list',{...params,...page}))
  const login=bridge.mcpLogin
  const authorizing=login&&!login.done&&Date.now()<login.expires
  if(q.operation==='login'){
    if(!bridge.contract.mcpLogin||q.confirmed!==true)throw Error('无法发起 MCP 授权。')
    if(authorizing)throw Error('已有登录请求，请等待完成。')
    const rows=servers.filter(s=>s.name===q.name&&(s.environmentId||'')===(q.environmentId||''))
    if(rows.length!==1||rows[0].authStatus!=='notLoggedIn')throw Error('服务状态已变化，请刷新。')
    const server=rows[0]
    const active=bridge.mcpLogin={name:server.name,threadId,expires:Date.now()+120000}
    try{
      const reply=await bridge.rpc('mcpServer/oauth/login',{...params,name:server.name,
        ...(server.environmentId?{environmentId:server.environmentId}:{})})
      const link=authLink(reply.authorizationUrl)
      if(!link)throw Error('未收到可安全打开的授权地址。')
      active.loginId=reply.loginId
      active.started=true
      if(active.early){loginCompleted(bridge,active.early);delete active.early}
      return link
    }catch(e){if(bridge.mcpLogin===active)bridge.mcpLogin=null;throw e}
  }
  const rows=servers.map(s=>({
    name:text(s.name),environmentId:text(s.environmentId),title:text(s.serverInfo?.title)||text(s.name),
    description:text(s.serverInfo?.description),version:text(s.serverInfo?.version),
    origin:authLink(s.httpOrigin||s.httpUrl)?.origin||'',plugin:text(s.pluginId),
    status:text(s.runtimeStatus),auth:text(s.authStatus),error:text(s.toolsError),
    tools:Object.entries(s.tools||{}).map(([name,t])=>({name:text(t?.name)||name,description:text(t?.description),schema:t?.inputSchema})),
    resources:Array.isArray(s.resources)?s.resources.length:0
  }))
  return {rows,canReload,canLogin:!!bridge.contract.mcpLogin&&!authorizing,revision:bridge.mcpRevision||0,
    message:login?.threadId===threadId?(login?.message||(authorizing?'等待 '+login.name+' 的浏览器授权。':'')):''}
}
module.exports={skills,checkSkills,mcp,loginCompleted,authLink,project,pages}
