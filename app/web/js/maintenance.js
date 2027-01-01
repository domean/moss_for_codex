'use strict'
;(()=>{
 const dialog=$('#maintenanceDialog'),content=$('#toolsContent'),close=$('#toolsClose'),notice=$('#toolsNotice')
 const source=$('#marketSource'),ref=$('#marketRef'),list=$('#marketList')
 const choices=$('#migrationRows'),apply=$('#migrationApply')
 const reason=$('#feedbackText'),category=$('#feedbackCategory'),metrics=$('#feedbackMetrics')
 const labels={'app.requests.in_flight':'处理中','app.requests.queued':'排队中','core.threads.live':'活跃会话',resident_mib:'内存 MiB'}
 let section='',context=null,waiting=false,detected=null,backup=null,feedback=null,dirty=false
 const flags=()=>state.maintenance||{}
 function current(){
   return state.ready&&window.mossWorkspace.current(context)
 }
 async function request(operation,options={}){
   if(!current())throw Error('账户或项目已变化，请重新打开。')
   const data=await rpc('maintenance',{...context,section,operation,...options})
   if(!current())throw Error('操作期间项目或账户发生变化，请刷新。')
   return data
 }
 async function perform(fn){
   if(waiting)return
   waiting=true
   content.inert=true
   content.setAttribute('aria-busy','true')
   close.disabled=true
   notice.textContent='正在处理…'
   try{
     const result=await fn()
     notice.textContent=result||''
   }catch(e){notice.textContent=e.message}
   finally{
     waiting=false
     close.disabled=false
     content.inert=false
     content.removeAttribute('aria-busy')
     if(!current())dialog.close()
   }
 }
 function button(title,click){
   const element=make('button',title)
   element.onclick=click
   return element
 }
 function renderMarkets(data){
   list.replaceChildren()
   $('#marketHint').textContent=!data.enabled?'当前配置已关闭插件功能。':
     !data.rows.length?'暂无自行配置的市场。':'安装及启停插件请前往扩展页。'
   for(const row of data.rows){
     const line=make('div','','row'),info=make('div')
     const meta=[row.source,row.ref,row.revision,row.auto?'自动更新':''].filter(Boolean).join(' · ')
     info.append(make('b',row.name),make('small',meta))
     line.append(info)
     const change=op=>perform(()=>market(op,{name:row.name,version:data.version}))
     if(row.git&&flags().upgrade)line.append(button('更新',()=>change('upgrade')))
     if(flags().remove)line.append(button('移除',()=>change('remove')))
     list.append(line)
   }
 }
 async function readMarkets(){
   if(!flags().markets)return '当前版本无法读取市场来源。'
   renderMarkets(await request('markets'))
 }
 async function market(change,fields){
   const preview=await request('planMarket',{change,...fields})
   const label={add:'添加',remove:'移除',upgrade:'更新'}[change]
   const details=[preview.name,preview.source,preview.ref].filter(Boolean).join('\n')
   const hint=change==='remove'?'将移除共享市场配置，Codex 可能清理对应的仓库缓存。':'请确认来源可信。此操作会更新共享市场配置，插件安装需另行确认。'
   if(!await themedConfirm(label+'插件市场？',hint,label+'市场',details))return
   const result=await request('applyMarket',{ticket:preview.ticket,confirmed:true})
   dirty=true
   renderMarkets(result)
   if(change==='add')source.value=ref.value=''
   return result.already?'已存在该市场。':'已'+label+'市场 · '+result.name
 }
 $('#marketRead').onclick=()=>perform(readMarkets)
 $('#marketAdd').onclick=()=>perform(()=>market('add',{source:source.value,ref:ref.value}))
 function clearScan(){
   detected=null
   choices.replaceChildren()
   apply.hidden=true
 }
 async function inspect(){
   const data=await request('inspect')
   $('#migrationRoot').textContent=data.root
   backup=data.backup
   $('#migrationBackup').hidden=!backup.version
   $('#migrationRestore').disabled=!backup.available
   $('#migrationWhen').textContent=!backup.version?'':new Date(backup.created).toLocaleString()+' · '+backup.count+' 个文件'+
     (backup.available?'':' · 文件已被修改，自动恢复已锁定。')
 }
 $('#migrationState').onclick=()=>perform(inspect)
 $('#migrationScan').onclick=()=>perform(async()=>{
   clearScan()
   await inspect()
   detected=await request('detect')
   for(const row of detected.rows){
     const line=make('label','','tools-check'),check=make('input'),copy=make('span')
     check.type='checkbox'
     check.value=row.type
     copy.append(make('b',row.title),make('small',[row.target,...row.names].join(' · ')))
     line.append(check,copy)
     choices.append(line)
   }
   apply.hidden=!detected.rows.length||!flags().migrate
   if(detected.excluded)return '已排除 '+detected.excluded+' 组超出本项目可恢复范围的配置。'
   if(!detected.rows.length)return '此项目没有可迁移的配置。'
   if(!flags().migrate)return '当前版本仅支持检测。'
 })
 apply.onclick=()=>perform(async()=>{
   const types=Array.from(choices.querySelectorAll('input:checked'),el=>el.value)
   if(!types.length)return '请选择要迁移的配置类型。'
   const rows=detected.rows.filter(r=>types.includes(r.type))
   const summary=rows.map(row=>row.title+' → '+row.target).join('\n')
   const executes=types.some(type=>['HOOKS','MCP_SERVER_CONFIG'].includes(type))
   const warning=executes?'钩子或 MCP 可能执行本地命令，请先确认来源可信。':'请核对将写入的项目文件。'
   if(!await themedConfirm('导入项目配置？',warning+' 本次修改会替换上一份恢复点。','确认导入',detected.root+'\n'+summary))return
   const version=detected.version
   clearScan()
   const result=await request('apply',{version,types,confirmed:true})
   dirty=true
   if(result.pending)return '导入仍在运行，请稍后点击「检查恢复点」。'
   await inspect()
   return '导入成功 '+result.success+' 项，失败 '+result.failed+' 项，变更 '+result.count+' 个文件。'
 })
 $('#migrationRestore').onclick=()=>perform(async()=>{
   if(!backup?.available)return
   if(!await themedConfirm('恢复迁移前的文件？','将还原修改过的文件，并移除本次迁移新增的文件。','确认恢复',
     $('#migrationRoot').textContent+'\n'+backup.count+' 个文件'))return
   const result=await request('restore',{version:backup.version,confirmed:true})
   clearScan()
   dirty=true
   await inspect()
   return '已恢复并核对 '+result.count+' 个文件。'
 })
 async function diagnostics(){
   const group=$('#diagValues')
   group.replaceChildren()
   if(!flags().diagnostics)return '此版本未提供服务诊断。'
   const data=await request('diagnostics')
   for(const [key,label] of Object.entries(labels)){
     const value=key==='resident_mib'?data.memory:data.gauges[key]
     const tile=make('div')
     tile.append(make('small',label),make('b',String(value??'—')))
     group.append(tile)
   }
 }
 function clearFeedback(){
   feedback=null
   $('#feedbackReady').hidden=true
   $('#feedbackBody').textContent=''
 }
 for(const el of [reason,metrics,category])el.oninput=clearFeedback
 $('#diagRead').onclick=()=>perform(diagnostics)
 $('#feedbackPreview').onclick=()=>perform(async()=>{
   clearFeedback()
   feedback=await request('preview',{reason:reason.value,classification:category.value,metrics:metrics.checked})
   const values=Object.entries(feedback.metrics).map(([key,value])=>labels[key]+' · '+value)
   $('#feedbackBody').textContent=[category.selectedOptions[0].text,feedback.reason,...values].join('\n')
   $('#feedbackReady').hidden=false
   $('#feedbackReady').scrollIntoView({block:'nearest'})
 })
 for(const [buttonId,op] of [['#feedbackSave','save'],['#feedbackSend','upload']]){
   $(buttonId).onclick=()=>perform(async()=>{
     const upload=op==='upload'
     if(!feedback)return
     if(!await themedConfirm(upload?'提交反馈给 OpenAI？':'保存本机反馈文件？',
       upload?'以下内容会发送给 OpenAI。':'在本机 MOSS 数据目录生成 ZIP 文件。',upload?'确认提交':'保存本机',
       $('#feedbackBody').textContent))return
     const ticket=feedback.ticket
     clearFeedback()
     const result=await request(op,{ticket,confirmed:true})
     if(upload){reason.value='';return '反馈已提交。'}
     return '已保存到 '+result.savePath
   })
 }
 function select(name){
   if(waiting)return
   section=name
   clearFeedback()
   clearScan()
   content.scrollTop=0
   for(const tab of dialog.querySelectorAll('[data-tools]'))tab.setAttribute('aria-pressed',String(tab.dataset.tools===name))
   for(const view of dialog.querySelectorAll('[data-tools-view]'))view.hidden=view.dataset.toolsView!==name
   const f=flags()
   $('#marketAdd').disabled=!f.add
   $('#migrationScan').disabled=!f.detect
   $('#diagRead').disabled=metrics.disabled=!f.diagnostics
   $('#feedbackSave').disabled=!f.save
   $('#feedbackSend').disabled=!f.upload
   void perform({markets:readMarkets,migration:inspect,feedback:diagnostics}[name])
 }
 function open(name){
   context=window.mossWorkspace.context()
   if(!current())return warn('请先连接 Codex。')
   window.mossVoice?.end()
   dialog.showModal()
   select(name)
 }
 for(const tab of dialog.querySelectorAll('[data-tools]'))tab.onclick=()=>select(tab.dataset.tools)
 $('#marketEntry').onclick=()=>open('markets')
 $('#migrationEntry').onclick=()=>open('migration')
 $('#diagnosticEntry').onclick=()=>open('feedback')
 close.onclick=()=>dialog.close()
 dialog.oncancel=e=>{if(waiting)e.preventDefault()}
 dialog.onclose=()=>{
   clearFeedback()
   clearScan()
   context=backup=null
   reason.value=source.value=ref.value=''
   metrics.checked=false
   category.selectedIndex=0
   list.replaceChildren()
   $('#migrationBackup').hidden=true
   $('#migrationRoot').textContent=''
   if(dirty&&!$('#extensionsPage').hidden)$('#extRefresh').click()
   dirty=false
 }
 window.mossMaintenance={sync(){if(dialog.open&&!current()&&!waiting)dialog.close()}}
})()
