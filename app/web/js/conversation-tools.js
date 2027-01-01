'use strict'
;(()=>{
 const bar=$('#conversationFind'),field=bar.querySelector('input'),status=bar.querySelector('span')
 const previous=$('[data-find=prev]'),next=$('[data-find=next]')
 const sending=new Set()
 let manual='',lastAttempt='',openingId=''
 let hits=[],position=-1,query='',searchController,timer

 function opening(tid){
   manual=''
   openingId=tid
   lastAttempt=''
 }
 function visible(){
   if(!id||manual===id||switching||!viewingThread()||state.meta?.id!==id||state.running?.[id]||
      document.querySelector('dialog[open]')||body.classList.contains('compact-sidebar-open'))return false
   const last=messageRows.at(-1)
   if(!last?.isConnected||!last.getClientRects().length)return false
   const row=last.getBoundingClientRect(),box=article.getBoundingClientRect()
   return row.bottom<=box.bottom+2&&row.bottom>box.top&&row.top<box.bottom
 }
 async function mark(threadId,automatic=false){
   const receipt=state.receipts?.[threadId]
   const operation=unread.has(threadId)?'read':'unread'
   const account=state.accountEpoch
   if(automatic&&(!receipt?.firstUnread||operation!=='read'||!visible()))return
   const key=JSON.stringify([account,threadId,receipt?.revision])
   if(sending.has(key)||automatic&&lastAttempt===key)return
   if(!automatic&&threadId===id)manual=id
   const turnId=automatic?state.messages.findLast(m=>m.turnId)?.turnId:undefined
   if(automatic&&!turnId)return
   sending.add(key)
   if(automatic)lastAttempt=key
   try{
     const result=await libraryRequest(operation,{threadId,expectedRevision:receipt?.revision,turnId,automatic,markers:state.localUnread?.[threadId]})
     if(account!==state.accountEpoch)return
     if(result.skipped)return
     if(!automatic&&threadId===id&&operation==='read')manual=''
     if(operation==='read')unread.delete(threadId)
     else unread.add(threadId)
     rev=-1
     drawSidebar()
   }catch(e){
     if(account!==state.accountEpoch)return
     // Revision conflicts require a fresh open or an explicit manual action.
     if(automatic&&threadId===id)manual=id
     if(!automatic)warn(e.message)
     rev=-1
   }finally{sending.delete(key)}
 }
 function check(){
   if(!id||!unread.has(id)||!state.receipts?.[id]?.firstUnread)return
   if(visible())void mark(id,true)
 }
 function sync(before){
   const current=state.receipts?.[id]
   if(state.accountEpoch!==before.accountEpoch){manual=lastAttempt='';closeFind()}
   if(!id||state.meta?.id!==id)return
   if(openingId===id)openingId=''
   else if(current?.firstUnread?.type==='threadStart'&&before.receipts?.[id]?.revision!==current.revision&&
      before.meta?.id===id&&before.receipts?.[id])manual=id
   if(state.readerRevision!==before.readerRevision||state.messages.at(-1)?.turnId!==before.messages.at(-1)?.turnId)lastAttempt=''
 }
 function label(){
   status.textContent=hits.length?(position+1)+' / '+hits.length:'无匹配'
   previous.disabled=next.disabled=!hits.length
 }
 function reveal(){
   const hit=hits[position]
   if(!hit||hit.id!==id)return
   searchTarget={hit,keyword:query,find:true}
   revealSearchTarget()
   label()
 }
 function jump(step){
   if(!hits.length)return
   position=(position+step+hits.length)%hits.length
   reveal()
 }
 function closeFind(){
   clearTimeout(timer)
   searchController?.abort()
   bar.hidden=true
   hits=[]
   position=-1
   if(searchTarget?.find)searchTarget=null
   clearHighlights()
 }
 async function search(signal){
   const thread=id,term=query
   function fallback(){
     const result=[],needle=term.toLowerCase()
     for(const m of state.messages){
       if(!['user','assistant'].includes(m.role)||!m.text)continue
       const text=m.text.toLowerCase()
       for(let i=text.indexOf(needle);i>=0;i=text.indexOf(needle,i+needle.length)){
         result.push({id:thread,itemId:m.itemId,turnId:m.turnId,kind:m.role})
       }
     }
     return result
   }
   const rows=[]
   if(state.library?.find){
     try{
       const seen=new Set()
       let cursor
       do{
         const page=await libraryRequest('find',{id:thread,keyword:term,cursor},signal)
         if(signal.aborted||id!==thread)return
         rows.push(...page.rows)
         cursor=page.cursor
         if(cursor&&seen.has(cursor))throw Error('查找分页位置重复。')
         if(cursor)seen.add(cursor)
       }while(cursor)
     }catch(e){
       if(signal.aborted)return
       rows.length=0
       warn('原生查找不可用，仅搜索已加载的消息。')
     }
   }
   if(signal.aborted||thread!==id)return
   hits=rows.length?rows:fallback()
   const occurrences=new Map()
   for(const hit of hits){
     const key=JSON.stringify([hit.turnId,hit.itemId])
     hit.occurrence=occurrences.get(key)||0
     occurrences.set(key,hit.occurrence+1)
   }
   position=hits.length?0:-1
   label()
   reveal()
 }
 function changed(){
   clearTimeout(timer)
   searchController?.abort()
   if(searchTarget?.find)searchTarget=null
   query=field.value.trim()
   hits=[]
   position=-1
   status.textContent=query?'查找中…':''
   previous.disabled=next.disabled=true
   clearHighlights()
   if(!query)return
   searchController=new AbortController()
   const {signal}=searchController
   timer=setTimeout(()=>search(signal),180)
 }
 function clearHighlights(){
   CSS.highlights?.delete('moss-match')
   CSS.highlights?.delete('moss-current')
   article.querySelector('.search-target')?.classList.remove('search-target')
 }
 function highlight(row,keyword,index){
   if(!CSS.highlights||!window.Highlight)return
   const marks=new Highlight(),active=new Highlight()
   const walker=document.createTreeWalker(row.querySelector('.body')||row,NodeFilter.SHOW_TEXT)
   const needle=keyword.toLowerCase()
   let text
   while((text=walker.nextNode())){
     const value=text.textContent.toLowerCase()
     let start=0
     while((start=value.indexOf(needle,start))!==-1){
       if(start+needle.length>text.length)break
       const range=new Range()
       range.setStart(text,start)
       range.setEnd(text,start+needle.length)
       if(index--===0)active.add(range)
       else marks.add(range)
       start+=needle.length
     }
   }
   CSS.highlights.set('moss-match',marks)
   CSS.highlights.set('moss-current',active)
   const target=active.values().next().value
   if(target){
     const rect=target.getBoundingClientRect(),view=article.getBoundingClientRect()
     article.scrollTop+=rect.top-view.top-view.height/2
   }
 }
 function find(){
   if(!id)return
   document.dispatchEvent(new Event('moss:conversation'))
   body.classList.remove('compact-sidebar-open')
   bar.hidden=false
   field.focus()
   field.select()
   changed()
 }
 field.oninput=e=>{if(!e.isComposing)changed()}
 field.oncompositionend=changed
 field.onkeydown=e=>{
   if(e.isComposing||e.keyCode===229)return
   if(e.key==='Enter'){e.preventDefault();jump(e.shiftKey?-1:1)}
 }
 bar.querySelector('[data-find=close]').onclick=()=>{closeFind();article.focus()}
 previous.onclick=()=>jump(-1)
 next.onclick=()=>jump(1)
 for(const event of ['moss:conversation','moss:preview','moss:usage','moss:extensions'])
   document.addEventListener(event,closeFind)
 document.addEventListener('keydown',e=>{
   if(!bar.hidden&&e.key==='Escape'&&!e.isComposing&&!document.querySelector('dialog[open]')){
     e.preventDefault()
     closeFind()
     article.focus()
   }
 })
 window.mossReading={opening,check,sync,mark,visible,find,highlight,
   repeat:step=>bar.hidden?find():jump(step)}
})()
