'use strict'
const {collectPages}=require('./pages.cjs')
const {scopedRpc,fingerprint}=require('./session-scope.cjs')
const {project}=require('./extensions.cjs')

async function list(rpc,threadId){
  const items=await collectPages(page=>rpc('thread/backgroundTerminals/list',{threadId,...page}))
  const processes=new Set()
  const rows=items.map(item=>{
    const {processId,itemId,command,cwd,osPid,cpuPercent,rssKb}=item||{}
    if(![processId,itemId,command,cwd].every(s=>typeof s==='string'&&s)||processes.has(processId))
      throw Error('任务列表不完整，请刷新后重试。')
    processes.add(processId)
    // Resource samples can change between a confirmation and the second listing.
    const version=fingerprint([threadId,processId,itemId,command,cwd,osPid])
    return {processId,itemId,command,cwd,osPid,cpuPercent,rssKb,version}
  })
  return {rows,version:fingerprint(rows.map(row=>row.version).sort())}
}

module.exports=async function background(b,q){
  const {id,operation}=q
  const cap=b.contract?.background
  if(!cap?.list||!['list','terminate','clean'].includes(operation)||!cap[operation])
    throw Error('当前 Codex 不支持这项后台任务操作。')
  const thread=b.threads.get(id)
  const rpc=scopedRpc(b,q,()=>{
    if(!id||!thread||thread!==b.threads.get(id)||!b.loaded.has(id)||thread.readOnly||thread.archived)
      throw Error('请先打开当前可用的本机会话。')
    project(b,q)
  })
  if(operation==='list')return list(rpc,id)
  if(q.confirmed!==true||!q.version)throw Error('请核对当前任务后再确认。')
  if(thread.changingTasks)throw Error('上次任务操作尚未结束，请稍后刷新。')
  thread.changingTasks=true
  try{
    const current=await list(rpc,id)
    const job=operation==='clean'?current:current.rows.find(row=>row.processId===q.processId)
    if(!current.rows.length||!job||job.version!==q.version)throw Error('任务已经结束或列表已变动，请刷新后重新确认。')
    if(operation==='clean'){
      await rpc('thread/backgroundTerminals/clean',{threadId:id})
      return {cleaned:true}
    }
    const result=await rpc('thread/backgroundTerminals/terminate',{threadId:id,processId:job.processId})
    if(result?.terminated!==true)throw Error('未能停止该任务，可能已经结束。请刷新核对。')
    return {terminated:true}
  }finally{thread.changingTasks=false}
}
