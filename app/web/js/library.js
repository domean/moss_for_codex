'use strict'
;(()=>{
 const list=$('#sidebarBody'),pinnedList=$('#pinnedList'),sectionList=$('#sectionList'),archiveList=$('#archiveList')
 const projectView=$('#projectView'),newSection=$('#newSection'),filter=$('#unreadOnly'),archive=$('#archives')
 const projectTab=$('[data-library=projects]'),groupTab=$('[data-library=groups]')
 const note=$('#libraryNote'),draftChip=$('#draftSection')
 const pages=new Map(),ordered=new Map(),folded=new Set()
 const none={id:null,name:'未分组'}
 let view='projects',archived=false,onlyUnread=false,initialized=false
 let sections=[],extraUnread=[],epoch,libraryRevision,refreshId=0,change=0,writing=Promise.resolve(),dragged=null,draftGroup=null
 const name=s=>s.pinned?'置顶':s.name
 const groupKey=s=>'section:'+(s.id||'')
 const pinned=()=>sections.find(s=>s.pinned)
 const actions=()=>state.library||{}
 function unique(rows){
   const seen=new Set()
   return rows.filter(row=>!seen.has(row.id)&&seen.add(row.id))
 }
 const visible=rows=>onlyUnread?rows.filter(t=>unread.has(t.id)):rows
 function report(message=''){
   note.textContent=message
   note.hidden=!message
 }
 function persist(){
   const collapsed=[...folded,...collapsedProjects].slice(-2000)
   const saved={view,collapsed}
   writing=writing.then(()=>rpc('sidebar',saved)).catch(e=>warn(e.message))
 }
 let pendingPaint=0
 function repaint(){
   if(pendingPaint){
     cancelAnimationFrame(pendingPaint)
     pendingPaint=0
   }
   change++
   drawSidebar()
 }
 // Parallel page responses should not replace the sidebar once per section.
 function schedulePaint(){
   if(!pendingPaint)pendingPaint=requestAnimationFrame(repaint)
 }
 function newPage(key,params,start=null){
   const page={key,params,start,cursor:start,rows:[],requests:0,loading:false,error:'',seen:new Set()}
   pages.set(key,page)
   return page
 }
 async function load(page,append=false,passive=false){
   if(!state.ready)return
   if(page.loading){page.again=true;return}
   const previous=page.signature
   const retry=!!page.error
   const token=++page.requests
   const valid=()=>pages.get(page.key)===page&&token===page.requests
   page.loading=true
   page.error=''
   const rows=append?page.rows.slice():[]
   const seen=append?new Set(page.seen):new Set()
   let cursor=append?page.cursor:page.start
   const count=append?1:Math.max(1,page.depth||1)
   let depth=append?page.depth||0:0
   try{
     do{
       const result=await libraryRequest('page',{...page.params,cursor})
       if(!valid())return
       if(cursor)seen.add(cursor)
       if(result.cursor&&seen.has(result.cursor))throw Error('会话分页位置重复，请刷新。')
       rows.push(...result.rows)
       cursor=result.cursor
       depth++
     }while(cursor&&!append&&depth<count)
     page.rows=unique(rows)
     page.signature=JSON.stringify([page.rows,cursor])
     page.cursor=cursor
     page.depth=depth
     page.seen=seen
   }catch(e){if(valid())page.error=e.message}
   finally{
     if(valid()){
       page.loading=false
       if(!passive)repaint()
       else if(retry||previous!==page.signature||page.error)schedulePaint()
       if(page.again){page.again=false;void load(page,false,true)}
     }
   }
 }
 async function updateUnread(pass){
   if(archived||!state.threadCursor){
     if(!archived&&extraUnread.length){extraUnread=[];repaint()}
     return
   }
   if(!onlyUnread&&(!actions().indexed||state.preferences?.values?.showUnread===false))return
   try{
     const {rows}=await libraryRequest('unreadRows')
     if(pass!==refreshId||!state.ready)return
     if(JSON.stringify(extraUnread)!==JSON.stringify(rows)){
       extraUnread=rows
       repaint()
     }
   }catch(error){
     if(pass===refreshId&&onlyUnread)report('未能检查更早的未读会话 · '+error.message)
   }
 }
 async function refresh(){
   if(!state.ready)return
   const pass=++refreshId
   list.setAttribute('aria-busy','true')
   try{await refreshPages(pass)}
   finally{
     if(pass===refreshId){
       if(pendingPaint)repaint()
       list.setAttribute('aria-busy','false')
     }
   }
 }
 async function refreshPages(pass){
   const before=JSON.stringify(sections)
   const alive=()=>pass===refreshId&&state.ready
   if(actions().sections){
     try{
       const result=await libraryRequest('list')
       if(!alive())return
       sections=result.sections
       if(draftGroup)chooseDraft(sections.find(s=>s.id===draftGroup.id)||null)
       report()
     }catch(e){
       if(!alive())return
       report('分组暂时无法刷新 · '+e.message)
     }
   }else sections=[]
   if(!alive())return
   const checkUnread=updateUnread(pass)
   const queue=[]
   function include(key,params,start=null){
     let page=pages.get(key)
     if(!page||page.start!==start){
       const depth=page?.depth
       page=newPage(key,params,start)
       page.depth=depth
     }
     queue.push(page)
   }
   const current=new Set([...sections.map(groupKey),groupKey(none)])
   for(const key of pages.keys())if(key.startsWith('section:')&&!current.has(key))pages.delete(key)
   if(archived)include('archive',{scope:'archive'})
   else{
     const groups=view==='groups'?[...sections,none]:sections.filter(s=>s.pinned)
     for(const section of groups)include(groupKey(section),{scope:'section',sectionId:section.id})
     if(view==='projects'){
       if(state.threadCursor&&pages.has('recent'))include('recent',{scope:'recent'},state.threadCursor)
       if(!state.threadCursor)pages.delete('recent')
       for(const page of pages.values())if(page.params.scope==='project')queue.push(page)
     }
   }
   if(before!==JSON.stringify(sections))schedulePaint()
   async function worker(){
     while(queue.length&&alive())await load(queue.shift(),false,true)
   }
   await Promise.all([checkUnread,...Array.from({length:Math.min(3,queue.length)},worker)])
 }
 function more(parent,page,label='加载更多'){
   if(!page||!page.cursor&&!page.error)return
   const button=make('button',page.error?'加载失败，点击重试':page.loading?'加载中…':label,'library-more')
   if(page.error)button.title=page.error
   button.type='button'
   button.disabled=page.loading
   button.onclick=()=>{
     button.disabled=true
     button.textContent='加载中…'
     void load(page,!!page.depth&&!!page.cursor)
   }
   parent.append(button)
 }
 function projectMore(parent,g){
   if(onlyUnread)return
   const key='project:'+g.path.toLowerCase()
   if(pages.has(key))return more(parent,pages.get(key),'加载更多项目会话')
   if(!state.threadCursor)return
   const expand=make('button','查看完整项目会话','library-more')
   expand.onclick=()=>{
     expand.disabled=true
     void load(newPage(key,{scope:'project',cwd:g.path}))
   }
   parent.append(expand)
 }
 function badge(button,rows,project){
   if(project)rows=unique([...rows,...extraUnread.filter(t=>samePath(t.cwd,project)&&!isStandaloneCwd(t.cwd,t)&&t.sectionId!==pinned()?.id)])
   const count=rows.filter(t=>unread.has(t.id)).length
   if(!count||state.preferences?.values?.showUnread===false)return
   const marker=make('small',String(count),'library-count')
   marker.title=count+' 个未读会话'
   button.append(marker)
 }
 function tool(title,symbol,fn){
   const button=make('button','','icon')
   button.type='button'
   button.title=title
   button.setAttribute('aria-label',title)
   button.append(icon(symbol))
   button.onclick=fn
   return button
 }
 function chooseDraft(section){
   draftGroup=section
   draftChip.hidden=!section||!!id
   draftChip.replaceChildren()
   if(section)draftChip.append(icon('folder'),make('span',name(section)),icon('close'))
 }
 draftChip.onclick=()=>chooseDraft(null)
 function updateCached(changeRow){
   // Paged rows can outlive a view switch. Apply acknowledged changes to every visible copy.
   for(const rows of [state.threads,extraUnread,...Array.from(pages.values(),p=>p.rows)]){
     for(const row of rows)changeRow(row)
   }
   if(state.meta)changeRow(state.meta)
   repaint()
 }
 function renamed(threadId,title){
   updateCached(row=>{if(row.id===threadId)row.title=title})
 }
 async function moved(threadId,sectionId){
   updateCached(row=>{if(row.id===threadId)row.sectionId=sectionId})
   await rpc('threads',{passive:true})
   await poll(false)
 }
 async function created(threadId){
   const section=draftGroup,original=epoch
   chooseDraft(null)
   if(!section)return
   try{
     await libraryRequest('move',{threadId,sectionId:section.id,from:null})
     if(original!==epoch)return
     await moved(threadId,section.id)
     await refresh()
   }catch(e){warn('会话已创建，请核对分组。'+e.message)}
 }
 function editSection(anchor,section){
   modal('',anchor)
   $('#head').textContent=section?'编辑分组':'新建分组'
   const form=make('form','','section-form'),title=make('input'),error=make('p')
   title.placeholder='分组名称'
   title.setAttribute('aria-label','分组名称')
   title.value=section?.name||''
   title.maxLength=120
   title.required=true
   const pictures=make('div','','row'),palette=make('div','','row')
   const choices=['folder','chat','grid','git','file','bulb','terminal']
   const labels=['文件夹','对话','应用','开发','文档','灵感','终端']
   let symbol=section?.appearance?.icon||'folder'
   let color=section?.appearance?.color||''
   function select(parent,button){
     for(const item of parent.children)item.setAttribute('aria-pressed',String(item===button))
   }
   let changed=!section
   choices.forEach((key,index)=>{
     const button=tool(labels[index],key,()=>{changed=true;symbol=key;select(pictures,button)})
     button.setAttribute('aria-pressed',String(key===symbol))
     pictures.append(button)
   })
   const colors=['','#ff796f','#e9bb73','#79d79c','#79c6ff','#b797fd','#ed93bf']
   for(const [index,value] of colors.entries()){
     const button=make('button','','swatch')
     button.type='button'
     button.title=['跟随主题','红','金','绿','蓝','紫','粉'][index]
     button.setAttribute('aria-label',button.title)
     button.style.setProperty('--swatch',value||'var(--a)')
     button.setAttribute('aria-pressed',String(value===color))
     button.onclick=()=>{changed=true;color=value;select(palette,button)}
     palette.append(button)
   }
   const save=make('button',section?'保存':'创建','btn primary')
   form.append(title,pictures,palette,error,save)
   info.append(form)
   positionPanel()
   title.select()
   const openingEpoch=epoch
   form.onsubmit=async e=>{
     e.preventDefault()
     if(save.disabled||openingEpoch!==epoch)return
     save.disabled=true
     try{
       const result=await libraryRequest(section?'update':'create',{name:title.value,sectionId:section?.id,
         original:section?.version,appearance:changed?{icon:symbol,color}:undefined})
       if(openingEpoch!==epoch)return
       if(form.isConnected)panel.close()
       folded.delete(groupKey(result.section))
       chooseView('groups')
     }catch(err){error.textContent=err.message;save.disabled=false}
   }
 }
 async function removeSection(section){
   const original=epoch
   try{
     const check=await libraryRequest('inspect',{sectionId:section.id})
     const prompt=check.count?'组内 '+check.count+' 个会话将移至未分组，保留历史、目录和归档状态。':'此分组为空。'
     if(original!==epoch||!await themedConfirm('删除「'+name(section)+'」？',prompt,'删除分组')||original!==epoch)return
     await libraryRequest('remove',{sectionId:section.id,confirmed:true,version:check.version})
     if(original!==epoch)return
     updateCached(row=>{if(row.sectionId===section.id)row.sectionId=null})
     folded.delete(groupKey(section))
     if(draftGroup?.id===section.id)chooseDraft(null)
     persist()
   }catch(e){warn(e.message)}
   finally{void refresh()}
 }
 function membership(item){
   if(Object.hasOwn(item,'sectionId'))return item.sectionId
   return state.threads.find(t=>t.id===item.id)?.sectionId
 }
 async function move(item,section,beforeThreadId=null){
   const from=membership(item),original=epoch
   let confirmed=false
   if(section.pinned&&from!==null&&from!==section.id){
     if(!await themedConfirm('置顶会话？','置顶将移出原来的分组。取消置顶后，会话会出现在「未分组」。','置顶',item.title))return
     confirmed=true
   }
   if(original!==epoch)return
   try{
     await libraryRequest('move',{threadId:item.id,sectionId:section.id,from,beforeThreadId,confirmed})
     if(original!==epoch)return
     folded.delete(groupKey(section))
     persist()
     await moved(item.id,section.id)
   }catch(e){warn(e.message)}
   finally{await refresh()}
 }
 function chooseDestination(anchor,item){
   modal('',anchor)
   $('#head').textContent='移动会话'
   const from=membership(item)
   const destinations=[...sections,none]
   for(const section of destinations){
     const current=section.id===from
     const button=make('button','','opt'+(current?' cur':''))
     button.append(make('b',name(section)),make('small',current?'当前':''))
     button.disabled=current
     button.onclick=async()=>{
       for(const option of info.querySelectorAll('button'))option.disabled=true
       await move(item,section)
       if(button.isConnected)panel.close()
     }
     info.append(button)
   }
   positionPanel()
 }
 function menu(action,item,anchor,disabled){
   if(!item.archived&&actions().sections&&actions().move){
     const current=sections.find(s=>s.id===membership(item))
     const pin=pinned()
     if(pin)action(current?.pinned?'取消置顶':'置顶',()=>move(item,current?.pinned?none:pin),{disabled})
     action('移动到分组…',()=>chooseDestination(anchor,item),{disabled})
     if(current){
       const rows=ordered.get(groupKey(current))||[]
       const i=rows.findIndex(t=>t.id===item.id)
       if(i>0)action('在组内上移',()=>move(item,current,rows[i-1].id),{disabled})
       if(i>=0&&i+1<rows.length)action('在组内下移',async()=>{
         const page=pages.get(groupKey(current))
         let before=rows[i+2]?.id
         if(!before&&page?.cursor){
           await load(page,true)
           if(page.error)return warn(page.error)
           const index=page.rows.findIndex(r=>r.id===item.id)
           if(index<0)return warn('会话位置已变化，请刷新后重试。')
           before=page.rows[index+2]?.id
         }
         return move(item,current,before||null)
       },{disabled})
       if(!current.pinned)action('移出分组',()=>move(item,none),{disabled})
     }
   }
   if(!item.archived)action(unread.has(item.id)?'标为已读':'标为未读',()=>window.mossReading.mark(item.id),{disabled:!state.ready})
   action('在会话中查找…',async()=>{
     if(id===item.id||await openThread(item.id,!!item.archived))window.mossReading.find()
   },{disabled:!state.ready||switching})
 }
 function dropZone(el,section,before){
   el.ondragover=e=>{
     if(!dragged||dragged.id===before)return
     e.preventDefault()
     e.stopPropagation()
     e.dataTransfer.dropEffect='move'
     el.classList.add('section-over')
   }
   el.ondragleave=()=>el.classList.remove('section-over')
   el.ondrop=e=>{
     el.classList.remove('section-over')
     if(!dragged||dragged.id===before)return
     e.preventDefault()
     e.stopPropagation()
     const item=dragged
     dragged=null
     void move(item,section,before)
   }
 }
 function drag(wrapper,item){
   if(item.archived||!actions().sections||!actions().move)return
   const handle=wrapper.firstElementChild
   handle.draggable=true
   handle.ondragstart=e=>{
     if(state.running?.[item.id]||switching||submitting){e.preventDefault();return}
     dragged=item
     e.dataTransfer.setData('application/x-moss-thread',item.id)
     e.dataTransfer.effectAllowed='move'
   }
   handle.ondragend=()=>{
     dragged=null
     for(const el of all('.section-over'))el.classList.remove('section-over')
   }
   const section=sections.find(s=>s.id===item.sectionId)
   if(section&&(view==='groups'||section.pinned))dropZone(wrapper,section,item.id)
 }
 function renderGroup(parent,section,allRows){
   const key=groupKey(section),page=pages.get(key)
   ordered.set(key,allRows)
   const rows=visible(allRows)
   if(onlyUnread&&!rows.length&&!page?.error)return
   if(section.pinned&&!rows.length&&view==='projects'&&!page?.error)return
   const head=make('div','','section-head row')
   const button=make('button','','proj')
   const group=make('div','','proj-threads')
   group.hidden=folded.has(key)
   button.setAttribute('aria-expanded',String(!group.hidden))
   const symbol=section.appearance?.icon
   const picture=icon(section.pinned?'pin':Object.hasOwn(icons,symbol)?symbol:'folder')
   const color=section.appearance?.color
   if(/^#[0-9a-f]{6}$/i.test(color))picture.style.color=color
   else if(section.pinned)picture.style.color='var(--a)'
   button.append(icon('right','project-chevron'),picture,make('span',name(section)))
   button.title=name(section)
   badge(button,unique([...allRows,...extraUnread.filter(t=>t.sectionId===section.id)]))
   button.onclick=()=>{
     if(group.hidden)folded.delete(key)
     else folded.add(key)
     group.hidden=folded.has(key)
     button.setAttribute('aria-expanded',String(!group.hidden))
     persist()
   }
   head.append(button)
   const create=()=>{
     if(switching||submitting||resolvingDrop)return
     newConversation(state.meta?.cwd||cwd||state.work,section)
     if(compactWindow.matches)body.classList.remove('compact-sidebar-open')
   }
   if(section.id&&actions().move)head.append(tool('在「'+name(section)+'」中新建对话','plus',create))
   if(section.id&&!section.pinned&&(actions().update||actions().remove)){
     const show=event=>openMenu(event,button,action=>{
       if(actions().update)action('编辑分组',()=>editSection(button,section))
       if(actions().remove)action('删除分组…',()=>removeSection(section),{danger:true})
     })
     head.append(tool('管理「'+name(section)+'」','more',show))
     head.oncontextmenu=show
   }
   if(actions().move)dropZone(head,section,null)
   for(const thread of rows)group.append(threadButton(thread,true))
   if(!rows.length&&!page?.error)group.append(make('div',page?.depth?'暂无会话':'正在加载…','empty'))
   if(!onlyUnread)more(group,page)
   parent.append(head,group)
 }
 function draw(){
   if(!initialized&&state.sidebar){
     initialized=true
     view=state.sidebar.view==='groups'?'groups':'projects'
     for(const key of state.sidebar.collapsed||[]){
       if(typeof key!=='string')continue
       if(key.startsWith('section:'))folded.add(key)
       else collapsedProjects.add(key)
     }
   }
   const nextEpoch=state.accountEpoch||0
   if(epoch!==nextEpoch||!state.ready&&(sections.length||pages.size)){
     refreshId++
     list.setAttribute('aria-busy','false')
     pages.clear()
     dragged=null
     sections=[]
     extraUnread=[]
     report()
     archiveList.replaceChildren()
     archived=onlyUnread=false
     epoch=nextEpoch
     libraryRevision=undefined
     chooseDraft(null)
     sideSig=''
   }
   if(state.ready&&libraryRevision!==state.libraryRevision){
     libraryRevision=state.libraryRevision
     if(!actions().sections)view='projects'
     void refresh()
   }
   const meta=state.meta?.id===id&&!state.meta.archived?state.meta:null
   const signature=JSON.stringify([view,archived,onlyUnread,change,state.ready,meta?.id,meta?.sectionId,
     state.aliases,state.preferences?.values?.showUnread,[...unread],state.threadCursor,
     state.threads.map(t=>[t.id,t.title,t.cwd,t.projectless,t.sectionId])])
   if(signature===sideSig)return
   sideSig=signature
   const scroll=list.scrollTop
   sidebarThreads.clear()
   ordered.clear()
   groupTab.hidden=!actions().sections
   newSection.hidden=view!=='groups'||archived||!actions().create
   projectTab.setAttribute('aria-pressed',String(!archived&&view==='projects'))
   groupTab.setAttribute('aria-pressed',String(!archived&&view==='groups'))
   archive.setAttribute('aria-pressed',String(archived))
   filter.setAttribute('aria-pressed',String(onlyUnread))
   filter.hidden=archived
   draftChip.hidden=!!id||!draftGroup
   pinnedList.replaceChildren()
   sectionList.replaceChildren()
   archiveList.replaceChildren()
   archiveList.hidden=!archived
   projectView.hidden=archived||view!=='projects'
   if(projectView.hidden){
     $('#projectList').replaceChildren()
     $('#history').replaceChildren()
   }
   if(archived){
     const page=pages.get('archive')
     archiveList.append(make('div','已归档','label'))
     for(const t of page?.rows||[])archiveList.append(threadButton(t,false))
     if(!page?.rows.length&&!page?.error)archiveList.append(make('div',page?.depth?'暂无归档会话':'正在加载…','empty'))
     more(archiveList,page)
   }else{
     const initial=state.threads.slice()
     if(meta&&!initial.some(t=>t.id===meta.id))initial.unshift(meta)
     const tail=pages.get('recent')
     const base=unique([...initial,...(tail?.rows||[]),...(onlyUnread?extraUnread.filter(t=>unread.has(t.id)):[])])
     const byId=new Map(base.map(t=>[t.id,t]))
     const pin=pinned()
     const used=new Set()
     function show(parent,section){
       const page=pages.get(groupKey(section))
       const belongs=t=>(t.sectionId||null)===section.id&&!used.has(t.id)
       const members=(page?.rows||[]).map(t=>byId.get(t.id)||t).filter(belongs)
       const extra=base.filter(t=>belongs(t)&&(!page?.cursor||t.id===id||onlyUnread||state.running?.[t.id]))
       const rows=unique(section.id?[...members,...extra]:[...extra,...members])
       rows.forEach(row=>used.add(row.id))
       renderGroup(parent,section,rows)
     }
     if(pin)show(pinnedList,pin)
     if(view==='groups'){
       for(const section of sections)if(!section.pinned)show(sectionList,section)
       show(sectionList,none)
       if(onlyUnread&&!sidebarThreads.size)sectionList.append(make('div','暂无未读会话','empty'))
     }else{
       const projectRows=[...pages.values()].filter(p=>p.params.scope==='project').flatMap(p=>p.rows)
       const rows=unique([...base,...projectRows]).filter(t=>!used.has(t.id)&&(!pin||t.sectionId!==pin.id))
       renderProjects(projectGroups(visible(rows)),onlyUnread)
       const recent=$('#recentMore')
       recent.replaceChildren()
       if(onlyUnread&&!sidebarThreads.size)recent.append(make('div','暂无未读会话','empty'))
       if(state.threadCursor&&!onlyUnread){
         if(tail)more(recent,tail)
         else{
           const button=make('button','加载更多','library-more')
           button.onclick=()=>{button.disabled=true;void load(newPage('recent',{scope:'recent'},state.threadCursor))}
           recent.append(button)
         }
       }
     }
   }
   list.scrollTop=scroll
 }
 function chooseView(next){
   view=next
   archived=false
   persist()
   repaint()
   void refresh()
 }
 projectTab.onclick=()=>chooseView('projects')
 groupTab.onclick=()=>chooseView('groups')
 newSection.onclick=()=>editSection(newSection)
 archive.onclick=()=>{
   archived=!archived
   if(archived)onlyUnread=false
   repaint()
   void refresh()
 }
 filter.onclick=()=>{onlyUnread=!onlyUnread;repaint();void refresh()}
 window.mossLibrary={draw,refresh,menu,drag,renamed,projectMore,persist,badge,chooseDraft,created}
 drawSidebar()
})()
