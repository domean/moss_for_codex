'use strict'
const {publicThread}=require('./thread-library.cjs')

const {nextCursor}=require('./pages.cjs')
const itemLimit=60
async function itemPage(bridge,threadId,turnId,cursor,seen){
  const page=await bridge.rpc('thread/items/list',{
    threadId,turnId,limit:itemLimit,sortDirection:'desc',...(cursor?{cursor}:{})
  })
  const next=nextCursor(page,cursor,seen)
  if(page.data.some(entry=>entry.turnId!==turnId||!entry.item?.id))throw Error('会话条目不完整。')
  return {items:page.data.map(entry=>entry.item).reverse(),next}
}
async function firstItems(bridge,threadId,turn){
  const {items,next}=await itemPage(bridge,threadId,turn.id)
  if(!next)return {...turn,items}
  // Keep the initiating prompt accessible even for a very long tool run.
  const head=await bridge.rpc('thread/items/list',{threadId,turnId:turn.id,limit:1,sortDirection:'asc'})
  const first=head?.data?.[0]
  const pinnedPrompt=first?.turnId===turn.id&&first.item?.type==='userMessage'&&!items.some(item=>item.id===first.item.id)
  if(pinnedPrompt)items.unshift(first.item)
  return {...turn,items,itemsCursor:next,itemsSeen:new Set([next]),pinnedPrompt}
}
async function olderItems(bridge,threadId,turn){
  const page=await itemPage(bridge,threadId,turn.id,turn.itemsCursor,turn.itemsSeen)
  const existing=new Set(turn.items.map(item=>item.id))
  const added=page.items.filter(item=>!existing.has(item.id))
  const items=turn.items.slice()
  items.splice(turn.pinnedPrompt?1:0,0,...added)
  const itemsSeen=new Set(turn.itemsSeen)
  if(page.next)itemsSeen.add(page.next)
  return {...turn,items,itemsCursor:page.next,itemsSeen}
}
async function turnPage(bridge,threadId,cursor){
  const query={threadId,limit:20,sortDirection:'desc',...(cursor?{cursor}:{})}
  async function load(itemsView){
    const page=await bridge.rpc('thread/turns/list',{...query,itemsView})
    const next=nextCursor(page,cursor)
    if(page.data.some(turn=>!turn?.id||!Array.isArray(turn.items)))throw Error('无法继续读取会话历史。')
    return {turns:page.data.slice().reverse(),nextCursor:next}
  }
  if(!bridge.contract?.itemPages)return load('full')
  try{
    const page=await load('notLoaded')
    for(let start=0;start<page.turns.length;start+=4){
      const batch=page.turns.slice(start,start+4)
      const filled=await Promise.all(batch.map(turn=>firstItems(bridge,threadId,turn)))
      page.turns.splice(start,batch.length,...filled)
    }
    return page
  }catch(error){
    // A server may advertise the experimental method while a provider still requires full turns.
    if(/超时|断开|退出/.test(error.message))throw error
    return load('full')
  }
}

