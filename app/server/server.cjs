'use strict'
const http=require('node:http'),path=require('node:path'),fs=require('node:fs'),os=require('node:os')
const {spawn}=require('node:child_process')
const {createHash,randomBytes}=require('node:crypto')
const {Bridge}=require('./bridge.cjs')
const {TokenUsage}=require('./token-usage.cjs')
const jsonStore=require('./json-store.cjs')
const {unreadStore,turnValueStore,draftStore,approvalHistory,planDocuments}=require('./local-stores.cjs')
const {threadAttachment}=require('./thread-attachments.cjs')
const {searchStream}=require('./thread-history.cjs')
const {mediaPreviews,imageFile}=require('./media-preview.cjs')
const root=path.resolve(__dirname,'../..'), web=path.join(root,'app','web')
// Keep the loopback web surface explicit. User files and server modules are never public assets.
const files=new Set([
  'index.html',
  ...['boot','themes','station','token-page','preview','session-tools','extensions','settings','terminal',
    'voice','voice-capture','remote','maintenance','workspace','library','conversation-tools'].map(name=>'js/'+name+'.js'),
  ...['boot','base','station','preview','extensions','settings','terminal','voice','remote','maintenance',
    'workspace','library'].map(name=>'css/'+name+'.css'),
  ...['welcome.wav','connection-failed.wav','550w.svg','550w.png','navigator.png','ueg.png','moss.ico',
    'navigator-emblem.png','ueg-emblem.png'].map(name=>'art/'+name),
  'vendor/node_modules/markdown-it/dist/browser/markdown-it.umd.min.js',
  'vendor/node_modules/dompurify/dist/purify.min.js'
])
const types={'.wav':'audio/wav','.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon'}
const pref=path.join(root,'config','theme.json')
const clipboardTypes=new Map([['image/png','.png'],['image/jpeg','.jpg'],['image/webp','.webp'],['image/gif','.gif'],['image/bmp','.bmp']])
const clipboardLimit=20*1024*1024
const editorLimit=require('./workspace.cjs').maxFileBytes*6+4096

