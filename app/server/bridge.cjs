'use strict'
const {spawn,execFileSync}=require('node:child_process')
const {prepareReview}=require('./review.cjs')
const {fullAccessGate}=require('./full-access.cjs')
const history=require('./thread-history.cjs')
const {checkSkills}=require('./extensions.cjs')
const {isApp,checkApps}=require('./catalog.cjs')
const mcpForm=require('./mcp-form.cjs')
const settingsActions=require('./settings-actions.cjs')
const fs=require('node:fs'),path=require('node:path')
const {createInterface}=require('node:readline')
const {fileURLToPath}=require('node:url')
const {mediaType}=require('./media-preview.cjs')
const {readProjectless}=require('./projectless.cjs')
const {ThreadLibrary,publicThread}=require('./thread-library.cjs')
const {Workspace}=require('./workspace.cjs')
const {collectPages,nextCursor}=require('./pages.cjs')
const work=path.join(__dirname,'..','..','Work')
function discover(){
 const shell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
 const script=String.raw`[Console]::OutputEncoding=[Text.UTF8Encoding]::new(); $app=Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Sort-Object Version -Descending | Select-Object -First 1; if($app){Join-Path $app.InstallLocation 'app\resources\codex.exe'}; $cli=Get-Command codex.exe -CommandType Application -ErrorAction SilentlyContinue; if($cli){$cli.Source};exit 0`
 const paths=execFileSync(shell,['-NoProfile','-NonInteractive','-Command',script],{encoding:'utf8',windowsHide:true,timeout:15000,cwd:process.env.SystemRoot}).trim().split(/\r?\n/)
 const exe=paths.find(p=>path.isAbsolute(p)&&path.basename(p).toLowerCase()==='codex.exe'&&fs.existsSync(p))
 if(!exe)throw Error('未找到 Codex。请安装 Windows 版 Codex，或将 codex.exe 所在目录加入 PATH，然后重新打开 MOSS。')
 return exe
}
const tasks=new Set(['commandExecution','fileChange','mcpToolCall','dynamicToolCall','webSearch','imageGeneration','imageView','collabAgentToolCall','contextCompaction','toolCall','computerUse'])
// 官方 permissionProfile/list 的档案编号 → 皮肤内使用的 sandbox 枚举值
const PROFILES={
 ':read-only':{id:'read-only',label:'只读模式',hint:'可以读取文件，不能修改或写入'},
 ':workspace':{id:'workspace-write',label:'工作区可写',hint:'只能在当前项目目录内修改文件'},
 ':danger-full-access':{id:'danger-full-access',label:'完全访问',hint:'不受沙箱限制，可读写本机任意文件，请谨慎使用'}
}
const PERMISSION_IDS=['read-only','workspace-write','danger-full-access']
// Changing the sandbox alone can retain a previous client's "never" policy.
// Set this on the thread too, since goals and queued turns can start without _send.
const APPROVAL_POLICY='on-request'
const IMAGE=/\.(png|jpe?g|gif|webp|bmp|tiff?|svg)$/i
const AUDIO=/\.(mp3|wav|m4a|flac|ogg|oga|aac)$/i
function basename(p){const n=path.basename(String(p||''));return n||String(p||'')}
function normCwd(p){return String(p||'').replace(/[\\/]+$/,'').toLowerCase()}
function permissionOf(sandbox,profile){
 const type=sandbox&&typeof sandbox==='object'?sandbox.type:sandbox
 if(type==='dangerFullAccess'||type==='danger-full-access')return 'danger-full-access'
 if(type==='workspaceWrite'||type==='workspace-write')return 'workspace-write'
 if(type==='readOnly'||type==='read-only')return 'read-only'
 const id=String(profile?.id||'')
 if(id.endsWith('danger-full-access'))return 'danger-full-access'
 if(id.endsWith('workspace'))return 'workspace-write'
 if(id.endsWith('read-only'))return 'read-only'
 return 'read-only'
}
function sandboxPolicy(permission,cwd){
 if(permission==='danger-full-access')return {type:'dangerFullAccess'}
 if(permission==='workspace-write')return {type:'workspaceWrite',writableRoots:cwd?[cwd]:[],networkAccess:false}
 return {type:'readOnly',networkAccess:false}
}

