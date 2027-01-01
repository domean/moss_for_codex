'use strict'
const path=require('node:path')
const {collectPages,nextCursor}=require('./pages.cjs')
const {scopedRpc,fingerprint}=require('./session-scope.cjs')
const {attachmentOwners}=require('./thread-attachments.cjs')

// The server seeds the same reserved section in each store. A user section may also be called Pinned.
const pinnedId='01984de2-8f74-7c91-a3b2-5c5e937cf318'
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=256&&!/[\0-\x1f]/.test(value)
function publicThread(t,isProjectless){
  const title=(t.name||t.preview||'').replace(/\s+/g,' ').trim().slice(0,120)
  return {id:t.id,title:title||'未命名会话',cwd:t.cwd||'',projectId:t.projectId||null,projectless:isProjectless(t),
    updatedAt:t.updatedAt||0,createdAt:t.createdAt||0,model:t.model||'',source:t.source||'',sectionId:t.section?.id||null}
}
function sectionInfo(item){
  if(!validId(item?.id)||typeof item.name!=='string')throw Error('分组信息不完整，请刷新。')
  return {id:item.id,name:item.name,pinned:item.id===pinnedId,appearance:item.appearance||null}
}
function sectionPatch(q){
  const name=typeof q.name==='string'?q.name.trim():''
  if(!name||name.length>120||/[\x00-\x1f]/.test(name))throw Error('请输入 1 到 120 个字符的分组名称。')
  const patch={name}
  if(q.appearance!==undefined){
    const {icon,color}=q.appearance||{}
    if(icon&&!/^[\w-]{1,40}$/.test(icon)||color&&!/^#[\da-f]{6}$/i.test(color))throw Error('分组外观无效。')
    patch.appearance=icon||color?{icon:icon||null,color:color||null}:null
  }
  return patch
}

class ThreadLibrary{
  constructor(bridge){
    this.bridge=bridge
    this.revision=0
    this.serial=0
    this.known=new Set()
    this.receipts=new Map()
    this.seenAt=new Map()
    this.busy=false
  }
  reset(){
    this.scanning=null
    this.known.clear()
    this.receipts.clear()
    this.seenAt.clear()
    this.revision++
    this.bridge.threadCursor=null
  }
  changed(){
    this.revision++
    this.bridge.rev++
  }
  receipt(id,value,serial=++this.serial){
    if(!this.bridge.contract?.library?.receipts||!validId(id)||serial<(this.seenAt.get(id)||0))return
    this.seenAt.set(id,serial)
    if(!value?.revision){
      if(this.receipts.delete(id))this.bridge.rev++
      return
    }
    if(this.receipts.get(id)?.revision===value.revision)return
    this.receipts.set(id,{revision:value.revision,firstUnread:value.firstUnread||null})
    this.bridge.rev++
  }
  ingest(page,serial){
    const rows=[],seen=new Set()
    for(const item of page.data){
      if(!validId(item?.id)||item.ephemeral||seen.has(item.id))continue
      seen.add(item.id)
      this.known.add(item.id)
      if(Object.hasOwn(page,'readStates'))this.receipt(item.id,page.readStates?.[item.id],serial)
      rows.push(publicThread(item,this.bridge.isProjectless))
    }
    return rows
  }
  setSection(threadId,sectionId){
    const b=this.bridge
    for(const row of [b.threads.get(threadId),b.threadList.find(t=>t.id===threadId)]){
      if(row)row.sectionId=sectionId||null
    }
  }
  notify(method,p){
    if(method==='thread/readState/changed'){
      this.receipt(p.threadId,p.readState)
      return true
    }
    if(method==='thread/section/changed'){
      this.setSection(p.threadId,p.sectionId)
      this.changed()
      return true
    }
    if(['thread/archived','thread/unarchived','thread/deleted','thread/project/updated'].includes(method)){
      if(method==='thread/deleted'){
        this.known.delete(p.threadId)
        this.receipt(p.threadId,null)
      }
      this.changed()
    }
    return false
  }
  async page(q,rpc){
    const params={limit:q.cursor?50:100,sortKey:'updated_at',sortDirection:'desc',cursor:q.cursor||null}
    if(q.cursor!=null&&(typeof q.cursor!=='string'||q.cursor.length>8000))throw Error('分页位置无效。')
    switch(q.scope){
      case 'recent':break
      case 'archive':params.archived=true;params.modelProviders=[];break
      case 'section':
        if(!this.bridge.contract.library?.sections||q.sectionId!==null&&!validId(q.sectionId))throw Error('分组不可用。')
        params.sectionId=q.sectionId
        if(q.sectionId){params.sortKey='section_position';params.sortDirection='asc'}
        break
      case 'project':
        if(typeof q.cwd!=='string'||!path.isAbsolute(q.cwd))throw Error('工作目录无效。')
        params.cwd=q.cwd
        break
      default:throw Error('未知会话范围。')
    }
    const serial=++this.serial
    const page=await rpc('thread/list',params)
    const cursor=nextCursor(page,params.cursor)
    const rows=this.ingest(page,serial).map(row=>({...row,archived:!!params.archived}))
    return {rows,cursor}
  }
  async unread(pending,rpc){
    const b=this.bridge
    if(!b.threadCursor)return {rows:[]}
    if(this.scanning)return this.scanning
    const scan=collectPages(async page=>{
      const serial=++this.serial
      const params={...page,sortKey:'updated_at',sortDirection:'desc'}
      if(b.contract.library?.indexed)params.useStateDbOnly=true
      const result=await rpc('thread/list',params)
      const rows=[]
      for(const t of result.data||[]){
        if(!validId(t?.id)||t.ephemeral)continue
        const receipt=result.readStates?.[t.id]
        // Don't add thousands of already-read, unopened conversations to every state snapshot.
        if(Object.hasOwn(result,'readStates')&&(receipt?.firstUnread||this.known.has(t.id)||pending.has(t.id)))
          this.receipt(t.id,receipt,serial)
        const known=this.receipts.get(t.id)
        if(known?!known.firstUnread:!pending.has(t.id))continue
        this.known.add(t.id)
        rows.push(publicThread(t,b.isProjectless))
      }
      return {data:Array.isArray(result.data)?rows:null,nextCursor:result.nextCursor}
    },{start:b.threadCursor}).then(rows=>({rows}))
    this.scanning=scan
    try{return await scan}
    finally{if(this.scanning===scan)this.scanning=null}
  }
  async sections(rpc){
    const data=await collectPages(p=>rpc('threadSection/list',p))
    return data.map(sectionInfo)
  }
  async removal(section,rpc){
    const ids=[]
    for(const archived of [false,true]){
      const data=await collectPages(page=>rpc('thread/list',{...page,archived,sectionId:section.id,modelProviders:[]}))
      for(const t of data)ids.push(t.id)
    }
    return {count:ids.length,version:fingerprint([section,ids.sort()])}
  }
  async mutate(q,rpc){
    const cap=this.bridge.contract.library
    const {operation,sectionId,threadId,beforeThreadId}=q
    if(!cap?.sections||!['create','update','move','remove','inspect'].includes(operation)||
       operation!=='inspect'&&!cap[operation])throw Error('当前版本未提供此分组操作。')
    if(operation==='create'){
      const result=await rpc('threadSection/create',sectionPatch(q))
      return {section:sectionInfo(result.section)}
    }
    const section=sectionId&&(await this.sections(rpc)).find(item=>item.id===sectionId)
    if(!section&&!(operation==='move'&&sectionId===null))throw Error('分组已变化，请刷新。')
    if(operation==='move'){
      if(!validId(threadId)||beforeThreadId&&(!validId(beforeThreadId)||beforeThreadId===threadId||!sectionId))
        throw Error('无法确认会话位置。')
      const {thread}=await rpc('thread/read',{threadId,includeTurns:false})
      if(thread?.id!==threadId||thread.ephemeral)throw Error('会话不存在或仅临时可用。')
      const previous=thread.section?.id||null
      if(q.from!==undefined&&q.from!==previous)throw Error('会话已被移动，请刷新后重试。')
      if(section?.pinned&&previous&&previous!==sectionId&&!q.confirmed)throw Error('置顶将移出原分组，请先确认。')
      if(beforeThreadId){
        const {thread:anchor}=await rpc('thread/read',{threadId:beforeThreadId,includeTurns:false})
        if(anchor?.id!==beforeThreadId||anchor.section?.id!==sectionId)throw Error('目标会话已移出分组，请刷新后重试。')
      }
      await rpc('thread/section/move',{threadId,sectionId,beforeThreadId:beforeThreadId||null})
      const after=await rpc('thread/read',{threadId,includeTurns:false})
      if((after.thread?.section?.id||null)!==sectionId||after.thread?.id!==threadId)
        throw Error('暂时无法确认移动结果，请刷新后核对。')
      this.setSection(threadId,sectionId)
      return {sectionId}
    }
    if(section.pinned)throw Error('系统置顶组不能编辑或删除。')
    if(operation==='update'){
      if(q.original!==fingerprint(section))throw Error('分组已在其他窗口修改，请重新打开。')
      const result=await rpc('threadSection/update',{sectionId,...sectionPatch(q)})
      return {section:sectionInfo(result.section)}
    }
    const removal=await this.removal(section,rpc)
    if(operation==='inspect')return removal
    if(!q.confirmed||removal.version!==q.version)throw Error('分组内容已变化，请重新确认。')
    await rpc('threadSection/delete',{sectionId})
    // Deleting an entire section need not emit a move notification per member.
    const b=this.bridge
    for(const row of [...b.threadList,...b.threads.values()])if(row.sectionId===sectionId)row.sectionId=null
    return {removed:sectionId}
  }
  async mark(q,rpc){
    const {threadId,operation,expectedRevision}=q
    if(!validId(threadId)||!this.bridge.contract.library?.receipts||!expectedRevision||
        this.receipts.get(threadId)?.revision!==expectedRevision)throw Error('阅读状态已变化，请刷新。')
    if(q.automatic){
      const thread=this.bridge.threads.get(threadId)
      if(!thread||operation!=='read'||this.bridge.running.has(threadId)||!q.turnId||
         thread.messages.findLast(m=>m.turnId)?.turnId!==q.turnId)return {skipped:true}
      if(this.bridge.contract.calls.has('thread/turns/list')){
        const head=await rpc('thread/turns/list',{threadId,limit:1,sortDirection:'desc',itemsView:'notLoaded'})
        if(head.data?.[0]?.id!==q.turnId||head.data[0].status==='inProgress')return {skipped:true}
      }
    }
    try{
      const serial=++this.serial
      const result=await rpc('thread/readState/update',{threadId,expectedRevision,operation:{type:operation}})
      if(!result?.readState?.revision)throw Error('无法确认阅读状态。')
      this.receipt(threadId,result.readState,serial)
      return {readState:result.readState}
    }catch(error){
      // Even an older thread beyond the first list page needs a fresh revision after a conflict.
      const serial=++this.serial
      try{
        const fresh=await rpc('thread/read',{threadId,includeTurns:false})
        if(fresh.thread?.id===threadId&&Object.hasOwn(fresh,'readState'))this.receipt(threadId,fresh.readState,serial)
      }catch{/* Preserve the update error and wait for the next refresh. */}
      throw error
    }
  }
  async find(q,rpc){
    if(!this.bridge.contract.library?.find||!this.bridge.threads.has(q.id))throw Error('请先打开会话。')
    const term=typeof q.keyword==='string'?q.keyword.trim():''
    if(!term||term.length>200)throw Error('请输入 1 到 200 个字符。')
    const page=await rpc('thread/searchOccurrences',{threadId:q.id,searchTerm:term,limit:100,cursor:q.cursor||null})
    const cursor=nextCursor(page,q.cursor)
    const rows=page.data.filter(r=>r.turnId&&r.itemId).map(r=>({id:q.id,turnId:r.turnId,itemId:r.itemId,
      turnCursor:r.turnCursor,text:r.snippet||term,kind:'message'}))
    return {rows,cursor}
  }
  async action(q,pending){
    const b=this.bridge
    const rpc=scopedRpc(b,q)
    if(q.operation==='owners')return attachmentOwners(b,q,rpc)
    if(q.operation==='unreadRows')return this.unread(pending||new Map(),rpc)
    if(q.operation==='page')return this.page(q,rpc)
    if(q.operation==='list'){
      if(!b.contract?.library?.sections)return {sections:[]}
      const sections=await this.sections(rpc)
      return {sections:sections.map(item=>({...item,version:fingerprint(item)}))}
    }
    if(q.operation==='read'||q.operation==='unread')return this.mark(q,rpc)
    if(q.operation==='find')return this.find(q,rpc)
    if(this.busy)throw Error('请等待上次分组操作完成。')
    this.busy=true
    try{return await this.mutate(q,rpc)}
    finally{
      this.busy=false
      if(q.operation!=='inspect')this.changed()
    }
  }
}
module.exports={ThreadLibrary,publicThread}
