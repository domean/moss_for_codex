'use strict'
;(()=>{
 const dialog=$('#reviewDialog'),form=dialog.querySelector('form')
 const type=$('#reviewType'),value=$('#reviewValue'),instructions=$('#reviewInstructions')
 const submit=form.querySelector('[type="submit"]'),cancel=form.querySelector('[type="button"]')
 const error=form.querySelector('[role="alert"]')
 const labels={uncommittedChanges:'未提交改动',baseBranch:'对比基准分支',commit:'指定提交',custom:'自定义要求'}
 let review=null
 function selectType(){
   const branch=type.value==='baseBranch'
   value.parentElement.hidden=!branch&&type.value!=='commit'
   value.required=!value.parentElement.hidden
   value.previousElementSibling.textContent=branch?'基准分支':'提交哈希'
   value.placeholder=branch?'main 或 origin/main':'短哈希或完整哈希'
   value.maxLength=branch?255:64
   value.value=''
   instructions.parentElement.hidden=type.value!=='custom'
   instructions.required=type.value==='custom'
   error.hidden=true
 }
 type.onchange=selectType
 cancel.onclick=()=>dialog.close()
 dialog.oncancel=event=>{if(submit.disabled)event.preventDefault()}
 dialog.onclose=()=>{if(!dialog.open&&!submit.disabled)review=null}
 function openReview(end){
   const available=state.reviewTargets?.length?state.reviewTargets:['uncommittedChanges']
   const choices=available.filter(key=>labels[key]&&(!state.meta.projectless||key==='custom'))
   if(!choices.length)return warn('请先打开 Git 项目中的会话。')
   const expectedPermission=state.meta.permission
   review={thread:id,draft:input.value,end,expectedPermission}
   const policy=$('#reviewPermission')
   policy.textContent='本次审查沿用会话权限 · '+permInfo(expectedPermission).label
   policy.classList.toggle('full-access',expectedPermission==='danger-full-access')
   type.replaceChildren(...choices.map(key=>new Option(labels[key],key)))
   instructions.value=''
   selectType()
   dialog.showModal()
 }
 form.onsubmit=async event=>{
   event.preventDefault()
   if(!review||review.thread!==id||submitting||submit.disabled)return
   const {thread,draft,end,expectedPermission}=review
   const target={type:type.value}
   if(type.value==='custom')target.instructions=instructions.value.trim()
   if(type.value==='baseBranch')target.branch=value.value.trim()
   if(type.value==='commit')target.sha=value.value.trim()
   error.hidden=true
   submitting=true
   submit.disabled=cancel.disabled=type.disabled=value.disabled=instructions.disabled=true
   submit.textContent='正在启动…'
   input.readOnly=true
   lamp()
   const needsAccess=expectedPermission==='danger-full-access'&&permission!==expectedPermission
   if(needsAccess)dialog.close()
   try{
     await rpc('review',{id:thread,target,expectedPermission})
     if(thread!==id)return
     if(input.value===draft){
       input.setRangeText('',0,end,'start')
       slashMenu.hidden=true
       fitDraft()
     }
     rev=-1
     review=null
     dialog.close()
     warn()
   }catch(err){
     if(needsAccess&&thread===id&&review)dialog.showModal()
     error.textContent=err.message
     error.hidden=false
   }finally{
     submitting=false
     input.readOnly=!!state.meta?.readOnly
     submit.disabled=cancel.disabled=type.disabled=value.disabled=instructions.disabled=false
     submit.textContent='开始审查'
     lamp()
     if(!dialog.open&&id===thread)input.focus()
   }
 }
 const reference=(operation,fields={})=>rpc('threadAttachment',{...window.mossWorkspace.context(),operation,...fields})
 async function remember(file,pin){
   const thread=id
   if(!thread||pin?.disabled||submitting||state.meta?.readOnly)return
   if(pin)pin.disabled=true
   try{
     const result=await reference('add',{path:file.path})
     if(thread!==id)return
     if(pin){
       pin.replaceChildren(icon('check'))
       pin.title='已保存到会话引用'
     }
     warn(result.outcome==='existing'?'此引用已保存。':'已保存，可在回形针菜单中再次选用。')
   }catch(err){if(thread===id)warn(err.message)}
   finally{if(pin)pin.disabled=false}
 }
 async function owners(path,anchor){
   const scope=window.mossWorkspace.context()
   modal('',anchor)
   $('#head').textContent='关联会话 · '+baseName(path)
   const hint=make('p','正在查找已保存此引用的会话…','hint')
   const list=make('div','','owner-list')
   const search=make('button','查找文件记录','btn')
   search.onclick=()=>{panel.close();window.mossWorkspace.open('records',baseName(path))}
   info.append(hint,list,search)
   positionPanel()
   try{
     const {rows}=await libraryRequest('owners',{path})
     if(!panel.open||!list.isConnected||!window.mossWorkspace.current(scope))return
     hint.textContent=rows.length?'共 '+rows.length+' 个会话保存过这个引用。':'暂无保存此引用的会话。可按文件名搜索过往消息中的记录。'
     for(const row of rows){
       const link=make('button','','opt')
       link.title=row.cwd||row.id
       link.append(make('b',row.title||row.id),make('small',[cwdLabel(row.cwd,row),row.archived?'已归档 · 只读':'',row.id===id?'当前会话':''].filter(Boolean).join(' · ')))
       link.onclick=async()=>{
         if(!window.mossWorkspace.current(scope))return panel.close()
         panel.close()
         clearSearch()
         await openThread(row.id,row.archived)
       }
       list.append(link)
     }
   }catch(error){hint.textContent=error.message}
   if(list.isConnected)positionPanel()
 }
 function relink(entry,anchor){
   const thread=id,epoch=state.accountEpoch
   openBrowser('replace',window.mossWorkspace.context().cwd,async selected=>{
     if(thread!==id||epoch!==state.accountEpoch)return
     try{
       await reference('replace',{path:selected,previousPath:entry.path})
       if(thread===id)warn('已重新关联到 '+baseName(selected)+'。')
     }catch(error){if(thread===id)warn(error.message)}
   },anchor)
 }
 function addReferenceList(wrap,browser){
   const section=make('details',null,'thread-references')
   const summary=make('summary','会话引用')
   const list=make('div',null,'reference-list')
   section.append(summary,list)
   wrap.append(section)
   const thread=id
   async function load(){
     if(browser!==browse||thread!==id)return
     const ticket=browser.referencesTicket=(browser.referencesTicket||0)+1
     browser.attachmentRevision=state.attachmentRevision
     list.textContent='正在读取…'
     try{
       const {entries,missing=[]}=await reference('list')
       const unavailable=new Set(missing)
       if(browser!==browse||thread!==id||ticket!==browser.referencesTicket)return
       list.replaceChildren()
       if(!entries.length)list.append(make('small','在草稿附件上点击 +，即可保存引用。'))
       for(const entry of entries){
         const row=make('div',null,'reference-entry')
         const lost=unavailable.has(entry.path)
         const choose=make('button',(lost?'失效 · ':'')+entry.name)
         choose.disabled=lost
         if(lost)browser.selected.delete(entry.path)
         choose.type='button'
         choose.title=entry.path
         choose.setAttribute('aria-pressed',String(browser.selected.has(entry.path)))
         choose.onclick=()=>{
           if(browser.selected.has(entry.path))browser.selected.delete(entry.path)
           else browser.selected.set(entry.path,entry.name)
           renderBrowse()
         }
         row.append(choose)
         if(lost&&!state.meta?.readOnly){
           const replace=make('button','重新关联')
           replace.onclick=()=>relink(entry,panelAnchor)
           row.append(replace)
         }
         const remove=make('button',null,'icon')
         remove.type='button'
         remove.title='移除会话引用'
         remove.setAttribute('aria-label','移除会话引用 · '+entry.name)
         remove.append(icon('close'))
         remove.onclick=async()=>{
           remove.disabled=true
           try{
             await reference('remove',{path:entry.path})
             if(thread!==id||browser!==browse)return
             if(browser.selected.delete(entry.path))renderBrowse()
             else await load()
           }catch(err){
             if(thread===id&&browser===browse)list.append(make('small',err.message))
           }finally{remove.disabled=false}
         }
         if(!state.meta?.readOnly)row.append(remove)
         list.append(row)
       }
     }catch(err){if(thread===id&&ticket===browser.referencesTicket)list.textContent=err.message}
     if(browser===browse&&list.isConnected)positionPanel()
   }
   browser.refreshReferences=load
   section.ontoggle=()=>{
     if(!section.isConnected)return
     browser.referencesOpen=section.open
     if(section.open)void load()
     else positionPanel()
   }
   section.open=!!browser.referencesOpen
 }
 function sync(){
   if(review&&review.thread!==id)dialog.close()
   if(browse?.referencesOpen&&panel.open&&browse.attachmentRevision!==state.attachmentRevision)
     void browse.refreshReferences()
 }
 window.mossSessions={remember,owners,openReview,addReferenceList,sync}
})()