async function openWebLink(raw){
 let parsed
 try{parsed=new URL(raw)}catch{throw Error('链接格式无效。')}
 if(parsed.protocol!=='http:'&&parsed.protocol!=='https:')throw Error('仅支持打开 http/https 链接。')
 const powershell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
 const script=fs.readFileSync(path.join(__dirname,'open-web-link.ps1'),'utf8')
 const launcher=spawn(powershell,['-NoProfile','-NonInteractive','-Command',script],{
   env:{...process.env,MOSS_BROWSER_URL:parsed.href},windowsHide:true,stdio:'ignore'
 })
 await new Promise((resolve,reject)=>{
   launcher.once('error',reject)
   launcher.once('close',code=>code===0?resolve():reject(Error('无法打开浏览器，请检查 Windows 的默认浏览器设置。')))
 })
}
async function streamResponse(res,run){
 const controller=new AbortController()
 res.on('close',()=>{if(!res.writableEnded)controller.abort()})
 res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8'})
 res.flushHeaders()
 const emit=record=>{if(!res.destroyed&&!res.writableEnded)res.write(JSON.stringify(record)+'\n')}
 try{await run(emit,controller.signal)}
 catch(error){emit({error:error.message})}
 finally{res.end()}
}
function create(bridge,nativeWindow,dataDir=path.join(process.env.LOCALAPPDATA||os.homedir(),'MOSS'),codexHome){
 const settings=require('./preferences.cjs').preferences(bridge,dataDir)
 const completed=bridge.onCompleted
 bridge.onCompleted=id=>{if(settings.snapshot.values.completionSound)completed?.(id)}
 const validDraft=draft=>draft&&typeof draft.text==='string'&&draft.text.length<=30000&&typeof draft.plan==='boolean'&&
   Array.isArray(draft.files)&&draft.files.length<=20&&draft.files.every(file=>typeof file?.path==='string'&&
     (file.kind==='app'?/^app:\/\/[\w-]+$/.test(file.path)&&typeof file.name==='string':path.isAbsolute(file.path)))&&
   Array.isArray(draft.quotes)&&draft.quotes.length<=100&&draft.quotes.every(row=>typeof row?.quote==='string'&&typeof row.excerpt==='string')&&
   typeof draft.cwd==='string'
 const composeDrafts=draftStore(path.join(dataDir,'drafts'),validDraft)
 bridge.threadDeletion=require('./thread-deletion.cjs').threadDeletion(dataDir,codexHome)
 const plans=planDocuments(path.join(dataDir,'plans'),bridge)
 const tokenUsage=new TokenUsage(dataDir,codexHome)
 const fileName=path.join(dataDir,'display-name.json')
 const modelFile=path.join(dataDir,'model-selection.json')
 let selection=null,selectionRev=0
 try{selection=jsonStore.read(modelFile)}catch{}
 function currentSelection(models){
   if(!models?.length)return null
   const saved=models.find(m=>m.id===selection?.model)
   const m=saved||models.find(m=>m.isDefault)||models[0]
   const levels=m.efforts||[]
   const effort=saved&&levels.some(e=>e.id===selection.effort)
     ?selection.effort:m.defaultEffort||levels[0]?.id||''
   return {model:m.id,effort,selectionRev}
 }
 function saveSelection(){
   if(!selectionRev)return
   try{
     jsonStore.write(modelFile,selection)
   }catch(e){console.warn('MOSS 模型选择保存失败',e.message)}
 }
 const aliasFile=path.join(dataDir,'project-names.json')
 const sidebarFile=path.join(dataDir,'sidebar.json')
 let sidebar={}
 try{sidebar=jsonStore.read(sidebarFile)||{}}catch{}
 const unread=unreadStore(path.join(dataDir,'unread'))
 const turnRates=turnValueStore(path.join(dataDir,'turn-rates'),rate=>Number.isFinite(rate)&&rate>=0)
 bridge.routes=turnValueStore(path.join(dataDir,'turn-routes'),route=>typeof route?.turnId==='string')
 const planDir=path.join(dataDir,'plan-turns')
 const planFile=id=>path.join(planDir,createHash('sha256').update(id).digest('hex'))
 bridge.planTurns={
   has:id=>fs.existsSync(planFile(id)),
   save(id){
     if(!id)return
     try{
       fs.mkdirSync(planDir,{recursive:true})
       fs.writeFileSync(planFile(id),'')
     }catch(e){console.warn('MOSS 计划回合标记保存失败',e.message)}
   }
 }
 bridge.approvalHistory=approvalHistory(path.join(dataDir,'turn-approvals'))
 bridge.onTurnEnded=(id,rate)=>{
   unread.mark(id)
   turnRates.save(id,rate)
 }
 let aliases={}
 try{aliases=jsonStore.read(aliasFile)||{}}catch{}
 const valid=n=>n&&['email','emailLocal','none','custom'].includes(n.source)&&typeof n.custom==='string'&&n.custom.length<=40&&(n.source!=='custom'||n.custom.trim())
 let display={source:'email',custom:''}
 try{const n=jsonStore.read(fileName);if(valid(n))display=n}catch{}
 let last=Date.now(),skin=0
 try{const v=jsonStore.read(pref);if([0,1,2].includes(v))skin=v}catch{}
 const token=randomBytes(32).toString('hex')
 const previews=mediaPreviews()
 const pendingImages=new Map()
 function discardImage(file){
   const digest=pendingImages.get(file)
   if(!digest)return
   pendingImages.delete(file)
   try{
     const stat=fs.lstatSync(file)
     if(stat.isFile()&&stat.size<=clipboardLimit&&createHash('sha256').update(fs.readFileSync(file)).digest('hex')===digest)
       fs.unlinkSync(file)
   }catch(e){if(e.code!=='ENOENT')console.warn('无法清理未发送的截图',e.message)}
 }
 const srv=http.createServer(async(req,res)=>{
   const local='127.0.0.1:'+srv.address().port
   const reply=(code,obj)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(obj))}
   res.setHeader('Cache-Control','no-store')
   res.setHeader('X-Content-Type-Options','nosniff')
   res.setHeader('Referrer-Policy','no-referrer')
   res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' blob:; media-src 'self' blob:; frame-src 'self' blob:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
   if(req.headers.host!==local)return reply(403,{})
   if(req.method==='GET'){
     const preview=/^\/media-preview\/([a-f0-9]{32})$/.exec(req.url)
     if(preview)return previews.serve(req,res,preview[1])
     const file=req.url==='/'?'index.html':req.url.slice(1)
     if(!files.has(file))return reply(404,{})
     return fs.readFile(path.join(file.startsWith('art/')?root:web,file),(err,data)=>{
       if(err)return reply(404,{})
       res.writeHead(200,{'Content-Type':types[path.extname(file)]});res.end(data)
     })
   }
   if(req.method!=='POST'||!['/rpc','/clipboard-image'].includes(req.url)||req.headers.origin!=='http://'+local||req.headers['x-moss']!==token)return reply(403,{})
   last=Date.now()
   try{
     if(req.url==='/clipboard-image'){
       const ext=clipboardTypes.get(req.headers['content-type'])
       if(!ext)return reply(415,{error:'剪贴板图片格式不受支持。'})
       const tooLarge=()=>reply(413,{error:'单张剪贴板图片最多 20 MB。'})
       if(Number(req.headers['content-length'])>clipboardLimit)return tooLarge()
       let size=0
       const chunks=[]
       for await(const chunk of req.iterator({destroyOnReturn:false})){
         size+=chunk.length
         if(size>clipboardLimit){req.resume();return tooLarge()}
         chunks.push(chunk)
       }
       if(!size)return reply(400,{error:'剪贴板里的图片为空。'})
       const dir=path.join(dataDir,'clipboard-images')
       const name='截图-'+randomBytes(6).toString('hex')+ext
       const file=path.join(dir,name)
       await fs.promises.mkdir(dir,{recursive:true})
       const bytes=Buffer.concat(chunks,size)
       await fs.promises.writeFile(file,bytes,{flag:'wx'})
       pendingImages.set(file,createHash('sha256').update(bytes).digest('hex'))
       return reply(200,{path:file,name})
     }
     const limit=req.headers['x-moss-editor']==='1'?editorLimit:140000
     let body='';req.setEncoding('utf8')
     for await(const chunk of req){body+=chunk;if(body.length>limit)return reply(413,{error:'请求过大，无法提交。'})}
     const q=JSON.parse(body)
     if(body.length>140000&&!['previewSave','previewFormat'].includes(q.action))return reply(413,{error:'请求超过 140,000 个字符，无法提交。'})
     if(q.action==='authorizeFullAccess'){
       if(q.confirm!==true||typeof q.id!=='string'||!q.cwd)throw Error('请确认当前会话和目录。')
       const dir=q.id?bridge.threads.get(q.id)?.cwd:q.cwd
       if(!dir||path.resolve(dir)!==path.resolve(q.cwd))throw Error('会话目录已变化，请重新打开。')
       return reply(200,bridge.fullAccess.issue(q.id,dir))
     }
     if(q.action==='draftRead'||q.action==='draftSave'){
       if(typeof q.id!=='string'||q.id.length>128)throw Error('草稿会话编号无效。')
       const key='compose:'+q.id
       if(q.action==='draftRead')return reply(200,composeDrafts.read(key))
       return reply(200,await composeDrafts.save(key,q.draft,q.version))
     }
     if(['previewRead','previewList','previewSave','previewFormat'].includes(q.action))return reply(200,await require('./file-preview.cjs')(q,previews))
      if(q.action==='preferences')return reply(200,await settings.access(q))
      if(q.action==='settingsAction')return reply(200,await require('./settings-actions.cjs').action(bridge,q))
     if(q.action==='voice')return reply(200,await require('./voice.cjs').action(bridge,q))
     if(q.action==='remote')return reply(200,await require('./remote.cjs').action(bridge,q))
     if(q.action==='maintenance')return reply(200,await require('./maintenance.cjs').action(bridge,q,dataDir))
     if(q.action==='terminal')return reply(200,await require('./terminal.cjs')(bridge,q))
     if(q.action==='background')return reply(200,await require('./background.cjs')(bridge,q))
      if(q.action==='memory')return reply(200,await require('./memory.cjs').action(bridge,q))
      if(q.action==='skills')return reply(200,await require('./extensions.cjs').skills(bridge,q))
      if(q.action==='mcp')return reply(200,await require('./extensions.cjs').mcp(bridge,q))
      if(q.action==='plugins')return reply(200,await require('./catalog.cjs').plugins(bridge,q))
      if(q.action==='apps')return reply(200,await require('./catalog.cjs').apps(bridge,q))
      if(q.action==='tokenUsage')return reply(200,await tokenUsage.report(q,bridge))
     if(q.action==='accountUsage')return reply(200,await bridge.accountUsage(q.id))
     if(q.action==='threadAttachment')return reply(200,await threadAttachment(bridge,q))
     if(q.action==='tokenSettings')return reply(200,tokenUsage.save(q.settings))
     if(q.action==='modelSelection'){
       const m=bridge.models.find(item=>item.id===q.model)
       if(!m||typeof q.effort!=='string'||!Number.isSafeInteger(q.selectionRev)||
          (m.efforts?.length?!m.efforts.some(e=>e.id===q.effort):q.effort!==(m.defaultEffort||'')))
         return reply(400,{error:'模型或思考强度不可用'})
       if(q.selectionRev>selectionRev){
         selection={model:q.model,effort:q.effort}
         selectionRev=q.selectionRev
       }
       return reply(200,{})
     }
     if(q.action==='sidebar'){
       if(!['projects','groups'].includes(q.view)||!Array.isArray(q.collapsed)||q.collapsed.length>2000||
          q.collapsed.some(key=>typeof key!=='string'||key.length>32767))throw Error('侧栏设置无效。')
       const next={view:q.view,collapsed:q.collapsed}
       jsonStore.write(sidebarFile,next)
       sidebar=next
       return reply(200,{})
     }
     if(q.action==='library'){
       const marking=q.operation==='read'||q.operation==='unread'
       if(marking&&!q.expectedRevision){
         const tid=q.threadId
         if(!bridge.ready||q.accountEpoch!==(bridge.accountEpoch||0)||bridge.library.receipts.has(tid)||
            !bridge.library.known.has(tid)&&!bridge.threads.has(tid))throw Error('会话已变化，请刷新。')
         if(q.operation==='unread')unread.mark(tid)
         else if(!q.automatic){
           const markers=unread.list().get(tid)||[]
           if(!markers.length||!Array.isArray(q.markers)||markers.some(m=>!q.markers.includes(m)))
             throw Error('阅读状态已变化，请刷新。')
           unread.clear(tid,markers)
         }
         bridge.rev++
         return reply(200,{local:true})
       }
       const markers=marking?unread.list().get(q.threadId):null
       const result=await bridge.library.action(q,q.operation==='unreadRows'?unread.list():null)
       if(marking&&result.readState&&!result.readState.firstUnread)unread.clear(q.threadId,markers)
       return reply(200,result)
     }
     if(q.action==='state'){
       unread.clear(q.id,q.readMarkers)
       const pending=unread.list()
       const snapshot=bridge.snapshot(q.id,q.rev)
       if(!snapshot.same){
         snapshot.modelSelection=currentSelection(snapshot.models)
         snapshot.preferences=settings.snapshot
         snapshot.sidebar=sidebar
       }
       if(!snapshot.same&&snapshot.usage?.rate==null){
         const rate=turnRates.read(q.id)
         if(rate!=null)snapshot.usage={...snapshot.usage,rate}
       }
       const unreadIds=new Set(pending.keys())
       for(const [tid,receipt] of bridge.library?.receipts||[]){
         if(receipt.firstUnread)unreadIds.add(tid)
         else unreadIds.delete(tid)
       }
       const localUnread=Object.fromEntries([...pending].filter(([tid])=>!bridge.library?.receipts.has(tid)))
       return reply(200,{...snapshot,unreadIds:[...unreadIds],localUnread,unreadMarkers:pending.get(q.id)||[],skin,display,aliases,win:!!nativeWindow})
     }
     if(q.action==='display'&&valid(q)){
       const next={source:q.source,custom:q.custom.trim()}
       jsonStore.write(fileName,next)
       display=next
       return reply(200,{})
     }
     if(q.action==='rename'){
       const name=typeof q.name==='string'?q.name.trim():''
       if(!name||name.length>120||/[\x00-\x1f]/.test(name))throw Error('请输入 1 到 120 个字符的名称')
       if(q.kind==='project'){
         if(typeof q.path!=='string'||!path.isAbsolute(q.path))throw Error('项目路径无效')
         const key=q.path.replace(/[\\/]+$/,'').toLowerCase()
         const next={...aliases,[key]:name}
         jsonStore.write(aliasFile,next)
         aliases=next;bridge.rev++
       }else if(q.kind==='thread')await bridge.renameThread(q.threadId,name)
       else throw Error('未知名称类型')
       return reply(200,{name,aliases})
     }
     if(q.action==='manageThread'){
       if(q.operation==='delete'&&q.confirm!==true)throw Error('请确认永久删除。')
       await bridge.manageThread(q.threadId,q.operation)
       if(q.operation==='delete'){
         bridge.approvalHistory.remove(q.threadId)
         composeDrafts.remove('compose:'+q.threadId)
         plans.remove(q.threadId)
       }
       if(q.operation!=='unarchive')unread.clear(q.threadId,unread.list().get(q.threadId))
       return reply(200,{})
     }
     if(q.action==='revertThread'){
       return reply(200,await bridge.revertThread(q.threadId,q.beforeTurnId,q.selected))
     }
     if(q.action==='revertFiles'){
       return reply(200,await bridge.revertFiles(q.threadId,q.turnId,q.selected))
     }
     if(q.action==='forkThread'){
       return reply(200,await bridge.forkThread(q.threadId,q.lastTurnId||''))
     }
     if(q.action==='discardImage'){
       discardImage(q.path)
       return reply(200,{})
     }
     if(['planRead','planSave','planExecute'].includes(q.action))return reply(200,await plans.access(q))
     if(q.action==='review')return reply(200,await bridge.review(q))
     if(q.action==='goal')return reply(200,await bridge.changeGoal(q))
     if(q.action==='olderHistory')return reply(200,await bridge.olderHistory(q.id,q.page))
     if(q.action==='olderItems')return reply(200,await bridge.olderItems(q.id,q.turnId,q.revision))
     if(q.action==='compact'){
       if(!q.id||!bridge.threads.has(q.id)||bridge.threads.get(q.id).readOnly)throw Error('请先打开可编辑的会话。')
       if(bridge.running.has(q.id)||bridge.starting.has(q.id))throw Error('请等待当前任务完成。')
       if(!bridge.contract?.calls.has('thread/compact/start'))throw Error('当前 Codex 版本不支持上下文压缩。')
       return reply(200,await bridge.rpc('thread/compact/start',{threadId:q.id}))
     }
     if(q.action==='send'||q.action==='steer'||(q.action==='queue'&&q.operation==='add')){
       const images=(q.files||[]).filter(f=>pendingImages.has(f.path))
       const claimed=new Map(images.map(({path})=>[path,pendingImages.get(path)]))
       for(const file of claimed.keys())pendingImages.delete(file)
       try{return reply(200,await bridge[q.action](q))}
       catch(error){
         // A disconnected peer can already have accepted the input. Its history
         // still needs the uploaded image even if the acknowledgement was lost.
         if(/超时|连接中断|退出|断开|无法确认/.test(error.message)||bridge.stopped)throw error
         for(const [file,digest] of claimed){
           pendingImages.set(file,digest)
           discardImage(file)
         }
         throw error
       }
     }
     if(q.action==='queue')return reply(200,await bridge.queue(q))
     if(q.action==='answer'){await bridge.answer(q);return reply(200,{})}
      if(q.action==='approval'){await bridge.handleApproval(q,openWebLink);return reply(200,{})}
     if(q.action==='stop'){await bridge.stop(q.id);return reply(200,{})}
     if(q.action==='workspaceSearch'||q.action==='workspaceWatch')
       return streamResponse(res,(emit,signal)=>bridge.workspace.stream(q,emit,signal))
     if(q.action==='search'||q.action==='searchStream'){
       const keyword=typeof q.keyword==='string'?q.keyword.trim().replace(/\s+/g,' '):''
       if(!keyword||keyword.length>200)throw Error('请输入 1 到 200 个字符的关键词。')
       if(q.cursor!=null&&(typeof q.cursor!=='string'||q.cursor.length>8000))throw Error('搜索分页无效。')
       if(q.action==='searchStream')return streamResponse(res,(emit,signal)=>searchStream(bridge,keyword,emit,signal))
       return reply(200,await bridge.searchHistory(keyword,q.cursor??null,q.archived===true,q.filesOnly===true))
     }
     if(q.action==='resume'){
       const markers=unread.list().get(q.threadId)||[]
       return reply(200,{...await bridge.resume(q.threadId,q.archived===true),readableMarkers:markers})
     }
     if(q.action==='threads'){if(bridge.ready)await bridge.refreshThreads({passive:q.passive===true});return reply(200,{ok:true})}
     if(q.action==='readerSync'){
       const markers=unread.list().get(q.id)||[]
       const changed=await bridge.refreshReader(q.id)
       return reply(200,{changed,readableMarkers:changed?markers:[]})
     }
     if(q.action==='detach'){await bridge.detach();return reply(200,{})}
     if(q.action==='browse')return reply(200,await bridge.browse(q.path))
     if(q.action==='preview')return reply(200,previews.register(q.path))
     if(q.action==='generatedImage')return reply(200,await previews.registerImage(bridge.imageSource(q.id,q.itemId,q.index),q.download===true))
     if(q.action==='openGeneratedImageLocation'){
       const image=await imageFile(bridge.imageSource(q.id,q.itemId,q.index))
       if(!image)return reply(404,{error:'这张图片没有可定位的本地文件。'})
       const explorer=spawn(path.join(process.env.SystemRoot,'explorer.exe'),[`/select,"${path.normalize(image.file)}"`],{
         windowsVerbatimArguments:true,detached:true,stdio:'ignore'
       })
       await new Promise((resolve,reject)=>{explorer.once('spawn',resolve);explorer.once('error',reject)})
       explorer.unref()
       return reply(200,{})
     }
     if(q.action==='locateFile'){
       let raw=typeof q.path==='string'?q.path.trim():''
       if(!raw||raw.length>2000||/[\x00-\x1f]/.test(raw))throw Error('文件路径无效。')
       if(/^file:\/\//i.test(raw)){
         try{raw=require('node:url').fileURLToPath(raw)}catch{throw Error('文件链接格式无效。')}
       }
       raw=raw.replace(/#L\d+(?:-L?\d+)?$/i,'').replace(/:(\d+)(?::\d+)?$/,'')
       const baseDir=typeof q.cwd==='string'&&q.cwd.trim()&&path.isAbsolute(q.cwd.trim())?q.cwd.trim():bridge.defaultCwd
       const resolved=path.normalize(path.isAbsolute(raw)?raw:path.resolve(baseDir,raw))
       if(!fs.existsSync(resolved))return reply(404,{error:'找不到本地文件：'+resolved})
       const isDir=fs.statSync(resolved).isDirectory()
       const args=isDir?[`"${resolved}"`]:[`/select,"${resolved}"`]
       const explorer=spawn(path.join(process.env.SystemRoot,'explorer.exe'),args,{
         windowsVerbatimArguments:true,detached:true,stdio:'ignore'
       })
       await new Promise((resolve,reject)=>{explorer.once('spawn',resolve);explorer.once('error',reject)})
       explorer.unref()
       return reply(200,{path:resolved})
     }
     if(q.action==='openUrl'){
       const raw=typeof q.url==='string'?q.url.trim():''
        await openWebLink(raw)
       return reply(200,{})
     }
     if(q.action==='skin'&&[0,1,2].includes(q.skin)){
       skin=q.skin;fs.writeFileSync(pref,String(skin));return reply(200,{})
     }
     reply(400,{})
   }catch(e){reply(400,{error:e.message})}
 })
 srv.once('close',()=>{
   bridge.workspace?.reset()
   for(const file of pendingImages.keys())discardImage(file)
 })
 return {srv,token,saveSelection,idle:()=>Date.now()-last}
}
// Play from the local service so browser focus and timer throttling are irrelevant.
function completionSpeaker(){
 let queue=Promise.resolve()
 return ()=>{
   queue=queue.then(()=>new Promise((resolve,reject)=>{
     const exe=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
     const script="$ErrorActionPreference='Stop'; $p=New-Object System.Media.SoundPlayer; $p.SoundLocation=$env:MOSS_NOTICE; $p.Load(); $p.PlaySync(); $p.Dispose()"
     const child=spawn(exe,['-NoProfile','-NonInteractive','-Command',script],{
       env:{...process.env,MOSS_NOTICE:path.join(root,'art','completed.wav')},
       windowsHide:true,stdio:'ignore',timeout:10000
     })
     child.once('error',reject)
     child.once('close',code=>code===0?resolve():reject(Error('audio exit '+code)))
   })).catch(err=>console.warn('MOSS 提示音播放失败',err.message))
   return queue
 }
}
if(require.main===module && process.argv.includes('--stdio')){
 const bridge=new Bridge(completionSpeaker())
 const {srv,token,saveSelection}=create(bridge,true)
 function exit(){
   saveSelection()
   srv.close()
   srv.closeAllConnections()
   bridge.close()
 }
 process.stdin.resume()
 process.stdin.once('end',exit)
 process.once('SIGINT',exit)
 process.once('SIGTERM',exit)
 srv.listen(0,'127.0.0.1',async()=>{
   process.stdout.write('http://127.0.0.1:'+srv.address().port+'/#'+token+'\n')
   try{await bridge.open()}catch(e){bridge.down(e.message)}
 })
}else if(require.main===module){
 const host=spawn(path.join(root,'MOSS.exe'),[],{cwd:root,env:{...process.env,MOSS_NODE_EXECUTABLE:process.execPath},stdio:'ignore'})
 host.on('error',err=>{console.error(err.message);process.exitCode=1})
 host.on('exit',code=>{process.exitCode=code??1})
}
module.exports={create}
