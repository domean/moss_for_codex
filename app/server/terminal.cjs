'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {project}=require('./extensions.cjs')
const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
const message='请先在设置的「权限与沙箱」中完成 Windows 沙箱设置。'
function context(b,q){
  if(!b.ready||!b.contract?.terminal)throw Error('当前 Codex 未连接或不支持沙箱命令。')
  if((b.accountEpoch||0)!==q.accountEpoch||b.login||b.settingsChanging||b.sandboxJob)
    throw Error('账户或沙箱状态已变化，请重新打开终端。')
  if(q.id&&(!b.loaded.has(q.id)||b.threads.get(q.id)?.readOnly||b.threads.get(q.id)?.archived))throw Error('请在可用的本机会话中打开终端。')
  if(!q.cwd||typeof q.cwd!=='string')throw Error('请先选择本机项目。')
  const cwd=project(b,q)
  if(cwd.startsWith('\\\\')||!fs.statSync(cwd).isDirectory())throw Error('仅支持本机项目目录。')
  return cwd
}
async function check(b,q){
  const cwd=context(b,q)
  const {status}=await b.rpc('windowsSandbox/readiness',null)
  if(status!=='ready')return {ready:false,message,status}
  const options=await b.permissionsFor(cwd)
  if(context(b,q)!==cwd)throw Error('项目已变化，请重新打开终端。')
  if(!options.some(p=>p.id==='read-only'))throw Error('当前项目不提供只读沙箱。')
  const canWrite=b.threads.get(q.id)?.permission==='workspace-write'&&options.some(p=>p.id==='workspace-write')
  return {ready:true,cwd,canWrite}
}
function clipped(text){
  return text.length<=32768?text:text.slice(0,32768).toWellFormed()+'\n… 已截断'
}
module.exports=async function terminal(b,q){
  if(q.operation==='check')return check(b,q)
  if(q.operation!=='run'||q.confirmed!==true)throw Error('请手动确认本次执行。')
  if(!['read-only','workspace-write'].includes(q.permission)||q.permission==='workspace-write'&&q.confirmWrite!==true)
    throw Error('请选择只读模式，或单独确认工作区可写。')
  if(typeof q.text!=='string'||!q.text.trim()||q.text.includes('\0')||q.text.length>8000)throw Error('命令无效，最多 8000 字符。')
  if(![5,15,30].includes(q.seconds)||!Number.isInteger(q.tab)||q.tab<1||q.tab>6)throw Error('终端编号或超时无效。')
  const jobs=b.terminalJobs??=new Set()
  if(jobs.has(q.tab)||jobs.size>=3)throw Error('标签正在运行命令，或当前已达三个并行命令。')
  jobs.add(q.tab)
  try{
    const {ready,canWrite,cwd}=await check(b,q)
    if(!ready)throw Error(message)
    const write=q.permission==='workspace-write'
    if(write&&!canWrite)throw Error('当前会话不允许写入，请切回只读。')
    // Windows sandbox supports bounded command execution, but no streaming or PTY.
    // Keep Codex's output limit and never fall back to a direct shell.
    const sandboxPolicy=write?{type:'workspaceWrite',writableRoots:[cwd],networkAccess:false,excludeSlashTmp:true,excludeTmpdirEnvVar:true}:
      {type:'readOnly',networkAccess:false}
    const command=[shell,'-NoLogo','-NoProfile','-NonInteractive','-Command',q.text]
    const start=Date.now()
    const result=await b.rpc('command/exec',{command,cwd,timeoutMs:q.seconds*1000,sandboxPolicy}).catch(e=>{
      if(/command timed out/i.test(e.message))throw Error('达到 '+q.seconds+' 秒时限，沙箱已停止命令。')
      throw e
    })
    if((b.accountEpoch||0)!==q.accountEpoch)throw Error('账户已切换，已丢弃上一账户的输出。')
    if(!Number.isInteger(result?.exitCode)||typeof result.stdout!=='string'||typeof result.stderr!=='string')
      throw Error('未收到可验证的命令结果，请先核对运行状态。')
    return {stdout:clipped(result.stdout),stderr:clipped(result.stderr),exitCode:result.exitCode,elapsed:Date.now()-start}
  }finally{jobs.delete(q.tab)}
}
