'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {spawn}=require('node:child_process')
const {isUtf8}=require('node:buffer')
const {randomUUID}=require('node:crypto')
const {createInterface}=require('node:readline')
const {setTimeout:delay}=require('node:timers/promises')
const {project}=require('./extensions.cjs')
const {ensureSession}=require('./session-scope.cjs')
const maxFileBytes=5*1024*1024
const maxMatches=500
const hidden=name=>name.startsWith('.')||name.toLowerCase()==='node_modules'

function workspaceRoot(bridge,q){
  ensureSession(bridge,q)
  const dir=project(bridge,q)
  if(dir.startsWith('\\\\')||!fs.statSync(dir).isDirectory())throw Error('请选择本机工作目录。')
  return fs.realpathSync.native(dir)
}

function outside(relative){
  return relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||relative.includes(':')
}

function projectFile(root,target){
  const resolved=path.resolve(root,target)
  if(outside(path.relative(root,resolved)))throw Error('文件超出当前项目。')
  const file=fs.realpathSync.native(resolved)
  if(outside(path.relative(root,file)))throw Error('文件超出当前项目。')
  return file
}

function textBytes(bytes){
  return bytes.length<=maxFileBytes&&!bytes.includes(0)&&isUtf8(bytes)
}

function relativePath(root,file){
  const relative=path.relative(root,path.resolve(root,file))
  if(!relative||outside(relative)||relative.split(path.sep).some(hidden))return ''
  return relative
}

// Revalidate each returned path before exposing it, including results from the native index.
function entry(root,file){
  if(typeof file!=='string'||file.includes('\0'))return null
  const relative=relativePath(root,file)
  if(!relative)return null
  const full=path.join(root,relative)
  try{
    if(path.relative(full,fs.realpathSync.native(full)))return null
    const stat=fs.lstatSync(full)
    if(!stat.isFile()&&!stat.isDirectory())return null
    return {path:full,relative,name:path.basename(full),directory:stat.isDirectory()}
  }catch{return null}
}

function indexedRows(root,files){
  if(!Array.isArray(files))throw Error('文件搜索结果无效。')
  const rows=[],seen=new Set()
  for(const hit of files){
    if(!hit?.root||path.relative(root,hit.root)!=='')continue
    const row=entry(root,hit.path)
    if(!row||seen.has(row.path.toLowerCase()))continue
    seen.add(row.path.toLowerCase())
    rows.push({...row,indices:Array.isArray(hit.indices)?hit.indices:[]})
  }
  return rows
}

function matchesFilter(name,filter){
  if(!filter)return true
  return path.matchesGlob(name.toLowerCase(),filter.toLowerCase())
}
function snippet(line,start,end){
  const from=Math.max(0,start-18),to=Math.min(line.length,end+90)
  const prefix=from?'…':''
  const text=prefix+line.slice(from,to).toWellFormed()+(to<line.length?'…':'')
  return {text,offset:prefix.length+start-from,column:start,length:end-start}
}

// ripgrep supplies a stream of candidate paths. Read each candidate once more inside the
// project boundary to get editor offsets and skip binary files, including early binary hits.
async function scanText(row,options,stats,emit,signal){
  if(row.directory||!matchesFilter(row.name,options.filter))return
  let bytes
  try{
    if((await fs.promises.stat(row.path)).size>maxFileBytes)return
    bytes=await fs.promises.readFile(row.path,{signal})
  }catch{signal.throwIfAborted();stats.skipped=true;return}
  if(!textBytes(bytes))return
  const value=bytes.toString('utf8').replace(/\r\n?/g,'\n')
  let line=1,start=0,end=value.indexOf('\n'),text
  for(const match of value.matchAll(options.pattern)){
    while(end!==-1&&end<match.index){
      line++
      start=end+1
      end=value.indexOf('\n',start)
      text=undefined
    }
    text??=value.slice(start,end<0?undefined:end)
    const column=match.index-start
    emit({...row,line,...snippet(text,column,column+match[0].length)})
    if(++stats.count===maxMatches){stats.limited=true;return}
  }
}

async function grep(exe,root,options,emit,signal){
  const args=['--no-config','--files-with-matches','--color','never','--fixed-strings','--no-follow','--no-require-git',
    '--max-filesize','5M','-g','!**/node_modules/**',options.caseSensitive?'--case-sensitive':'--ignore-case','-e',options.keyword,'--','.']
  const child=spawn(exe,args,{cwd:root,stdio:['ignore','pipe','ignore'],windowsHide:true,shell:false})
  const exit=new Promise(resolve=>{
    child.once('error',()=>resolve(-1))
    child.once('close',code=>resolve(code))
  })
  const stop=()=>{if(child.exitCode===null&&!child.killed)child.kill()}
  signal.addEventListener('abort',stop,{once:true})
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})
  const stats={count:0,skipped:false}
  try{
    for await(const file of lines){
      signal.throwIfAborted()
      const row=entry(root,file)
      if(row)await scanText(row,options,stats,emit,signal)
      if(stats.limited)return stats
    }
    const code=await exit
    signal.throwIfAborted()
    if(code===-1&&!stats.count)return null
    if(code===-1||code>1)stats.skipped=true
    return stats
  }finally{
    signal.removeEventListener('abort',stop)
    lines.close()
    stop()
    await exit
  }
}

