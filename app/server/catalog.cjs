'use strict'
const {project,pages,authLink}=require('./extensions.cjs')
const {createHash}=require('node:crypto')
const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const strings=list=>Array.isArray(list)?list.filter(s=>typeof s==='string'):[]
const validPluginId=id=>/^[a-zA-Z0-9_-]+@[a-zA-Z0-9_-]+$/.test(id)
function sourceName(source){
  switch(source?.type){
    case 'local':return source.path
    case 'git':return [authLink(source.url)?.origin||'Git',source.path,source.refName,source.sha].filter(Boolean).join(' · ')
    case 'npm':return [source.package,source.version,authLink(source.registry)?.origin].filter(Boolean).join(' · ')
    case 'remote':return '远程目录'
    default:return '来源未知'
  }
}
function selector(row){
  return {pluginName:row.name,...(row.marketplacePath?{marketplacePath:row.marketplacePath}:{remoteMarketplaceName:row.marketplace})}
}
async function inventory(b,cwd,catalog,refresh){
  const c=b.contract
  if(!b.ready||!c?.plugins)throw Error('当前 Codex 不支持插件管理。')
  if(catalog&&!c.pluginCatalog)throw Error('当前版本未提供可安装目录。')
  if((await b.rpc('config/read',{cwd})).config?.features?.plugins===false)throw Error('当前 Codex 配置已关闭插件功能。')
  const result=await b.rpc(catalog?'plugin/list':'plugin/installed',{cwds:[cwd],...(catalog?{forceRefetch:refresh}:{})})
  if(!Array.isArray(result?.marketplaces))throw Error('插件清单格式异常。')
  const rows=[]
  for(const m of result.marketplaces){
    if(!m?.name||!Array.isArray(m.plugins))throw Error('插件来源不完整。')
    for(const s of m.plugins){
      if(!s?.id||!s.name||typeof s.installed!=='boolean'||typeof s.enabled!=='boolean')throw Error('插件信息不完整。')
      if(!catalog&&!s.installed)continue
      const meta=s.interface||{}
      const restricted=!!s.disabledReason||s.installPolicy==='NOT_AVAILABLE'||s.availability&&s.availability!=='AVAILABLE'
      const row={id:s.id,name:s.name,marketplace:m.name,marketplacePath:m.path||'',marketTitle:m.interface?.displayName||m.name,
        title:meta.displayName||s.name,description:meta.longDescription||meta.shortDescription||'',short:meta.shortDescription||'',
        publisher:meta.developerName||'',category:meta.category||'',capabilities:strings(meta.capabilities),
        installed:s.installed,enabled:s.enabled,version:s.localVersion||s.version||'',source:sourceName(s.source),
        reason:s.disabledReason|| (restricted?'受策略限制':''),auth:s.authPolicy,
        canInspect:!!c.pluginRead,canInstall:!!(c.pluginInstall&&catalog&&!s.installed&&!restricted&&
          s.installPolicy==='AVAILABLE'&&!s.mustShowInstallationInterstitial&&['local','remote','git','npm'].includes(s.source?.type)),
        canRemove:!!(c.pluginRemove&&s.installed&&!restricted&&s.installPolicy==='AVAILABLE'),
        canToggle:!!(c.pluginToggle&&s.installed&&!restricted&&validPluginId(s.id))}
      if(s.mustShowInstallationInterstitial&&!s.installed)row.reason='请在官方客户端完成安装提示'
      row.signature=fingerprint([row,s.source])
      rows.push(row)
    }
  }
  return {cwd,rows,canBrowse:!!c.pluginCatalog,errors:(result.marketplaceLoadErrors||[]).map(e=>e.message)}
}
async function inspectPlugin(b,row){
  const {plugin}=await b.rpc('plugin/read',selector(row))
  if(!plugin||plugin.summary?.id!==row.id||plugin.marketplaceName!==row.marketplace)throw Error('插件来源已变化，请刷新。')
  const detail={description:plugin.description||row.description,tools:strings(plugin.mcpServers),
    skills:strings(plugin.skills?.map(s=>s.name)),hooks:strings(plugin.hooks?.map(h=>h.eventName)),
    apps:strings(plugin.apps?.map(a=>a.name)),scheduled:plugin.scheduledTasks?.length||0}
  return {...detail,signature:fingerprint([row.signature,detail,plugin.summary.source,plugin.summary.version])}
}
async function togglePlugin(b,row,cwd){
  const config=await b.rpc('config/read',{cwd,includeLayers:true})
  const layer=config.layers?.find(l=>l.name?.type==='user'&&!l.name.profile&&!l.disabledReason)
  if(!layer?.version)throw Error('没有可安全修改的用户配置版本。')
  const reply=await b.rpc('config/value/write',{keyPath:'plugins.'+row.id+'.enabled',
    value:!row.enabled,mergeStrategy:'upsert',expectedVersion:layer.version})
  if(reply?.status!=='ok')throw Error('设置被其他配置覆盖，请核对插件状态。')
}
async function plugins(b,q){
  const cwd=project(b,q),catalog=q.catalog===true
  if(q.operation==='list')return inventory(b,cwd,catalog,q.refresh===true)
  if(b.pluginChanging)throw Error('正在更新插件，请稍后再试。')
  const change=q.operation!=='inspect'
  if(change&&q.confirmed!==true)throw Error('修改插件需要确认。')
  if(change)b.pluginChanging=true
  try{
    const before=await inventory(b,cwd,catalog,false)
    const found=before.rows.filter(s=>s.id===q.pluginId&&s.signature===q.signature)
    if(found.length!==1)throw Error('插件状态或来源已变化，请刷新。')
    const row=found[0]
    if(!change&&row.canInspect)return inspectPlugin(b,row)
    if(b.running.size||b.starting.size)throw Error('请等待任务结束后再修改插件。')
    let message
    if(q.operation==='toggle'&&row.canToggle){
      await togglePlugin(b,row,cwd)
      message='已'+(row.enabled?'停用':'启用')+' '+row.title
    }else if(q.operation==='remove'&&row.canRemove){
      await b.rpc('plugin/uninstall',{pluginId:row.id})
      message='已卸载 '+row.title
    }else if(q.operation==='install'&&row.canInstall){
      const detail=await inspectPlugin(b,row)
      if(!q.detailSignature||detail.signature!==q.detailSignature)throw Error('请重新核对插件详情和权限。')
      const result=await b.rpc('plugin/install',selector(row))
      const apps=strings(result?.appsNeedingAuth?.map(a=>a.name))
      message='已安装 '+row.title+(apps.length?'。请在应用页授权 '+apps.join('、'):'')
    }else throw Error('当前插件不支持该操作。')
    b.skillRevision=(b.skillRevision||0)+1
    b.rev++
    const latest=await inventory(b,cwd,false,false)
    const after=latest.rows.find(s=>s.id===row.id)
    if(q.operation==='remove'?!!after:!after||q.operation==='toggle'&&after.enabled===row.enabled)
      throw Error('已提交更改，但尚未确认最终状态。请刷新已安装列表。')
    return {...latest,message}
  }finally{if(change)b.pluginChanging=false}
}
async function apps(b,q){
  if(!b.ready||!b.contract?.apps||q.operation!=='list')throw Error('当前 Codex 不支持应用列表。')
  if(q.id&&!b.loaded.has(q.id))throw Error('请先打开可编辑的会话。')
  const epoch=b.accountEpoch
  if((await b.rpc('config/read',{cwd:project(b,q)})).config?.features?.apps===false)throw Error('当前 Codex 配置已关闭应用功能。')
  const params=q.id?{threadId:q.id}:{}
  let all,runtime,warning=''
  try{
    const signal=AbortSignal.timeout(12000)
    all=await pages(page=>b.rpc('app/list',{...params,...page,forceRefetch:q.refresh===true&&page.cursor===null},{signal}))
  }catch{}
  if(b.contract.appRuntime){
    try{
      const reply=await b.rpc('app/installed',{...params,forceRefresh:!!all&&q.refresh===true},{signal:AbortSignal.timeout(5000)})
      if(!Array.isArray(reply?.apps)||reply.apps.some(s=>typeof s?.id!=='string'||!s.id||typeof s.enabled!=='boolean'||typeof s.callable!=='boolean'))
        throw Error('应用调用状态格式异常。')
      runtime=new Map(reply.apps.map(s=>[s.id,s]))
    }catch{warning='无法获取实时连接状态，请稍后刷新。'}
  }else warning='当前版本未提供应用调用状态。'
  if(epoch!==b.accountEpoch)throw Error('账户已切换，请刷新应用列表。')
  const directoryUnavailable=!all
  if(directoryUnavailable){
    if(!runtime)throw Error('应用目录和已发现的应用均暂时无法读取，请稍后刷新。')
    all=Array.from(runtime.values(),s=>({id:s.id,name:s.runtimeName||s.id}))
    warning=all.length?'应用目录暂时不可用，当前显示 Codex 已发现的应用。':'应用目录暂时不可用，Codex 暂未返回已发现的应用。请稍后刷新。'
  }
  const rows=all.map(s=>{
    if(typeof s?.id!=='string'||!s.id||typeof s.name!=='string')throw Error('应用信息不完整。')
    const status=runtime?.get(s.id)
    const enabled=s.isEnabled!==false&&status?.enabled!==false
    const link=authLink(s.installUrl)
    const runtimeName=typeof status?.runtimeName==='string'?status.runtimeName:''
    return {id:s.id,name:s.name,runtimeName,description:s.description||'',plugins:strings(s.pluginDisplayNames),enabled,
      connected:!!status,known:!!runtime,accessible:s.isAccessible===true,
      canUse:!!(enabled&&s.isAccessible!==false&&status?.callable&&b.contract.appInput&&/^[\w-]+$/.test(s.id)&&
        (!directoryUnavailable||runtimeName)),
      link:runtime&&!status&&enabled?link:null}
  })
  return {rows,message:warning,directoryUnavailable}
}
const isApp=item=>item.type==='mention'&&typeof item.path==='string'&&item.path.startsWith('app://')
async function checkApps(b,id,cwd,inputs){
  const {rows}=await apps(b,{id,cwd,operation:'list'})
  const used=new Set()
  for(const ref of inputs.filter(isApp)){
    const matches=rows.filter(row=>'app://'+row.id===ref.path&&row.canUse&&(row.name===ref.name||row.runtimeName===ref.name))
    if(matches.length!==1||used.has(ref.path))throw Error('应用重复、未连接或不可用，请重新选择。')
    used.add(ref.path)
  }
}
module.exports={plugins,apps,checkApps,isApp}
