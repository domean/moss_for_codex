'use strict'
const {randomUUID}=require('node:crypto')

function flags(b){
  const c=b.contract||{}
  return {status:!!c.memoryStatus,read:!!c.memoryRead,mode:!!c.memoryMode,reset:!!c.memoryReset}
}
function check(b,q){
  if(!b.ready||b.stopped||b.login||q.accountEpoch!==(b.accountEpoch||0))throw Error('连接或账户已变化，请重新打开设置。')
}
function thread(b,id){
  const target=b.threads.get(id)
  if(!target||!b.loaded.has(id)||target.readOnly||target.archived)throw Error('请先打开可编辑会话。')
  return target
}
async function status(b){
  const data=await b.rpc('memory/status',{})
  if(typeof data?.v2Ready!=='boolean'||!Number.isSafeInteger(data.v2ConsolidatedThreads)||data.v2ConsolidatedThreads<0)
    throw Error('未收到有效的记忆状态。')
  return {ready:data.v2Ready,count:data.v2ConsolidatedThreads}
}
function idle(b){
  if(b.busy||b.terminalJobs?.size||[...b.threads.values()].some(t=>t.goalBusy))
    throw Error('请等待当前任务结束后再修改记忆。')
}
async function action(b,q){
  check(b,q)
  const caps=flags(b)
  if(b.settingsChanging)throw Error('请等待上一项设置操作结束。')
  if(q.operation==='status'&&caps.status){
    const report=await status(b)
    check(b,q)
    const key=randomUUID()
    b.memoryTicket={...report,key,epoch:q.accountEpoch,expires:Date.now()+120000}
    return {...report,key}
  }
  if(q.operation==='read'&&caps.read){
    const current=thread(b,q.id)
    const result=await b.rpc('thread/memory/read',{threadId:q.id})
    check(b,q)
    if(thread(b,q.id)!==current)throw Error('会话已变化，请重新读取。')
    if(result?.summary!=null&&typeof result.summary!=='string')throw Error('记忆摘要格式异常。')
    return {summary:result?.summary||null}
  }
  if(!['mode','reset'].includes(q.operation)||!caps[q.operation])throw Error('当前版本暂不支持这项记忆操作。')
  if(q.confirmed!==true)throw Error('修改记忆需要单独确认。')
  idle(b)
  b.settingsChanging=true
  try{
    if(q.operation==='mode'){
      thread(b,q.id)
      if(!['enabled','disabled'].includes(q.mode))throw Error('记忆模式无效。')
      await b.rpc('thread/memoryMode/set',{threadId:q.id,mode:q.mode})
      check(b,q)
      b.memoryTicket=null
      return {mode:q.mode}
    }
    const ticket=b.memoryTicket
    if(q.phrase!=='清除记忆'||!ticket||ticket.key!==q.key||ticket.epoch!==q.accountEpoch||ticket.expires<=Date.now())
      throw Error('请重新查询记忆状态并输入确认文字。')
    b.memoryTicket=null
    const report=await status(b)
    check(b,q)
    idle(b)
    if(ticket.ready!==report.ready||ticket.count!==report.count||ticket.expires<=Date.now())
      throw Error('记忆状态已变化，请重新查询后再确认。')
    await b.rpc('memory/reset',null)
    check(b,q)
    return {reset:true}
  }finally{b.settingsChanging=false}
}
module.exports={action,flags}
