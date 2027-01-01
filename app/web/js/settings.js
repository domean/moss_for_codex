'use strict'
;(()=>{
 const dialog=$('#settingsDialog'),message=$('#settingsMessage'),sections=$('#settingsSections')
 const groups={general:'常规',appearance:'外观',model:'模型',access:'权限与沙箱',memory:'记忆',account:'账户',about:'备份与关于'}
 const confirm=$('#settingsConfirm'),save=$('#prefSave'),picker=$('#prefModel'),level=$('#prefEffort')
 const flags=()=>state.settingsActions||{}
 const skinIndex=()=>Math.max(0,skins.findIndex(s=>s.id===body.dataset.skin))
 const checks={animation:'#prefAnimation',voice:'#prefVoice',completionSound:'#prefSound',showUnread:'#prefUnread'}
 let pref=null,shared=null,sandbox='',busy=false,shownLogin=false,current='general',savedSkin=0
 let initialRead=null
 function fill(el,choices,value){
   el.replaceChildren(...choices.map(([value,title])=>new Option(title,value)))
   el.value=String(value)
   if(el.selectedIndex<0&&el.options.length)el.selectedIndex=0
 }
 function switchTo(name){
   if(current==='memory'&&name!=='memory')forgetView()
   current=name
   for(const tab of sections.children)tab.setAttribute('aria-pressed',String(tab.dataset.section===name))
   for(const page of dialog.querySelectorAll('[data-group]'))page.hidden=page.dataset.group!==name
   $('#settingsContent').scrollTop=0
   message.textContent=''
 }
 for(const [name,label] of Object.entries(groups)){
   const tab=make('button',label)
   tab.dataset.section=name
   tab.onclick=()=>switchTo(name)
   sections.append(tab)
 }
 function ask(title,hint,action){
   $('#settingsQuestion').textContent=title
   confirm.querySelector('p').textContent=hint
   $('#settingsYes').textContent=action
   return new Promise(resolve=>{
     const answer=value=>{confirm.close();resolve(value)}
     $('#settingsYes').onclick=()=>answer(true)
     $('#settingsNo').onclick=()=>answer(false)
     confirm.oncancel=()=>resolve(false)
     confirm.showModal()
   })
 }
 function run(fn){
   return async event=>{
     if(busy)return
     busy=true
     $('#settingsClose').disabled=true
     message.textContent=''
     dialog.setAttribute('aria-busy','true')
     $('#settingsContent').inert=true
     save.disabled=true
     try{await fn(event)}
     catch(e){message.textContent=e.message}
     finally{
       busy=false
       $('#settingsClose').disabled=false
       dialog.removeAttribute('aria-busy')
       $('#settingsContent').inert=false
       save.disabled=!pref
       controls()
     }
   }
 }
 function apply(v){
   if(!v)return
   body.style.setProperty('--chat-font',v.fontSize+'px')
   body.style.setProperty('--chat-width',v.chatWidth+'px')
   body.classList.toggle('no-unread',!v.showUnread)
   bootTheme.configure(v)
 }
 function sample(){
   $('#prefSample').style.fontSize=$('#prefSize').value+'px'
   $('#prefSample').style.borderLeftColor=skins[Number($('#prefSkin').value)]?.c[2]||''
 }
 function efforts(value){
   const choices=effortList(picker.value).map(e=>[e.id,effortLabel(e.id)])
   fill(level,choices.length?choices:[[defaultEffortFor(picker.value),'跟随模型']],value)
   level.disabled=!choices.length
   controls()
 }
 function populate(data){
   pref=data
   const v=data.values
   for(const [name,selector] of Object.entries(checks))$(selector).checked=v[name]
   savedSkin=skinIndex()
   fill($('#prefSkin'),skins.map((skin,i)=>[i,skin.name]),savedSkin)
   fill($('#prefSize'),[14,15,16,17,18,20].map(n=>[n,n+' px']),v.fontSize)
   fill($('#prefWidth'),[820,1020,1260,1520].map(n=>[n,n+' px']),v.chatWidth)
   const items=state.models.map(m=>[m.id,m.name||m.id])
   if(v.model&&!modelItem(v.model))items.push([v.model,v.model+'（当前不可用）'])
   fill(picker,[['','沿用上次选择'],...items],v.model)
   fill($('#prefPermission'),[['read-only','只读模式'],['workspace-write','工作区可写']],v.permission)
   for(const opt of $('#prefPermission').options)opt.disabled=!state.permissions.some(p=>p.id===opt.value)
   $('#prefPermission').disabled=!state.ready
   sample()
   efforts(v.effort)
 }
 function values(){
   const v={...pref.values}
   for(const [name,selector] of Object.entries(checks))v[name]=$(selector).checked
   v.chatWidth=Number($('#prefWidth').value)
   v.fontSize=Number($('#prefSize').value)
   v.permission=$('#prefPermission').value
   v.model=picker.value
   v.effort=v.model&&!modelItem(v.model)?pref.values.effort:level.value
   return v
 }
 function description(v){return (v?.model||'未指定模型')+' · '+(effortLabel(v?.effort)||'默认强度')}

 let memoryReport=null,memoryContext=''
 const memoryDialog=$('#memoryConfirm'),summary=$('#memorySummary'),phrase=$('#memoryPhrase')
 const contextKey=()=>JSON.stringify([state.accountEpoch,id,state.ready])
 function forgetView(){
   memoryReport=null
   memoryContext=contextKey()
   summary.hidden=true
   summary.textContent=$('#memoryCount').textContent=phrase.value=''
   if(memoryDialog.open)memoryDialog.close('no')
 }
 function memoryControls(){
   if(memoryContext!==contextKey())forgetView()
   const caps=flags().memory||{}
   const active=state.ready&&id&&state.meta?.id===id&&!state.meta.readOnly&&!state.meta.archived
   $('#memoryTarget').textContent=!caps.read&&!caps.mode?'当前版本不支持会话记忆。':active?
     '会话 · '+state.meta.title:'请先打开可编辑会话。'
   $('#memoryRead').disabled=!active||!caps.read
   $('#memoryOn').disabled=$('#memoryOff').disabled=!active||!caps.mode||state.state!=='wait'
   $('#memoryStatus').disabled=!state.ready||!caps.status
   $('#memoryReset').disabled=!state.ready||!caps.reset||!memoryReport
   if(!caps.status)$('#memoryCount').textContent='当前版本不支持查询。'
 }
 async function memory(operation,fields={}){
   const key=contextKey()
   const result=await rpc('memory',{operation,id,accountEpoch:state.accountEpoch||0,...fields})
   if(key!==contextKey()||!dialog.open)throw Error('账户或会话已切换，请重新读取。')
   return result
 }
 $('#memoryRead').onclick=run(async()=>{
   summary.hidden=true
   summary.textContent=''
   const data=await memory('read')
   summary.textContent=data.summary||'暂无可读的记忆摘要。'
   summary.hidden=false
 })
 $('#memoryStatus').onclick=run(async()=>{
   memoryReport=null
   $('#memoryCount').textContent=''
   memoryReport=await memory('status')
   $('#memoryCount').textContent=(memoryReport.ready?'已就绪':'尚未就绪')+' · 已整合 '+memoryReport.count+' 个会话'
 })
 function modeAction(mode){
   return run(async()=>{
     const key=contextKey()
     const title=mode==='enabled'?'允许记忆':'停用记忆'
     if(!await ask('为当前会话'+title+'？',state.meta.title+'\n仅更改此会话的记忆模式。',title))return
     if(key!==contextKey())throw Error('会话已切换，请重新确认。')
     await memory('mode',{mode,confirmed:true})
     forgetView()
     message.textContent='已提交「'+title+'」，Codex 已确认接收。'
   })
 }
 $('#memoryOn').onclick=modeAction('enabled')
 $('#memoryOff').onclick=modeAction('disabled')
 phrase.oninput=()=>{$('#memoryYes').disabled=phrase.value!=='清除记忆'}
 $('#memoryCancel').onclick=()=>memoryDialog.close('no')
 $('#memoryYes').onclick=()=>memoryDialog.close('yes')
 $('#memoryReset').onclick=run(async()=>{
   if(!memoryReport)return
   const key=memoryReport.key
   phrase.value=''
   $('#memoryYes').disabled=true
   memoryDialog.returnValue=''
   const proceed=await new Promise(resolve=>{
     memoryDialog.onclose=()=>resolve(memoryDialog.returnValue==='yes')
     memoryDialog.showModal()
   })
   const value=phrase.value
   phrase.value=''
   if(!proceed||memoryReport?.key!==key)return
   try{
     await memory('reset',{key,confirmed:true,phrase:value})
     message.textContent='Codex 已完成记忆重置。可重新查询状态。'
   }finally{forgetView()}
 })
 dialog.addEventListener('close',forgetView)
 let voices=null
 const voicePicker=$('#voicePicker')
 dialog.addEventListener('close',()=>{voices=null})
 function voiceControls(){
   const available=state.ready&&state.voiceRead&&state.account?.type==='chatgpt'
   if(!available||voices?.epoch!==state.accountEpoch)voices=null
   $('#voiceRead').disabled=!available
   $('#accountVoices').hidden=!voices
   $('#voiceApply').disabled=!state.voiceWrite||!voices||voicePicker.value===voices.selected
   const option=voices?.choices.find(item=>item.value===voicePicker.value)
   $('#voiceDescription').textContent=!available?'需要支持音色设置的 ChatGPT 账户。':
     option?.description||'音色保存在当前账户，下一次语音对话使用新设置。'
 }
 async function requestVoices(operation,fields={}){
   const epoch=state.accountEpoch
   const data=await rpc('voice',{operation,accountEpoch:epoch,...fields})
   if(epoch!==state.accountEpoch||!dialog.open)return
   voices={...data,epoch}
   fill(voicePicker,data.choices.map(item=>[item.value,item.name]),data.selected)
 }
 $('#voiceRead').onclick=run(()=>requestVoices('readVoice'))
 voicePicker.onchange=voiceControls
 $('#voiceApply').onclick=run(async()=>{
   const previous=voices?.selected,value=voicePicker.value,epoch=voices?.epoch
   if(!await ask('更新账户音色？','将当前 ChatGPT 账户的语音回复改为「'+voicePicker.selectedOptions[0].text+'」。','更新音色'))return
   if(epoch!==state.accountEpoch)throw Error('账户已切换，请重新读取。')
   await requestVoices('setVoice',{previous,value,confirmed:true})
   message.textContent='账户音色已更新。'
 })
 function controls(){
   if(!dialog.open)return
   memoryControls()
   voiceControls()
   const f=flags(),a=state.account
   const available=state.ready||state.conn==='login'
   $('#settingsVersion').textContent='MOSS Station 1.1.0 · '+(state.version||'Codex 尚未连接')
   $('#settingsFeatures').textContent='已检测接口 · '+(Object.entries({skills:'技能',plugins:'插件',apps:'应用',mcp:'MCP',plan:'计划',queue:'队列',goals:'目标',review:'审查'}).filter(([key])=>state[key]).map(([,v])=>v).join('、')||'暂无')
   $('#prefRestore').disabled=!pref?.canRestore
   $('#sharedRead').disabled=!state.ready||!f.shared
   $('#sharedWrite').disabled=!shared||!modelItem(picker.value)||!state.ready
   $('#sharedRestore').disabled=!shared?.canRestore||!state.ready
   $('#sharedDescription').textContent=!f.shared?'当前 Codex 未提供带版本的配置写入。':
     shared?'当前用户配置 · '+description(shared):'请先读取用户层当前配置。'
   $('#accountDetails').textContent=a?.type?[(nameSource==='email'?a.email:displayName())||'当前账户',a.type==='chatgpt'?'ChatGPT':a.type,planLabel(a.planType)].filter(Boolean).join(' · '):
     state.conn==='login'?'尚未登录':state.ready?'当前服务无需 ChatGPT 登录':'尚未连接'
   $('#accountProgress').textContent=f.accountMessage||''
   $('#accountLogin').textContent=a?.type?'重新登录':'登录 ChatGPT'
   $('#accountLogin').disabled=!available||!f.login
   $('#accountLogin').hidden=!!f.pendingLogin
   $('#accountCancel').hidden=!f.pendingLogin
   $('#accountLogout').hidden=!a?.type||!f.logout||!!f.pendingLogin
   $('#accountRefresh').disabled=!available
   $('#sandboxCheck').disabled=!available||!f.sandbox
   $('#sandboxProgress').textContent=f.sandboxMessage||''
   $('#sandboxReadout').textContent=!f.sandbox?'当前 Codex 版本不支持检测。':
     ({ready:'沙箱已就绪',notConfigured:'尚未配置沙箱',updateRequired:'需要更新沙箱',unknown:'未识别的状态'})[sandbox]||'点击检测查看当前环境。'
   for(const el of [$('#sandboxNormal'),$('#sandboxAdmin')])el.disabled=!f.setup||f.settingUp||!['notConfigured','updateRequired','ready'].includes(sandbox)
 }
 function sync(){
   apply(state.preferences?.values)
   if(state.conn!=='login')shownLogin=false
   if(dialog.open)controls()
   else if(state.conn==='login'&&!shownLogin&&!document.querySelector('dialog[open]')){
     shownLogin=true
     void open('account')
   }
 }
 async function open(name='general'){
   if(dialog.open||busy)return
   window.mossVoice?.end()
   if(compactWindow.matches)body.classList.remove('compact-sidebar-open')
   shared=null;sandbox='';pref=null
   forgetView()
   switchTo(name)
   dialog.showModal()
   controls()
   const read=initialRead=new AbortController()
   dialog.setAttribute('aria-busy','true')
   $('#settingsContent').inert=true
   save.disabled=true
   try{
     const data=await rpc('preferences',{operation:'read'},read.signal)
     if(initialRead!==read||!dialog.open)return
     populate(data)
     apply(data.values)
   }catch(e){if(initialRead===read)message.textContent=e.message}
   finally{
     if(initialRead===read){
       initialRead=null
       dialog.removeAttribute('aria-busy')
       $('#settingsContent').inert=false
       save.disabled=!pref
       controls()
     }
   }
 }
 function close(){
   if(busy)return
   initialRead?.abort()
   initialRead=null
   dialog.close()
 }
 dialog.oncancel=e=>{e.preventDefault();close()}
 $('#settingsEntry').onclick=e=>{e.stopPropagation();void open()}
 $('#settingsClose').onclick=close
 $('#prefSize').onchange=$('#prefSkin').onchange=sample
 picker.onchange=()=>efforts(defaultEffortFor(picker.value))
 $('#settingsExtensions').onclick=()=>{close();$('#extensionsEntry').click()}
 $('#accountDisplay').onclick=()=>{close();modal('name',profileEl)}
 save.onclick=run(async()=>{
   const requested=Number($('#prefSkin').value)
   const changed=requested!==savedSkin
   const data=await rpc('preferences',{operation:'save',values:values(),version:pref.version})
   state.preferences=pref=data
   apply(data.values)
   if(changed){
     await rpc('skin',{skin:requested})
     selectSkin(requested)
     savedSkin=requested
   }
   message.textContent='已保存本机设置。'
 })
 $('#prefRestore').onclick=run(async()=>{
   if(!await ask('恢复上次本机设置？','当前设置会成为下一份备份。主题与 Codex 共享配置保持原样。','恢复'))return
   const data=await rpc('preferences',{operation:'restore',version:pref.version})
   state.preferences=data
   apply(data.values)
   populate(data)
   message.textContent='已恢复上次本机设置。'
 })
 $('#sharedRead').onclick=run(async()=>{
   shared=await rpc('preferences',{operation:'sharedRead'})
   message.textContent='已读取用户配置。'
 })
 function changeShared(restore){
   return run(async()=>{
     const selection=restore?shared.previous:{model:picker.value,effort:level.value}
     if(!await ask(restore?'恢复共享模型设置？':'修改 Codex 共享模型？','当前 · '+description(shared)+'\n变更后 · '+description(selection)+'\n\n仅写入用户配置层，其他客户端也会受到影响。','确认更改'))return
     try{
       shared=await rpc('preferences',{operation:restore?'sharedRestore':'sharedWrite',version:shared.version,confirmed:true,...selection})
       message.textContent=shared.overridden?'已保存，当前值被更高优先级配置覆盖。':'已核对共享设置，重新加载后生效。'
     }catch(e){shared=null;throw e}
   })
 }
 $('#sharedWrite').onclick=changeShared(false)
 $('#sharedRestore').onclick=changeShared(true)
 const act=(operation,fields={})=>rpc('settingsAction',{operation,...fields})
 $('#accountRefresh').onclick=run(async()=>{message.textContent=(await act('accountRefresh')).message})
 $('#accountLogin').onclick=run(async()=>{
   if(!await ask('使用 ChatGPT 登录？','将优先使用 Chrome 打开 Codex 登录页面。Chrome 不可用时使用系统默认浏览器。请在浏览器中核对当前账户。','打开浏览器'))return
   const link=await act('login',{confirmed:true})
   await rpc('openUrl',{url:link.url})
 })
 $('#accountCancel').onclick=run(async()=>{message.textContent=(await act('cancelLogin',{confirmed:true})).message})
 $('#accountLogout').onclick=run(async()=>{
   const accountEpoch=state.accountEpoch
   if(!await ask('退出当前 Codex 账户？','其他共用此账户的客户端也可能需要重新登录。会话和本地文件会保留。','退出登录'))return
   message.textContent=(await act('logout',{confirmed:true,accountEpoch})).message
 })
 $('#sandboxCheck').onclick=run(async()=>{sandbox=(await act('readiness')).status})
 function setup(mode){
   return run(async()=>{
     const request={...window.mossWorkspace.context(),mode,confirmed:true}
     if(!await ask(mode==='elevated'?'以管理员方式设置沙箱？':'设置 Windows 沙箱？','Codex 将修改本机 Windows 沙箱环境，可能请求系统授权。\n\n当前目录 · '+request.cwd,'开始设置'))return
     message.textContent=(await act('setup',request)).message
     sandbox=''
   })
 }
 $('#sandboxNormal').onclick=setup('unelevated')
 $('#sandboxAdmin').onclick=setup('elevated')
 window.mossSettings={sync,open}
})()