function threadHit(thread,snippet,archived,isProjectless){
  const info=publicThread(thread,isProjectless)
  return {...info,archived,text:snippet||info.title,kind:'message'}
}
async function searchStream(bridge,keyword,emit,signal){
  if(!bridge.ready||!bridge.contract?.nativeSearch)throw Error('当前版本不支持流式搜索。')
  const results=[],seen=new Set()
  const limit=100
  let scanned=0
  for(const archived of [false,true]){
    let cursor
    const cursors=new Set()
    do{
      signal.throwIfAborted()
      const provisional=new Map()
      const page=await bridge.rpc('thread/search/stream',{
        searchTerm:keyword,archived,limit:20,sortKey:'updated_at',sortDirection:'desc',...(cursor?{cursor}:{})
      },{
        signal,onPartial(batch){
          for(const {thread,snippet} of batch){
            if(thread?.id&&!thread.ephemeral&&!seen.has(thread.id))
              provisional.set(thread.id,threadHit(thread,snippet,archived,bridge.isProjectless))
          }
          emit({matches:[...results,...provisional.values()].slice(0,limit),scanned,partial:true})
        }
      })
      signal.throwIfAborted()
      cursor=nextCursor(page,cursor,cursors)
      if(cursor)cursors.add(cursor)
      for(const {thread,snippet} of page.data){
        if(!thread?.id||thread.ephemeral||seen.has(thread.id))continue
        signal.throwIfAborted()
        seen.add(thread.id)
        scanned++
        const hit=threadHit(thread,snippet,archived,bridge.isProjectless)
        const titleMatch=hit.title.toLowerCase().includes(keyword.toLowerCase())
        if(titleMatch)results.push({...hit,kind:'title',text:hit.title})
        let occurrenceCursor,matched=titleMatch
        const occurrenceCursors=new Set()
        try{
          do{
            if(results.length>=limit)break
            signal.throwIfAborted()
            const occurrences=await bridge.rpc('thread/searchOccurrences',{
              threadId:hit.id,searchTerm:keyword,limit:limit-results.length,
              ...(occurrenceCursor?{cursor:occurrenceCursor}:{})
            },{signal})
            occurrenceCursor=nextCursor(occurrences,occurrenceCursor,occurrenceCursors)
            if(occurrenceCursor)occurrenceCursors.add(occurrenceCursor)
            for(const occurrence of occurrences.data){
              if(!occurrence?.itemId||!occurrence.turnId)continue
              results.push({...hit,text:occurrence.snippet||hit.text,itemId:occurrence.itemId,turnId:occurrence.turnId})
              matched=true
              if(results.length>=limit)break
            }
          }while(occurrenceCursor)
        }catch(error){
          if(signal.aborted)throw error
          // Older records can lack an occurrence index. Keep the server's thread-level hit.
        }
        if(!matched)results.push(hit)
        if(results.length>=limit)break
      }
      signal.throwIfAborted()
      emit({matches:results,scanned,partial:true})
      if(results.length>=limit)break
    }while(cursor)
    if(results.length>=limit)break
  }
  emit({matches:results,scanned,partial:false,limited:results.length>=limit})
}
function turnStamp(turn){
  return turn?.id?JSON.stringify([turn.id,turn.status,turn.completedAt??null]):''
}
async function refreshReader(b,id,hydrate){
  const current=b.threads.get(id)
  const epoch=b.accountEpoch
  const readToken=current?.readerToken
  const valid=()=>b.ready&&epoch===b.accountEpoch&&b.threads.get(id)===current&&current?.readOnly&&!current.archived&&
    current.readerToken===readToken&&!current.historyPage&&!current.itemsRevision&&!b.loaded.has(id)&&!b.running.has(id)&&!b.starting.has(id)
  if(!valid())return false
  if(current.readerRequest)return current.readerRequest
  const refresh=async()=>{
    try{
      const paged=b.contract?.calls.has('thread/turns/list')
      if(paged&&b.contract?.itemPages){
        const head=await b.rpc('thread/turns/list',{threadId:id,limit:1,sortDirection:'desc',itemsView:'notLoaded'})
        if(!Array.isArray(head.data)||head.data.length>1||head.data.length&&!head.data[0]?.id)throw Error('无效的会话首页。')
        if(!valid())return false
        if(current.readerStamp===turnStamp(head.data[0])){
          if(current.readerError){delete current.readerError;b.rev++}
          return false
        }
      }
      const page=paged?await b.turnPage(id):null
      const th=paged?null:(await b.rpc('thread/read',{threadId:id,includeTurns:true})).thread
      const turns=page?.turns||th?.turns
      if(!valid())return false
      if(!Array.isArray(turns)||(!paged&&th?.id!==id)||turns.some(t=>!t?.id||!Array.isArray(t.items))||
        new Set(turns.map(t=>t.id)).size!==turns.length)throw Error('会话内容不完整。')
      if(!turns.length&&current.messages.length)throw Error('暂时无法读取会话历史。')
      const stamp=turnStamp(turns.at(-1))
      const rows=hydrate(turns,current.cwd,b.approvalHistory?.read(id),b.planTurns?.has)
      const changed=current.readerStamp!==stamp||JSON.stringify(current.messages)!==JSON.stringify(rows)
      if(changed){
        current.messages=rows
        current.lastRoute=b.readRoute(turns)
        current.historyCursor=page?.nextCursor||null
        current.historySeen=new Set(current.historyCursor?[current.historyCursor]:[])
        current.itemPages=new Map(turns.filter(t=>t.itemsCursor).map(t=>[t.id,t]))
        current.readerStamp=stamp
        current.readerRevision=(current.readerRevision||0)+1
      }
      if(changed||current.readerError){delete current.readerError;b.rev++}
      return changed
    }catch{
      if(valid()&&!current.readerError){current.readerError=true;b.rev++}
      return false
    }
  }
  current.readerRequest=refresh()
  try{return await current.readerRequest}finally{delete current.readerRequest}
}

module.exports={olderItems,turnPage,searchStream,refreshReader,turnStamp}