// Older CLI installations may have neither ripgrep nor an index. Keep the fallback bounded.
async function* walk(root,signal,stats,folder=root,rules=[]){
  const relative=path.relative(root,folder).split(path.sep).join('/')
  const local=rules.slice()
  for(const name of ['.gitignore','.ignore','.rgignore']){
    const file=path.join(folder,name)
    try{
      const stat=await fs.promises.lstat(file)
      if(!stat.isFile()||stat.size>65536)continue
      const patterns=(await fs.promises.readFile(file,'utf8')).split(/\r?\n/)
      for(const line of patterns){
        const pattern=line.trim().replace(/\/$/,'')
        if(!pattern||pattern.startsWith('#'))continue
        const glob=pattern.replace(/^!/,'')
        const suffix=glob.includes('/')?glob.replace(/^\//,''):'**/'+glob
        local.push({glob:relative?relative+'/'+suffix:suffix,skip:!pattern.startsWith('!')})
      }
    }catch(e){if(e.code!=='ENOENT')stats.skipped=true}
  }
  let dir
  try{dir=await fs.promises.opendir(folder)}catch{stats.skipped=true;return}
  for await(const item of dir){
    signal.throwIfAborted()
    if(++stats.visited>20000){stats.limited=true;return}
    if(hidden(item.name)||item.isSymbolicLink()||!item.isFile()&&!item.isDirectory())continue
    const file=path.join(folder,item.name)
    const key=path.relative(root,file).split(path.sep).join('/')
    if(local.findLast(rule=>path.posix.matchesGlob(key,rule.glob))?.skip)continue
    const row=entry(root,file)
    if(!row)continue
    yield row
    if(row.directory)yield* walk(root,signal,stats,file,local)
    if(stats.limited)return
  }
}
async function localSearch(root,options,emit,signal){
  const stats={visited:0,count:0,limited:false,skipped:false}
  const needle=options.keyword.toLowerCase()
  for await(const row of walk(root,signal,stats)){
    if(!options.content){
      const relative=Array.from(row.relative.toLowerCase())
      const indices=[]
      let index=-1
      for(const c of needle){
        index=relative.indexOf(c,index+1)
        if(index<0)break
        indices.push(index)
      }
      if(index<0)continue
      emit({...row,indices})
      if(++stats.count===100){stats.limited=true;break}
      continue
    }
    await scanText(row,options,stats,emit,signal)
    if(stats.limited)break
  }
  return stats
}

class Workspace{
  constructor(bridge){
    this.bridge=bridge
    this.searches=new Map()
    this.watches=new Map()
    this.jobs=new Set()
  }
  reset(){
    for(const controller of this.jobs)controller.abort()
    this.watches.clear()
    this.searches.clear()
  }
  notify(method,p){
    if(method==='fs/changed'){
      this.watches.get(p.watchId)?.(p.changedPaths)
      return true
    }
    if(method==='fuzzyFileSearch/sessionUpdated'||method==='fuzzyFileSearch/sessionCompleted'){
      const search=this.searches.get(p.sessionId)
      if(!search)return true
      if(method.endsWith('Completed'))search.resolve()
      else if(p.query===search.query)search.update(p.files)
      return true
    }
    return false
  }
  async indexed(root,query,emit,signal){
    const b=this.bridge
    const sessionId=randomUUID()
    const done=Promise.withResolvers()
    let received=false
    const abort=()=>done.resolve()
    this.searches.set(sessionId,{query,resolve:done.resolve,update:files=>{
      if(signal.aborted)return
      try{
        emit({replace:indexedRows(root,files)})
        received=true
      }catch{done.resolve(false)}
    }})
    signal.addEventListener('abort',abort,{once:true})
    try{
      await b.rpc('fuzzyFileSearch/sessionStart',{roots:[root],sessionId},{signal})
      await b.rpc('fuzzyFileSearch/sessionUpdate',{sessionId,query},{signal})
      if(await done.promise===false)throw Error('无法读取文件索引。')
      // The last sessionUpdated can arrive immediately after sessionCompleted on Windows.
      await delay(30,undefined,{signal})
      if(!received)throw Error('未收到文件索引结果。')
    }finally{
      this.searches.delete(sessionId)
      signal.removeEventListener('abort',abort)
      if(b.ready)b.rpc('fuzzyFileSearch/sessionStop',{sessionId}).catch(()=>{})
    }
  }
  async search(root,q,emit,signal){
    const b=this.bridge,cap=b.contract?.workspace||{}
    const keyword=q.keyword
    if(typeof keyword!=='string'||!keyword.trim()||keyword.length>200||/[\0\r\n]/.test(keyword))throw Error('请输入 1 到 200 个字符。')
    const content=q.mode==='content'
    const filter=content&&typeof q.filter==='string'?q.filter.trim():''
    if(filter&&(filter.length>80||/[\\/:<>"|\x00-\x1f]/.test(filter)))throw Error('请填写文件名筛选条件，例如 *.js。')
    let query=content?keyword:keyword.trim().replace(/\//g,path.sep).replace(/^\.\\/,'')
    if(!content&&path.isAbsolute(query)){
      query=relativePath(root,query)
      if(!query)throw Error('请搜索当前工作区内的路径。')
    }
    if(!query)throw Error('请输入文件名或路径。')
    const options={keyword:query,content,filter,caseSensitive:q.caseSensitive===true}
    if(content)options.pattern=new RegExp(keyword.replace(/[.*+?^$()|[\]\\]/g,'\\$&'),options.caseSensitive?'gu':'giu')
    // A literal Windows separator can confuse the fuzzy matcher, especially before CJK characters.
    // When a real subdirectory was entered, scope the native index there and keep project-relative labels.
    const split=content?-1:query.lastIndexOf(path.sep)
    const parent=split>0&&split<query.length-1?entry(root,query.slice(0,split)):null
    const base=parent?.directory?parent.path:root
    const term=base===root?query:query.slice(split+1)
    const indexed=page=>{
      if(base!==root){
        const prefix=Array.from(parent.relative).length+1
        for(const row of page.replace){
          row.relative=path.join(parent.relative,row.relative)
          row.indices=row.indices.map(i=>i+prefix)
        }
      }
      emit(page)
    }
    const add=row=>emit({add:row})
    if(content&&b.exe){
      const exe=path.join(path.dirname(b.exe),'rg.exe')
      if(fs.existsSync(exe)){
        const result=await grep(exe,root,options,add,signal)
        if(result)return result
        signal.throwIfAborted()
      }
    }
    if(!content&&cap.stream){
      try{return await this.indexed(base,term,indexed,signal)}
      catch{signal.throwIfAborted();emit({replace:[]})}
    }
    if(!content&&cap.files){
      try{
        const result=await b.rpc('fuzzyFileSearch',{query:term,roots:[base],cancellationToken:randomUUID()},{signal})
        indexed({replace:indexedRows(base,result.files)})
        return
      }catch{signal.throwIfAborted()}
    }
    return localSearch(root,options,add,signal)
  }
  async watch(root,file,emit,signal){
    const b=this.bridge
    if(!b.contract?.workspace?.watch)throw Error('当前版本仅在窗口激活时检查文件。')
    const target=projectFile(root,file)
    const folder=fs.statSync(target).isDirectory()
    const parent=folder?target:path.dirname(target)
    const watchId=randomUUID()
    this.watches.set(watchId,paths=>{
      if(!Array.isArray(paths)||!paths.length||paths.some(p=>typeof p==='string'&&
        (folder||!path.relative(target,p)||!path.relative(parent,p))))emit({changed:true})
    })
    try{
      await b.rpc('fs/watch',{path:parent,watchId},{signal})
      signal.throwIfAborted()
      emit({watching:true})
      await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))
    }finally{
      this.watches.delete(watchId)
      if(b.ready)b.rpc('fs/unwatch',{watchId}).catch(()=>{})
    }
  }
  async stream(q,emit,connection){
    const root=workspaceRoot(this.bridge,q)
    const controller=new AbortController()
    this.jobs.add(controller)
    const watch=q.action==='workspaceWatch'
    const signals=[connection,controller.signal]
    if(!watch)signals.push(AbortSignal.timeout(30000))
    const signal=AbortSignal.any(signals)
    try{
      if(watch)return await this.watch(root,q.path,emit,signal)
      const result=await this.search(root,q,emit,signal)
      signal.throwIfAborted()
      emit({done:true,...result})
    }catch(e){
      if(signal.reason?.name==='TimeoutError')throw Error('检索超时，请缩小搜索范围。')
      if(!signal.aborted)throw e
    }finally{this.jobs.delete(controller)}
  }
}
module.exports={Workspace,projectFile,maxFileBytes,textBytes}
