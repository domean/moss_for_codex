'use strict'
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const jsonStore=require('./json-store.cjs')
const fields=['input','cached','output','reasoning','total']
function counts(raw={}){
 const values=[raw.input_tokens,raw.cached_input_tokens,raw.output_tokens,raw.reasoning_output_tokens,raw.total_tokens]
 return Object.fromEntries(fields.map((key,i)=>[key,Math.max(0,Number(values[i])||0)]))
}
function dateKey(value){const d=new Date(value);return [d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')}
function sum(rows){return rows.reduce((a,r)=>{for(const key of fields)a[key]+=r[key];return a},Object.fromEntries(fields.map(k=>[k,0])))}
class TokenUsage{
 constructor(dataDir,root=process.env.CODEX_HOME||path.join(os.homedir(),'.codex')){
   this.root=root;this.file=path.join(dataDir,'token-settings.json');this.cache=new Map();this.lastScan=0
   this.settings={prices:{},dailyLimit:0,monthlyLimit:0,currency:'USD'}
   try{this.settings={...this.settings,...jsonStore.read(this.file)}}catch{}
 }
 save(settings){
   const {prices,dailyLimit,monthlyLimit,currency}=settings||{}
   if(!prices||typeof prices!=='object'||Array.isArray(prices)||!['USD','CNY'].includes(currency))throw Error('费用设置无效')
   for(const [model,rates] of Object.entries(prices)){
     if(!model||model.length>200||!rates||!['input','cached','output'].every(k=>Number.isFinite(rates[k])&&rates[k]>=0))throw Error('模型单价无效')
   }
   if(![dailyLimit,monthlyLimit].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error('提醒阈值须为非负整数')
   const next={prices,dailyLimit,monthlyLimit,currency}
   jsonStore.write(this.file,next,0)
   this.settings=next;return next
 }
 async scan(){
   if(this.pending)return this.pending
   if(Date.now()-this.lastScan<4000)return
   this.pending=this.read().finally(()=>{this.pending=null})
   return this.pending
 }
 async read(){
   const found=new Set();let missing=0
   const walk=async(dir,archived)=>{
     let entries
     try{entries=await fs.promises.readdir(dir,{withFileTypes:true})}catch(e){if(e.code!=='ENOENT')missing++;return}
     for(const entry of entries){
       const file=path.join(dir,entry.name)
       if(entry.isDirectory()){await walk(file,archived);continue}
       if(!entry.isFile()||!entry.name.endsWith('.jsonl'))continue
       found.add(file)
       let rec=this.cache.get(file)
       try{
         const stat=await fs.promises.stat(file)
         if(!rec||stat.size<rec.offset||stat.ino!==rec.ino||stat.size===rec.offset&&stat.mtimeMs!==rec.mtime){
           rec={offset:0,ino:stat.ino,events:[],model:'未知模型',meta:{},previous:null,tail:'',bad:0};this.cache.set(file,rec)
         }
         rec.archived=archived
         if(stat.size>rec.offset){
           const stream=fs.createReadStream(file,{start:rec.offset,end:stat.size-1,encoding:'utf8'})
           // Keep the unfinished final line for the next scan while a writer is active.
           let tail=rec.tail
           for await(const chunk of stream){
             const lines=(tail+chunk).split('\n');tail=lines.pop()
             for(const line of lines){
               if(!line.trim())continue
               let row
               try{row=JSON.parse(line)}catch{rec.bad++;continue}
               this.consume(rec,row)
             }
           }
           rec.tail=tail;rec.offset=stat.size
         }
         rec.mtime=stat.mtimeMs;rec.error=false
       }catch{if(rec)rec.error=true;missing++}
     }
   }
   await walk(path.join(this.root,'sessions'),false)
   await walk(path.join(this.root,'archived_sessions'),true)
   for(const file of this.cache.keys())if(!found.has(file))this.cache.delete(file)
   this.missing=missing;this.lastScan=Date.now()
 }
 consume(rec,row){
   const p=row.payload||{}
   if(row.type==='session_meta'){rec.meta={id:p.id||p.session_id,cwd:p.cwd||'',projectId:p.project_id||p.projectId,source:p.source};return}
   if(row.type==='turn_context'){rec.model=p.model||rec.model;return}
   if(row.type!=='event_msg'||p.type!=='token_count'||!p.info?.total_token_usage)return
   const current=counts(p.info.total_token_usage),previous=rec.previous
   const reset=previous&&fields.some(k=>current[k]<previous[k])
   const delta=Object.fromEntries(fields.map(k=>[k,previous&&!reset?Math.max(0,current[k]-previous[k]):current[k]]))
   rec.previous=current
   if(!delta.total||!Number.isFinite(Date.parse(row.timestamp)))return
   rec.events.push({...delta,at:row.timestamp,model:rec.model,key:row.timestamp+':'+JSON.stringify(current)})
 }
 async report(query,bridge){
   await this.scan()
   const threads=new Map((bridge.threadList||[]).map(t=>[t.id,t]))
   const titles=new Map([...threads].map(([id,t])=>[id,t.title]))
   try{
     const lines=await fs.promises.readFile(path.join(this.root,'session_index.jsonl'),'utf8')
     for(const line of lines.split('\n')){try{const r=JSON.parse(line);if(!titles.has(r.id))titles.set(r.id,r.thread_name)}catch{}}
   }catch{}
   const all=[],seen=new Set();let bad=0,empty=0
   for(const rec of this.cache.values()){
     bad+=rec.bad;if(!rec.events.length)empty++
     const {id,cwd=''}=rec.meta
     const standalone=threads.get(id)?.projectless??bridge.isProjectless?.(rec.meta)
     const project=standalone||(cwd&&bridge.defaultCwd&&path.relative(bridge.defaultCwd,cwd)==='')?'不在项目':cwd
     for(const event of rec.events){
       // Forks can copy an ancestor's history verbatim. Count each saved usage event once.
       if(seen.has(event.key))continue
       seen.add(event.key)
       all.push({...event,id,cwd,project,title:titles.get(id)||'未命名会话',archived:rec.archived,date:dateKey(event.at)})
     }
   }
   const today=dateKey(Date.now()),yesterday=dateKey(Date.now()-86400000),month=today.slice(0,7)
   const selected=all.filter(e=>(!query.start||e.date>=query.start)&&(!query.end||e.date<=query.end)&&(!query.model||e.model===query.model)&&(!query.project||e.project===query.project))
   const priced=rows=>{
     let cost=0,unpriced=0
     for(const row of rows){const p=this.settings.prices[row.model];if(!p){unpriced+=row.total;continue}cost+=(Math.max(0,row.input-row.cached)*p.input+row.cached*p.cached+row.output*p.output)/1e6}
     return {cost,unpriced}
   }
   const group=key=>{
     const groups=new Map()
     for(const row of selected){const id=key==='hour'?String(new Date(row.at).getHours()).padStart(2,'0')+':00':row[key];if(!groups.has(id))groups.set(id,[]);groups.get(id).push(row)}
     return [...groups].map(([name,rows])=>({name,...sum(rows),...priced(rows),sessions:new Set(rows.map(r=>r.id)).size,
       title:rows.at(-1).title,cwd:rows.at(-1).cwd,project:rows.at(-1).project,archived:rows.at(-1).archived,at:rows.map(r=>r.at).sort().at(-1),models:[...new Set(rows.map(r=>r.model))]})).sort((a,b)=>b.total-a.total)
   }
   return {updatedAt:this.lastScan,summary:{...sum(selected),...priced(selected)},today:sum(all.filter(r=>r.date===today)),yesterday:sum(all.filter(r=>r.date===yesterday)),month:sum(all.filter(r=>r.date.startsWith(month))),
     daily:group('date').sort((a,b)=>a.name.localeCompare(b.name)),hourly:query.start&&query.start===query.end?group('hour'):null,projects:group('project'),models:group('model'),threads:group('id'),
     settings:this.settings,
     options:{models:[...new Set(all.map(r=>r.model))].sort(),projects:[...new Set(all.map(r=>r.project))].sort()},
     coverage:{files:this.cache.size,empty,bad,unavailable:this.missing||0,from:all.map(r=>r.date).sort()[0]||null,events:all.length}}
 }
}
module.exports={TokenUsage,counts,dateKey}
