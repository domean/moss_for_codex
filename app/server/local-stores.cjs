'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {createHash,randomBytes}=require('node:crypto')
const jsonStore=require('./json-store.cjs')
const digest=text=>createHash('sha256').update(text).digest('hex')
const missing=Symbol('missing')

function unreadStore(dir){
 // One file per finished turn lets multiple windows clear only the results they saw.
 const markerPattern=/^([0-9a-f]+)\.([0-9a-f]{32})$/
 function mark(id){
   try{
     const key=Buffer.from(id).toString('hex')
     fs.mkdirSync(dir,{recursive:true})
     fs.writeFileSync(path.join(dir,key+'.'+randomBytes(16).toString('hex')),'',{flag:'wx'})
   }catch(e){console.warn('MOSS 未读状态保存失败',e.message)}
 }
 function list(){
   const unread=new Map()
   let files
   try{files=fs.readdirSync(dir)}
   catch(e){if(e.code==='ENOENT')return unread;throw e}
   for(const file of files){
     const match=markerPattern.exec(file)
     if(!match||match[1].length%2)continue
     const id=Buffer.from(match[1],'hex').toString()
     if(!unread.has(id))unread.set(id,[])
     unread.get(id).push(match[2])
   }
   return unread
 }
 function clear(id,markers){
   if(typeof id!=='string'||!id||!Array.isArray(markers)||!markers.length)return
   const key=Buffer.from(id).toString('hex')
   if(key.length>200)return
   for(const marker of markers){
     if(typeof marker!=='string'||!/^[0-9a-f]{32}$/.test(marker))continue
     try{fs.unlinkSync(path.join(dir,key+'.'+marker))}
     catch(e){if(e.code!=='ENOENT')throw e}
   }
 }
 return {mark,list,clear}
}

function turnValueStore(dir,valid){
 const fileFor=id=>path.join(dir,digest(id)+'.json')
 function read(id,strict=false){
   if(typeof id!=='string'||!id)return null
   try{
     const value=jsonStore.read(fileFor(id),missing)
     if(value===missing)return null
     if(valid(value))return value
     if(strict)throw Error('格式异常')
     return null
   }catch{
     if(strict)throw Error('无法读取现有草稿，已保留原文件。')
     return null
   }
 }
 function save(id,value,strict=false){
   if(!valid(value))return
   try{jsonStore.write(fileFor(id),value,0)}
   catch(e){
     if(strict)throw Object.assign(Error('无法保存草稿。'),{code:e.code})
     console.warn('MOSS 轮次数据保存失败',e.message)
   }
 }
 return {read,save,fileFor,remove:id=>fs.rmSync(fileFor(id),{force:true})}
}

function draftStore(dir,valid){
 const store=turnValueStore(dir,valid)
 const version=draft=>draft===null?'empty':digest(JSON.stringify(draft))
 const read=key=>{
   const draft=store.read(key,true)
   return {draft,version:version(draft)}
 }
 async function save(key,draft,expected){
   if(draft!==null&&!valid(draft))throw Error('草稿格式无效。')
   fs.mkdirSync(dir,{recursive:true})
   const lock=store.fileFor(key)+'.lock'
   let fd
   for(let i=0;i<20;i++){
     try{fd=fs.openSync(lock,'wx');break}
     catch(e){
       if(e.code!=='EEXIST')throw e
       await new Promise(resolve=>setTimeout(resolve,15))
     }
   }
   if(fd===undefined)throw Error('另一窗口正在保存草稿，请稍后重试。')
   try{
     const prev=read(key),next=version(draft)
     if(prev.version===next)return {version:next}
     if((expected??'empty')!==prev.version)return {...prev,conflict:true}
     for(let attempt=0;;attempt++){
       try{
         if(draft===null)store.remove(key)
         else store.save(key,draft,true)
         break
       }catch(e){
         if(attempt>=5||!['EACCES','EPERM','EBUSY'].includes(e.code))throw e
         await new Promise(resolve=>setTimeout(resolve,20*(attempt+1)))
         const fresh=read(key)
         if(fresh.version!==prev.version)return {...fresh,conflict:true}
       }
     }
     return {version:next}
   }finally{fs.closeSync(fd);fs.unlinkSync(lock)}
 }
 return {read,save,remove:store.remove}
}

function approvalHistory(dir){
 const fileFor=id=>path.join(dir,digest(id)+'.jsonl')
 return {
   read(id){
     const turns=new Map()
     let source
     try{source=fs.readFileSync(fileFor(id),'utf8')}
     catch(e){
       if(e.code!=='ENOENT')console.warn('MOSS 授权记录读取失败',e.message)
       return turns
     }
     for(const line of source.split('\n')){
       if(!line)continue
       let entry
       try{entry=JSON.parse(line)}catch{continue}
       if(typeof entry?.turnId!=='string'||typeof entry.detail!=='string')continue
       if(!turns.has(entry.turnId))turns.set(entry.turnId,[])
       turns.get(entry.turnId).push(entry.detail)
     }
     return turns
   },
   append(id,turnId,detail){
     if(!turnId)return
     try{
       fs.mkdirSync(dir,{recursive:true})
       fs.appendFileSync(fileFor(id),'\n'+JSON.stringify({turnId,detail}))
     }catch(e){console.warn('MOSS 授权记录保存失败',e.message)}
   },
   remove(id){
     try{fs.unlinkSync(fileFor(id))}
     catch(e){if(e.code!=='ENOENT')console.warn('MOSS 授权记录清理失败',e.message)}
   }
 }
}

function planDocuments(dir,bridge){
 const fileFor=id=>path.join(dir,digest(id)+'.json')
 function access(query){
   const {id,turnId,itemId,action}=query
   const thread=bridge.threads.get(id)
   const source=thread?.messages.find(row=>row.planDocument&&row.turnId===turnId&&row.itemId===itemId)
   if(!source)throw Error('计划已失效，请重新打开会话。')
   const file=fileFor(id),key=digest(JSON.stringify([turnId,itemId]))
   const edits=jsonStore.read(file,{})
   if(!edits||typeof edits!=='object'||Array.isArray(edits)||Object.hasOwn(edits,key)&&typeof edits[key]!=='string')
     throw Error('无法读取本机保存的计划。')
   const text=edits[key]??source.text
   const version=digest(text)
   if(action==='planRead')return {text,version,saved:Object.hasOwn(edits,key)}
   if(thread.readOnly||thread.archived)throw Error('只读会话无法修改或执行计划。')
   if(query.version!==version)throw Error('计划已更新，请刷新后核对内容。')
   if(action==='planSave'){
     if(typeof query.text!=='string'||!query.text.trim())throw Error('计划内容不能为空。')
     edits[key]=query.text
     jsonStore.write(file,edits,0)
     return {version:digest(query.text)}
   }
   if(action!=='planExecute'||query.confirm!==true)throw Error('请先确认执行计划。')
   return bridge.send({id,grant:query.grant,model:query.model,effort:query.effort,permission:query.permission,
     plan:false,text:'请按以下已确认的计划执行，并核对完成情况。\n\n'+text})
 }
 return {access,remove(id){fs.rmSync(fileFor(id),{force:true})}}
}

module.exports={unreadStore,turnValueStore,draftStore,approvalHistory,planDocuments}
