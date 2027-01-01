'use strict'
const path=require('node:path'),fs=require('node:fs')
const {createHash,randomUUID}=require('node:crypto')
const defaults={animation:true,voice:true,completionSound:true,showUnread:true,
  fontSize:16,chatWidth:1020,model:'',effort:'',permission:'workspace-write'}
const valid=v=>v&&Object.keys(defaults).every(k=>typeof v[k]===typeof defaults[k])&&
  [14,15,16,17,18,20].includes(v.fontSize)&&[820,1020,1260,1520].includes(v.chatWidth)&&
  ['read-only','workspace-write'].includes(v.permission)&&v.model.length<=200&&v.effort.length<=30
function validateModel(b,model,effort){
  const item=b.models.find(m=>m.id===model)
  if(!item||(item.efforts?.length?!item.efforts.some(e=>e.id===effort):effort!==(item.defaultEffort||'')))
    throw Error('当前模型或思考强度不可用，请重新选择。')
  return item
}
const {read,write}=require('./json-store.cjs')
function preferences(b,dir){
  const file=path.join(dir,'preferences.json'),backup=path.join(dir,'preferences.previous.json')
  const sharedFile=path.join(dir,'shared-model.previous.json')
  const local=()=>{
    const saved=read(file)
    const values={...defaults,...saved}
    if(!valid(values))throw Error('本机设置格式异常，请检查 preferences.json。')
    return {values,version:createHash('sha256').update(JSON.stringify(values)).digest('hex'),canRestore:fs.existsSync(backup)}
  }
  let current
  try{current=local()}catch(e){current={values:defaults,error:e.message}}
  const save=q=>{
    const lock=file+'.lock'
    fs.mkdirSync(dir,{recursive:true})
    let fd
    try{fd=fs.openSync(lock,'wx')}catch(e){if(e.code==='EEXIST')throw Error('其他窗口正在保存设置，请稍后再试。');throw e}
    try{
      const prev=local()
      if(prev.version!==q.version)throw Error('本机设置已在其他窗口改变，请重新打开。')
      const next=q.operation==='restore'?read(backup):q.values
      if(!valid(next)||!Object.keys(next).every(k=>Object.hasOwn(prev.values,k))||(!next.model&&next.effort))
        throw Error('设置不完整或包含不支持的值。')
      if(next.model&&(next.model!==prev.values.model||next.effort!==prev.values.effort))validateModel(b,next.model,next.effort)
      if(next.permission!==prev.values.permission&&!b.permissions.some(p=>p.id===next.permission))throw Error('当前权限策略不允许设为默认值。')
      write(backup,prev.values)
      write(file,next)
      current=local()
      b.rev++
      return current
    }finally{fs.closeSync(fd);fs.rmSync(lock,{force:true})}
  }

  const shared=async()=>{
    if(!b.ready||!b.contract?.sharedDefaults)throw Error('当前 Codex 不支持按版本更新共享设置。')
    const result=await b.rpc('config/read',{cwd:b.defaultCwd,includeLayers:true})
    const user=result.layers?.find(l=>l.name?.type==='user'&&!l.name.profile&&!l.disabledReason)
    if(!user?.version||!user.config)throw Error('未找到可修改的用户配置。')
    const {model=null,model_reasoning_effort:effort=null}=user.config
    if((model!==null&&typeof model!=='string')||(effort!==null&&typeof effort!=='string'))throw Error('无法安全读取共享模型设置。')
    const prior=read(sharedFile)
    return {version:user.version,model,effort,canRestore:prior?.version===user.version,
      previous:prior?.version===user.version?{model:prior.model,effort:prior.effort}:null}
  }
  async function applyShared(q){
    if(q.confirmed!==true||b.running.size||b.starting.size)throw Error('请等待任务结束，再确认共享配置变更。')
    const before=await shared()
    if(before.version!==q.version)throw Error('共享配置已更新，请重新读取。')
    let model,effort
    if(q.operation==='sharedRestore'){
      if(!before.canRestore)throw Error('备份已过期，无法覆盖当前配置。')
      ;({model,effort}=before.previous)
    }else{
      const item=validateModel(b,q.model,q.effort)
      model=item.slug||item.id
      effort=q.effort||null
    }
    const edits=[{keyPath:'model',value:model},{keyPath:'model_reasoning_effort',value:effort}].map(e=>({...e,mergeStrategy:'upsert'}))
    const prior={model:before.model,effort:before.effort,fromVersion:before.version}
    const pending=sharedFile+'.'+randomUUID()+'.pending'
    write(pending,prior)
    const reply=await b.rpc('config/batchWrite',{expectedVersion:before.version,edits})
    if(!reply?.version)throw Error('共享设置写入结果未知，请重新读取。')
    write(sharedFile,{...prior,version:reply.version})
    fs.rmSync(pending,{force:true})
    const after=await shared()
    if(after.model!==model||after.effort!==effort)throw Error('未能核对共享设置，请重新读取。')
    return {...after,overridden:reply.status==='okOverridden'}
  }
  async function access(q){
    if(q.operation==='read')return current=local()
    if(['save','restore'].includes(q.operation))return save(q)
    if(q.operation==='sharedRead')return shared()
    if(['sharedWrite','sharedRestore'].includes(q.operation))return applyShared(q)
    throw Error('未知的设置操作。')
  }
  return {access,get snapshot(){return current}}
}
module.exports={preferences}
