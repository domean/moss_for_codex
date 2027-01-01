'use strict'
;(()=>{
 const dialog=$('#terminalDialog'),entry=$('#terminalEntry'),confirm=$('#termConfirm')
 const output=$('#termOutput'),editor=$('#termInput'),status=$('#termStatus'),mode=$('#termMode'),limit=$('#termLimit')
 const tabs=new Map()
 let scope=null,active=null,access=null,request=0
 const button=(label,action,cls='')=>{
   const el=make('button',label,cls)
   el.type='button';el.onclick=action
   return el
 }
 const context=()=>window.mossWorkspace.context()
 const matches=()=>window.mossWorkspace.current(scope)
 function reset(){
   request++
   clearJobs()
   if(confirm.open)confirm.close('no')
   if(dialog.open)dialog.close()
   scope=active=access=null
   tabs.clear()
   output.replaceChildren()
   $('#termTabs').replaceChildren()
   entry.classList.remove('term-busy')
   $('#termPath').textContent=$('#termPath').title=editor.value=status.textContent=''
   confirm.querySelector('pre').textContent=confirm.querySelector('p').textContent=''
 }
 function sync(changed=false){
   if(changed||scope&&(!matches()||!state.ready))reset()
   local.disabled=!state.terminal
   background.disabled=!id||state.meta?.id!==id||state.meta?.readOnly||!state.background?.list
   background.title=!state.background?.list?'当前版本不支持后台任务':background.disabled?'请先打开可用的本机会话。':'管理当前会话的后台任务'
   entry.disabled=!state.ready||local.disabled&&background.disabled
   entry.title=!state.ready?'等待 Codex 连接':entry.disabled?'当前版本不支持本机终端':'打开本机终端和后台任务'
 }
 function choose(tab){
   active=tab
   editor.value=tab.text
   limit.value=tab.seconds
   mode.value='read-only'
   render()
   if(!editor.disabled)editor.focus()
 }
 function add(){
   if(tabs.size>=6)return
   let index=1
   while(tabs.has(index))index++
   const tab={index,rows:[],busy:false,text:'',seconds:'15'}
   tabs.set(index,tab)
   choose(tab)
 }
 function drop(tab){
   if(tab.busy)return
   tabs.delete(tab.index)
   if(!tabs.size)add()
   else if(tab===active)choose([...tabs.values()].at(-1))
   else render()
 }
 function controls(){
   const ready=!!access?.ready
   $('#termSetup').hidden=ready||!access||!state.settingsActions?.sandbox
   $('#termRefresh').hidden=ready||!access
   $('#termAdd').disabled=tabs.size>=6
   $('#termClear').disabled=active.busy||!active.rows.length
   mode.options[1].disabled=!access?.canWrite||permission!=='workspace-write'
   if(mode.options[1].disabled)mode.value='read-only'
   mode.disabled=limit.disabled=!ready||active.busy
   editor.disabled=!ready||active.busy
   $('#termRun').disabled=editor.disabled||!editor.value.trim()
   status.textContent=!access?'正在检测 Windows 沙箱…':!ready?access.message:
     active.busy?'正在运行，收起后继续执行。':active.note||'Windows 沙箱已就绪 · 不支持交互输入或手动中断'
   entry.classList.toggle('term-busy',[...tabs.values()].some(tab=>tab.busy))
 }
 // Only file-shaped references go to the project-root-checked preview. Output stays plain text.
 function withLinks(el,text){
   const file=/(^|[\s("'=])((?:[a-z]:[\\/])?(?:[\w\u3400-\u9fff.@-]+[\\/])*[\w\u3400-\u9fff.@-]+\.[a-z0-9]{1,12})(?::|#L)([1-9]\d{0,6})(?::\d+)?(?=$|[\s:),;"'])/gim
   let start=0,count=0
   for(const match of text.matchAll(file)){
     const [,before,path,line]=match
     if(++count>60)break
     if(path.split(/[\\/]/).includes('..'))continue
     el.append(text.slice(start,match.index)+before)
     const link=button(match[0].slice(before.length),()=>{
       if(!matches())return
       dialog.close()
       window.mossPreview(path+'#L'+line,scope.cwd)
     },'term-link')
     link.title='在项目中查看第 '+line+' 行'
     el.append(link)
     start=match.index+match[0].length
   }
   el.append(text.slice(start))
 }
 function rowView(row){
   const box=make('div','','term-record')
   const line=make('div','','term-command row')
   line.append(icon('terminal'),make('code',row.text),make('span',row.write?'可写':'只读'))
   box.append(line)
   if(row.pending){box.append(make('div','等待命令结束…','term-progress'));return box}
   const content=[row.stdout,row.stderr].filter(Boolean).join('\n').trimEnd()
   if(content){
     const pre=make('pre')
     withLinks(pre,content)
     box.append(pre)
   }
   const actions=make('div','','term-result row')
   const result=row.error?'执行失败':'退出码 '+row.exitCode+'  ·  '+(row.elapsed/1000).toFixed(2)+' 秒'
   actions.append(make('span',result,row.error||row.exitCode!==0?'term-fail':''))
   const reuse=button('重填',()=>{
     if(active.busy)return
     editor.value=active.text=row.text
     controls()
     editor.focus()
   },'end')
   reuse.disabled=active.busy
   actions.append(reuse)
   if(content){
     actions.append(button('复制',async()=>{
       const tab=active
       try{await navigator.clipboard.writeText(content);tab.note='已复制输出。'}catch{tab.note='无法复制，请选中文本后按 Ctrl + C。'}
       if(active===tab)controls()
     }),button('引用到对话',()=>{
       if(!matches()||input.readOnly||submitting||switching){status.textContent='会话暂时不可编辑。';return}
       dialog.close()
       quoteMessage({text:content})
     },'term-quote'))
   }
   box.append(actions)
   return box
 }
 function render(){
   const list=$('#termTabs')
   list.replaceChildren()
   for(const tab of tabs.values()){
     const item=make('div','','row term-tab')
     const pick=button('终端 '+tab.index,()=>choose(tab))
     pick.setAttribute('aria-pressed',String(active===tab))
     if(tab.busy)pick.classList.add('term-running')
     const close=button('',()=>drop(tab),'icon')
     close.disabled=tab.busy
     close.append(icon('close'))
     close.title='关闭标签并清除其临时记录'
     close.setAttribute('aria-label','关闭终端 '+tab.index)
     item.append(pick,close)
     list.append(item)
   }
   list.querySelector('[aria-pressed=true]')?.scrollIntoView({block:'nearest',inline:'nearest'})
   output.replaceChildren(...active.rows.map(rowView))
   if(!active.rows.length){
     const empty=make('div','','term-empty')
     empty.append(icon('terminal'),make('strong','Windows PowerShell'),make('span','命令在当前项目内执行。只有主动引用的输出才会进入对话草稿。'))
     output.append(empty)
   }
   output.scrollTop=output.scrollHeight
   controls()
 }

 async function check(){
   const key=++request
   access=null
   render()
   try{
     const result=await rpc('terminal',{...scope,operation:'check'})
     if(key!==request)return
     access=result
   }catch(error){
     if(key!==request)return
     access={ready:false,message:error.message}
   }
   controls()
   if(dialog.open&&jobs.hidden&&!editor.disabled)editor.focus()
 }
 const jobs=$('#termJobs'),jobList=$('#termJobList'),jobStatus=$('#termJobStatus')
 const background=$('#termBackground'),local=$('#termLocal'),refresh=$('#termJobRefresh'),clean=$('#termJobClean')
 let jobPage=null,jobVersion=0,jobTimer,jobBusy=false,jobLoading=false
 const viewingJobs=()=>dialog.open&&!jobs.hidden&&matches()
 function clearJobs(){
   clearTimeout(jobTimer)
   jobVersion++
   jobBusy=jobLoading=false
   jobPage=null
   jobList.replaceChildren()
   jobStatus.textContent=''
 }
 function jobControls(){
   refresh.disabled=jobBusy||jobLoading
   clean.disabled=refresh.disabled||!jobPage?.rows.length
   clean.hidden=!state.background?.clean
   for(const stop of jobList.querySelectorAll('.term-stop'))stop.disabled=jobBusy||!jobPage
 }
 function renderJob(job){
   const item=make('div','','term-record')
   const heading=make('div','','term-command row')
   const text=make('code',job.command)
   const identity=make('span',job.osPid?'PID '+job.osPid:'任务 '+job.processId)
   identity.title=job.processId
   heading.append(icon('terminal'),text,identity)
   const details=make('div','','term-result row')
   const stats=[]
   if(Number.isFinite(job.cpuPercent))stats.push('CPU '+job.cpuPercent.toFixed(1)+'%')
   if(Number.isFinite(job.rssKb))stats.push((job.rssKb/1024).toFixed(1)+' MiB')
   details.append(make('span',[job.cwd,...stats].join(' · ')))
   const actions=make('div','','term-result row')
   actions.append(button('定位命令',()=>{
     if(!viewingJobs())return
     dialog.close()
     document.dispatchEvent(new Event('moss:conversation'))
     searchTarget={hit:{id,kind:'job',itemId:job.itemId},keyword:''}
     revealSearchTarget()
   }),button('复制命令',async()=>{
     try{await navigator.clipboard.writeText(job.command);jobStatus.textContent='命令已复制。'}
     catch{jobStatus.textContent='请选中命令，按 Ctrl + C 复制。'}
   }))
   if(state.background.terminate)actions.append(button('停止',()=>stopJob(job),'term-stop end'))
   item.append(heading,details,actions)
   return item
 }
 async function loadJobs(note='',passive=false){
   if(!viewingJobs()||jobBusy||jobLoading)return
   clearTimeout(jobTimer)
   const ticket=++jobVersion
   jobLoading=true
   if(!passive)jobStatus.textContent='正在读取当前会话的任务…'
   jobControls()
   try{
     const page=await rpc('background',{...scope,operation:'list'})
     if(!viewingJobs()||ticket!==jobVersion)return
     if(!jobPage||JSON.stringify(jobPage)!==JSON.stringify(page)){
       const top=jobList.scrollTop
       jobList.replaceChildren(...page.rows.map(renderJob))
       if(!page.rows.length)jobList.append(make('div','当前会话没有运行中的后台任务。','term-empty'))
       jobList.scrollTop=top
     }
     jobPage=page
     jobStatus.textContent=note||'当前会话 · '+page.rows.length+' 个任务 · 每 5 秒刷新'
   }catch(error){
     if(ticket!==jobVersion)return
     jobPage=null
     jobList.replaceChildren()
     jobStatus.textContent=error.message
   }finally{
     if(ticket===jobVersion){
       jobLoading=false
       jobControls()
       if(jobPage&&viewingJobs()&&!document.hidden)jobTimer=setTimeout(()=>loadJobs('',true),5000)
     }
   }
 }
 async function stopJob(job){
   if(jobBusy||!jobPage||!viewingJobs()||confirm.open)return
   const before=jobPage
   const ticket=++jobVersion
   clearTimeout(jobTimer)
   jobLoading=false
   jobBusy=true
   jobControls()
   let note=''
   try{
     const command=job?job.command:before.rows.map(j=>j.command).join('\n')
     const question=job?'停止这项后台任务？':'停止当前会话的 '+before.rows.length+' 个后台任务？'
     if(!await ask(command,question,'确认停止',job?.cwd||scope.cwd)||!viewingJobs()||ticket!==jobVersion)return
     jobStatus.textContent='正在核对并停止…'
     await rpc('background',{...scope,operation:job?'terminate':'clean',confirmed:true,
       processId:job?.processId,version:job?.version||before.version})
     note=job?'已停止指定任务。':'已提交当前会话的全部停止请求。'
   }catch(error){
     note=error.name==='TimeoutError'?'操作超时，请核对最新状态。':error.message
   }finally{
     if(ticket===jobVersion){
       jobBusy=false
       void loadJobs(note)
     }
   }
 }
 function page(show){
   dialog.classList.toggle('jobs',show)
   jobs.hidden=!show
   background.setAttribute('aria-pressed',String(show))
   local.setAttribute('aria-pressed',String(!show))
   if(show)void loadJobs()
   else{
     clearJobs()
     if(!active)add()
     void check()
   }
 }
 refresh.onclick=()=>loadJobs()
 clean.onclick=()=>stopJob()
 local.onclick=()=>{if(!jobs.hidden)page(false)}
 background.onclick=()=>{if(jobs.hidden)page(true)}
 dialog.onclose=clearJobs
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&viewingJobs())void loadJobs()})
 function open(){
   if(entry.disabled||dialog.open)return
   if(!matches())reset()
   scope=context()
   mode.value='read-only'
   $('#termPath').textContent=$('#termPath').title=scope.cwd
   dialog.showModal()
   page(local.disabled)
 }
 function ask(text,title='允许这条命令写入当前工作区？',action='确认并运行',path=scope.cwd){
   $('#termConfirmTitle').textContent=title
   $('#termYes').textContent=action
   confirm.querySelector('p').textContent=path
   confirm.querySelector('pre').textContent=text
   return new Promise(resolve=>{
     confirm.onclose=()=>resolve(confirm.returnValue==='yes')
     confirm.returnValue=''
     confirm.showModal()
   })
 }
 async function run(){
   const tab=active
   if(!tab||tab.busy||$('#termRun').disabled||confirm.open||!matches())return
   const text=editor.value,write=mode.value==='workspace-write',seconds=Number(limit.value)
   if(write&&!await ask(text))return
   if(!matches()||tab!==active||!dialog.open||tab.busy)return
   if(write&&(permission!=='workspace-write'||!access?.canWrite)){status.textContent='权限已变化，请重新打开终端。';return}
   const row={text,write,pending:true}
   tab.busy=true
   tab.note=editor.value=tab.text=''
   mode.value='read-only'
   tab.rows.push(row)
   if(tab.rows.length>20)tab.rows.shift()
   render()
   try{
     const result=await rpc('terminal',{...scope,operation:'run',confirmed:true,confirmWrite:write,
       permission:write?'workspace-write':'read-only',text,seconds,tab:tab.index})
     Object.assign(row,result)
   }catch(error){
     row.error=true
     row.stderr=error.message
     if(error.name==='TimeoutError')row.stderr='连接超时，命令状态未知。请先检查项目，避免重复执行。'
   }finally{
     row.pending=tab.busy=false
     if(tabs.get(tab.index)===tab){
       render()
       if(active===tab&&dialog.open&&jobs.hidden&&!editor.disabled)editor.focus()
     }
   }
 }
 $('#termCancel').onclick=()=>confirm.close('no')
 $('#termYes').onclick=()=>confirm.close('yes')
 $('#termRun').onclick=run
 $('#termAdd').onclick=add
 $('#termClear').onclick=()=>{active.rows=[];active.note='';render()}
 $('#termHide').onclick=()=>dialog.close()
 $('#termRefresh').onclick=check
 $('#termSetup').onclick=()=>{dialog.close();window.mossSettings.open('access')}
 editor.oninput=()=>{active.text=editor.value;active.note='';controls()}
 limit.onchange=()=>{active.seconds=limit.value}
 editor.onkeydown=e=>{
   if(e.key==='Enter'&&e.ctrlKey&&!e.isComposing&&!e.repeat){e.preventDefault();void run()}
 }
 entry.onclick=open
 document.addEventListener('moss:conversation',()=>{if(scope&&!matches())reset()})
 window.mossTerminal={sync}
 sync()
})()
