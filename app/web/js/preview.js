'use strict'
;(()=>{
 const box=$('#filePreview'),toggle=$('.pv-toggle'),grip=$('.pv-grip')
 const area=$('#filePreview textarea'),render=$('.pv-render'),status=$('.pv-status')
 const browser=$('#pvBrowser'),filter=$('.pv-filter input'),tree=$('.pv-tree')
 const title=$('.pv-head strong'),select=$('.pv-head select'),path=$('.pv-path span')
 const button=name=>box.querySelector('[data-do="'+name+'"]')
 const interactive=button('interactive')
 const execute=button('executePlan'),confirmation=$('#planConfirm')
 const tabName=doc=>doc.plan?planTitle(doc.text):baseName(doc.path)
 const isHtml=doc=>/\.html?$/i.test(doc.path)
 const tabs=new Map()
 let project=$('#project').title||cwd,root=project,current=null,directory=null,request=0
 const browsing=()=>!browser.hidden
 const dirty=doc=>doc?.draft!=null&&doc.draft!==doc.text
 function message(text,error=false){
   status.querySelector('span').textContent=text
   status.classList.toggle('error',error)
 }
 function label(btn,text){btn.title=text;btn.setAttribute('aria-label',text)}
 function show(){
   document.dispatchEvent(new Event('moss:preview'))
   box.hidden=false
   body.classList.add('preview-open')
   toggle.setAttribute('aria-expanded','true')
   toggle.title='收起文件预览'
 }
 function setLoading(busy){
   box.setAttribute('aria-busy',String(busy))
   button('owners').disabled=busy
   $('.pv-tools').inert=busy
 }
 function invalidate(){
   setLoading(false)
   return ++request
 }
 function hide(){
   invalidate()
   confirmation.close()
   stopWatch()
   render.querySelector('video')?.pause()
   if(render.querySelector('iframe'))render.replaceChildren()
   box.hidden=true
   body.classList.remove('preview-open','preview-wide')
   toggle.setAttribute('aria-expanded','false')
   toggle.title='打开文件预览'
   updateWidth()
 }
 function updateWidth(){
   const wide=body.classList.contains('preview-wide')
   button('wide').replaceChildren(icon(wide?'collapse':'expand'))
   label(button('wide'),wide?'恢复分栏':'展开预览')
 }
 function setProject(next){
   if(current?.plan&&current.plan.id!==id){
     hide()
     current=null
   }
   if(samePath(next,project))return syncWatch()
   stopWatch()
   project=next
   root=next
   current=directory=null
   invalidate()
   if(!box.hidden)list()
 }
 function setView(isList,location){
   const plan=!isList&&current?.plan
   browser.hidden=!isList
   button('owners').hidden=isList||!!plan||!state.library?.owners
   window.mossWorkspace.previewChanged(isList||plan?null:location)
   syncWatch()
   title.hidden=!isList
   select.hidden=isList
   path.title=location
   const base=root.replace(/[\\/]+$/,'')
   const relative=base&&samePath(location.slice(0,base.length),base)?baseName(base)+location.slice(base.length):location
   path.textContent=relative.replace(/[\\/]/g,'  /  ')
   path.scrollLeft=path.scrollWidth
   button('parent').hidden=!isList||!directory?.parent
   button('tree').setAttribute('aria-expanded',String(isList))
   button('tree').disabled=isList&&!current
   label(button('tree'),isList&&current?'返回 '+tabName(current):'项目文件')
   button('format').hidden=!!plan
   button('source').textContent=plan?'编辑':'源码'
   area.setAttribute('aria-label',plan?'编辑计划':'文件源码')
   execute.hidden=!plan
   box.classList.toggle('plan-view',!!plan)
   $('.pv-tools').hidden=isList||!!current?.kind
   interactive.hidden=true
   area.hidden=render.hidden=true
   render.replaceChildren()
 }
 function fileInfo(){
   if(!current||browsing())return
   const name=tabName(current)
   const changed=dirty(current)
   const readOnly=current.plan&&(state.meta?.readOnly||current.plan.id!==id)
   select.selectedOptions[0].textContent=(changed?'●  ':'')+name
   button('save').disabled=!!readOnly||!changed||!!current.busy
   button('format').disabled=!!current.busy
   button('refresh').disabled=!!current.busy
   area.readOnly=!!readOnly||!!current.busy
   if(current.plan){
     execute.hidden=!!readOnly
     message(current.busy||(readOnly?'只读计划':changed?'请先保存修改':current.saved?'已保存到本机':'计划原文'))
     syncPlanAction()
     return
   }
   const type=current.kind==='html'?'HTML · '+(current.size/1048576).toFixed(1)+' MiB · 只读'
     :{image:'图片',video:'视频'}[current.kind]||'UTF-8'
   interactive.hidden=!current.preview||!current.url||!isHtml(current)||changed
   message(current.busy||(changed?'未保存':type))
 }
 function syncPlanAction(){
   if(!current?.plan||browsing())return
   const plan=current.plan
   if(plan.id!==id||!state.messages.some(row=>row.planDocument&&row.turnId===plan.turnId&&row.itemId===plan.itemId)){
     hide()
     current=null
     return
   }
   execute.disabled=dirty(current)||!!current.busy||submitting||switching||state.state!=='wait'||
     !state.ready||id!==current.plan.id||!!state.meta?.readOnly||state.messages.some(row=>row.question)
 }
 function paint(allowScripts=false){
   const doc=current
   setView(false,doc.path)
   select.replaceChildren()
   for(const tab of tabs.values()){
     if(!samePath(tab.root,root)||(tab.plan&&tab.plan.id!==id))continue
     const name=tab.plan?'计划 · '+tabName(tab):tab===doc?baseName(tab.path):tab.path.slice(root.length).replace(/^[\\/]+/,'')
     const opt=make('option',(dirty(tab)?'●  ':'')+name)
     opt.value=tab.path
     opt.title=tab.plan?tabName(tab):tab.path
     select.append(opt)
   }
   select.value=doc.path
   select.title=doc.plan?tabName(doc):doc.path
   area.value=doc.draft??doc.text??''
   button('preview').setAttribute('aria-pressed',String(doc.preview))
   button('source').setAttribute('aria-pressed',String(!doc.preview))
   fileInfo()
   area.hidden=doc.preview
   render.hidden=!doc.preview
   if(!doc.preview)return
   render.scrollTop=0
   if(isHtml(doc)){
     const frame=make('iframe')
     frame.title=baseName(doc.path)
     const active=allowScripts&&!interactive.hidden
     interactive.setAttribute('aria-pressed',String(active))
     interactive.textContent=active?'关闭交互':'启用交互'
     frame.sandbox=active?'allow-scripts':''
     frame.referrerPolicy='no-referrer'
     if(doc.url&&!dirty(doc))frame.src=doc.url
     else frame.srcdoc=area.value
     render.append(frame)
   }else if(doc.kind){
     const media=make(doc.kind==='image'?'img':'video')
     media.controls=true
     media.onerror=()=>{if(render.contains(media))message('无法显示此媒体，请检查文件或编码格式。',true)}
     media.src=doc.url
     media.title=baseName(doc.path)
     render.append(media)
   }else if(doc.plan||/\.(md|markdown)$/i.test(doc.path)){
     const html=markdownit({html:false,linkify:true}).render(area.value)
     render.innerHTML=DOMPurify.sanitize(html)
   }else render.append(make('pre',area.value))
 }
 const changes=$('#pvChanges'),compare=$('#pvCompare')
 const [localCopy,diskCopy]=compare.querySelectorAll('pre')
 let subscription=null,watchKey='',checkTimer,checkId=0,disk=null
 function resetChanges(){
   disk=null
   changes.hidden=true
   compare.close()
   localCopy.replaceChildren()
   diskCopy.replaceChildren()
 }
 function stopWatch(){
   ++checkId
   clearTimeout(checkTimer)
   subscription?.abort()
   subscription=null
   watchKey=''
   resetChanges()
 }
 function scheduleCheck(){
   clearTimeout(checkTimer)
   if(watchKey)checkTimer=setTimeout(checkFile,220)
 }
 function syncWatch(){
   const target=browsing()?directory:current
   const scope=window.mossWorkspace.context()
   const valid=!box.hidden&&state.ready&&!target?.plan&&target?.path
   const native=!!state.workspace?.watch&&samePath(scope.cwd,root)
   const key=valid?JSON.stringify([scope,root,target.path,browsing(),native]):''
   if(key===watchKey)return
   stopWatch()
   if(!key)return
   watchKey=key
   if(!native){scheduleCheck();return}
   const controller=subscription=new AbortController()
   streamRpc('workspaceWatch',{...scope,path:target.path},controller.signal,event=>{
     if(subscription===controller&&(event.watching||event.changed))scheduleCheck()
   }).catch(()=>{
     // A missing target or older host is still checked on focus and before saving.
     if(subscription===controller)scheduleCheck()
   }).finally(()=>{if(subscription===controller)subscription=null})
 }
 function changed(data,reason){
   resetChanges()
   disk=data
   changes.hidden=false
   changes.querySelector('span').textContent=reason
   button('compare').hidden=data?.text==null
   button('keep').hidden=browsing()||!dirty(current)
   button('reload').hidden=!!data?.missing
   if(dirty(current)&&!browsing())message('有外部修改，未覆盖草稿。',true)
 }
 async function checkFile(){
   const listMode=browsing(),doc=listMode?directory:current
   if(!watchKey||!doc||box.hidden||doc.plan)return
   if(doc.busy)return scheduleCheck()
   const check=++checkId,opened=request,version=doc.version
   const valid=()=>check===checkId&&opened===request&&browsing()===listMode&&doc===(listMode?directory:current)
   try{
     const data=await rpc(listMode?'previewList':'previewRead',{path:doc.path,cwd:root,since:version||'directory'})
     if(!valid())return
     if(doc.busy||version!==doc.version)return scheduleCheck()
     if(data.missing||!listMode&&data.files){
       changed({missing:true},(listMode?'目录':'文件')+'已被删除或移动。'+(!listMode?'仍保留打开的内容。':''))
       return
     }
     if(data.same){
       if(disk||!changes.hidden){resetChanges();fileInfo()}
       return
     }
     if(!samePath(doc.path,data.path))return changed({missing:true},'路径指向已改变，请重新打开。')
     if(listMode){
       const top=tree.scrollTop
       showList(data,true)
       tree.scrollTop=top
       return
     }
     if(dirty(doc)){
       if(disk?.version!==data.version)changed(data,'磁盘内容已改变。请先对比，或保留草稿稍后处理。')
       return
     }
     const top=area.scrollTop,left=area.scrollLeft,start=area.selectionStart,end=area.selectionEnd,scroll=render.scrollTop
     resetChanges()
     useDocument(data,doc)
     paint()
     area.setSelectionRange(start,end)
     area.scrollTop=top
     area.scrollLeft=left
     render.scrollTop=scroll
     message('已从磁盘更新')
   }catch(error){
     if(valid())changed(null,'无法检查变更 · '+error.message)
   }
 }
 function checkOnFocus(){
   if(document.hidden||box.hidden)return
   if(!subscription&&state.workspace?.watch){watchKey='';syncWatch()}
   scheduleCheck()
 }
 addEventListener('focus',checkOnFocus)
 document.addEventListener('visibilitychange',checkOnFocus)
 addEventListener('pagehide',stopWatch)
 button('keep').onclick=()=>{
   changes.hidden=true
   message('已保留草稿。请复制修改后再重新加载磁盘版。')
 }
 button('reload').onclick=refresh
 button('compare').onclick=()=>{
   if(disk?.text==null||browsing())return
   const left=area.value,right=disk.text.replace(/\r\n?/g,'\n')
   let first=0,last=0
   const length=Math.min(left.length,right.length)
   while(first<length&&left[first]===right[first])first++
   while(last<length-first&&left[left.length-last-1]===right[right.length-last-1])last++
   const draw=(pre,text)=>pre.replaceChildren(text.slice(0,first),
     make('mark',text.slice(first,text.length-last)||'▏'),text.slice(text.length-last))
   draw(localCopy,left)
   draw(diskCopy,right)
   compare.showModal()
   for(const pre of [localCopy,diskCopy])pre.querySelector('mark').scrollIntoView({block:'center'})
 }
 for(const pane of [localCopy,diskCopy])pane.onscroll=()=>{
   const other=pane===localCopy?diskCopy:localCopy
   if(other.scrollHeight-other.clientHeight>=pane.scrollTop)other.scrollTop=pane.scrollTop
 }
 button('done').onclick=()=>compare.close()
 button('copyDraft').onclick=()=>copyText(area.value)
 function useDocument(data,prev){
   const text=data.text?.replace(/\r\n?/g,'\n')
   current={...data,text,crlf:data.text?.includes('\r\n'),root,
     preview:!!data.kind||(prev?.kind?false:prev?.preview??/\.(md|markdown|html?)$/i.test(data.path))}
   tabs.set(data.path,current)
 }
 function drawList(){
   const needle=filter.value.trim().toLowerCase()
   const files=directory.files.filter(f=>f.name.toLowerCase().includes(needle))
   const rows=document.createDocumentFragment()
   for(const f of files){
     const row=make('button','','row')
     row.title=f.name
     row.append(icon(f.directory?'folder':'file'),make('span',f.name))
     if(f.directory)row.append(icon('right','end'))
     else{
       const type=f.name.match(/\.([a-z0-9]{1,8})$/i)?.[1]
       row.append(make('small',dirty(tabs.get(f.path))?'未保存':type?.toUpperCase()||'','end'))
     }
     if(f.path===current?.path)row.setAttribute('aria-current','true')
     row.onclick=()=>f.directory?list(f.path):open(f.path,root,f)
     rows.append(row)
   }
   if(!files.length)rows.append(make('p',needle?'没有匹配的文件':'目录为空','empty'))
   tree.replaceChildren(rows)
   tree.scrollTop=0
   message((needle?'匹配 ':'共 ')+files.length+' 项')
 }
 function showList(data,retain=false){
   resetChanges()
   directory=data
   const collator=new Intl.Collator('zh-CN',{numeric:true})
   data.files.sort((a,b)=>Number(b.directory)-Number(a.directory)||collator.compare(a.name,b.name))
   setView(true,data.path)
   button('refresh').disabled=false
   if(!retain)filter.value=''
   drawList()
 }
 function selectDocument(doc){
   current=doc
   const parent=doc.path.slice(0,doc.path.length-baseName(doc.path).length)
   if(!samePath(directory?.path,parent))directory={path:parent}
   paint()
 }
 async function load(action,file,base,refresh=false,hit=null){
   const ticket=++request,original=current?.draft
   const saved=action==='previewRead'&&tabs.get(file)
   show()
   if(!current&&!directory)showList({path:base||'工作区',files:[]})
   message('正在读取…')
   setLoading(true)
   try{
     if(!online||!base)throw Error(online?'请先选择项目目录。':'请从 MOSS.exe 启动以读取本地文件。')
     const data=await rpc(action,{path:file,cwd:base,literal:!!(saved||hit)})
     if(data.files&&dirty(saved))throw Error('原文件已被同名目录替换。')
     if(ticket!==request)return
     if(!samePath(base,root)){root=base;directory=current=null}
     if(data.files)return showList(data)
     const prev=tabs.get(data.path)
     if(refresh&&prev?.draft!==original)return message('编辑内容已变化，保留了最新的草稿。')
     resetChanges()
     if(!refresh&&(dirty(prev)||prev?.busy)){
       current=prev
       current.root=root
     }
     else{
       useDocument(data,prev)
       // Keep drafts, but release the bodies of inactive clean files.
       for(const tab of tabs.values()){
         if(tab!==current&&!tab.plan&&!dirty(tab)&&!tab.busy)tabs.set(tab.path,{path:tab.path,root:tab.root,preview:tab.preview})
       }
     }
     const location=hit?.line?[null,hit.line]:hit||saved?null:/#L(\d+)(?:-L?(\d+))?$/i.exec(file)
     if(location&&current.text!=null&&!current.kind)current.preview=false
     selectDocument(current)
     if(dirty(current)&&data.version!==current.version)changed(data,'磁盘内容已改变。请先对比，或保留草稿稍后处理。')
     if(location&&!area.hidden){
       const lines=area.value.split('\n')
       const first=Math.min(lines.length,Math.max(1,Number(location[1])))
       const last=Math.min(lines.length,Math.max(first,Number(location[2])||first))
       const offset=lines.slice(0,first-1).reduce((total,line)=>total+line.length+1,0)
       const length=lines.slice(first-1,last).join('\n').length
       area.focus({preventScroll:true})
       const start=hit?Math.min(length,hit.column):0
       const end=hit?Math.min(length,start+hit.length):length
       area.setSelectionRange(offset+start,offset+end)
       const lineHeight=parseFloat(getComputedStyle(area).lineHeight)
       if(Number.isFinite(lineHeight))area.scrollTop=Math.max(0,(first-1)*lineHeight-area.clientHeight/3)
       if(hit&&dirty(current))message('保留了未保存内容，磁盘匹配位置可能已变化。')
       else if(length)message(first===last?'第 '+first+' 行':'第 '+first+'–'+last+' 行')
     }
   }catch(e){
     if(ticket!==request)return
     if(dirty(saved)&&!saved.plan&&samePath(saved.root,base)&&samePath(root,base)){
       selectDocument(saved)
       changed({missing:true},'无法读取原文件，已保留草稿。'+e.message)
       return
     }
     if(current)select.value=current.path
     message(e.message,true)
   }finally{if(ticket===request)setLoading(false)}
 }
 function list(dir=root){return load('previewList',dir,root)}
 function open(file,base=project,hit=null){return load('previewRead',file,base||project,false,hit)}
 async function openPlan(plan,refresh=false){
   if(plan.id!==id||!state.messages.some(row=>row.planDocument&&row.turnId===plan.turnId&&row.itemId===plan.itemId))
     return warn('计划已失效，请重新打开会话。')
   const key=JSON.stringify([plan.id,plan.turnId,plan.itemId])
   const ticket=invalidate()
   let doc=tabs.get(key)
   if(refresh||(!dirty(doc)&&!doc?.busy)){
     try{
       const data=await rpc('planRead',plan)
       if(ticket!==request||plan.id!==id)return
       doc={...data,plan,path:key,root:project,preview:true}
       tabs.set(key,doc)
     }catch(error){
       if(ticket===request)warn(error.message)
       return
     }
   }
   root=doc.root
   current=doc
   show()
   paint()
 }
 async function refresh(){
   if(browsing())return list(directory?.path||root)
   const doc=current
   if(dirty(doc)&&!await themedConfirm('重新读取文件？','重新读取会放弃当前修改。','放弃并读取',tabName(doc)))return
   if(!doc||doc!==current||browsing())return
   if(current.plan)return openPlan(current.plan,true)
   return load('previewRead',current.path,current.root,true)
 }
 async function edit(action){
   const doc=current
   if(box.getAttribute('aria-busy')==='true'||!doc||browsing()||doc.busy||doc.kind||doc.plan&&(state.meta?.readOnly||action!=='save'))return
   const save=action==='save'
   if(save&&!dirty(doc))return
   const text=doc.crlf?area.value.replace(/\n/g,'\r\n'):area.value
   doc.busy=save?'正在保存…':'正在格式化…'
   fileInfo()
   let note,error=false
   try{
     const q=doc.plan?{...doc.plan,text,version:doc.version}:{path:doc.path,cwd:doc.root,text,version:doc.version}
     const result=await rpc(doc.plan?'planSave':save?'previewSave':'previewFormat',q)
     if(save){
       doc.version=result.version
       doc.text=doc.draft
       if(doc.plan)doc.saved=true
       delete doc.draft
       note=doc.plan?'已保存到本机':'已保存'
     }else{
       doc.draft=result.text.replace(/\r\n?/g,'\n')
       note=dirty(doc)?'已格式化 · 未保存':'格式无需调整'
     }
   }catch(e){note=e.message;error=true}
   finally{doc.busy=''}
   if(current===doc&&!browsing()){
     if(!save&&!error)paint()
     else fileInfo()
     if(save&&!doc.plan){
       if(error){
         if(disk)changes.hidden=false
         scheduleCheck()
       }else resetChanges()
     }
     message(note,error)
   }
 }
 window.mossPreview=Object.assign(open,{hide,setProject,openPlan,syncPlanAction,stopWatch})
 execute.onclick=()=>{
   const doc=current
   syncPlanAction()
   if(!doc?.plan||current!==doc||execute.disabled)return
   const options={model,permission,effort}
   confirmation.querySelector('p').textContent='将《'+tabName(doc)+'》发送到当前会话，按「'+permInfo(permission).label+'」权限执行。'
   button('confirmPlan').onclick=async()=>{
     confirmation.close()
     syncPlanAction()
     if(current!==doc||execute.disabled)return
     submitting=true
     doc.busy='正在发送计划…'
     fileInfo()
     lamp()
     let failure=''
     try{
       const sent=await rpc('planExecute',{...doc.plan,...options,version:doc.version,confirm:true})
       state.state='think'
       state.activeTurnId=sent.activeTurnId||''
       rev=-1
       if(current===doc)hide()
     }catch(error){
       failure=error.message
     }finally{
       submitting=false
       doc.busy=''
       if(current===doc&&!browsing())fileInfo()
       if(failure){
         if(current===doc&&!box.hidden&&!browsing())message(failure,true)
         else warn(failure)
       }
       lamp()
     }
   }
   confirmation.showModal()
 }
 button('cancelPlan').onclick=()=>confirmation.close()
 toggle.onclick=()=>{
   if(!box.hidden)return hide()
   if(!current||browsing())list(directory?.path||root)
   else if(current.preview&&isHtml(current))open(current.path,current.root)
   else{show();fileInfo();syncWatch();scheduleCheck()}
 }
 interactive.onclick=()=>paint(interactive.getAttribute('aria-pressed')!=='true')
 filter.oninput=drawList
 select.onchange=()=>{
   const plan=tabs.get(select.value)?.plan
   if(plan)openPlan(plan)
   else open(select.value,root)
 }
 area.oninput=()=>{current.draft=area.value;fileInfo()}
 button('close').onclick=()=>{hide();toggle.focus()}
 button('wide').onclick=()=>{body.classList.toggle('preview-wide');updateWidth()}
 button('tree').onclick=()=>{
   if(browsing()&&current){invalidate();paint()}
   else list(directory?.path||root)
 }
 button('parent').onclick=()=>list(directory.parent)
 button('owners').onclick=()=>window.mossSessions.owners(current.path,button('owners'))
 button('refresh').onclick=refresh
 for(const action of ['save','format'])button(action).onclick=()=>edit(action)
 for(const mode of ['source','preview'])button(mode).onclick=()=>{
   if(current.preview===(mode==='preview'))return
   current.preview=mode==='preview'
   paint()
   if(!current.preview)area.focus()
 }
 render.onclick=e=>{
   const link=e.target.closest('a')
   if(!link)return
   e.preventDefault()
   const href=link.getAttribute('href')||''
   if(isWebUrl(href))openExternalUrl(href)
   else if(href&&!href.startsWith('#')){
     const dir=current.plan?root:current.path.slice(0,current.path.length-baseName(current.path).length)
     let file
     try{file=decodeURIComponent(href)}catch{return message('文件链接格式无效。',true)}
     open(pathAbs(file)?file:joinPath(dir,file),root)
   }
 }
 addEventListener('keydown',e=>{
   if(box.hidden||e.isComposing||document.querySelector('dialog[open]'))return
   if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'&&box.contains(e.target)){
     e.preventDefault();edit('save')
   }else if(e.key==='Escape'&&box.contains(e.target)&&!(e.target===filter&&filter.value)){
     e.preventDefault();button('close').click()
   }
 },true)
 document.addEventListener('moss:conversation',hide)
 let leaving=false
 async function leave(reload){
   if(leaving)return
   leaving=true
   try{
     const names=[...tabs.values()].filter(dirty).map(tabName)
     if(names.length&&!await themedConfirm(reload?'重新加载 MOSS？':'关闭 MOSS？',
       '以下内容尚未保存，继续将放弃修改。',reload?'放弃并刷新':'放弃并关闭',names.join('\n')))return
     if(reload)location.reload()
     else await rpc('window',{op:'close'})
   }catch(error){warn(error.message)}
   finally{leaving=false}
 }
 window.mossRequestClose=()=>leave(false)
 addEventListener('keydown',e=>{
   if(e.key==='F5'||(e.ctrlKey&&e.key.toLowerCase()==='r')){
     e.preventDefault()
     void leave(true)
   }
 },true)
 const main=$('main')
 function resize(width){
   const value=Math.min(main.clientWidth-480,Math.max(384,width))
   main.style.setProperty('--preview-width',value+'px')
 }
 grip.onpointerdown=e=>{
   if(e.button===0)grip.setPointerCapture(e.pointerId)
 }
 grip.onpointermove=e=>{
   if(grip.hasPointerCapture(e.pointerId))resize(main.getBoundingClientRect().right-e.clientX)
 }
 grip.onkeydown=e=>{
   if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
     e.preventDefault()
     resize(main.getBoundingClientRect().right-box.getBoundingClientRect().left+(e.key==='ArrowLeft'?24:-24))
   }
 }
 new ResizeObserver(()=>{
   grip.setAttribute('aria-valuenow',Math.round(box.offsetWidth/main.clientWidth*100)||0)
 }).observe(box)
})()
