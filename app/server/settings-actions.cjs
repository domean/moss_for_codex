'use strict'
const {authLink,project}=require('./extensions.cjs')
function flags(b){
  const c=b.contract||{}
  return {shared:!!c.sharedDefaults,login:!!c.login,logout:!!c.logout,sandbox:!!c.sandboxRead,setup:!!c.sandboxSetup,
    memory:require('./memory.cjs').flags(b),pendingLogin:!!b.login,accountMessage:b.accountMessage||'',settingUp:!!b.sandboxJob,sandboxMessage:b.sandboxMessage||''}
}
function idle(b){
  if(b.library?.busy||b.backgroundBusy)throw Error('请等待会话操作结束。')
  if(b.terminalJobs?.size)throw Error('请等待本机命令结束。')
  if(b.voice||b.voiceChanging)throw Error('请先结束实时语音或等待音色设置完成。')
  if(b.remote?.busy||b.remote?.active)throw Error('请等待远程操作完成。')
  if(b.maintenanceBusy)throw Error('请等待维护操作完成。')
  if(b.running.size||b.starting.size||b.pluginChanging||b.skillWriting||[...b.threads.values()].some(t=>t.goalBusy))
    throw Error('请等待当前任务完成。')
}
async function syncAccount(b){
  const request=b.accountRequest=(b.accountRequest||0)+1
  const result=await b.rpc('account/read',{refreshToken:false})
  if(request!==b.accountRequest||b.stopped)return
  const account=b.accountInfo(result)
  const changed=b.account?.email!==account.email||b.account?.type!==account.type||b.account?.userId!==account.userId
  if(changed){
    await b.subscriptions(()=>b.unloadExcept(''))
    if(request!==b.accountRequest||b.stopped)return
    for(const id of b.threads.keys())if(!b.running.has(id)&&!b.starting.has(id)){
      b.threads.delete(id)
      b.usage.delete(id)
    }
    b.rateLimits=null
    b.memoryTicket=null
    b.accountEpoch=(b.accountEpoch||0)+1
    b.workspace?.reset()
    b.library?.reset()
    b.voice?.stop()
    b.remote?.disconnect()
    b.remote=null
    b.feedbackDraft=null
    b.marketTicket=null
    b.importTicket=null
    b.models=[]
    b.permissions=[]
    b.mcpLogin=null
  }
  b.account=account
  const signedOut=!result.account&&result.requiresOpenaiAuth!==false
  if(signedOut){
    b.ready=false
    b.conn='login'
    b.threadList=[]
    b.note='请在设置中登录 Codex。'
    b.rev++
    return
  }
  if(changed||!b.ready){
    await b.loadCatalog()
    if(request!==b.accountRequest||b.stopped)return
    await Promise.all([b.refreshThreads(),b.refreshLimits()])
  }
  if(request!==b.accountRequest||b.stopped)return
  b.conn='connected'
  b.ready=true
  b.note='已连接'
  b.rev++
}
function notification(b,method,p){
  if(method==='windowsSandbox/setupCompleted'){
    if(b.sandboxJob&&p.mode===b.sandboxJob.mode){
      b.sandboxJob=null
      b.sandboxMessage=p.success?'Windows 沙箱设置完成，请刷新状态。':'Windows 沙箱设置未完成，请检查系统权限。'
      b.rev++
    }
    return true
  }
  if(method==='account/login/completed'){
    const login=b.login
    if(!login)return true
    if(!login.id){login.early=p;return true}
    if(login.id!==p.loginId)return true
    b.login=null
    b.accountMessage=p.success?'登录成功，正在刷新账户。':'登录取消或失败，请重新登录。'
    b.rev++
    if(p.success)syncAccount(b).then(()=>{b.accountMessage='已更新账户。';b.rev++}).catch(()=>{b.accountMessage='请手动刷新账户。';b.rev++})
    return true
  }
  if(method==='account/updated'){
    if(!b.settingsChanging&&(b.conn==='connected'||b.conn==='login'))syncAccount(b).catch(()=>{b.accountMessage='请手动刷新账户。';b.rev++})
    return true
  }
  return false
}
async function action(b,q){
  if(b.stopped||!['connected','login'].includes(b.conn))throw Error('请等待 Codex 连接。')
  if(q.operation==='accountRefresh'){
    await syncAccount(b)
    return {message:'已刷新账户信息。'}
  }
  if(q.operation==='readiness'&&b.contract.sandboxRead){
    const reply=await b.rpc('windowsSandbox/readiness',null)
    return {status:reply?.status||'unknown'}
  }
  if(q.confirmed!==true)throw Error('请先确认对共享账户或系统环境的更改。')
  if(b.settingsChanging)throw Error('正在处理上一次请求。')
  idle(b)
  b.settingsChanging=true
  try{
    if(q.operation==='setup'&&b.contract.sandboxSetup){
      if(!['elevated','unelevated'].includes(q.mode)||b.sandboxJob)throw Error('初始化模式无效，或设置正在运行。')
      const cwd=project(b,q)
      const job=b.sandboxJob={mode:q.mode}
      b.sandboxMessage='正在设置 Windows 沙箱…'
      b.rev++
      try{
        const response=await b.rpc('windowsSandbox/setupStart',{mode:q.mode,cwd})
        if(!response?.started&&b.sandboxJob===job)throw Error('未启动沙箱设置。')
        return {message:b.sandboxMessage}
      }catch(e){b.sandboxJob=null;b.sandboxMessage='沙箱设置未启动，请刷新状态。';b.rev++;throw e}
    }
    if(q.operation==='login'&&b.contract.login){
      if(b.login)throw Error('正在等待浏览器登录，请先取消原请求。')
      const login=b.login={}
      try{
        const result=await b.rpc('account/login/start',{type:'chatgpt'})
        login.id=result?.loginId
        const link=authLink(result?.authUrl)
        if(result.type!=='chatgpt'||!login.id||!link||!/^https:\/\/(?:[a-z0-9-]+\.)*(?:openai\.com|chatgpt\.com)$/i.test(link.origin)){
          if(login.id)await b.rpc('account/login/cancel',{loginId:login.id}).catch(()=>{})
          throw Error('Codex 没有返回受支持的登录地址。')
        }
        b.accountMessage='等待浏览器登录…'
        b.rev++
        if(login.early)notification(b,'account/login/completed',login.early)
        return link
      }catch(e){b.login=null;b.rev++;throw e}
    }
    if(q.operation==='cancelLogin'&&b.contract.login&&b.login?.id){
      const login=b.login
      await b.rpc('account/login/cancel',{loginId:login.id})
      if(b.login===login){b.login=null;b.accountMessage='已取消登录。';b.rev++}
      return {message:b.accountMessage}
    }
    if(q.operation==='logout'&&b.contract.logout&&b.account?.type&&!b.login){
      if(q.accountEpoch!==(b.accountEpoch||0))throw Error('账户已变化，请重新确认。')
      await b.rpc('account/logout',null)
      b.accountMessage='已提交退出请求。'
      await syncAccount(b)
      if(b.account?.type)throw Error('账户仍然有效，请刷新后核对。')
      b.accountMessage='已退出登录。'
      b.rev++
      return {message:b.accountMessage}
    }
    throw Error('当前版本或账户状态不支持该操作。')
  }finally{b.settingsChanging=false}
}
module.exports={action,flags,notification}
