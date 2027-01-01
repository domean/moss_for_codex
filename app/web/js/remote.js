'use strict'
;(()=>{
 const dialog=$('#remoteDialog'),entry=$('#remoteEntry'),content=$('#remoteBody'),note=$('#remoteNote')
 const toggle=$('#remoteToggle'),pair=$('#remotePair'),box=$('#remoteCodeBox'),clients=$('#remoteClients')
 const environment=$('#remoteEnvironment'),url=$('#remoteUrl'),token=$('#remoteToken'),targetView=$('#remoteTarget')
 const prompt=$('#remotePrompt'),dir=$('#remoteDir'),run=$('#remoteRun'),cancel=$('#remoteCancel')
 const statuses={disabled:'未开启远程控制',connecting:'正在连接',connected:'已连接',errored:'连接异常'}
 const states={unknown:'未注册',ready:'已就绪',pending:'等待连接',disconnected:'连接已断开'}
 const capabilities=()=>state.remote||{}
 let page='host',host=null,target=null,task=null,pairing=null
 let epoch=0,generation=0,busy=false,pollTimer,clock,revision=0
 const active=()=>task?.key&&!task.done
 function message(value='',error=false){
   note.classList.toggle('error',error)
   note.textContent=value
 }
 function clearPair(){
   pairing=null
   clearInterval(clock)
   box.hidden=true
   $('#remoteCode').textContent=''
   $('#remoteCountdown').textContent=''
 }
 function controls(){
   const f=capabilities()
   $('#remoteRefresh').disabled=!f.status
   $('#remoteInspect').disabled=!f.environment
   $('#remoteRegistration').hidden=!f.add
   $('#remoteProjects').disabled=!f.projects
   run.hidden=!!active()
   run.disabled=!target||!f.tasks||!state.ready
   cancel.hidden=!active()
   cancel.disabled=task?.state==='等待停止'
   prompt.disabled=dir.disabled=!!active()
   $('#remoteChoose').disabled=!!active()
   pair.hidden=!host||host.status!=='connected'||!f.pair||!!pairing
   toggle.hidden=!host||!f.toggle
   entry.classList.toggle('live',!!state.remoteActive||!!active())
 }
 function request(operation,fields={}){
   return rpc('remote',{operation,accountEpoch:epoch,...fields})
 }
 async function perform(fn){
   if(!dialog.open||busy)return
   const ticket=generation
   busy=true
   content.inert=true
   content.setAttribute('aria-busy','true')
   clearTimeout(pollTimer)
   try{
     await fn(async(operation,fields)=>{
       if(ticket!==generation)throw Error('页面已切换。')
       const result=await request(operation,fields)
       if(ticket!==generation)throw Error('页面已切换。')
       return result
     })
   }catch(error){
     if(ticket===generation)message(error.message,true)
   }finally{
     if(ticket===generation){
       busy=false
       content.inert=false
       content.removeAttribute('aria-busy')
       controls()
       schedule()
     }
   }
 }
 function schedule(){
   clearTimeout(pollTimer)
   if(!dialog.open||busy)return
   if(page==='task'&&active())pollTimer=setTimeout(()=>perform(readTask),1200)
   if(page==='host'&&(pairing||host?.status==='connecting'||state.remoteRevision!==revision))
     pollTimer=setTimeout(()=>perform(pairing?checkPair:readHost),2500)
 }
 function row(name,details,action,handler){
   const el=make('div','','row remote-device'),copy=make('div')
   copy.append(make('b',name),make('small',details))
   el.append(copy)
   if(action){
     const button=make('button',action)
     button.onclick=handler
     el.append(button)
   }
   return el
 }
 function showHost(value){
   host=value
   revision=state.remoteRevision
   $('#remoteName').textContent=host.name
   $('#remoteState').textContent=statuses[host.status]
   $('#remoteIdentity').hidden=!host.environmentId
   $('#remoteIdentity').textContent=host.environmentId?'设备 ID · '+host.environmentId:''
   toggle.textContent=['disabled','errored'].includes(host.status)?'开启远程控制':'关闭远程控制'
   clients.replaceChildren()
   if(host.status!=='connected'||!capabilities().clients)
     clients.append(make('p',host.status==='connected'?'当前版本无法列出配对设备。':'连接后可管理此电脑的访问设备。'))
 }
 async function readClients(call){
   if(!capabilities().clients||host.status!=='connected')return
   const {rows}=await call('clients',{version:host.version})
   clients.replaceChildren()
   if(!rows.length)clients.append(make('p','暂无配对设备。'))
   for(const device of rows){
     const ms=device.seen<1e12?device.seen*1000:device.seen
     const last=ms?'上次连接 '+new Date(ms).toLocaleString():''
     const details=[device.platform,last].filter(Boolean).join(' · ')
     clients.append(row(device.name,details,capabilities().revoke?'撤销访问':'',()=>perform(async send=>{
       const version=host.version
       if(!await themedConfirm('撤销设备访问？','此设备将失去对本机的远程访问权限。','撤销访问',
         [host.name,device.name,details,device.id].join('\n')))return
       await send('revoke',{version,client:device.id,clientVersion:device.version,confirmed:true})
       message('已撤销设备访问。')
       await readClients(send)
     })))
   }
 }
 async function readHost(call){
   if(!capabilities().status){
     $('#remoteState').textContent='当前版本未提供远程控制。'
     return
   }
   revision=state.remoteRevision
   message('正在读取主机状态…')
   const next=await call('status')
   if(host?.version!==next.version)clearPair()
   showHost(next)
   message()
   await readClients(call)
 }
 toggle.onclick=()=>perform(async call=>{
   const enabling=['disabled','errored'].includes(host.status)
   const details=[host.name,host.environmentId].filter(Boolean).join('\n')
   const hint=enabling?'已授权设备将可远程访问本机的 Codex。':'远程设备的连接将中断。'
   if(!await themedConfirm(toggle.textContent+'？',hint,enabling?'开启':'关闭',details))return
   const result=await call(enabling?'enable':'disable',{confirmed:true,version:host.version})
   clearPair()
   showHost(result)
   message('主机状态已更新。')
   await readClients(call)
 })
 $('#remoteRefresh').onclick=()=>perform(readHost)
 pair.onclick=()=>perform(async call=>{
   if(!await themedConfirm('生成配对码？','持有配对码的设备可获得本机远程访问权限。','生成配对码',host.name))return
   pairing=await call('pair',{version:host.version,confirmed:true})
   $('#remoteCode').textContent=pairing.code
   box.hidden=false
   function tick(){
     const seconds=Math.ceil((pairing.end-Date.now())/1000)
     if(seconds<=0){clearPair();message('配对码已过期。');controls();return}
     $('#remoteCountdown').textContent=seconds+' 秒后失效'
   }
   clock=setInterval(tick,1000)
   tick()
   message()
 })
 async function checkPair(call){
   const current=pairing
   if(!current)return
   try{
     const result=await call('claim',{ticket:current.ticket,version:host.version})
     if(pairing!==current||!result.claimed)return
     clearPair()
     message('设备已配对。')
     await readClients(call)
   }catch(error){
     if(pairing===current)clearPair()
     throw error
   }
 }
 $('#remoteProjects').onclick=()=>perform(async call=>{
   const roots=$('#remoteRoots')
   roots.replaceChildren()
   const {rows}=await call('projects')
   for(const project of rows)for(const root of project.roots){
     roots.append(row(project.name,root,'新对话',()=>{dialog.close();newConversation(root)}))
   }
   message(roots.childElementCount?'':'项目列表中暂无本机目录。')
 })
 function forgetTarget(){
   target=null
   targetView.replaceChildren()
   targetView.hidden=true
   $('#remoteAddress').textContent='未选择设备'
   dir.value=''
   controls()
 }
 environment.oninput=forgetTarget
 url.oninput=forgetTarget
 async function inspect(call,adding){
   const environmentId=environment.value.trim()
   if(!environmentId)return message('请输入环境 ID。',true)
   const action=adding?'连接新环境':'检查连接'
   const endpoint=url.value.trim()
   if(adding){
     let value
     try{value=new URL(endpoint)}catch{return message('请填写有效的执行服务地址。',true)}
     if(value.username||value.password||value.search||value.hash)return message('地址中请勿包含凭据、参数或片段。',true)
   }
   if(!await themedConfirm(action+'？',adding?'令牌仅交给指定执行服务，用于连接与重连。':'将读取目标状态，必要时建立连接并获取默认目录。',
     action,adding?environmentId+'\n'+endpoint:environmentId))return
   forgetTarget()
   message('正在核对目标环境…')
   const params={environmentId,confirmed:true}
   if(adding){params.url=endpoint;params.token=token.value;token.value=''}
   const result=await call(adding?'add':'inspect',params)
   message()
   targetView.hidden=false
   const ready=result.status==='ready'&&environmentId!=='local'&&capabilities().tasks
   const description=[result.host,result.shell,result.cwd].filter(Boolean).join(' · ')
   targetView.append(row(environmentId+' · '+(states[result.status]||'状态未知'),description,ready?'远程任务':'',()=>select('task')))
   if(ready){
     target=result
     $('#remoteAddress').textContent=[environmentId,result.host].filter(Boolean).join(' · ')
     dir.value=result.cwd
     $('#remoteRegistration').open=false
   }
 }
 $('#remoteInspect').onclick=()=>perform(call=>inspect(call,false))
 $('#remoteAdd').onclick=()=>perform(call=>inspect(call,true))
 $('#remoteChoose').onclick=()=>select('workspace')
 function showTask(result){
   const finished=active()&&result.key===task.key&&result.done
   task=result
   $('#remoteProgress').textContent=result.state||''
   $('#remoteResult').hidden=!result.key
   $('#remoteResultTitle').textContent=result.key?result.environmentId+' · '+result.cwd:''
   $('#remoteAnswer').textContent=result.answer||''
   $('#remoteDiff').textContent=result.diff||''
   $('#remoteChanges').hidden=!result.diff
   if(finished&&dialog.open&&page==='task')$('#remoteResult').scrollIntoView({block:'nearest'})
   controls()
 }
 async function readTask(call){
   if(!capabilities().tasks)return message('当前版本未提供可核对目标的远程任务。')
   showTask(await call('task'))
 }
 run.onclick=()=>perform(async call=>{
   const requestText=prompt.value.trim(),cwd=dir.value.trim()
   if(!requestText||!cwd||!target)return message('请选择目标环境并填写目录和任务。',true)
   const details=[$('#remoteAddress').textContent,cwd,requestText].join('\n')
   if(!await themedConfirm('提交远程任务？','将任务发送到下列执行环境和当前模型服务。','提交任务',details))return
   message('正在提交…')
   const key=crypto.randomUUID()
   try{
     const result=await call('run',{environmentId:target.environmentId,version:target.version,cwd,text:requestText,key,confirmed:true})
     showTask(result)
     message()
   }catch(error){
     await readTask(call)
     throw error
   }
 })
 cancel.onclick=()=>perform(async call=>{
   if(!await themedConfirm('停止远程任务？','已执行的操作将保留。','停止任务',task.environmentId+'\n'+task.cwd))return
   showTask(await call('cancel',{key:task.key,confirmed:true}))
 })
 function select(name){
   if(busy)return
   page=name
   clearPair()
   message()
   for(const el of dialog.querySelectorAll('[data-remote-section]'))el.hidden=el.dataset.remoteSection!==name
   for(const el of dialog.querySelectorAll('[data-remote-page]'))el.setAttribute('aria-pressed',el.dataset.remotePage===name?'true':'false')
   if(name!=='workspace')token.value=''
   content.scrollTop=0
   controls()
   if(!state.ready)return message('请先连接 Codex。')
   if(name==='host')void perform(readHost)
   if(name==='task')void perform(readTask)
   if(name==='workspace'&&!capabilities().environment)message('当前版本仅支持已提供的项目功能。')
 }
 for(const el of dialog.querySelectorAll('[data-remote-page]'))el.onclick=()=>select(el.dataset.remotePage)
 function open(name){
   window.mossVoice?.end()
   epoch=state.accountEpoch
   dialog.showModal()
   select(name)
 }
 entry.onclick=()=>open(state.remoteActive?'task':'host')
 $('#sourceBadge button').onclick=()=>open('workspace')
 $('#remoteClose').onclick=()=>dialog.close()
 dialog.onclose=()=>{
   generation++
   clearTimeout(pollTimer)
   clearPair()
   token.value=''
   busy=false
   content.inert=false
   content.removeAttribute('aria-busy')
 }
 window.mossRemote={sync(){
   if(epoch!==state.accountEpoch){
     epoch=state.accountEpoch
     if(dialog.open)dialog.close()
     host=null
     clients.replaceChildren()
     $('#remoteRoots').replaceChildren()
     $('#remoteName').textContent='本地电脑'
     $('#remoteState').textContent=$('#remoteIdentity').textContent=''
     prompt.value=environment.value=url.value=token.value=''
     forgetTarget()
     showTask({})
   }
   controls()
   if(dialog.open&&!state.ready){clearPair();message('连接已断开，请核对远端状态。',true);clearTimeout(pollTimer)}
   else if(dialog.open&&!busy&&page==='host'&&state.remoteRevision!==revision)schedule()
 }}
})()
