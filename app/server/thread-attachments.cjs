'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {createHash}=require('node:crypto')
const {collectPages}=require('./pages.cjs')
const {ensureSession,scopedRpc}=require('./session-scope.cjs')

// This association remembers a local reference. Attaching its contents to a turn is a separate user action.
const attachmentType='moss.local-file'
function identity(file){
  return createHash('sha256').update(path.normalize(file).toLowerCase()).digest('hex')
}
function localReference(attachment){
  const file=attachment?.payload?.path
  if(attachment?.attachmentType!==attachmentType||typeof file!=='string'||!path.isAbsolute(file)||
    file.includes('\0')||identity(file)!==attachment.identityKey)return null
  return {path:file,name:path.basename(file)||file}
}
function validPath(file){
  if(typeof file!=='string'||!path.isAbsolute(file)||file.includes('\0')||file.length>32767)
    throw Error('引用路径无效。')
  return path.normalize(file)
}
async function available(file){
  try{
    const stat=await fs.promises.stat(file)
    return stat.isFile()||stat.isDirectory()
  }catch{return false}
}
async function references(rpc,threadId){
  const data=await collectPages(p=>rpc('thread/attachment/list',{threadId,...p}),{error:'会话引用分页失效。'})
  const entries=new Map()
  for(const row of data){
    const ref=localReference(row)
    if(ref)entries.set(row.identityKey,ref)
  }
  return entries
}

async function attachmentOwners(bridge,q,rpc){
  const cap=bridge.contract?.library
  if(!cap?.owners)throw Error('当前版本无法查询关联会话。')
  const file=validPath(q.path)
  const lookup={attachmentType,identityKey:identity(file)}
  const matches=await collectPages(p=>rpc('thread/attachmentOwner/list',{...lookup,...p}))
  const owners=new Map()
  for(const t of matches){
    if(typeof t?.threadId!=='string'||!t.threadId||typeof t.archived!=='boolean')throw Error('关联会话信息不完整。')
    owners.set(t.threadId,{id:t.threadId,archived:t.archived})
  }
  const index=new Map()
  for(const archived of [false,true]){
    const ids=[...owners.values()].filter(t=>t.archived===archived).map(t=>t.id)
    for(let i=0;cap.byId&&i<ids.length;i+=100){
      const includedThreadIds=ids.slice(i,i+100)
      const rows=await collectPages(p=>rpc('thread/list',{...p,includedThreadIds,archived,modelProviders:[]}))
      for(const t of rows)if(includedThreadIds.includes(t.id))index.set(t.id,t)
    }
  }
  // Empty threads and some child threads don't appear in the ordinary thread list.
  for(const id of owners.keys()){
    if(index.has(id))continue
    const {thread}=await rpc('thread/read',{threadId:id,includeTurns:false}).catch(()=>{
      ensureSession(bridge,q)
      return {}
    })
    if(thread?.id===id)index.set(id,thread)
  }
  ensureSession(bridge,q)
  const rows=bridge.library.ingest({data:[...index.values()]})
  for(const row of rows)Object.assign(owners.get(row.id),row)
  return {rows:[...owners.values()].sort((a,b)=>a.archived-b.archived||(b.updatedAt||0)-(a.updatedAt||0))}
}

async function threadAttachment(bridge,q){
  if(!bridge.ready||!bridge.contract?.attachments)throw Error('当前版本无法管理会话引用。')
  const {id,operation}=q
  const thread=typeof id==='string'&&bridge.threads.get(id)
  if(!thread)throw Error('请先打开会话。')
  const check=()=>{
    if(bridge.threads.get(id)!==thread)throw Error('请重新打开会话。')
    if(operation!=='list'&&(thread.readOnly||thread.archived))throw Error('只读会话无法修改引用。')
  }
  const scope={accountEpoch:q.accountEpoch??(bridge.accountEpoch||0)}
  const rpc=scopedRpc(bridge,scope,check)
  if(operation==='list'){
    const entries=[...(await references(rpc,id)).values()]
    const missing=[]
    // Do not connect to a network share just to render a menu of saved paths.
    for(let i=0;i<entries.length;i+=24){
      await Promise.all(entries.slice(i,i+24).map(async entry=>{
        if(!entry.path.startsWith('\\\\')&&!await available(entry.path))missing.push(entry.path)
      }))
    }
    ensureSession(bridge,scope)
    check()
    return {entries,missing}
  }
  const absolute=validPath(q.path)
  const key={threadId:id,attachmentType,identityKey:identity(absolute)}
  if(thread.changingReference)throw Error('请等待上次引用操作完成。')
  thread.changingReference=true
  let changed=false
  try{
    if(operation==='remove'){
      await rpc('thread/attachment/remove',key)
      changed=true
      return {outcome:'removed'}
    }
    if(!['add','replace'].includes(operation))throw Error('未知引用操作。')
    if(!await available(absolute))throw Error('原件不可用，请检查文件或目录。')
    let previous
    if(operation==='replace'){
      previous=validPath(q.previousPath)
      if(identity(previous)===key.identityKey||await available(previous)||!(await references(rpc,id)).has(identity(previous)))
        throw Error('原引用状态已变化，请刷新后重试。')
    }
    const result=await rpc('thread/attachment/add',{...key,payload:{path:absolute}})
    changed=true
    if(!localReference(result?.attachment)||result.attachment.identityKey!==key.identityKey)
      throw Error('无法确认会话引用，请刷新列表。')
    if(previous){
      try{
        if(await available(previous))throw Error('原件已恢复。')
        await rpc('thread/attachment/remove',{...key,identityKey:identity(previous)})
      }catch{throw Error('新引用已保存，未能确认移除旧引用。请刷新核对。')}
    }
    return {outcome:previous?'replaced':result.outcome}
  }finally{
    thread.changingReference=false
    if(changed){
      thread.attachmentRevision=(thread.attachmentRevision||0)+1
      bridge.rev++
    }
  }
}
module.exports={threadAttachment,attachmentOwners}
