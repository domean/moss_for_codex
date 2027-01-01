'use strict'
;(()=>{
 const filters=$('#workspaceFilters'),pattern=$('#filePattern'),matchCase=$('#matchCase')
 const scopeLabel=$('#workspaceScope'),navigation=$('#pvMatchNav')
 const matches=[]
 const scopes=all('.search-sources button')
 const placeholders={messages:'搜索会话和文件',records:'搜索文件记录',files:'输入文件名或路径',content:'搜索文件正文'}
 let mode='messages',root='',contextKey='',selected=null
 const active=()=>mode==='files'||mode==='content'
 function context(){
   const dir=(id&&state.meta?.id===id&&state.meta.cwd)||cwd||state.work||''
   return {id,cwd:dir,accountEpoch:state.accountEpoch||0}
 }
 function current(scope){
   const next=context()
   return !!scope&&next.id===scope.id&&samePath(scope.cwd,next.cwd)&&scope.accountEpoch===next.accountEpoch
 }
 function sync(){
   const scope=context()
   const key=JSON.stringify([scope,state.ready])
   if(contextKey===key)return
   contextKey=key
   root=scope.cwd
   scopeLabel.title=root
   scopeLabel.textContent=root?'当前目录 · '+baseName(root):'请先选择工作目录'
   if(active())queueSearch(0)
 }
 function selectScope(next){
   mode=next
   for(const button of scopes)button.setAttribute('aria-pressed',String(button.dataset.scope===mode))
   filters.hidden=mode!=='content'
   scopeLabel.hidden=!active()
   searchInput.placeholder=placeholders[mode]
 }
 function open(next,keyword){
   if(!online)return warn('请通过 MOSS.exe 启动搜索。')
   body.classList.remove('closed')
   if(compactWindow.matches)body.classList.add('compact-sidebar-open')
   selectScope(next)
   if(keyword!==undefined)searchInput.value=keyword
   queueSearch(0)
   searchInput.focus()
   searchInput.select()
 }
 function resetResults(){
   selected=null
   matches.length=0
   navigation.hidden=true
 }
 function previewChanged(file){
   const index=matches.indexOf(selected)
   navigation.hidden=index<0||!file||!samePath(selected.dataset.path,file)
   if(!navigation.hidden)navigation.querySelector('small').textContent=(index+1)+' / '+matches.length
 }
 function cycle(step){
   if(mode!=='content'||!matches.length)return false
   const current=matches.indexOf(selected)
   const index=current<0?(step>0?0:matches.length-1):(current+step+matches.length)%matches.length
   const button=matches[index]
   button.parentElement.open=true
   button.click()
   button.scrollIntoView({block:'nearest'})
   return true
 }
 navigation.querySelector('[data-hit=prev]').onclick=()=>cycle(-1)
 navigation.querySelector('[data-hit=next]').onclick=()=>cycle(1)
 function selectRow(button){
   selected?.removeAttribute('aria-current')
   selected=button
   selected.setAttribute('aria-current','true')
 }
 function navigate(e){
   if(!active()||!['ArrowUp','ArrowDown','Enter'].includes(e.key))return false
   const rows=all('#searchMatches .search-match').filter(row=>row.getClientRects().length)
   if(!rows.length)return false
   e.preventDefault()
   const index=rows.indexOf(selected)
   if(e.key==='Enter'){
     ;(rows[index]||rows[0]).click()
     return true
   }
   const next=index<0?(e.key==='ArrowDown'?0:rows.length-1):(index+(e.key==='ArrowDown'?1:-1)+rows.length)%rows.length
   selectRow(rows[next])
   selected.scrollIntoView({block:'nearest'})
   return true
 }
 function openResult(row,button){
   if(button)selectRow(button)
   if(compactWindow.matches)body.classList.remove('compact-sidebar-open')
   window.mossPreview(row.path,root,row)
 }
 async function copyLine(row){
   const key=contextKey
   try{
     const data=await rpc('previewRead',{path:row.path,cwd:root,literal:true})
     if(key!==contextKey)return
     const line=data.text?.split(/\r\n?|\n/,row.line)[row.line-1]
     if(!line||line.slice(row.column,row.column+row.length)!==row.text.slice(row.offset,row.offset+row.length))
       throw Error('匹配行已变化，请重新检索。')
     await copyText(line)
   }catch(error){warn(error.message)}
 }
 function insert(row){
   const reason=attachmentBlock()
   if(reason)return warn(reason)
   const file={path:row.path,name:row.name}
   addAttachments([file])
   if(row.line&&attachments.some(item=>samePath(item.path,row.path))){
     quoteMessage({text:row.relative+':'+row.line+'\n'+row.text})
   }
 }
 function menu(event,button,row){
   const key=contextKey
   openMenu(event,button,action=>{
     const item=(label,fn,disabled=false)=>action(label,()=>{
       if(key===contextKey)fn()
       else warn('当前目录已切换，请重新选择文件。')
     },{disabled})
     item(row.directory?'打开文件夹':'打开预览',()=>openResult(row,button))
     item('复制完整路径',()=>copyText(row.path))
     item('复制相对路径',()=>copyText(row.relative))
     if(row.line)item('复制匹配行',()=>copyLine(row))
     item('打开所在目录',()=>openResult({path:row.path.slice(0,-row.name.length)}))
     item(row.line?'引用文件及行号':'加入草稿',()=>insert(row),!!attachmentBlock())
     if(state.threadAttachments&&id)item('保存到会话引用',()=>window.mossSessions.remember(row),!!state.meta?.readOnly||submitting)
     if(state.library?.owners)item('关联会话',()=>window.mossSessions.owners(row.path,button))
     item('查找文件记录',()=>open('records',row.name))
   })
 }
 function markName(label,row,text){
   const indices=new Set(row.indices)
   const offset=Array.from(row.relative).length-Array.from(text).length
   let run='',marked=false
   for(const [i,c] of Array.from(text).entries()){
     if(marked!==indices.has(offset+i)){
       label.append(marked?make('mark',run):run)
       run=''
       marked=!marked
     }
     run+=c
   }
   if(run)label.append(marked?make('mark',run):run)
 }
 function result(row){
   const button=make('button','','search-match file-hit')
   button.type='button'
   button.title=row.path+(row.line?' · 第 '+row.line+' 行':'')
   if(row.line){
     button.dataset.path=row.path
     matches.push(button)
     const snippet=make('span','','excerpt')
     snippet.append(row.text.slice(0,row.offset),make('mark',row.text.slice(row.offset,row.offset+row.length)),
       row.text.slice(row.offset+row.length))
     button.classList.add('text-hit')
     button.append(make('small',row.line),snippet)
   }else{
     const title=make('strong'),relative=make('small')
     markName(title,row,row.name)
     markName(relative,row,row.relative)
     button.append(icon(row.directory?'folder':'file'),title,relative)
   }
   button.onclick=()=>openResult(row,button)
   button.oncontextmenu=event=>menu(event,button,row)
   return button
 }
 async function search(keyword,signal){
   if(!state.ready||!root){searchStatus.textContent='请先连接并选择本机工作区。';return}
   const groups=new Map()
   const fields={...context(),mode,keyword,filter:pattern.value,caseSensitive:matchCase.getAttribute('aria-pressed')==='true'}
   let count=0,complete=false
   function append(row){
     count++
     let parent=searchMatches
     if(row.line){
       let group=groups.get(row.path)
       if(!group){
         group=make('details','','text-hits')
         const title=make('summary',row.relative)
         title.title=row.path
         group.open=true
         group.append(title)
         groups.set(row.path,group)
         searchMatches.append(group)
       }
       parent=group
     }
     parent.append(result(row))
   }
   try{
     await streamRpc('workspaceSearch',fields,signal,page=>{
       if(signal.aborted)return
       if(page.replace){
         count=0
         resetResults()
         searchMatches.replaceChildren()
         for(const row of page.replace)append(row)
       }
       if(page.add)append(page.add)
       complete=!!page.done
       if(complete&&!navigation.hidden)previewChanged(selected?.dataset.path)
       const summary=groups.size?groups.size+' 个文件 · '+count+' 处匹配':'显示 '+count+' 项'
       searchStatus.textContent=complete?(count?summary:'没有匹配的结果')+
         (page.limited?' · 已达检索上限':page.skipped?' · 部分文件已跳过':''):'正在搜索 · '+count
     })
     if(!complete&&!signal.aborted)throw Error('检索中断，请重试。')
   }catch(e){if(!signal.aborted)searchStatus.textContent=e.message}
 }
 $('#quickFile').onclick=()=>open('files')
 $('#filePreview [data-do=search]').onclick=()=>open('files')
 pattern.oninput=e=>{if(!e.isComposing)queueSearch()}
 pattern.oncompositionend=()=>queueSearch()
 matchCase.onclick=()=>{
   matchCase.setAttribute('aria-pressed',String(matchCase.getAttribute('aria-pressed')!=='true'))
   queueSearch(0)
 }
 window.mossWorkspace={active,open,selectScope,resetResults,search,navigate,cycle,previewChanged,sync,context,current}
 sync()
})()