function fileInput(file){
 const p=String(file&&file.path||'')
 if(file?.kind==='app'){
   if(!/^app:\/\/[\w-]+$/.test(p)||typeof file.name!=='string'||!file.name)throw Error('应用引用无效。')
   return {type:'mention',path:p,name:file.name}
 }
 if(file?.kind==='skill'){
   if(!path.isAbsolute(p)||typeof file.name!=='string'||!file.name)throw Error('技能引用无效。')
   return {type:'skill',name:file.name,path:p}
 }
 if(!path.isAbsolute(p))throw Error('附件路径必须是绝对路径。')
 let st
 try{st=fs.statSync(p)}catch{throw Error('找不到附件：'+basename(p))}
 if(st.isDirectory())return {type:'mention',name:basename(p)||p,path:p}
 if(!st.isFile())throw Error('附件不是文件或文件夹：'+basename(p))
 if(IMAGE.test(p))return {type:'localImage',path:p}
 if(AUDIO.test(p))return {type:'localAudio',path:p}
 return {type:'mention',name:basename(p),path:p}
}
function userMessage(text,items,plan=false){
 const legacyPlan=/^请先分析以下任务并制定可执行的计划，列出步骤和需要确认的问题，等待我确认后再实施。\r?\n\r?\n/.exec(text)
 const files=items.map(item=>item.type==='skill'?'$'+item.name:isApp(item)?'@'+item.name:item.name||(item.path?basename(item.path):'')||item.type)
 const skillIndexes=items.flatMap((item,index)=>item.type==='skill'||isApp(item)?[index]:[])
 const previews=items.flatMap((item,index)=>mediaType(item.path)?[{index,path:item.path}]:[])
 return {role:'user',text:legacyPlan?text.slice(legacyPlan[0].length):text,files,
   ...(plan||legacyPlan?{plan:true}:{}),...(previews.length?{previews}:{}),...(skillIndexes.length?{skillIndexes}:{})}
}
function requestInput(text,files){
 const msg=typeof text==='string'?text.trim():''
 const list=Array.isArray(files)?files:[]
 if(msg.length>30000)throw Error('消息不能超过 30000 个字符。')
 if(!msg&&!list.length)throw Error('请输入内容或添加文件。')
 if(list.length>20)throw Error('一次最多添加 20 个文件。')
 const inputs=list.map(fileInput)
 if(msg)inputs.push({type:'text',text:msg,text_elements:[]})
 return {msg,inputs,attachmentCount:list.length}
}
function inputText(inputs){
 return inputs.filter(item=>item.type==='text').map(item=>item.text).join('\n')
}
function generatedImage(item){
 if(item.status!=='completed'||item.failure)return []
 const file=mediaType(item.savedPath)?.startsWith('image/')?item.savedPath:''
 const data=typeof item.result==='string'?item.result:''
 return file||data?[{name:file?basename(file):'生成的图片',file,data}]:[]
}
function linkedImages(text,cwd){
 const images=[]
 for(const match of text.matchAll(/!?\[[^\]\r\n]*\]\((?:<([^<>\r\n]+)>|((?:[^<>()\r\n]|\([^()\r\n]*\))+))\)/g)){
   let file=(match[1]||match[2]).trim()
   try{
     if(/^file:/i.test(file))file=fileURLToPath(file)
     else if(/^[a-z][\w+.-]*:/i.test(file)&&!/^[a-z]:[\\/]/i.test(file))continue
     else file=decodeURIComponent(file).replace(/^\/(?=[a-z]:\/)/i,'')
   }catch{continue}
   if(file.startsWith('\\')||file.startsWith('//'))continue
   if(!path.isAbsolute(file)&&path.isAbsolute(cwd))file=path.resolve(cwd,file)
   if(process.platform==='win32'&&!/^[a-z]:[\\/]/i.test(file))continue
   if(mediaType(file)?.startsWith('image/'))images.push({name:basename(file),file})
 }
 return images
}
function addImages(row,images,seen){
 const fresh=images.filter(image=>{
   if(!image.file)return true
   const key=normCwd(path.normalize(image.file))
   if(seen.has(key))return false
   seen.add(key)
   return true
 })
 if(fresh.length)row.images=fresh
 return fresh.length
}
function diffStats(diff){
 let added=0,removed=0
 for(const line of String(diff||'').split(/\r?\n/)){
   if(line.startsWith('+')&&!line.startsWith('+++'))added++
   else if(line.startsWith('-')&&!line.startsWith('---'))removed++
 }
 return {added,removed}
}
function relLabel(filePath,cwd){
 const p=String(filePath||'')
 if(cwd){
   const r=path.relative(cwd,p)
   if(r&&!r.startsWith('..')&&!path.isAbsolute(r))return r.replace(/\\/g,'/')
 }
 return basename(p)
}
function mergeEdits(target,changes,cwd){
 if(!Array.isArray(changes))return
 for(const c of changes){
   if(!c||!c.path)continue
   const full=path.isAbsolute(c.path)?path.normalize(c.path):(cwd?path.resolve(cwd,c.path):c.path)
   const {added,removed}=diffStats(c.diff)
   const diffText=String(c.diff||'').slice(0,65536)
   const key=full.toLowerCase()
   const prev=target.find(e=>e.key===key)
   if(prev){
     prev.added+=added;prev.removed+=removed
     if(diffText)prev.diff=prev.diff?(prev.diff+'\n'+diffText).slice(-65536):diffText
   }else{
     target.push({key,path:full,name:relLabel(full,cwd),added,removed,diff:diffText})
   }
 }
}
function publicEdits(list){
 return list.map(({path:p,name,added,removed,diff})=>({path:p,name,added,removed,diff}))
}
function gitDiffPath(value){
 if(!value.startsWith('"'))return value
 if(!value.endsWith('"'))return ''
 const bytes=[]
 for(const part of value.slice(1,-1).match(/\\[0-7]{3}|\\.|[^\\]+/g)||[]){
   if(/^\\[0-7]{3}$/.test(part))bytes.push(Buffer.from([parseInt(part.slice(1),8)]))
   else if(part==='\\"'||part==='\\\\')bytes.push(Buffer.from(part.slice(1)))
   else if(part.startsWith('\\'))return ''
   else bytes.push(Buffer.from(part))
 }
 return Buffer.concat(bytes).toString('utf8')
}
function aggregateEdits(diff,cwd){
 const changes=[]
 for(const section of diff.split(/(?=^diff --git )/m)){
   if(!section.startsWith('diff --git '))continue
   const header=section.split(/^@@ /m,1)[0]
   const file=(/^\+\+\+ ([^\r\n\t]+)/m.exec(header)?.[1]||'').trim()
   const old=(/^--- ([^\r\n\t]+)/m.exec(header)?.[1]||'').trim()
   const marker=file&&file!=='/dev/null'?file:old
   const fallback=/^diff --git a\/(.+?) b\/(.+)$/m.exec(header)?.[2]
   const rename=/^rename to (.+)$/m.exec(header)?.[1]
   const name=gitDiffPath(marker||rename||fallback||'')
   if(!name||name==='/dev/null')continue
   changes.push({path:marker?name.replace(/^[ab]\//,''):name,diff:section})
 }
 const edits=[]
 mergeEdits(edits,changes,cwd)
 return edits
}
function liveEdits(turn,cwd){
 if(turn.liveEdits)return turn.liveEdits
 if(turn.aggregateDiff!==undefined){
   const aggregate=aggregateEdits(turn.aggregateDiff,cwd)
   if(aggregate.length||!turn.aggregateDiff.trim())return turn.liveEdits=publicEdits(aggregate)
 }
 const edits=[]
 for(const changes of turn.patches.values())mergeEdits(edits,changes,cwd)
 return turn.liveEdits=publicEdits(edits)
}

const snapshotLimit=10*1024*1024
function checkedFile(cwd,file){
 if(!cwd||!path.isAbsolute(cwd)||!path.isAbsolute(file))throw Error('工作区或文件路径无效')
 const relative=path.relative(cwd,file)
 if(!relative||relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||relative.includes(':'))
   throw Error('文件不在当前工作区内')
 const root=fs.realpathSync.native(cwd)
 let current=cwd
 for(const part of relative.split(path.sep)){
   current=path.join(current,part)
   const stat=fs.lstatSync(current,{throwIfNoEntry:false})
   if(!stat){
     if(current!==path.join(cwd,relative)||fs.realpathSync.native(path.dirname(current))!==path.join(root,path.dirname(relative)))throw Error('父目录不存在')
     return {root,content:null}
   }
   if(stat.isSymbolicLink())throw Error('跳过符号链接或联接点')
   if(current===path.join(cwd,relative)){
     if(!stat.isFile()||stat.nlink!==1||stat.size>snapshotLimit)throw Error('仅支持 10 MB 以内的普通单链接文件')
     if(fs.realpathSync.native(current)!==path.join(root,relative))throw Error('真实路径不匹配')
     return {root,content:fs.readFileSync(current)}
   }
 }
}
function sameContent(a,b){return a===b||Buffer.isBuffer(a)&&a.equals(b)}
function snapshotFiles(map,changes,cwd,completed=false){
 for(const change of changes||[]){
   if(!change?.path||!cwd)continue
   const file=path.resolve(cwd,change.path),key=file.toLowerCase()
   const entry=map.get(key)
   try{
     const {root,content}=checkedFile(cwd,file)
     if(!completed&&!entry)map.set(key,{path:file,root,content})
     if(!entry)continue
     if(entry.root!==root||(!completed&&!sameContent(entry.after,content)))entry.conflict=true
     if(completed)entry.after=content
   }catch{
     map.set(key,{path:file,conflict:true})
   }
 }
}
function reverseUnifiedDiff(source,diffText){
 const eol=source.includes('\r\n')?'\r\n':'\n'
 const hadTrail=source.endsWith('\n')
 const lines=source.length?source.split(/\r?\n/):[]
 if(hadTrail&&lines.at(-1)==='')lines.pop()
 const raw=String(diffText||'').split(/\r?\n/)
 const hunks=[]
 let cur=null
 for(const line of raw){
   const hm=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
   if(hm){
     cur={oldCount:Number(hm[2]??1),newStart:Number(hm[3]),newCount:Number(hm[4]??1),lines:[]}
     hunks.push(cur)
     continue
   }
   if(cur&&/^[ +-]/.test(line))cur.lines.push(line)
 }
 if(!hunks.length)return null
 for(let i=hunks.length-1;i>=0;i--){
   const h=hunks[i]
   const expected=[],replaced=[]
   for(const l of h.lines){
     const tag=l[0],body=l.slice(1)
     if(tag===' '||tag==='+')expected.push(body)
     if(tag===' '||tag==='-')replaced.push(body)
   }
   const base=Math.max(0,h.newStart-1)
   if(!expected.length||expected.length!==h.newCount||replaced.length!==h.oldCount)return null
   if(!expected.every((line,j)=>lines[base+j]===line))return null
   const pos=base
   lines.splice(pos,expected.length,...replaced)
 }
 return lines.join(eol)+(hadTrail&&lines.length?eol:'')
}
function turnTime(seconds){
 return Number.isSafeInteger(seconds)&&seconds>0&&seconds<=8640000000000?seconds*1000:null
}
function messageTime(timestamp){return timestamp?{timestamp}:{}}
function turnDuration(turn){
 if(Number.isFinite(turn?.durationMs)&&turn.durationMs>=0)return turn.durationMs
 const start=turnTime(turn?.startedAt),end=turnTime(turn?.completedAt)
 return start&&end>=start?end-start:null
}
const activityKinds={
 imageView:'imagesViewed',mcpToolCall:'tools',dynamicToolCall:'tools',toolCall:'tools',
 collabAgentToolCall:'collaboration',computerUse:'computer',contextCompaction:'compaction',
 enteredReviewMode:'reviews',sleep:'waits'
}
const commandActivityKinds={read:'fileReads',listFiles:'directoryLists',search:'localSearches'}
const webActivityKinds={openPage:'pagesOpened',findInPage:'pageFinds',other:'webActions'}
function newTurnActivity(){return {items:new Set(),row:null,files:new Set()}}
const commandOutputLimit=24000
function commandOutput(command,text,replace=false){
 const output=replace?text:command.output+text
 command.truncated=(!replace&&command.truncated)||output.length>commandOutputLimit
 command.output=output.slice(-commandOutputLimit)
}
function commandRow(item,turnId){
 const row={role:'activity',text:'',activityType:'commandExecution',activityCounts:{commands:1},turnId,itemId:item.id,
   command:{id:item.id,label:String(item.command||'').slice(0,1800),output:'',status:item.status||'inProgress'}}
 updateCommand(row.command,item)
 return row
}
function updateCommand(command,item){
 if(typeof item.command==='string')command.label=item.command.slice(0,1800)
 if(item.status)command.status=item.status
 if(Number.isInteger(item.exitCode))command.exitCode=item.exitCode
 if(Number.isFinite(item.durationMs))command.durationMs=item.durationMs
 if(typeof item.aggregatedOutput==='string'&&(item.aggregatedOutput||!command.output)&&
    (!command.output||item.aggregatedOutput.length>=command.output.length))
   commandOutput(command,item.aggregatedOutput,true)
}
function appendTurnActivity(messages,activity,item,cwd,turnId){
 if(!item||item.status==='inProgress'||item.status==='declined'||activity.items.has(item.id))return
 if(item.type==='commandExecution'&&(item.command||item.aggregatedOutput)){
   const row=commandRow(item,turnId)
   if(item.id)activity.items.add(item.id)
   messages.push(row)
   return row
 }
 const counts={}
 const add=key=>{counts[key]=(counts[key]||0)+1}
 const previous=activity.row===messages.at(-1)&&activity.row?.activityType===item.type?activity.row:null
 if(item.type==='commandExecution'){
   add('commands')
   if(item.status!=='failed'){
     for(const action of item.commandActions||[]){
       if(Object.hasOwn(commandActivityKinds,action.type))add(commandActivityKinds[action.type])
     }
   }
 }else if(item.type==='fileChange'&&item.status!=='failed'){
   if(!previous)activity.files.clear()
   for(const change of item.changes||[]){
     if(!change.path)continue
     const file=normCwd(path.resolve(cwd||work,change.path))
     if(activity.files.has(file))continue
     activity.files.add(file)
     add('filesChanged')
   }
 }else if(item.type==='webSearch'){
   const kind=item.action?.type
   add(Object.hasOwn(webActivityKinds,kind)?webActivityKinds[kind]:'webSearches')
 }else if(item.type==='imageGeneration'&&item.status==='completed'&&!item.failure){
   add('imagesGenerated')
 }else if(item.type==='subAgentActivity'&&item.kind==='started'){
   add('agentsStarted')
 }else if(Object.hasOwn(activityKinds,item.type)){
   add(activityKinds[item.type])
 }else return
 if(item.id)activity.items.add(item.id)
 if(!Object.keys(counts).length)return
 const row=previous||{role:'activity',text:'',activityType:item.type,activityCounts:{},
   ...(turnId?{turnId}:{})}
 for(const [kind,count] of Object.entries(counts))row.activityCounts[kind]=(row.activityCounts[kind]||0)+count
 if(item.type==='commandExecution'&&row.activityCounts.commands===1&&item.status==='completed'&&Number.isFinite(item.durationMs)){
   row.commandDurationMs=item.durationMs
 }
 if(item.type==='imageView'&&mediaType(item.path)?.startsWith('image/')&&!/^[\\/]{2}/.test(item.path)){
   if(!row.itemId&&item.id)row.itemId=item.id
   row.images??=[]
   row.images.push({file:item.path,name:basename(item.path)})
 }
 if(!previous)messages.push(row)
 activity.row=row
 return row
}
function fullApprovalNote(turnId,detail){
 return {role:'note',turnId,fullApproval:true,text:'已通过本轮完整授权。\n'+detail}
}
function asyncQuestion(item){
 if(item.delivery!=='async'||!item.id||!Array.isArray(item.questions))return
 const questions=item.questions.flatMap((entry,index)=>typeof entry?.title==='string'&&entry.title.trim()?[{
   id:String(index),header:'问题',question:entry.title,isOther:true,
   options:(Array.isArray(entry.options)?entry.options:[]).filter(label=>typeof label==='string'&&label.trim()).map(label=>({label}))
 }]:[])
 if(questions.length)return {key:'async:'+item.id,questions,async:true}
}
function markPlanDocument(row,nativeItem=false){
 if(!row?.itemId||!row.turnId||row.question||row.phase==='commentary'||!row.text?.trim())return
 const wrapped=row.text.match(/^\s*<proposed_plan>\s*([\s\S]+?)\s*<\/proposed_plan>\s*$/)
 if(!nativeItem&&!wrapped&&!/^#{1,3}\s+\S/m.test(row.text))return
 if(wrapped)row.text=wrapped[1]
 row.planDocument=true
}
// 把 thread/resume 返回的历史轮次还原成界面消息。
function reviewResult(item){
 return item.type==='exitedReviewMode'&&typeof item.review==='string'?item.review.trim():''
}
function withoutRepeatedReviewResults(messages){
 const results=new Map(messages.filter(row=>row.review&&row.turnId).map(row=>[row.turnId,row.text.trim()]))
 if(!results.size)return messages
 return messages.filter(row=>row.role!=='assistant'||row.review||!results.has(row.turnId)||
   row.text?.trim()!==results.get(row.turnId))
}
function hydrate(turns,cwd='',approvals,isPlanTurn){
 const messages=[]
 for(const turn of Array.isArray(turns)?turns:[]){
   let approvalIndex=messages.length
   const seen=new Set(),turnEdits=[]
   const tid=turn&&turn.id?{turnId:turn.id}:{}
   const questionTime=messageTime(turnTime(turn?.startedAt))
   const answerTime=messageTime(turnTime(turn?.completedAt))
   const duration=turnDuration(turn)
   const activity=newTurnActivity()
   let lastAssistant=null
   let hasUserMessage=false,planning=false,hasPlanDocument=false
   for(const item of turn&&turn.items||[]){
     if(item.type==='enteredReviewMode')
       messages.push({role:'note',text:item.review?'代码审查 · '+item.review:'代码审查',itemId:item.id,...tid,...questionTime})
     const step=appendTurnActivity(messages,activity,item,cwd,turn?.id)
     if(step&&duration!==null)step.turnDurationMs=duration
     if(item.type==='userMessage'){
       const content=Array.isArray(item.content)?item.content:[]
       const text=content.filter(c=>c.type==='text'&&c.text).map(c=>c.text).join('\n').trim()
       const files=content.filter(c=>c.type&&c.type!=='text')
       if(text||files.length){
         const plan=!hasUserMessage&&!!turn.id&&isPlanTurn?.(turn.id)
         const row={...userMessage(text,files,plan),...tid,...questionTime,...(item.id?{itemId:item.id}:{})}
         if(row.plan)planning=true
         messages.push(row)
         hasUserMessage=true
         approvalIndex=messages.length
       }
     }else if(((item.type==='agentMessage'||item.type==='plan')&&item.text)||reviewResult(item)){
       const row={role:'assistant',text:reviewResult(item)||item.text,...tid,...answerTime,...(item.id?{itemId:item.id}:{})}
       if(item.type==='exitedReviewMode')row.review=true
       const question=asyncQuestion(item)
       if(question)row.question=question
       if(item.phase)row.phase=item.phase
       if(item.type==='plan'){
         markPlanDocument(row,true)
         hasPlanDocument=true
       }
       if(row.phase==='commentary'&&duration!==null)row.turnDurationMs=duration
       if(item.id)addImages(row,linkedImages(row.text,cwd),seen)
       messages.push(row);lastAssistant=row
     }else if(item.type==='imageGeneration'&&item.id){
       const row={role:'assistant',text:'',...tid,...answerTime,itemId:item.id}
       if(addImages(row,generatedImage(item),seen)){messages.push(row);lastAssistant=row}
     }else if(item.type==='fileChange'&&!['failed','declined','inProgress'].includes(item.status)&&Array.isArray(item.changes)){
       mergeEdits(turnEdits,item.changes,cwd)
     }
   }
   if(planning&&!hasPlanDocument&&turn.status==='completed')markPlanDocument(lastAssistant)
   if(turnEdits.length){
     if(lastAssistant)lastAssistant.edits=publicEdits(turnEdits)
     else messages.push({role:'activity',activityType:'fileChange',activityCounts:{filesChanged:turnEdits.length},
       ...tid,turnDurationMs:duration,edits:publicEdits(turnEdits)})
   }
   const details=approvals?.get(turn?.id)
   if(details?.length)messages.splice(approvalIndex,0,...details.map(detail=>fullApprovalNote(turn.id,detail)))
   if(turn.itemsCursor){
     messages.splice(approvalIndex,0,{role:'history',...tid,text:'加载本轮更早的记录'})
   }
 }
 return withoutRepeatedReviewResults(messages)
}
function searchMatches(thread,turns,keyword,archived,isProjectless,filesOnly=false){
 const {id,title,cwd,projectless,sectionId}=publicThread(thread,isProjectless)
 const matches=[],needle=keyword.toLowerCase()
 let total=0
 const add=(kind,value,itemId,turnId)=>{
   if(filesOnly&&kind!=='file')return
   const text=value.replace(/\s+/g,' ').trim()
   const offset=text.toLowerCase().indexOf(needle)
   if(offset<0)return
   total++
   if(matches.length>=100)return
   const start=Math.max(0,offset-35),end=Math.min(text.length,offset+keyword.length+95)
   matches.push({id,title,cwd,projectless,sectionId,archived,kind,itemId,turnId,text:(start?'…':'')+text.slice(start,end)+(end<text.length?'…':'')})
 }
 add('title',thread.name||thread.preview||'')
 for(const turn of turns){
   let anchor
   for(const item of turn.items||[]){
     if(item.type==='userMessage'){
       const content=item.content||[]
       const text=content.filter(c=>c.type==='text'&&c.text).map(c=>c.text).join('\n')
       const files=content.filter(c=>c.type!=='text').map(c=>c.path||c.name).filter(Boolean)
       if(text||files.length)anchor=item.id
       add('user',text,item.id,turn.id)
       for(const file of new Set(files))add('file',file,item.id,turn.id)
     }else if((item.type==='agentMessage'||item.type==='plan')&&item.text){
       anchor=item.id
       add('assistant',item.text,item.id,turn.id)
     }else if(item.type==='fileChange'){
       for(const file of new Set((item.changes||[]).map(c=>c.path).filter(Boolean)))add('file',file,anchor,turn.id)
     }
   }
 }
 return {matches,total}
}
class Bridge{
 constructor(onCompleted=()=>{}){
   this.onCompleted=onCompleted
   this.fullAccess=fullAccessGate()
   this.confirmFullAccess=this.fullAccess.consume
   this.pending=new Map();this.seq=0;this.threads=new Map();this.loaded=new Set()
   this.endedTurns=new Set()
   this.threadList=[];this.threadsError='';this.running=new Map();this.starting=new Set();this.subscriptionQueue=Promise.resolve();this.ready=false;this.conn='connecting'
   this.account=null;this.models=[];this.permissions=[];this.defaultModel=''
   this.rateLimits=null;this.usage=new Map();this.turnSnapshots=new Map()
   this.defaultCwd=work;this.version='';this.rev=0;this.note='正在检查 Codex…'
   this.isProjectless=readProjectless()
   this.workspace=new Workspace(this)
   this.library=new ThreadLibrary(this)
 }
 async open(){
   fs.mkdirSync(work,{recursive:true})
   const exe=discover()
   this.exe=exe
   this.contract=require('./protocol.cjs').inspect(exe)
   const args=['app-server']
   if(this.contract.defaultUserInput)args.push('--enable','default_mode_request_user_input')
   const p=this.child=spawn(exe,args,{cwd:work,windowsHide:true,stdio:['pipe','pipe','ignore']})
   p.on('error',()=>this.down('Codex 无法启动。'))
   p.stdin.on('error',()=>this.down('本地连接不可用。'))
   p.on('exit',()=>this.down('Codex 已退出，请重新启动皮肤。'))
   createInterface({input:p.stdout}).on('line',line=>{
     let msg
     try{msg=JSON.parse(line)}catch{return}
     this.receive(msg)
   })
   const hello=await this.rpc('initialize',{clientInfo:{name:'moss_station',title:'MOSS Station',version:'1.1.0'},capabilities:{experimentalApi:this.contract.experimentalApi}})
   this.write({method:'initialized'})
   const ua=String(hello.userAgent||'')
   const ver=(ua.match(/\/(\d[^\s()]*)/)||[])[1]
   this.version=ver?'Codex '+ver:(ua.split(' (')[0]||'Codex')
   const acct=await this.rpc('account/read',{refreshToken:false})
   this.account=this.accountInfo(acct)
   if(!acct.account&&acct.requiresOpenaiAuth!==false){
     this.conn='login';this.note='请在设置中登录 Codex。';this.rev++
     return
   }
   await this.loadCatalog()
   await this.refreshLimits()
   await this.refreshThreads()
   this.conn='connected'
   this.note='已连接';this.ready=true;this.rev++
 }
 accountInfo(acct){
   const a=acct&&acct.account||{}
   return {type:a.type||'',email:a.email||'',planType:a.planType||'',workspaceName:a.workspaceName||null,userId:acct&&acct.userId||'',requiresOpenaiAuth:acct&&typeof acct.requiresOpenaiAuth==='boolean'?acct.requiresOpenaiAuth:null}
 }
 async loadCatalog(){
   try{
     const cfg=await this.rpc('config/read',{cwd:this.defaultCwd})
     this.defaultModel=cfg?.config?.model||''
     this.defaultProvider=cfg?.config?.model_provider||cfg?.config?.modelProvider||''
     this.defaultTier=cfg?.config?.service_tier||cfg?.config?.serviceTier||''
   }catch{}
   try{
     const r=await this.rpc('model/list',{limit:100,includeHidden:false})
     this.models=(r.data||[]).map(m=>({id:m.id||m.model,slug:m.model||m.id||'',name:m.displayName||m.model||m.id,description:m.description||'',isDefault:!!m.isDefault,defaultEffort:m.defaultReasoningEffort||'',defaultServiceTier:m.defaultServiceTier||'',specialty:m.modelSpecialty||'',upgrade:m.upgrade||'',efforts:(m.supportedReasoningEfforts||[]).map(e=>typeof e==='string'?{id:e,description:''}:{id:e.reasoningEffort,description:e.description||''}).filter(e=>e.id),modalities:m.inputModalities||[]}))
   }catch{this.models=[]}
   this.permissions=await this.permissionsFor(this.defaultCwd).catch(()=>[PROFILES[':read-only']])
 }
 async permissionsFor(cwd){
   const result=await this.rpc('permissionProfile/list',{cwd})
   const allowed=new Set(result.data.filter(p=>p&&p.allowed!==false).map(p=>p.id))
   return Object.entries(PROFILES)
     .filter(([key,p])=>allowed.has(key)&&(!this.contract?.modes||this.contract.modes.has(p.id)))
     .map(([,p])=>p)
 }
 async refreshLimits(){
   const epoch=this.accountEpoch
   try{
     const r=await this.rpc('account/rateLimits/read')
     if(epoch!==this.accountEpoch)return this.rateLimits
     this.rateLimits=r?.rateLimits??null
     this.rev++
   }catch{}
   return this.rateLimits
 }
 async accountUsage(id){
   if(!this.ready||!this.contract?.accountUsage)throw Error('当前版本不支持账户用量明细。')
   if(id!=null&&(typeof id!=='string'||!this.threads.has(id)))throw Error('请先打开要查询的会话。')
   const result=await this.rpc('account/usage/read',id?{threadId:id}:{})
   if(id){
     if(!result.threadUsage||result.threadUsage.threadId!==id)throw Error('此会话暂无用量明细。')
     return {threadUsage:result.threadUsage}
   }
   if(!result?.summary)throw Error('此账户暂无用量明细。')
   return {summary:result.summary,dailyUsageBuckets:result.dailyUsageBuckets??null}
 }
 limitSummary(){
   const r=this.rateLimits
   if(!r)return null
   const windows=[r.primary,r.secondary].filter(w=>Number.isFinite(w?.usedPercent)).map(w=>({
     remaining:Math.max(0,Math.min(100,100-w.usedPercent)),
     resetsAt:w.resetsAt??null,
     windowMins:Number.isSafeInteger(w.windowDurationMins)&&w.windowDurationMins>0?w.windowDurationMins:null,
   }))
   windows.sort((a,b)=>(a.windowMins??Number.MAX_SAFE_INTEGER)-(b.windowMins??Number.MAX_SAFE_INTEGER))
   return {windows,planType:r.planType||this.account?.planType||''}
 }
 _markGenStart(b){
   const now=Date.now()
   if(!b.genStart){
     b.genStart=now
     if(b.stepReqAt){
       b.ttftSec=Math.round(Math.max(0,now-b.stepReqAt)/10)/100
       b.stepReqAt=0
     }
   }
   b.genEnd=now
 }
 _rate(rec,stepMs){
   if(!rec?.output||stepMs<100)return null
   return Math.round(rec.output/(stepMs/1000)*10)/10
 }
 _recordUsage(threadId,tokenUsage){
   const last=tokenUsage&&tokenUsage.last||{}
   const prev=this.usage.get(threadId)||{}
   const input=last.inputTokens||0,cached=last.cachedInputTokens||0
   let cacheSum=prev.cacheSum||0,cacheCount=prev.cacheCount||0
   if(input>0){cacheSum+=cached/input*100;cacheCount++}
   const rec={input,cached,output:last.outputTokens||0,reasoning:last.reasoningOutputTokens||0,total:last.totalTokens||0,contextWindow:tokenUsage&&tokenUsage.modelContextWindow||null,rate:prev.rate!=null?prev.rate:null,ttftSec:prev.ttftSec!=null?prev.ttftSec:null,cacheSum,cacheCount}
   this.usage.set(threadId,rec)
   return rec
 }
 usageFor(id){
   const rec=id?this.usage.get(id):null
   if(!rec)return null
   return {
     rate:rec.rate!=null?rec.rate:null,
     ttftSec:rec.ttftSec!=null?rec.ttftSec:null,
     cacheHit:rec.input>0?Math.round(rec.cached/rec.input*1000)/10:null,
     cacheAvg:rec.cacheCount>0?Math.round(rec.cacheSum/rec.cacheCount*10)/10:null,
     contextPct:rec.contextWindow?Math.round(rec.total/rec.contextWindow*1000)/10:null,
     inputTokens:rec.input,
     cachedTokens:rec.cached,
     outputTokens:rec.output,
     reasoningTokens:rec.reasoning,
     totalTokens:rec.total,
     contextWindow:rec.contextWindow||null
   }
 }
 async renameThread(threadId,name){
   if(!this.threads.has(threadId)&&!this.library.known.has(threadId)&&!this.threadList.some(t=>t.id===threadId))throw Error('找不到会话，请刷新列表')
   await this.rpc('thread/name/set',{threadId,name})
   this.updateTitle(threadId,name)
 }
 async manageThread(threadId,operation){
   if(!this.ready)throw Error('尚未连接 Codex。')
   if(typeof threadId!=='string'||!threadId)throw Error('会话编号无效。')
   if(!['archive','unarchive','delete'].includes(operation))throw Error('未知会话操作。')
   const method='thread/'+operation
   if(!this.contract?.calls.has(method))throw Error('当前 Codex 版本不支持此操作。')
   if(this.running.has(threadId)||this.starting.has(threadId))throw Error('请等会话任务结束后再操作。')
   this.starting.add(threadId)
   try{
     await this.subscriptions(async()=>{
       const thread=this.threads.get(threadId)
       if(thread?.readOnly&&!thread.archived)throw Error('该会话正在其他窗口打开。')
       if(operation==='delete')await this.threadDeletion.delete(threadId,this.rpc.bind(this))
       else await this.rpc(method,{threadId})
       this.loaded.delete(threadId)
       this.threads.delete(threadId)
       if(operation!=='unarchive')this.threadList=this.threadList.filter(thread=>thread.id!==threadId)
       await this.refreshThreads()
     })
   }finally{this.starting.delete(threadId)}
 }
 _recordTurnSnapshot(threadId,turnId,snapMap){
   if(!threadId||!turnId||!snapMap||!snapMap.size)return
   let list=this.turnSnapshots.get(threadId)
   if(!list){list=[];this.turnSnapshots.set(threadId,list)}
   const prev=list.find(s=>s.turnId===turnId)
   if(prev){
     for(const [k,v] of snapMap)if(!prev.files.has(k))prev.files.set(k,v)
   }else{
     list.push({turnId,files:new Map(snapMap)})
   }
 }
 _restoreTurnFiles(threadId,turnIds,selected){
   const thread=this.threads.get(threadId)
   const snapshots=this.turnSnapshots.get(threadId)||[]
   const allowed=new Set(thread.messages.filter(m=>turnIds.includes(m.turnId)).flatMap(m=>m.edits?.map(e=>e.path)||[]))
   const restored=[],skipped=[]
   for(const file of new Set(selected)){
     try{
       if(!allowed.has(file))throw Error('文件不在所选轮次的改动清单中')
       const {root,content}=checkedFile(thread.cwd,file)
       let next=content,matched=false
       for(const tid of [...turnIds].reverse()){
         const entry=snapshots.find(s=>s.turnId===tid)?.files.get(file.toLowerCase())
         const edit=thread.messages.find(m=>m.turnId===tid&&m.edits?.some(e=>e.path===file))?.edits.find(e=>e.path===file)
         if(!edit&&!entry)continue
         matched=true
         if(entry){
           if(entry.path!==file||entry.root!==root||entry.conflict||!sameContent(entry.after,next))
             throw Error('缺少可靠快照或文件已有后续改动')
           next=entry.content
         }else{
           if(!next||!edit.diff||edit.diff.length>=65536||next.includes(0)||!Buffer.from(next.toString()).equals(next))
             throw Error('没有可验证的文本差异')
           const result=reverseUnifiedDiff(next.toString(),edit.diff)
           if(result===null)throw Error('差异与当前文件不匹配')
           next=Buffer.from(result)
         }
       }
       if(!matched)throw Error('未找到所选轮次的改动')
       if(sameContent(content,next))continue
       const latest=checkedFile(thread.cwd,file)
       if(root!==latest.root||!sameContent(content,latest.content))throw Error('文件已改变')
       if(next===null)fs.unlinkSync(file)
       else if(content===null)fs.writeFileSync(file,next,{flag:'wx'})
       else{
         const temp=file+'.moss-'+require('node:crypto').randomUUID()
         fs.writeFileSync(temp,next,{flag:'wx',mode:fs.statSync(file).mode})
         try{
           const check=checkedFile(thread.cwd,file)
           if(root!==check.root||!sameContent(content,check.content))throw Error('文件已改变')
           fs.renameSync(temp,file)
         }finally{fs.rmSync(temp,{force:true})}
       }
       restored.push(file)
     }catch(e){skipped.push({path:file,reason:e.message})}
   }
   return {restored,skipped}
 }
 async revertFiles(threadId,turnId,selected){
   if(!this.ready)throw Error('尚未连接 Codex。')
   if(typeof threadId!=='string'||!threadId||typeof turnId!=='string'||!turnId)throw Error('参数无效。')
   if(this.running.has(threadId)||this.starting.has(threadId))throw Error('请等当前任务结束后再撤销文件。')
   const thread=this.threads.get(threadId)
   if(!thread||thread.readOnly)throw Error('只读会话不能撤销文件。')
   if(thread.itemPages?.has(turnId))throw Error('请加载本轮更早的记录，核对全部变更后再撤销文件。')
   if(!Array.isArray(selected)||!selected.length)throw Error('请选择需要撤销的文件')
   const res=this._restoreTurnFiles(threadId,[turnId],selected)
   this.rev++
   return res
 }
 async revertThread(threadId,beforeTurnId,selected=[]){
   if(!this.ready)throw Error('尚未连接 Codex。')
   if(typeof threadId!=='string'||!threadId||typeof beforeTurnId!=='string'||!beforeTurnId)throw Error('回撤参数无效。')
   if(!this.contract?.calls.has('thread/revert'))throw Error('当前 Codex 版本不支持对话回撤。')
   if(this.running.has(threadId)||this.starting.has(threadId))throw Error('请等当前任务结束后再回撤。')
   this.starting.add(threadId)
   try{
     return await this.subscriptions(async()=>{
       await this._ensureLoaded(threadId)
       const thread=this.threads.get(threadId)
       const idx=thread.messages.findIndex(m=>m.turnId===beforeTurnId)
       if(idx<0)throw Error('找不到回撤轮次，请刷新会话')
       const promptText=thread.messages[idx].role==='user'?thread.messages[idx].text||'':''
       const affectedTurns=[...new Set(thread.messages.slice(idx).map(m=>m.turnId).filter(Boolean))]
       if(selected?.length&&affectedTurns.some(key=>thread.itemPages?.has(key)))
         throw Error('部分轮次的改动尚未加载，请先加载更早的记录，再回撤文件。')
       await this.rpc('thread/revert',{threadId,beforeTurnId})
       let fileResult=null
       if(Array.isArray(selected)&&selected.length)fileResult=this._restoreTurnFiles(threadId,affectedTurns,selected)
       // 清理已回撤轮次的快照并截断内存消息
       const snaps=this.turnSnapshots.get(threadId)
       if(snaps){
         const drop=new Set(affectedTurns)
         this.turnSnapshots.set(threadId,snaps.filter(s=>!drop.has(s.turnId)))
       }
       thread.messages=thread.messages.slice(0,idx)
       const retained=new Set(thread.messages.map(row=>row.turnId))
       for(const key of thread.itemPages?.keys()||[])if(!retained.has(key))thread.itemPages.delete(key)
       if(affectedTurns.includes(thread.lastRoute?.turnId))thread.lastRoute=null
       this.rev++
       this.refreshThreads().catch(()=>{})
       return {ok:true,promptText,fileResult}
     })
   }finally{this.starting.delete(threadId)}
 }
 async forkThread(threadId,lastTurnId=''){
   if(!this.ready)throw Error('尚未连接 Codex。')
   if(typeof threadId!=='string'||!threadId)throw Error('会话编号无效。')
   if(!this.contract?.calls.has('thread/fork'))throw Error('当前 Codex 版本不支持会话分叉。')
   if(this.running.has(threadId)||this.starting.has(threadId))throw Error('请等当前任务结束后再分叉。')
   this.starting.add(threadId)
   try{
     return await this.subscriptions(async()=>{
       const params={threadId,approvalPolicy:APPROVAL_POLICY}
       if(lastTurnId)params.lastTurnId=lastTurnId
       const r=await this.rpc('thread/fork',params)
       const th=r.thread||{}
       if(!th.id)throw Error('分叉会话失败。')
       const cwd=r.cwd||th.cwd||this.defaultCwd
       let turns=Array.isArray(th.turns)?th.turns:[]
       if(!turns.length){
         try{
           const rd=await this.rpc('thread/read',{threadId:th.id,includeTurns:true})
           if(Array.isArray(rd.thread?.turns))turns=rd.thread.turns
         }catch{}
       }
       const meta={
         readOnly:false,archived:false,id:th.id,projectId:th.projectId,
         title:(th.name||th.preview||'').replace(/\s+/g,' ').trim().slice(0,120)||'分叉会话',
         cwd,
         model:r.model||th.model||'',
         provider:r.modelProvider||th.modelProvider||this.defaultProvider||'',
         serviceTier:r.serviceTier||th.serviceTier||this.defaultTier||'',
         lastRoute:this.readRoute(turns),
         permission:permissionOf(r.sandbox,r.activePermissionProfile),
         effort:r.reasoningEffort||th.reasoningEffort||'',
         messages:hydrate(turns,cwd,undefined,this.planTurns?.has)
       }
       this.threads.set(th.id,meta)
       this.loaded.add(th.id)
       this.rev++
       this.refreshThreads().catch(()=>{})
       return this._meta(meta)
     })
   }finally{this.starting.delete(threadId)}
 }
 updateTitle(id,title){
   this.listGeneration=(this.listGeneration||0)+1
   for(const row of [this.threads.get(id),this.threadList.find(t=>t.id===id)])if(row)row.title=title
   this.rev++
 }
 async refreshThreads({passive=false}={}){
   const epoch=this.accountEpoch
   const generation=this.listGeneration=(this.listGeneration||0)+1
   const stale=()=>epoch!==this.accountEpoch||generation!==this.listGeneration
   let cleanupError=passive?this.listCleanupError||'':''
   try{if(!passive)await this.threadDeletion?.reconcile(this.rpc.bind(this))}
   catch(e){cleanupError='会话目录清理待重试：'+e.message}
   if(stale())return this.threadList
   this.listCleanupError=cleanupError
   try{
     const serial=++this.library.serial
     const r=await this.rpc('thread/list',{limit:100,sortKey:'updated_at',sortDirection:'desc'})
     if(stale())return this.threadList
     const cursor=nextCursor(r,null,null,'未收到会话列表，已保留上次结果。')
     this.isProjectless=readProjectless()
     const next=this.library.ingest(r,serial)
     if(passive&&this.threadsError===cleanupError&&this.threadCursor===cursor&&JSON.stringify(next)===JSON.stringify(this.threadList))return this.threadList
     this.threadCursor=cursor
     this.threadList=next
     for(const t of this.threadList){
       const c=this.threads.get(t.id)
       if(c){
         c.projectId=t.projectId
         c.sectionId=t.sectionId
         if(t.title&&t.title!=='未命名会话')c.title=t.title
       }
     }
     this.threadsError=cleanupError
   }catch(e){
     if(stale())return this.threadList
     const message=e.message||'无法读取会话列表'
     if(passive&&this.threadsError===message)return this.threadList
     this.threadsError=message
   }
   this.rev++
   return this.threadList
 }
 refreshReader(id){return history.refreshReader(this,id,hydrate)}
 async searchHistory(keyword,cursor,archived,filesOnly=false){
   if(!this.ready)throw Error('尚未连接 Codex。')
   const page=await this.rpc('thread/list',{limit:4,cursor,archived,modelProviders:[],sortKey:'created_at',sortDirection:'desc'})
   const threads=(page.data||[]).filter(t=>t?.id&&!t.ephemeral)
   const isProjectless=this.isProjectless
   const results=await Promise.all(threads.map(async thread=>{
     let turns
     try{turns=(await this.rpc('thread/read',{threadId:thread.id,includeTurns:true})).thread?.turns}catch{}
     const result=searchMatches(thread,turns||[],keyword,archived,isProjectless,filesOnly)
     return {...result,unavailable:!Array.isArray(turns)}
   }))
   return {matches:results.flatMap(r=>r.matches).slice(0,100),total:results.reduce((n,r)=>n+r.total,0),
     unavailable:results.filter(r=>r.unavailable).length,scanned:threads.length,nextCursor:page.nextCursor||null}
 }
 projects(){
   const map=new Map()
   const add=(p,ts)=>{
     if(!p||!path.isAbsolute(p))return
     const key=normCwd(p)
     let item=map.get(key)
     if(!item){item={path:p,name:basename(p),updatedAt:0,count:0};map.set(key,item)}
     if(ts>item.updatedAt)item.updatedAt=ts
   }
   add(this.defaultCwd,0)
   for(const t of this.threadList){
     if(t.projectless)continue
     add(t.cwd,t.updatedAt)
     const item=map.get(normCwd(t.cwd))
     if(item)item.count++
   }
   return [...map.values()].sort((a,b)=>b.updatedAt-a.updatedAt||a.name.localeCompare(b.name,'zh-Hans-CN'))
 }
 readRoute(turns){
   const last=turns.findLast(turn=>turn.status==='completed'&&!turn.error)
   return last?.id?this.routes?.read(last.id)||null:null
 }
 _meta(t){return {readOnly:!!t.readOnly,archived:!!t.archived,id:t.id,title:t.title,cwd:t.cwd,sectionId:t.sectionId||null,projectless:this.isProjectless(t),model:t.model,provider:t.provider||'',serviceTier:t.serviceTier||'',lastRoute:t.lastRoute||null,permission:t.permission,effort:t.effort||'',goal:t.goal??null}}
 get busy(){return this.running.size>0||this.starting.size>0}
 phase(id){
   const task=this.running.get(id)
   return !task?'wait':task.tools.size?'execute':'think'
 }
 // Only serialize subscription changes. Turns run independently.
 subscriptions(fn){
   const next=this.subscriptionQueue.then(fn)
   this.subscriptionQueue=next.catch(()=>{})
   return next
 }
 async unloadExcept(keep){
   for(const id of [...this.loaded]){
     if(id===keep)continue
     if(this.running.has(id)||this.starting.has(id)||this.threads.get(id)?.goalBusy)continue
     try{await this.rpc('thread/unsubscribe',{threadId:id})}catch{}
     this.loaded.delete(id)
   }
 }
 async detach(){
   await this.subscriptions(()=>this.unloadExcept(''))
   this.rev++
 }
 async _loadThread(threadId,archived=false){
   await this.unloadExcept(threadId)
   const serial=++this.library.serial
   const paginated=this.contract?.calls.has('thread/turns/list')
   let r
   if(!archived){
     const params={threadId,approvalPolicy:APPROVAL_POLICY}
     if(paginated)params.excludeTurns=true
     try{r=await this.rpc('thread/resume',params)}
     catch(e){if(!/active writer/i.test(String(e.message||'')))throw e}
   }
   const readOnly=!r
   if(readOnly){
     r=await this.rpc('thread/read',{threadId,includeTurns:!paginated})
     if(!r.thread||(!paginated&&!Array.isArray(r.thread.turns)))throw Error('无法读取会话历史。')
   }
   const th=r.thread||{}
   const page=paginated?await this.turnPage(threadId):null
   const turns=page?.turns||th.turns||r.turns||[]
   const meta={
     readOnly,archived,id:threadId,projectId:th.projectId,sectionId:th.section?.id||null,
     readerStamp:readOnly?history.turnStamp(turns.at(-1)):null,
     title:(th.name||th.preview||'').replace(/\s+/g,' ').trim().slice(0,120)||'未命名会话',
     cwd:r.cwd||th.cwd||this.defaultCwd,
     model:r.model||th.model||'',
     provider:r.modelProvider||th.modelProvider||this.defaultProvider||'',
     serviceTier:r.serviceTier||th.serviceTier||this.defaultTier||'',
     lastRoute:this.readRoute(turns),
     permission:permissionOf(r.sandbox,r.activePermissionProfile),
     effort:r.reasoningEffort||th.reasoningEffort||'',
     historyCursor:page?.nextCursor||null,historyPrepended:0,historyPage:0,
     historySeen:new Set(page?.nextCursor?[page.nextCursor]:[]),
     itemPages:new Map(turns.filter(turn=>turn.itemsCursor).map(turn=>[turn.id,turn])),itemsRevision:0,
     messages:hydrate(turns,r.cwd||th.cwd||this.defaultCwd,this.approvalHistory?.read(threadId),this.planTurns?.has)
   }
   this.threads.set(threadId,meta)
   if(Object.hasOwn(r,'readState'))this.library.receipt(threadId,r.readState,serial)
   if(!readOnly)this.loaded.add(threadId)
   if(this.contract?.goals)await this.readGoal(meta).catch(()=>{})
   return meta
 }
 async readGoal(thread){
   const revision=thread.goalRevision
   const result=await this.rpc('thread/goal/get',{threadId:thread.id})
   if(this.threads.get(thread.id)===thread&&thread.goalRevision===revision)
     this.storeGoal(thread,result.goal??null)
   return thread.goal??null
 }
 storeGoal(thread,goal){
   if(goal!==null&&(goal?.threadId!==thread.id||typeof goal.objective!=='string'||typeof goal.status!=='string'))return
   thread.goal=goal
   thread.goalRevision=(thread.goalRevision||0)+1
   this.rev++
 }
 async changeGoal({id,operation,objective,tokenBudget}){
   if(this.settingsChanging||this.login)throw Error('请等待账户或环境更改完成。')
   if(!this.ready||!this.contract?.goals)throw Error('当前 Codex 未启用会话目标。')
   let thread=typeof id==='string'&&this.threads.get(id)
   if(!thread||thread.readOnly||thread.archived)throw Error('请先打开可编辑的会话。')
   if(this.starting.has(id)||thread.goalBusy)throw Error('会话正在处理另一项操作，请稍后重试。')
   if(!['save','pause','resume','clear'].includes(operation))throw Error('无效的目标操作。')
   const text=typeof objective==='string'?objective.trim():''
   if(operation==='save'&&(!text||text.length>4000))throw Error('请输入 1 到 4000 个字符的目标。')
   if(tokenBudget!==undefined){
     if(operation!=='save'||!this.contract.goalBudget)throw Error('当前操作不支持设置目标预算。')
     if(tokenBudget!==null&&(!Number.isSafeInteger(tokenBudget)||tokenBudget<1))throw Error('Token 预算须为正整数，留空可取消预算。')
   }
   thread.goalBusy=true
   try{
     await this.subscriptions(async()=>{
       await this._ensureLoaded(id)
       const current=this.threads.get(id)
       if(current!==thread){
         thread.goalBusy=false
         thread=current
         thread.goalBusy=true
       }
     })
     const goal=await this.readGoal(thread)
     if(operation!=='save'&&!goal)throw Error('当前会话没有目标。')
     const changeBudget=tokenBudget!==undefined&&tokenBudget!==(goal?.tokenBudget??null)
     if(operation==='save'&&goal?.objective===text&&!changeBudget)return {goal}
     const activates=operation==='resume'||(operation==='save'&&(!goal||goal.status==='complete'||goal.status==='active'))
     if(activates&&(thread.permission==='danger-full-access'||this.running.get(id)?.permission==='danger-full-access'))
       throw Error('请在只读或工作区可写的会话中启用目标。')
     const revision=thread.goalRevision
     const params={threadId:id,origin:'user'}
     if(operation==='clear'){
       await this.rpc('thread/goal/clear',params)
       if(thread.goalRevision===revision)this.storeGoal(thread,null)
     }else{
       if(operation==='save'){
         if(goal?.objective!==text)params.objective=text
         if(changeBudget)params.tokenBudget=tokenBudget
         if(!goal||(goal.status==='complete'&&params.objective))params.status='active'
       }else params.status=operation==='pause'?'paused':'active'
       const result=await this.rpc('thread/goal/set',params)
       if(thread.goalRevision===revision)this.storeGoal(thread,result.goal)
     }
     return {goal:thread.goal??null}
   }finally{thread.goalBusy=false}
 }
 turnPage(threadId,cursor){
   return history.turnPage(this,threadId,cursor)
 }
 olderItems(id,turnId,revision){
   return this.subscriptions(async()=>{
     const thread=this.threads.get(id)
     const previous=thread?.itemPages?.get(turnId)
     if(thread?.readOnly)thread.readerToken=Symbol()
     if(!previous||revision!==thread.itemsRevision)throw Error('本轮记录已更新。')
     if(this.running.get(id)?.turnId===turnId)throw Error('请等本轮完成后再加载。')
     const turn=await history.olderItems(this,id,previous)
     const index=thread.messages.findIndex(row=>row.turnId===turnId)
     if(index<0||thread!==this.threads.get(id))throw Error('会话已更新。')
     const rows=hydrate([turn],thread.cwd,this.approvalHistory?.read(id),this.planTurns?.has)
     let end=index
     while(thread.messages[end]?.turnId===turnId)end++
     thread.messages.splice(index,end-index,...rows)
     if(turn.itemsCursor)thread.itemPages.set(turnId,turn)
     else thread.itemPages.delete(turnId)
     thread.itemsRevision++
     this.rev++
     return {}
   })
 }
 olderHistory(id,pageIndex){
   return this.subscriptions(async()=>{
     const thread=typeof id==='string'&&this.threads.get(id)
     if(!thread?.historyCursor)return {}
     if(pageIndex!=null&&pageIndex!==thread.historyPage)return {}
     if(thread.readOnly)thread.readerToken=Symbol()
     const page=await this.turnPage(id,thread.historyCursor)
     if(this.threads.get(id)!==thread)return {}
     if(page.nextCursor&&thread.historySeen?.has(page.nextCursor))throw Error('历史分页数据无效，请重新打开会话。')
     const existing=new Set(thread.messages.map(row=>row.turnId).filter(Boolean))
     const turns=page.turns.filter(turn=>!existing.has(turn.id))
     const rows=hydrate(turns,thread.cwd,
       this.approvalHistory?.read(id),this.planTurns?.has)
     for(const turn of turns)if(turn.itemsCursor)thread.itemPages.set(turn.id,turn)
     thread.messages.splice(0,0,...rows)
     thread.historyCursor=page.nextCursor
     if(page.nextCursor)(thread.historySeen??=new Set()).add(page.nextCursor)
     thread.historyPrepended+=rows.length
     thread.historyPage++
     this.rev++
     return {}
   })
 }
 resume(threadId,archived=false){
   return this.subscriptions(()=>this._resume(threadId,archived))
 }
 async _resume(threadId,archived){
   if(!this.ready)throw Error('尚未连接 Codex。')
   if(typeof threadId!=='string'||!threadId)throw Error('会话编号无效。')
   if(this.loaded.has(threadId)&&this.threads.has(threadId)){
     this.rev++
     return this._meta(this.threads.get(threadId))
   }
   const meta=await this._loadThread(threadId,archived)
   this.rev++
   return this._meta(meta)
 }
 async _ensureLoaded(id){
   if(this.threads.get(id)?.readOnly)throw Error('只读会话不能发送消息。')
   if(this.loaded.has(id))return
   if((await this._loadThread(id)).readOnly){
     this.rev++
     throw Error('会话已在其他窗口打开，已切换为只读。')
   }
 }
 async browse(target){
   if(!this.ready)throw Error('尚未连接 Codex。')
   let dir=target&&String(target).trim()?String(target).trim():(this.defaultCwd||work)
   dir=path.resolve(dir)
   let st
   try{st=fs.statSync(dir)}catch{throw Error('目录不存在：'+dir)}
   if(!st.isDirectory())throw Error('不是目录：'+dir)
   const r=await this.rpc('fs/readDirectory',{path:dir})
   const entries=(r.entries||[]).map(e=>({name:e.fileName,isDirectory:!!e.isDirectory,isFile:!!e.isFile}))
     .sort((a,b)=>(Number(b.isDirectory)-Number(a.isDirectory))||a.name.localeCompare(b.name,'zh-Hans-CN'))
   const parent=path.dirname(dir)===dir?null:path.dirname(dir)
   let drives=[]
   if(process.platform==='win32'){
     for(let c=65;c<=90;c++){
       const d=String.fromCharCode(c)+':\\'
       try{if(fs.existsSync(d))drives.push(d)}catch{}
     }
   }
   return {path:dir,parent,entries:entries.slice(0,600),truncated:entries.length>600,drives}
 }
 down(reason,conn='failed'){
   if(!this.ready&&this.stopped)return
   this.stopped=true;this.ready=false;this.note=reason
   this.workspace.reset()
   this.voice?.stop()
   this.remote?.disconnect()
   if(conn)this.conn=conn
   for(const task of this.running.values())this.finish(task,'连接中断，请在官方客户端核对任务结果。')
   for(const q of this.pending.values())q.reject(Error(reason))
   this.pending.clear();this.rev++
 }
 close(){
   this.down('已断开','disconnected')
   const p=this.child
   if(!p||this.closing)return
   this.closing=true
   // A Windows descendant can hold the write end open after app-server exits.
   // Wait for the actual server, then release only this bridge's pipe.
   if(p.exitCode!==null||p.signalCode!==null){p.stdout.destroy();return}
   const timer=setTimeout(()=>{if(p.exitCode===null&&p.signalCode===null)p.kill()},1800).unref()
   p.once('exit',()=>{clearTimeout(timer);p.stdout.destroy()})
   p.stdin.end()
 }
 write(v){this.child.stdin.write(JSON.stringify(v)+'\n')}
 rpc(method,params,{signal,onPartial}={}){
   if(this.stopped)return Promise.reject(Error(this.note||'Codex 已断开。'))
   const id=++this.seq
   return new Promise((resolve,reject)=>{
     const cancel=()=>{
       if(method==='thread/search/stream'&&this.ready)
         this.rpc('thread/search/stream/cancel',{requestId:id}).catch(()=>{})
     }
     const abort=()=>{
       cancel()
       finish(reject,Error(signal.reason?.name==='TimeoutError'?method+' 超时，请稍后重试。':'搜索已取消。'))
     }
     const timer=setTimeout(()=>{
       cancel()
       finish(reject,Error(method+' 超时，请检查 Codex 版本和连接。'))
     },45000)
     const finish=(complete,value)=>{
       clearTimeout(timer)
       signal?.removeEventListener('abort',abort)
       this.pending.delete(id)
       complete(value)
     }
     if(signal?.aborted)return abort()
     this.pending.set(id,{resolve:r=>finish(resolve,r),reject:e=>finish(reject,e),onPartial})
     signal?.addEventListener('abort',abort,{once:true})
     try{this.write({method:this.contract?.calls.get(method)||method,id,params})}
     catch(error){finish(reject,error)}
   })
 }
 approveTurn(b,turnId){
   if(!turnId||b.stopping||this.running.get(b.threadId)!==b)return
   b.fullApprovalTurnId=turnId
   // Requests may arrive before the start acknowledgement or queue message.
   for(const [key,pending] of b.approvals){
     if(pending.turnId!==turnId||!pending.accept||pending.onceOnly)continue
     this.write({id:pending.id,result:pending.accept})
     const note=fullApprovalNote(turnId,pending.detail)
     this.clearApproval(b,key,note.text)
     Object.assign(pending.note,note)
     this.approvalHistory?.append(b.threadId,turnId,pending.detail)
   }
 }
 resolveApproval(b,key,allow,content){
   const a=b?.approvals?.get(key)
   if(!a||(b.turnId&&a.turnId&&a.turnId!==b.turnId))throw Error('授权请求已失效。')
   if(allow==='turn'){
     if(b.stopping||!a.accept||a.onceOnly)throw Error('该请求无法启用本轮完整授权。')
     return this.approveTurn(b,a.turnId)
   }
   if(typeof allow!=='boolean'||(allow&&(b.stopping||!a.accept)))throw Error('该请求不支持此授权操作。')
   const form=a.note.approvalInfo?.form
   if(allow&&a.url&&!a.opened)throw Error('请先在浏览器中打开授权链接。')
   const result=allow&&form?{action:'accept',content:mcpForm.validate(form,content)}:allow?a.accept:a.decline
   this.write({id:a.id,result})
   this.clearApproval(b,key,!allow?'已拒绝此次授权。':form?'已提交表单。':a.url?'已打开授权链接，请在浏览器中完成操作。':'已授权，等待执行结果。')
 }
 async handleApproval({id,key,allow,content},open){
   const b=this.running.get(id),a=b?.approvals.get(key)
   if(a?.url&&allow===true){
     if(a.opening||b.stopping||a.turnId&&b.turnId&&a.turnId!==b.turnId)throw Error('授权请求已失效或正在处理。')
     a.opening=true
     try{await open(a.url);a.opened=true}finally{a.opening=false}
   }
   this.resolveApproval(b,key,allow,content)
 }
 queueApproval(b,{id,turnId,accept,decline,detail,approvalInfo,onceOnly=false,url}){
   const key=++this.seq
   const note={role:'note',turnId,text:'该操作需要额外授权。\n'+detail,approval:key,canApprove:!!accept,approvalInfo}
   if(onceOnly)note.onceOnly=true
   b.approvals.set(key,{id,turnId,note,accept,decline,detail,onceOnly,url})
   b.messages.push(note);this.rev++
 }
 clearApproval(b,key,text){
   const a=b.approvals.get(key)
   delete a.note.approval
   delete a.note.approvalInfo
   delete a.note.canApprove
   delete a.note.onceOnly
   a.note.text=text
   b.approvals.delete(key)
   this.rev++
 }
 clearQuestion(b,key,text){
   const question=b.questions?.get(key)
   if(!question)return
   delete question.note.question
   question.note.text=text
   b.questions.delete(key)
   this.rev++
 }
 answer({id,key,answers}){
   const b=this.running.get(id), request=b?.questions?.get(key)
   const thread=this.threads.get(id)
   const row=key?.startsWith?.('async:')&&thread&&!thread.readOnly?this.latestAsyncQuestion(thread.messages):null
   const question=request?.note.question||(row?.question.key===key?row.question:null)
   if(!question||b?.stopping||(request&&b.turnId&&b.turnId!==request.turnId))throw Error('此问题已失效。')
   if(!answers||typeof answers!=='object'||Array.isArray(answers))throw Error('回复格式无效。')
   const result=Object.create(null)
   for(const q of question.questions){
     const value=Object.hasOwn(answers,q.id)&&answers[q.id]
     if(typeof value!=='string'||!value.trim()||value.length>4000||
       (q.options?.length&&!q.isOther&&!q.options.some(option=>option.label===value)))throw Error('请为每个问题填写有效答案。')
     result[q.id]={answers:[value]}
   }
   if(request){
     this.write({id:request.id,result:{answers:result}})
     this.clearQuestion(b,key,'已提交回答，等待任务继续。')
     return
   }
   const text=question.questions.map(q=>q.question+'\n'+result[q.id].answers[0].trim()).join('\n\n')
   return this.answerAsync(thread,row,b,text)
 }
 async answerAsync(thread,row,b,text){
   const id=thread.id
   row.asyncAnswered=true
   this.rev++
   try{
     if(b&&b.turnId===row.turnId){
       await this.steer({id,expectedTurnId:row.turnId,text})
     }else if(!b){
       const plan=!!this.contract?.plan&&(!!this.planTurns?.has(row.turnId)||
         thread.messages.some(message=>message.turnId===row.turnId&&message.plan))
       await this.send({id,text,plan})
     }else throw Error('请等当前任务结束，再提交回答。')
   }catch(error){
     row.asyncAnswered=false
     this.rev++
     throw error
   }
 }
 latestAsyncQuestion(messages){
   for(let index=messages.length-1;index>=0;index--){
     const row=messages[index]
     if(row.role==='user')break
     if(row.question?.async)return row.asyncAnswered?null:row
   }
 }
 receive({id,method,params:p={},error,result}){
   if(id!=null&&!method){
     const q=this.pending.get(id);if(!q)return
     this.pending.delete(id)
     if(error)q.reject(Error(String(error.message||'接口调用失败').slice(0,400)))
     else q.resolve(result)
     return
   }
   let b=this.running.get(p.threadId)
   if(id==null)method=this.contract?.incoming.get(method)||method
   if(id==null&&(this.workspace.notify(method,p)||this.library.notify(method,p)))return
   if(id==null&&this.remote?.notify(method,p))return
   if(id==null&&method?.startsWith('thread/realtime/')){
     this.voice?.notify(method.slice('thread/realtime/'.length),p)
     return
   }
   if(id==null&&settingsActions.notification(this,method,p))return
   if(id==null&&method==='thread/search/partial'){
     if(Array.isArray(p.data))this.pending.get(p.requestId)?.onPartial?.(p.data)
     return
   }
   if(id!=null){
     if(b&&(!p.turnId||!b.turnId||p.turnId===b.turnId)){
       b.requestIds??=new Set()
       if(b.requestIds.has(id))return
       b.requestIds.add(id)
     }
     if(method==='item/tool/requestUserInput'){
       if(!b||!p.turnId||b.stopping||(b.turnId&&b.turnId!==p.turnId)||
          !Array.isArray(p.questions)||!p.questions.length||
          p.questions.some(q=>!q?.id||(q.question!=null&&typeof q.question!=='string')||(q.options!=null&&
            (!Array.isArray(q.options)||q.options.some(o=>typeof o?.label!=='string'))))||
          new Set(p.questions.map(q=>q.id)).size!==p.questions.length){
         this.write({id,result:{answers:{}}});return
       }
       const key=JSON.stringify(id)
       const questions=p.questions.map(q=>({...q,question:q.question||q.header||'请选择或填写回答'}))
       const note={role:'note',turnId:p.turnId,text:'Codex 需要你回答',question:{key,questions}}
       b.questions.set(key,{id,turnId:p.turnId,note})
       b.messages.push(note);this.rev++
       return
     }
     const kind={'item/commandExecution/requestApproval':'执行命令','item/fileChange/requestApproval':'修改文件','item/permissions/requestApproval':'本轮额外权限'}[method]
     if(typeof kind==='string'){
       const extra=method==='item/permissions/requestApproval'
       const decisions=p.availableDecisions
       const decline=extra?{permissions:{},scope:'turn'}:{
         decision:Array.isArray(decisions)&&!decisions.includes('decline')&&decisions.includes('cancel')?'cancel':'decline'
       }
       if(!b||!p.turnId||(b.turnId&&b.turnId!==p.turnId)||b.stopping||(extra&&!p.permissions)){
         this.write({id,result:decline});return
       }
       const canApprove=extra||!Array.isArray(decisions)||decisions.includes('accept')
       const accept=canApprove?(extra?{permissions:p.permissions,scope:'turn'}:{decision:'accept'}):null
       const requestedPermissions=extra?p.permissions:p.additionalPermissions
       const detail=[kind,p.reason,p.command,p.cwd,p.grantRoot,b.filePaths?.get(p.itemId),
         p.networkApprovalContext&&JSON.stringify(p.networkApprovalContext),
         requestedPermissions&&JSON.stringify(requestedPermissions)].filter(Boolean).join('\n')
       if(accept&&b.fullApprovalTurnId===p.turnId){
         this.write({id,result:accept})
         b.messages.push(fullApprovalNote(p.turnId,detail))
         this.approvalHistory?.append(b.threadId,p.turnId,detail)
         this.rev++
         return
       }
       const approvalInfo={title:kind,reason:p.reason,fields:[
         ['命令',p.command],['目录',p.cwd],['授权路径',p.grantRoot],['文件',b.filePaths?.get(p.itemId)],
         ['网络',p.networkApprovalContext],['权限',requestedPermissions]
       ].filter(([,value])=>value!=null&&value!=='')}
       this.queueApproval(b,{id,turnId:p.turnId,accept,decline,detail,approvalInfo})
       return
     }
     if(method==='mcpServer/elicitation/request'){
       const decline={action:'decline',content:null}
       if(!b||b.stopping||(p.turnId&&b.turnId&&p.turnId!==b.turnId)){
         this.write({id,result:decline})
         return
       }
       const schema=p.requestedSchema,meta=p._meta,properties=schema?.properties
       if(p.mode==='form'&&meta?.codex_approval_kind==='mcp_tool_call'&&schema?.type==='object'&&
          properties&&typeof properties==='object'&&!Array.isArray(properties)&&
          Object.keys(properties).length===0&&!schema.required?.length){
         const detail=['MCP 工具调用',p.serverName,meta.tool_name,p.message,
           meta.tool_params!=null?'参数\n'+JSON.stringify(meta.tool_params,null,2):null].filter(Boolean).join('\n')
         const approvalInfo={title:'MCP 工具调用',server:p.serverName,tool:meta.tool_name,reason:p.message,
           fields:meta.tool_params==null?[]:[['参数',meta.tool_params]]}
         this.queueApproval(b,{id,turnId:p.turnId||b.turnId,accept:{action:'accept',content:{}},decline,detail,approvalInfo,onceOnly:true})
       }else{
         const interaction=mcpForm.elicitation(p)
         if(interaction){
           const {approvalInfo,url}=interaction
           this.queueApproval(b,{id,turnId:p.turnId||b.turnId,accept:{action:'accept',content:null},decline,
             approvalInfo,url,detail:approvalInfo.title+' · '+p.serverName,onceOnly:true})
           return
         }
         this.write({id,result:decline})
         b.messages.push({role:'note',text:['MOSS 暂不支持此 MCP 交互请求。',p.serverName,p.message].filter(Boolean).join('\n')})
         this.rev++
       }
       return
     }
     this.write({id,error:{code:-32601,message:'Unsupported interactive request'}})
     if(b&&p.threadId===b.threadId){b.messages.push({role:'note',text:'该操作需要额外授权，本窗口没有授予权限。'});this.rev++}
     return
   }
   if(method==='serverRequest/resolved'&&b){
     if(p.turnId&&b.turnId&&p.turnId!==b.turnId)return
     for(const [key,a] of b.approvals)if(a.id===p.requestId)this.clearApproval(b,key,'该请求已处理。')
     this.clearQuestion(b,JSON.stringify(p.requestId),'该问题已处理或失效。')
     return
   }
   if(method==='thread/queue/changed'){this.queueChanged(p.threadId);return}
   if(method==='thread/attachment/updated'){
     const thread=this.threads.get(p.threadId)
     if(thread){thread.attachmentRevision=(thread.attachmentRevision||0)+1;this.rev++}
     return
   }
   if(method==='thread/goal/updated'||method==='thread/goal/cleared'){
     const thread=this.threads.get(p.threadId)
     if(thread)this.storeGoal(thread,method==='thread/goal/cleared'?null:p.goal)
     return
   }
   if((p.turnId||p.turn?.id)&&this.endedTurns.has(JSON.stringify([p.threadId,p.turnId||p.turn.id]))&&
     method!=='thread/tokenUsage/updated')return
   if(method==='turn/started'&&!b&&p.turn?.id&&this.loaded.has(p.threadId)){
     const target=this.threads.get(p.threadId)
     if(target&&!target.readOnly&&(this.contract?.queue||this.contract?.goals))b=this.beginTurn(target)
   }
   if(method==='skills/changed'){
     this.skillRevision=(this.skillRevision||0)+1
     this.rev++
     return
   }
   if(method==='mcpServer/oauthLogin/completed'){
     require('./extensions.cjs').loginCompleted(this,p)
     return
   }
   if(method==='thread/name/updated'){
     if(p.threadName)this.updateTitle(p.threadId,String(p.threadName).trim().slice(0,120))
     return
   }
   if(method==='account/rateLimits/updated'){
     const next=p.rateLimits
     if(!next||(next.limitId&&next.limitId!==(this.rateLimits?.limitId||'codex')))return
     const currentPlan=this.rateLimits?.planType||this.account?.planType
     const samePlan=!currentPlan||!next.planType||next.planType===currentPlan
     this.rateLimits=samePlan?{...this.rateLimits,...next}:next
     this.rev++
     return
   }
   if(method==='model/rerouted'||method==='model/verification'){
     if(!b||!p.turnId||b.turnId!==p.turnId)return
     if(method==='model/rerouted')b.route.rerouted={from:p.fromModel,to:p.toModel,reason:p.reason}
     else if(Array.isArray(p.verifications))b.route.verifications=p.verifications.filter(Boolean)
     return
   }
   if(method==='thread/tokenUsage/updated'){
     if(b?.turnId&&p.turnId&&p.turnId!==b.turnId)return
     const rec=this._recordUsage(p.threadId,p.tokenUsage)
     if(b&&b.threadId===p.threadId){
       b.turnUsage=rec
       if(b.ttftSec!=null)rec.ttftSec=b.ttftSec
       if(b.genStart||b.genElapsed){
         const stepMs=b.genElapsed+b.genEnd-b.genStart
         b.genStart=0;b.genEnd=0;b.genElapsed=0
         const stepRate=this._rate(rec,stepMs)
         if(stepRate!=null)b.genRate=stepRate
       }
       rec.rate=b.genRate
     }
     this.rev++
     return
   }
   if(!b||!b.threadId||p.threadId!==b.threadId)return
   const turnId=p.turnId||p.turn?.id
   if(b.turnId&&turnId&&turnId!==b.turnId)return
   const item=p.item||{}
   switch(method){
     case 'turn/started':
       this.setTurnStart(b,p.turn)
       for(const item of p.turn.items||[])if(item.type==='userMessage')this.recordUserInput(b,item)
       break
     case 'item/started':
       if(item.type==='userMessage')this.recordUserInput(b,item)
       if(item.type==='agentMessage'&&item.phase)this.setMessagePhase(b,item)
       if(item.type==='fileChange'){
         b.filePaths.set(item.id,item.changes?.map(c=>c.path).join('\n'))
         snapshotFiles(b.fileSnapshots,item.changes,this.threads.get(b.threadId)?.cwd||'')
         if(item.changes?.length){
           b.patches.set(item.id,item.changes)
           b.aggregateDiff=undefined
           b.liveEdits=null
         }
       }
       if(item.type==='commandExecution'&&item.command)this.commandFor(b,item)
       if(tasks.has(item.type)||this.contract?.extraTools.has(item.type)){
         b.genElapsed+=b.genEnd-b.genStart
         b.genStart=0;b.genEnd=0
         b.tools.set(item.id,item.type)
       }
       break
     case 'item/commandExecution/outputDelta':{
       if(typeof p.delta!=='string'||!p.delta||typeof p.itemId!=='string')return
       const command=this.commandFor(b,{id:p.itemId}).command
       if(command.status!=='inProgress')return
       commandOutput(command,p.delta)
       break
     }
     case 'item/fileChange/patchUpdated':
       if(typeof p.itemId!=='string'||!Array.isArray(p.changes)||b.completedPatches.has(p.itemId))return
       b.patches.set(p.itemId,p.changes)
       b.aggregateDiff=undefined
       b.liveEdits=null
       break
     case 'turn/diff/updated':
       if(typeof p.diff!=='string')return
       b.aggregateDiff=p.diff
       b.liveEdits=null
       break
     case 'item/reasoning/textDelta':
       if(typeof p.delta==='string'&&p.delta)this._markGenStart(b)
       return
     case 'item/reasoning/summaryTextDelta':{
       if(typeof p.delta!=='string'||!p.delta)return
       this._markGenStart(b)
       const key=p.itemId+':'+p.summaryIndex
       if(b.summaryKey!==key){b.summaryKey=key;b.summaryText=''}
       b.summaryText=(b.summaryText+p.delta).slice(0,512)
       this.updateSummary(b,b.summaryText)
       break
     }
     case 'item/agentMessage/delta':
       if(typeof p.delta==='string'&&p.delta)this._markGenStart(b)
       this.message(b,p.itemId,p.delta,true);break
     case 'item/completed':
       if(item.type==='commandExecution'&&(b.commands.has(item.id)||item.command||item.aggregatedOutput))
         this.commandFor(b,item)
       this.collectActivity(b,[item])
       if(b.tools.delete(item.id)&&b.tools.size===0)b.stepReqAt=Date.now()
       if(item.type==='userMessage')this.recordUserInput(b,item)
       if(item.type==='fileChange')this.completePatch(b,item)
       if(item.type==='reasoning'&&Array.isArray(item.summary))this.updateSummary(b,item.summary.at(-1))
       this.recordReviewResult(b,item)
       if((item.type==='agentMessage'||item.type==='plan')&&item.text){
         if(item.phase)this.setMessagePhase(b,item)
         this.message(b,item.id,item.text,false)
         const row=b.replies.get(item.id)
         const question=asyncQuestion(item)
         if(question)row.question=question
         if(item.type==='plan')markPlanDocument(row,true)
         if(!row.images)addImages(row,linkedImages(item.text,this.threads.get(b.threadId)?.cwd||''),b.imagePaths)
       }
       if(item.type==='imageGeneration'&&item.id&&!b.replies.has(item.id)){
         const row={role:'assistant',text:'',itemId:item.id,...(b.turnId?{turnId:b.turnId}:{})}
         if(addImages(row,generatedImage(item),b.imagePaths)){
           b.replies.set(item.id,row)
           b.messages.push(row)
         }
       }
       break
     case 'turn/completed':{
       for(const item of p.turn.items||[])if(item.type==='userMessage')this.recordUserInput(b,item)
       for(const item of p.turn.items||[]){
         if(item.type==='commandExecution'&&(b.commands.has(item.id)||item.command||item.aggregatedOutput))
           this.commandFor(b,item)
         if(item.type==='fileChange')this.completePatch(b,item)
         this.recordReviewResult(b,item)
         if(item.type!=='plan'||!item.text)continue
         this.message(b,item.id,item.text,false)
         markPlanDocument(b.replies.get(item.id),true)
       }
       this.collectActivity(b,p.turn.items||[])
       const duration=turnDuration(p.turn)
       if(duration!==null)b.durationMs=duration
       const timestamp=turnTime(p.turn.startedAt)
       if(timestamp&&b.userMessage)b.userMessage.timestamp=timestamp
       const completed=turnTime(p.turn.completedAt)||Date.now()
       for(const reply of b.replies.values())reply.timestamp=completed
       if(b.fileSnapshots.size)this._recordTurnSnapshot(b.threadId,b.turnId||p.turn?.id,b.fileSnapshots)
       const aggregate=b.aggregateDiff?aggregateEdits(b.aggregateDiff,this.threads.get(b.threadId)?.cwd||''):[]
       const diff=publicEdits(b.aggregateDiff?.trim()===''||aggregate.length?aggregate:b.edits)
       if(diff.length){
         const lastReply=[...b.replies.values()].at(-1)
         if(lastReply){
           if(aggregate.length)lastReply.turnDiff=diff
           if(b.edits.length)lastReply.edits=publicEdits(b.edits)
         }else b.messages.push({role:'activity',activityType:'fileChange',activityCounts:{filesChanged:diff.length},
           turnId:b.turnId,turnDurationMs:b.durationMs,edits:diff})
       }
       const rate=b.genRate
       if(rate!=null&&b.turnUsage)b.turnUsage.rate=rate
       const success=p.turn.status==='completed'&&!p.turn.error&&!b.error
       if(success&&b.nativePlan){
         const replies=[...b.replies.values()]
         if(!replies.some(row=>row.planDocument))markPlanDocument(replies.at(-1))
       }
       if(success){
         const turnId=p.turn.id||b.turnId
         const route={...b.route,turnId,returnedModel:p.turn.model||b.route.rerouted?.to}
         const thread=this.threads.get(b.threadId)
         if(thread)thread.lastRoute=route
         if(turnId)this.routes?.save(turnId,route)
       }
       this.finish(b,p.turn.error?.message||(p.turn.status==='interrupted'?'已停止':p.turn.status==='failed'?'任务失败':''))
       this.onTurnEnded?.(b.threadId,rate)
       if(success)this.onCompleted(b.threadId)
       return
     }
     case 'error':if(!p.willRetry)b.error=p.error?.message;break
     default:return
   }
   this.rev++
 }
 setTurnStart(b,turn){
   if(b.nativePlan&&b.turnId!==turn.id)this.planTurns?.save(turn.id)
   b.turnId=turn.id
   if(b.approvedFullAccess)this.approveTurn(b,turn.id)
   // A start notification can precede the acknowledgement or be the only
   // confirmation received. A subsequent review inherits this turn's policy.
   const thread=this.threads.get(b.threadId)
   if(thread&&this.running.get(b.threadId)===b&&b.permission)thread.permission=b.permission
   const timestamp=turnTime(turn.startedAt)
   if(timestamp)b.startedAt=timestamp
   if(b.reviewNote){
     b.reviewNote.turnId=turn.id
     if(timestamp)b.reviewNote.timestamp=timestamp
   }
   if(b.userMessage){
     b.userMessage.turnId=turn.id
     if(timestamp)b.userMessage.timestamp=timestamp
   }
 }
 recordUserInput(b,item){
   if(!item.id)return
   // An automatically started queue entry gets a new turn id, but keeps its client id.
   if(item.clientId&&this.threads.get(b.threadId)?.approvedQueue?.delete(item.clientId)&&b.permission==='danger-full-access'){
     this.approveTurn(b,b.turnId)
   }
   if(b.userMessage&&!b.userMessage.itemId){b.userMessage.itemId=item.id;return}
   if(b.messages.some(row=>row.itemId===item.id)||!item.content?.length)return
   b.messages.push({...userMessage(inputText(item.content),item.content.filter(x=>x.type!=='text')),
     itemId:item.id,turnId:b.turnId,timestamp:Date.now()})
 }
 collectActivity(b,items){
   const cwd=this.threads.get(b.threadId)?.cwd||''
   for(const item of items)appendTurnActivity(b.messages,b.activity,item,cwd,b.turnId)
 }
 commandFor(b,item){
   let row=b.commands.get(item.id)
   if(!row){
     row=commandRow(item,b.turnId)
     b.commands.set(item.id,row)
     b.activity.items.add(item.id)
     b.messages.push(row)
   }else updateCommand(row.command,item)
   return row
 }
 completePatch(b,item){
   if(b.completedPatches.has(item.id)||item.status==='inProgress')return
   b.completedPatches.add(item.id)
   if(item.status==='failed'||item.status==='declined'){
     if(b.patches.delete(item.id)){b.aggregateDiff=undefined;b.liveEdits=null}
     return
   }
   const changes=item.changes?.length?item.changes:b.patches.get(item.id)
   if(!changes?.length)return
   b.patches.set(item.id,changes)
   b.liveEdits=null
   const cwd=this.threads.get(b.threadId)?.cwd||''
   snapshotFiles(b.fileSnapshots,changes,cwd,true)
   mergeEdits(b.edits,changes,cwd)
 }
 updateSummary(b,text){
   if(typeof text!=='string')return
   const line=text.trim().split(/\r?\n/)[0].replace(/^#+\s*|[*\x60]/g,'').trim()
   const chars=Array.from(line)
   if(line)b.summary=chars.length>48?chars.slice(0,47).join('')+'…':line
 }
 setMessagePhase(b,item){
   b.replyPhases.set(item.id,item.phase)
   const row=b.replies.get(item.id)
   if(row)row.phase=item.phase
 }
 recordReviewResult(b,item){
   const result=reviewResult(item)
   if(!result||!item.id)return
   this.message(b,item.id,result,false)
   b.replies.get(item.id).review=true
 }
 message(b,id,text,delta){
   let row=b.replies.get(id)
   if(!row){
     row={role:'assistant',text:'',itemId:id,...(b.turnId?{turnId:b.turnId}:{})}
     const phase=b.replyPhases.get(id)
     if(phase)row.phase=phase
     b.replies.set(id,row);b.messages.push(row)
   }
   if(b.turnId&&!row.turnId)row.turnId=b.turnId
   row.text=delta?row.text+text:text
 }
 finish(b,reason){
   if(this.running.get(b.threadId)!==b)return
   if(b.turnId){
     this.endedTurns.add(JSON.stringify([b.threadId,b.turnId]))
     if(this.endedTurns.size>512)this.endedTurns.delete(this.endedTurns.values().next().value)
   }
   for(const {command} of b.commands?.values()||[]){
     if(command.status==='inProgress')command.status='interrupted'
   }
   const duration=b.durationMs??(b.startedAt?Date.now()-b.startedAt:null)
   if(duration!==null){
     for(const reply of b.replies.values())if(reply.phase==='commentary')reply.turnDurationMs=duration
     const turnStart=b.reviewNote||b.userMessage
     for(let i=b.messages.length-1;i>=0&&b.messages[i]!==turnStart;i--){
       if(b.messages[i].turnId&&b.messages[i].turnId!==b.turnId)break
       if(b.messages[i].role==='activity')b.messages[i].turnDurationMs=duration
     }
   }
   for(const key of b.approvals.keys())this.clearApproval(b,key,'任务已结束，授权请求已失效。')
   for(const key of b.questions?.keys()||[])this.clearQuestion(b,key,'任务已结束，问题已失效。')
   if(reason||b.error)b.messages.push({role:'note',text:String(reason||b.error).slice(0,600)})
   this.running.delete(b.threadId);this.rev++
   if(this.stopped)return
   this.refreshThreads().catch(()=>{})
   this.refreshLimits().catch(()=>{})
 }
 async send(request){
   const key=request.id||Symbol()
   if(this.running.has(key)||this.starting.has(key))throw Error('该会话已有任务正在运行。')
   this.starting.add(key)
   try{return await this._send(request)}
   finally{this.starting.delete(key)}
 }
 async _send({text,id,model,permission,files,cwd,effort,plan,grant}){
   if(this.migrating)throw Error('请等待项目配置迁移完成。')
   if(this.settingsChanging||this.login)throw Error('正在更改账户或环境，请稍后再发送。')
   if(!this.ready)throw Error('尚未连接 Codex，请检查官方客户端登录状态。')
   if(plan===true&&!this.contract?.plan)throw Error('当前 Codex 版本不支持原生计划模式。')
   const {msg,inputs,attachmentCount}=requestInput(text,files)
   let perm=permission==null?null:(PERMISSION_IDS.includes(permission)?permission:null)
   if(permission!=null&&!perm)throw Error('未知的权限模式。')
   let chosen=typeof model==='string'?model.trim():''
   let chosenEffort=typeof effort==='string'?effort.trim():''
   let target=null,targetId=typeof id==='string'?id:'',serverEffort=''
   if(targetId){
     if(!this.threads.has(targetId))throw Error('找不到该会话，请从会话列表重新打开。')
     await this.subscriptions(()=>this._ensureLoaded(targetId))
     target=this.threads.get(targetId)
     if(perm==null)perm=target.permission
     if(target.goalBusy)throw Error('请等待目标操作完成。')
     if(perm==='danger-full-access'&&this.contract?.goals){
       const goal=await this.readGoal(target)
       if(goal&&!['paused','complete'].includes(goal.status))throw Error('请先暂停会话目标，再发送完全访问任务。')
     }
   }else if(perm==null)perm='workspace-write'
   const dir=target?.cwd||path.resolve(typeof cwd==='string'&&cwd.trim()||this.defaultCwd)
   const requirePermission=async()=>{
     const available=await this.permissionsFor(dir)
     if(!available.some(p=>p.id===perm))throw Error('当前目录不允许此权限模式，请重新选择。')
   }
   await requirePermission()
   if(target&&perm==='danger-full-access'&&this.contract?.queue&&(await this.queueEntries(targetId)).length)
     throw Error('请先清空待发送队列，再使用完全访问发送。')
   if(perm==='danger-full-access'){
     await this.confirmFullAccess({id:targetId,grant,cwd:dir,title:target?.title,text:msg,attachmentCount})
     await requirePermission()
     if(target)await this.validateFullAccess(target)
   }
   await this.validateReferences(targetId,dir,inputs)
   if(target&&(this.running.has(targetId)||this.threads.get(targetId)!==target||target.readOnly||target.archived))
     throw Error('会话状态已变化，请核对当前任务。')
   if(!target){
     let st
     try{st=fs.statSync(dir)}catch{throw Error('项目目录不存在：'+dir)}
     if(!st.isDirectory())throw Error('项目路径不是目录：'+dir)
     const start={cwd:dir,sandbox:perm,approvalPolicy:APPROVAL_POLICY}
     if(chosen)start.model=chosen
     const res=await this.rpc('thread/start',start)
     const th=res.thread||{}
     if(!th.id)throw Error('Codex 会话协议不兼容。')
     targetId=th.id
     serverEffort=res.reasoningEffort||''
     target={id:targetId,title:(msg||'新对话').replace(/\s+/g,' ').slice(0,120),cwd:dir,model:res.model||chosen||'',provider:res.modelProvider||th.modelProvider||this.defaultProvider||'',serviceTier:res.serviceTier||th.serviceTier||this.defaultTier||'',lastRoute:null,permission:perm,effort:chosenEffort||serverEffort,messages:[]}
     target.projectId=th.projectId
     this.threads.set(targetId,target);this.loaded.add(targetId)
     chosen=res.model||chosen||''
   }else serverEffort=target.effort||''
   const prevModel=target.model
   const turnModel=chosen||prevModel||this.defaultModel||this.models.find(model=>model.isDefault)?.slug
   if(plan===true&&!turnModel)throw Error('无法确定计划模式使用的模型，请先选择模型。')
   const b=this.beginTurn(target,userMessage(msg,inputs.slice(0,attachmentCount),plan===true),perm)
   b.route.model=turnModel
   b.route.effort=chosenEffort||serverEffort
   b.nativePlan=plan===true
   try{
     const params={threadId:targetId,input:inputs,approvalPolicy:APPROVAL_POLICY}
     if(this.contract?.planContext)params.additionalContext=plan===true?{
       'moss-plan-ui':{kind:'application',value:'在计划模式下，如果下一步需要用户选择偏好或确认方案，请通过可用的结构化提问工具呈现可点击的选项，并等待用户回答。用户用日常语言表达“先问我”或“等我选”也适用。若已知信息足够，直接继续规划。最终计划请输出完整的 Markdown 计划文档，以一级标题开头，写明具体步骤与完成标准，供用户预览、编辑和确认执行。'}
     }:{}
     if(this.contract?.concise)params.summary='concise'
     if(chosen&&chosen!==prevModel)params.model=chosen
     if(chosenEffort&&chosenEffort!==serverEffort)params.effort=chosenEffort
     if(this.contract?.plan&&turnModel)params.collaborationMode={
       mode:plan===true?'plan':'default',
       settings:{model:turnModel,reasoning_effort:chosenEffort||serverEffort||null,developer_instructions:null}
     }
     if(id)params.sandboxPolicy=sandboxPolicy(perm,target.cwd)
     const {turn}=await this.rpc('turn/start',params)
     if(!turn?.id)throw Error('无法确认任务状态。')
     this.setTurnStart(b,turn)
     if(chosen)target.model=chosen
     if(chosenEffort)target.effort=chosenEffort
     target.permission=perm
     this.rev++
     this.refreshThreads().catch(()=>{})
     return {id:targetId,model:target.model||chosen||'',permission:target.permission,effort:target.effort||'',cwd:target.cwd,title:target.title,
       projectless:this.isProjectless(target),activeTurnId:this.running.get(targetId)===b?b.turnId:''}
   }catch(err){
     // A missing acknowledgement does not mean the server stopped this turn.
     if(b.turnId){
       if(chosen)target.model=chosen
       if(chosenEffort)target.effort=chosenEffort
       this.rev++
       return {...this._meta(target),activeTurnId:this.running.get(targetId)===b?b.turnId:''}
     }
     if(this.running.get(targetId)===b&&/超时|无法确认/.test(err.message)){
       b.messages.push({role:'note',text:'尚未确认任务状态，请先核对进度，避免重复发送。'})
       this.rev++
       return this._meta(target)
     }
     if(!b.turnId&&this.running.get(targetId)===b){
       const i=b.messages.indexOf(b.userMessage)
       if(i>=0)b.messages.splice(i,1)
     }
     this.finish(b,err.message)
     throw err
   }
 }
 beginTurn(target,message,approvedPermission){
   const now=Date.now()
   const b={threadId:target.id,turnId:'',tools:new Map(),replies:new Map(),replyPhases:new Map(),imagePaths:new Set(),edits:[],fileSnapshots:new Map(),messages:target.messages,startedAt:now,stepReqAt:now,genStart:0,genEnd:0,genElapsed:0,genRate:null,ttftSec:null,
     activity:newTurnActivity(),approvals:new Map(),questions:new Map(),filePaths:new Map(),commands:new Map(),
     patches:new Map(),completedPatches:new Set(),permission:approvedPermission??target.permission,
     approvedFullAccess:approvedPermission==='danger-full-access'}
   b.route={model:target.model,provider:target.provider,serviceTier:target.serviceTier,effort:target.effort}
   this.running.set(target.id,b)
   if(message){b.userMessage={...message,timestamp:now};b.messages.push(b.userMessage)}
   this.rev++
   return b
 }
 async validateFullAccess(thread,{startingQueued=false}={}){
   if(this.contract?.goals){
     const goal=await this.readGoal(thread)
     if(goal&&!['paused','complete'].includes(goal.status))throw Error('请先暂停会话目标，再使用完全访问。')
   }
   if(!startingQueued&&this.contract?.queue&&(await this.queueEntries(thread.id)).length)
     throw Error('请先清空待发送队列，再使用完全访问。')
 }
 async review({id,target:requested,expectedPermission,grant}){
   if(this.migrating)throw Error('请等待项目配置迁移完成。')
   if(this.settingsChanging||this.login)throw Error('请等待账户或环境更改完成。')
   if(!this.ready)throw Error('请等待 Codex 连接。')
   if(!this.contract?.calls.has('review/start'))throw Error('当前 Codex 版本不支持原生代码审查。')
   if(typeof id!=='string'||!id)throw Error('请先打开 Git 项目中的会话。')
   if(this.running.has(id)||this.starting.has(id))throw Error('请等待当前任务完成。')
   const target=this.threads.get(id)
   if(!target||target.readOnly||target.archived)throw Error('请先打开可编辑的会话。')
   if(!target.cwd||(this.isProjectless(target)&&requested?.type!=='custom'))throw Error('请先打开 Git 项目中的会话。')
   this.starting.add(id)
   try{
     const review=await prepareReview(target.cwd,requested,this.contract.reviewTargets)
     await this.subscriptions(()=>this._ensureLoaded(id))
     const current=this.threads.get(id)
     if(!current||current.readOnly||current.archived||current.cwd!==target.cwd)
       throw Error('会话或工作目录已变化，请重新打开。')
     const policy=current.permission
     if(expectedPermission!=null&&expectedPermission!==policy)
       throw Error('会话权限已变化，请重新打开审查窗口。')
     const verifyPolicy=async()=>{
       if(!(await this.permissionsFor(current.cwd)).some(p=>p.id===policy))
         throw Error('当前目录不允许此权限模式。')
     }
     await verifyPolicy()
     if(current.permission==='danger-full-access'){
       await this.validateFullAccess(current)
       await this.confirmFullAccess({id,grant,cwd:current.cwd,title:current.title,text:review.label,attachmentCount:0})
       await verifyPolicy()
       await this.validateFullAccess(current)
     }
     if(current!==this.threads.get(id)||current.permission!==policy||current.archived||current.readOnly)
       throw Error('会话已更新，请重新打开。')
     if(this.running.has(id))throw Error('请等待当前任务完成。')
     const b=this.beginTurn(current,null,policy)
     b.review=true
     b.reviewNote={role:'note',text:review.label,timestamp:b.startedAt}
     b.messages.push(b.reviewNote)
     try{
       const {turn}=await this.rpc('review/start',{threadId:id,target:review.target})
       if(!turn?.id)throw Error('无法确认审查状态。')
       this.setTurnStart(b,turn)
       this.rev++
       return {}
     }catch(error){
       if(this.running.get(id)===b&&!b.turnId&&!/超时|无法确认/.test(error.message)){
         const index=b.messages.indexOf(b.reviewNote)
         if(index!==-1)b.messages.splice(index,1)
         this.finish(b)
       }
       throw error
     }
   }finally{this.starting.delete(id)}
 }
 async validateReferences(id,dir,inputs){
   if(inputs.some(row=>row.type==='skill'))await checkSkills(this,dir,inputs)
   if(inputs.some(isApp))await checkApps(this,id,dir,inputs)
 }
 async steer({id,expectedTurnId,text,files}){
   if(!this.contract?.calls.has('turn/steer'))throw Error('当前 Codex 版本不支持追加指令。')
   const {inputs}=requestInput(text,files)
   await this.validateReferences(id,this.threads.get(id)?.cwd||this.defaultCwd,inputs)
   const b=this.running.get(id)
   if(b?.review)throw Error('代码审查期间可将消息排队，待审查结束后发送。')
   if(!b?.turnId||b.stopping||b.turnId!==expectedTurnId)throw Error('原任务已结束或切换，草稿可以重新发送。')
   return this.rpc('turn/steer',{threadId:id,expectedTurnId,input:inputs})
 }
 queueChanged(id){
   const thread=this.threads.get(id)
   if(!thread)return
   thread.queueRevision=(thread.queueRevision||0)+1
   this.rev++
 }
 queueEntries(id){
   return collectPages(page=>this.rpc('thread/queue/list',{threadId:id,...page}),{
     error:'队列分页数据无效，请刷新会话。'
   })
 }
 async queue({id,operation,entryId,order,text,files,permission,expectedTurnId,expectedText,grant}){
   if(this.migrating&&operation==='start')throw Error('请等待项目配置迁移完成。')
   if(this.settingsChanging||this.login)throw Error('请等待账户或环境更改完成。')
   if(!this.ready||!this.contract?.queue)throw Error('当前 Codex 版本不支持消息队列。')
   const target=this.threads.get(id)
   if(!target||target.readOnly||target.archived)throw Error('请先打开可编辑的会话。')
   const params={threadId:id}
   let deletedClientId
   if(operation==='list'){
     return {entries:(await this.queueEntries(id)).map(row=>({id:row.id,text:inputText(row.input),
       attachments:userMessage('',row.input.filter(item=>item.type!=='text')).files}))}
   }
   if(operation==='steer'){
     const active=this.running.get(id)
     const sameTurn=()=>!!expectedTurnId&&this.running.get(id)===active&&active?.turnId===expectedTurnId&&!active.stopping&&!active.review
     if(!sameTurn()||!this.contract.calls.has('turn/steer'))throw Error('当前任务无法接收此消息。')
     const entry=(await this.queueEntries(id)).find(row=>row.id===entryId)
     if(!entry||!sameTurn())throw Error('任务或队列已更新，请查看最新状态。')
     await this.validateReferences(id,target.cwd,entry.input)
     if(!sameTurn())throw Error('原任务已结束，消息仍在队列中。')
     const removed=await this.rpc('thread/queue/delete',{threadId:id,queuedSubmissionId:entry.id})
     if(!removed.deleted)throw Error('该消息已开始发送或已移除。')
     try{
       if(!sameTurn())throw Error('原任务已结束。')
       await this.rpc('turn/steer',{threadId:id,expectedTurnId,input:entry.input,clientUserMessageId:entry.clientUserMessageId})
       target.approvedQueue?.delete(entry.clientUserMessageId)
     }catch(error){
       if(sameTurn()&&!/超时|连接|退出|断开/.test(error.message)){
         let restored=false
         try{
           await this.rpc('thread/queue/add',{threadId:id,input:entry.input,clientUserMessageId:entry.clientUserMessageId,
             responsesapiClientMetadata:entry.responsesapiClientMetadata})
           restored=true
         }catch{}
         if(restored)throw Error('插入失败，消息已放回队尾。')
       }
       const content=[inputText(entry.input),...userMessage('',entry.input.filter(item=>item.type!=='text')).files].filter(Boolean).join('\n')
       target.messages.push({role:'note',text:'请核对此条排队消息的发送结果：\n'+content})
       throw Error('未能确认插入结果，请在会话中核对。')
     }finally{this.queueChanged(id)}
     return {}
   }
   if(operation==='start'){
     if(typeof entryId!=='string'||!entryId)throw Error('排队消息无效。')
     if(this.running.has(id)||this.starting.has(id))throw Error('请等待当前任务完成。')
     this.starting.add(id)
     try{
       await this.subscriptions(()=>this._ensureLoaded(id))
       const current=this.threads.get(id)
       if(!PERMISSION_IDS.includes(current.permission)||permission!==current.permission||
          !(await this.permissionsFor(current.cwd)).some(option=>option.id===permission))
         throw Error('请使用与会话一致的权限启动排队消息。')
       const entry=(await this.queueEntries(id)).find(row=>row.id===entryId)
       if(!entry)throw Error('排队消息已移除。')
       if(permission==='danger-full-access'){
         await this.confirmFullAccess({id,grant,cwd:current.cwd,title:current.title,text:inputText(entry.input),attachmentCount:entry.input.filter(item=>item.type!=='text').length})
         await this.validateFullAccess(current,{startingQueued:true})
         if(!(await this.permissionsFor(current.cwd)).some(option=>option.id===permission))throw Error('当前目录不允许此权限模式。')
       }
       await this.validateReferences(id,current.cwd,entry.input)
       if(this.running.has(id)||this.threads.get(id)!==current)throw Error('会话状态已变化，请核对当前任务。')
       const b=this.beginTurn(current,null,permission)
       try{
         const {turn}=await this.rpc('thread/queue/start',{threadId:id,queuedSubmissionId:entryId})
         if(!turn?.id)throw Error('无法确认排队任务状态。')
         current.approvedQueue?.delete(entry.clientUserMessageId)
         this.setTurnStart(b,turn)
         for(const item of turn.items||[])if(item.type==='userMessage')this.recordUserInput(b,item)
       }catch(error){
         if(!b.turnId&&!/超时|无法确认/.test(error.message))this.finish(b)
         throw error
       }finally{this.queueChanged(id)}
       return {}
     }finally{this.starting.delete(id)}
   }
   if(operation==='add'){
     params.input=requestInput(text,files).inputs
     await this.validateReferences(id,target.cwd,params.input)
     const active=this.running.get(id)
     if(!active?.turnId||active.stopping||active.turnId!==expectedTurnId)throw Error('原任务已结束或切换，草稿仍可重新发送。')
     params.clientUserMessageId=require('node:crypto').randomUUID()
     if(active.permission==='danger-full-access'){
       if(!(await this.permissionsFor(target.cwd)).some(option=>option.id===active.permission))throw Error('当前目录不允许完全访问。')
       await this.confirmFullAccess({id,grant,cwd:target.cwd,title:target.title,text,attachmentCount:files?.length||0})
       if(this.running.get(id)!==active||active.turnId!==expectedTurnId||active.stopping)throw Error('原任务已结束或切换，草稿仍可重新发送。')
       target.approvedQueue??=new Set()
       target.approvedQueue.add(params.clientUserMessageId)
     }
   }else if(operation==='reorder'){
     if(!Array.isArray(order)||order.some(key=>typeof key!=='string')||new Set(order).size!==order.length)throw Error('队列顺序无效。')
     const current=new Set((await this.queueEntries(id)).map(entry=>entry.id))
     if(order.length!==current.size||order.some(key=>!current.has(key)))throw Error('队列已更新，请重试。')
     params.queuedSubmissionIds=order
   }else if(operation==='update'||operation==='delete'){
     if(typeof entryId!=='string'||!entryId)throw Error('排队消息无效。')
     params.queuedSubmissionId=entryId
     if(operation==='delete'&&target.approvedQueue?.size){
       deletedClientId=(await this.queueEntries(id)).find(row=>row.id===entryId)?.clientUserMessageId
     }
     if(operation==='update'){
       const entry=(await this.queueEntries(id)).find(row=>row.id===entryId)
       if(!entry)throw Error('排队消息已移除。')
       if(expectedText!==undefined&&inputText(entry.input)!==expectedText)
         throw Error('这条消息已更新，编辑内容已保留。请取消编辑并核对最新内容。')
       const msg=typeof text==='string'?text.trim():''
       params.input=entry.input.filter(item=>item.type!=='text')
       if(msg.length>30000||(!msg&&!params.input.length))throw Error('请输入有效的排队消息。')
       if(msg)params.input.push({type:'text',text:msg,text_elements:[]})
     }
   }else throw Error('未知队列操作。')
   const response=await this.rpc('thread/queue/'+operation,params).catch(error=>{
     if(operation==='add')target.approvedQueue?.delete(params.clientUserMessageId)
     throw error
   })
   this.queueChanged(id)
   if(operation==='delete'&&response?.deleted===false)throw Error('该消息已开始发送或已移除。')
   if(deletedClientId)target.approvedQueue.delete(deletedClientId)
   return {}
 }
 async stop(id){
   const b=this.running.get(id)
   if(!b?.turnId)throw Error('尚未收到任务编号，请稍后再试。')
   if(b.stopping)return
   b.stopping=true
   this.rev++
   b.approvedFullAccess=false
   delete b.fullApprovalTurnId
   try{
     const interrupt=this.rpc('turn/interrupt',{threadId:b.threadId,turnId:b.turnId})
     for(const key of b.approvals.keys())this.resolveApproval(b,key,false)
     for(const [key,question] of b.questions||[]){
       this.write({id:question.id,result:{answers:{}}})
       this.clearQuestion(b,key,'已停止回答。')
     }
     await interrupt
   }catch(e){b.stopping=false;this.rev++;throw e}
 }
 imageSource(threadId,itemId,index){
   if(typeof itemId!=='string'||!itemId||!Number.isInteger(index)||index<0)return
   return this.threads.get(threadId)?.messages.find(row=>row.itemId===itemId)?.images?.[index]
 }
 snapshot(id,revision){
   if(revision===this.rev)return {same:true}
   const running=Object.fromEntries([...this.running.keys()].map(key=>[key,this.phase(key)]))
   const threads=this.threadList.slice()
   for(const key of this.running.keys()){
     if(!threads.some(row=>row.id===key))threads.unshift(this._meta(this.threads.get(key)))
   }
   const t=id?this.threads.get(id):null
   const activeTurn=this.running.get(id)
   const asyncRow=t&&!t.readOnly?this.latestAsyncQuestion(t.messages):null
   return {rev:this.rev,note:this.note,ready:this.ready,conn:this.conn,version:this.version,
     state:this.phase(id),running,activePermission:activeTurn?.permission,activeTurnId:activeTurn?.turnId||'',activeTurnStartedAt:activeTurn?.startedAt??null,
     reviewing:!!activeTurn?.review,
     liveEdits:activeTurn?liveEdits(activeTurn,t?.cwd||''):[],
     historyMore:!!t?.historyCursor,historyPrepended:t?.historyPrepended||0,historyPage:t?.historyPage||0,
     readerError:!!t?.readerError,readerRevision:t?.readerRevision||0,
     itemsRevision:t?.itemsRevision||0,
     summary:activeTurn?.summary||'',work:this.defaultCwd,
     steer:!activeTurn?.review&&!!this.contract?.calls.has('turn/steer'),queue:!!this.contract?.queue,queueRevision:t?.queueRevision||0,plan:!!this.contract?.plan,
     review:!!this.contract?.calls.has('review/start'),reviewTargets:this.contract?.reviewTargets||[],
     goals:!!this.contract?.goals,goalBudget:!!this.contract?.goalBudget,goal:t?.goal??null,
     nativeSearch:!!this.contract?.nativeSearch,accountUsage:!!this.contract?.accountUsage,
     workspace:this.contract?.workspace||{},library:this.contract?.library||{},background:this.contract?.background||{},
     skills:!!this.contract?.skills,skillInput:!!this.contract?.skillInput,skillRevision:this.skillRevision||0,
     mcp:!!this.contract?.mcp,mcpRevision:this.mcpRevision||0,
     plugins:!!this.contract?.plugins,apps:!!this.contract?.apps,appInput:!!this.contract?.appInput,
     terminal:!!this.contract?.terminal,
     voiceTransport:require('./voice.cjs').transport(this),
     voiceRead:!!this.contract?.voiceRead,voiceWrite:!!this.contract?.voiceWrite,
     remote:this.contract?.remote||{},remoteRevision:this.remote?.revision||0,remoteActive:!!this.remote?.active,
     maintenance:this.contract?.tools||{},
     threadAttachments:!!this.contract?.attachments,attachmentRevision:t?.attachmentRevision||0,
     account:this.account,accountEpoch:this.accountEpoch||0,settingsActions:settingsActions.flags(this),models:this.models,permissions:this.permissions,
     defaultRoute:{provider:this.defaultProvider||'',serviceTier:this.defaultTier||''},
     limits:this.limitSummary(),usage:this.usageFor(id),
     threadActions:['archive','unarchive','delete'].filter(action=>this.contract?.calls.has('thread/'+action)),
     threads,projects:this.projects(),threadsError:this.threadsError||'',threadCursor:this.threadCursor||null,
     libraryRevision:this.library.revision,receipts:Object.fromEntries(this.library.receipts),
     messages:t?withoutRepeatedReviewResults(t.messages).map(row=>{
       const images=row.images?row.images.map(({name})=>({name})):undefined
       if(row.question?.async&&row!==asyncRow)return {...row,images,question:undefined}
       return images?{...row,images}:row
     }):[],
     meta:t?this._meta(t):null}
 }
}
module.exports={Bridge,hydrate,permissionOf}
