'use strict'
const token=location.hash.slice(1)
const online=location.protocol==='http:'&&location.hostname==='127.0.0.1'&&/^[a-f0-9]{64}$/.test(token)
const drafts=new Map()
const draftValues=new Map()
const draftVersions=new Map(),draftConflicts=new Map()
const failedDrafts=new Set()
function showDraftConflict(){
 const conflict=draftConflicts.has(id),failed=failedDrafts.has(id)
 $('#draftConflict').hidden=!conflict&&!failed
 $('#draftConflict span').textContent=conflict?'另一窗口已更改草稿，自动保存已暂停':'草稿尚未保存，关闭窗口前请重试'
 $('#compareDrafts').hidden=!conflict
 $('#retryDraft').hidden=conflict||!failed
}
let draftWrites=Promise.resolve()
let draftLoad=0
function saveDraft(thread=id,draft){
 if(!online)return Promise.resolve()
 if(draft===undefined){
   const files=attachments.filter(file=>!file.image).map(({path,name,kind})=>({path,name,...(['skill','app'].includes(kind)?{kind}:{})}))
   draft=input.value||files.length||replyQuotes.length||draftPlan
     ?{text:input.value,files,quotes:replyQuotes,plan:draftPlan,cwd:thread?'':cwd}:null
 }
 const value=JSON.stringify(draft)
 const previous=draftValues.get(thread)
 if((previous??'null')===value)return draftWrites
 draftValues.set(thread,value)
 draftWrites=draftWrites.then(async()=>{
   if(draftConflicts.has(thread)||draftValues.get(thread)!==value)return
   const result=await rpc('draftSave',{id:thread,draft:JSON.parse(value),version:draftVersions.get(thread)||'empty'})
   failedDrafts.delete(thread)
   if(result.conflict){
     draftConflicts.set(thread,result)
   }else draftVersions.set(thread,result.version)
   showDraftConflict()
 }).catch(err=>{
   if(draftValues.get(thread)===value){
     draftValues.set(thread,'unsaved')
     failedDrafts.add(thread)
     showDraftConflict()
     if(thread===id)warn('草稿保存失败：'+err.message)
   }
 })
 return draftWrites
}
async function restoreDraft(thread){
 if(!online||drafts.has(thread)||draftValues.has(thread))return
 const request=++draftLoad
 try{
   const {draft,version}=await rpc('draftRead',{id:thread})
   if(request!==draftLoad||thread!==id||draftValues.has(thread)||input.value||attachments.length||replyQuotes.length||draftPlan)return
   draftVersions.set(thread,version)
   draftValues.set(thread,JSON.stringify(draft))
   if(!draft)return
   input.value=draft.text
   attachments=draft.files
   replyQuotes=draft.quotes
   draftPlan=draft.plan
   if(!thread&&draft.cwd)setCwd(draft.cwd)
   renderAttachments()
   fitDraft()
   renderSlashCommands()
 }catch(err){warn('草稿恢复失败：'+err.message)}
}
let replyQuotes=[],draftPlan=false
let unread=new Set(),unreadMarkers=[],readableMarkers=new Set()
function viewingThread(){
 return !document.hidden&&document.hasFocus()&&!document.body.matches('.token-view,.extensions-view')&&
   (!document.body.classList.contains('preview-open')||article.getClientRects().length>0)
}
let switching=false,resolvingDrop=false
function changeThread(next){
 accessPrompt?.cancel()
 if(next!==id){
   if(permission==='danger-full-access')permission=defaultPermission()
   searchTarget=null
   saveDraft()
   draftLoad++
   if(input.value||attachments.length||replyQuotes.length||draftPlan)drafts.set(id,{text:input.value,files:attachments,quotes:replyQuotes,plan:draftPlan,cwd})
   else drafts.delete(id)
   const draft=drafts.get(next)
   input.value=draft?.text||''
   attachments=draft?.files||[]
   replyQuotes=draft?.quotes||[]
   draftPlan=!!draft?.plan
   id=next
   if(!next&&draft?.cwd)cwd=draft.cwd
   unreadMarkers=[]
   readableMarkers=new Set()
   fitDraft()
   renderSlashCommands()
   void restoreDraft(next)
 }
 state.state=state.running?.[id]||'wait'
 state.usage=null
}
let id='',rev=-1,initial=true,submitting=false,blocked=false,sideSig=''
let state={state:'wait',ready:false,conn:'connecting',messages:[],threads:[],projects:[],models:[],permissions:[],account:null,meta:null,work:'',version:'',note:'',threadsError:'',limits:null,usage:null}
const input=$('#draftText'),article=$('article'),body=document.body,panel=$('#panel'),info=$('#info'),profileEl=$('.profile')
const compactWindow=matchMedia('(max-width:940px)')
const draftCompare=$('#draftCompare')
$('#retryDraft').onclick=()=>{if(!switching&&!input.readOnly)void saveDraft()}
function describeDraft(draft){
 if(!draft)return '空草稿'
 const parts=[draft.plan?'Plan':'',draft.text,...draft.quotes.map(q=>q.quote),...draft.files.map(f=>'附件 · '+f.path),
   draft.cwd?'目录 · '+draft.cwd:'']
 return parts.filter(Boolean).join('\n\n')||'空草稿'
}
$('#compareCancel').onclick=()=>draftCompare.close()
draftCompare.onclose=()=>{$('#localDraft').textContent=$('#savedDraft').textContent=''}
$('#compareDrafts').onclick=async()=>{
 const thread=id
 if(!draftConflicts.has(thread)||input.readOnly||switching||submitting)return
 await saveDraft()
 if(id!==thread||!draftConflicts.has(thread)||draftCompare.open)return
 const current=JSON.parse(draftValues.get(thread)||'null')
 const saved=draftConflicts.get(thread)
 $('#localDraft').textContent=describeDraft(current)+(attachments.some(f=>f.image)?'\n\n另含仅在当前窗口可用的粘贴图片':'')
 $('#savedDraft').textContent=describeDraft(saved.draft)
 $('#keepLocal').textContent=current?'保存本窗口版本':'删除已保存版本'
 const resolve=async useLocal=>{
   if(id!==thread||switching||submitting||input.readOnly){draftCompare.close();return}
   draftCompare.close()
   if(!useLocal){
     let fresh
     try{fresh=await rpc('draftRead',{id:thread})}catch(e){warn(e.message);return}
     if(id!==thread||switching||submitting||input.readOnly||draftConflicts.get(thread)!==saved||
       JSON.stringify(current)!==draftValues.get(thread))return
     if(fresh.version!==saved.version){
       draftConflicts.set(thread,fresh)
       warn('已保存的草稿再次变化，请重新比较。')
       return
     }
   }
   draftConflicts.delete(thread)
   draftVersions.set(thread,saved.version)
   draftValues.set(thread,JSON.stringify(saved.draft))
   showDraftConflict()
   if(useLocal)await saveDraft()
   else{
     const draft=saved.draft
     input.value=draft?.text||''
     attachments=draft?.files||[]
     replyQuotes=draft?.quotes||[]
     draftPlan=!!draft?.plan
     if(!id&&draft?.cwd)setCwd(draft.cwd)
     renderAttachments()
     fitDraft()
     renderSlashCommands()
     lamp()
   }
   if(id===thread)input.focus()
 }
 $('#loadSaved').onclick=()=>resolve(false)
 $('#keepLocal').onclick=()=>resolve(true)
 draftCompare.showModal()
}
function toggleSidebar(){
 body.classList.toggle(compactWindow.matches?'compact-sidebar-open':'closed')
}
compactWindow.addEventListener('change',()=>body.classList.remove('compact-sidebar-open'))
matchMedia('(max-width:760px)').addEventListener('change',e=>{
 if(e.matches)body.classList.remove('compact-sidebar-open')
})
const messageRows=[],processGroups=new Map(),approvalGroups=new Map()
let historyRequest=null,drawnHistory=0,drawnItemsRevision=0,liveDiffDialog
const conversationRail=$('#conversationRail'),conversationPreview=$('#conversationPreview'),backToBottom=$('#backToBottom')
let conversationStops=[]
let currentConversationTick=null,previewTick=null,tabbedConversationTick=null
const navigationMotion=matchMedia('(prefers-reduced-motion:reduce)')
let navigationAudioStartedAt=null,navigationAudioLastHeardAt=0
function clearNavigationAudio(){
 if(navigationAudioStartedAt===null)return
 navigationAudioStartedAt=null
 conversationRail.removeAttribute('data-audio')
 for(const tick of conversationRail.children)tick.style.removeProperty('--audio-strength')
}
async function sampleNavigationAudio(){
 let delay=60
 try{
   if(document.hidden||conversationRail.hidden||navigationMotion.matches||!window.mossNativeWindow){
     clearNavigationAudio()
     delay=500
     return
   }
   const result=await window.mossNativeWindow('audio',{op:'audioPeak'})
   if(document.hidden||conversationRail.hidden||navigationMotion.matches){clearNavigationAudio();return}
   const now=performance.now()
   if(Number.isFinite(result.peak)&&result.peak>=.001){
     navigationAudioLastHeardAt=now
     navigationAudioStartedAt??=now
   }
   // Keep the wave moving across short gaps in the output.
   if(navigationAudioStartedAt===null||now-navigationAudioLastHeardAt>=360){
     clearNavigationAudio()
     return
   }
   const time=(now-navigationAudioStartedAt)/1000
   const rippleMix=.5+.5*Math.sin(time*.9)
   const ripplePhase=.7*Math.sin(time*1.2)
   for(const tick of conversationRail.children){
     const index=Number(tick.dataset.index)
     const swell=.5+.5*Math.sin(index*.65-time*3)
     const ripple=.5+.5*Math.sin(index*1.06+time*4.1+ripplePhase)
     const drift=.5+.5*Math.sin(index*.37+time*1.9)
     const strength=.18+2.05*(swell*(1-rippleMix)+ripple*rippleMix)+.55*drift
     tick.style.setProperty('--audio-strength',strength.toFixed(3))
   }
   conversationRail.setAttribute('data-audio','')
 }catch{
   clearNavigationAudio()
   delay=2000
 }finally{setTimeout(sampleNavigationAudio,delay)}
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)clearNavigationAudio()})
navigationMotion.addEventListener('change',clearNavigationAudio)
sampleNavigationAudio()
function conversationScrollRange(){return Math.max(0,article.scrollHeight-article.clientHeight)}
function keepConversationTickVisible(tick){
 const top=tick.offsetTop
 const bottom=top+tick.offsetHeight
 if(top<conversationRail.scrollTop)conversationRail.scrollTop=top
 else if(bottom>conversationRail.scrollTop+conversationRail.clientHeight){
   conversationRail.scrollTop=bottom-conversationRail.clientHeight
 }
}
function setConversationTabStop(tick){
 if(tabbedConversationTick)tabbedConversationTick.tabIndex=-1
 if(tick)tick.tabIndex=0
 tabbedConversationTick=tick
}
function updateConversationNavigation(){
 const range=conversationScrollRange()
 const scrollable=article.clientHeight>0&&range>1
 conversationRail.hidden=!scrollable||!conversationStops.length
 backToBottom.hidden=!scrollable||range-article.scrollTop<=160
 const top=article.scrollTop
 const index=conversationRail.hidden?-1:top>=range-1?conversationStops.length-1
   :Math.max(0,conversationStops.findLastIndex(stop=>stop.top<=top+1))
 const current=conversationRail.children[index]||null
 if(current===currentConversationTick)return
 currentConversationTick?.removeAttribute('aria-current')
 current?.setAttribute('aria-current','true')
 currentConversationTick=current
 if(!conversationRail.matches(':focus-within'))setConversationTabStop(current)
 if(current&&!conversationRail.matches(':hover,:focus-within'))keepConversationTickVisible(current)
}
function conversationExcerpt(text){
 const line=text.trim().replace(/\s+/g,' ')
 return line.length>240?line.slice(0,240)+'…':line
}
function updateConversationPreview(refresh=false){
 const tick=conversationRail.querySelector('.conversation-tick:hover')||conversationRail.querySelector('.conversation-tick:focus-visible')
 const rail=conversationRail.getBoundingClientRect()
 const box=tick?.getBoundingClientRect()
 const active=!conversationRail.hidden&&box&&box.bottom>rail.top&&box.top<rail.bottom?tick:null
 if(previewTick!==active)previewTick?.removeAttribute('aria-describedby')
 conversationRail.toggleAttribute('data-preview',!!active)
 conversationPreview.hidden=!active
 if(!active){
   if(previewTick)conversationRail.style.removeProperty('--active-tick')
   previewTick=null
   return
 }
 const index=Number(active.dataset.index)
 if(refresh||active!==previewTick){
   const {question,answer}=conversationStops[index]
   const prompt=conversationExcerpt(question.text||'')||
     (question.files?.length?'附件：'+question.files.join('、'):'无文字提问')
   const reply=answer?conversationExcerpt(answer.text):'暂无回答'
   conversationPreview.replaceChildren(make('span','你 · '+prompt,'preview-question'),make('span','Codex · '+reply,'preview-answer'))
   conversationRail.style.setProperty('--active-tick',index)
   active.setAttribute('aria-describedby',conversationPreview.id)
   previewTick=active
 }
 const view=article.parentElement.getBoundingClientRect()
 const height=conversationPreview.offsetHeight
 const center=(box.top+box.bottom)/2-view.top
 conversationPreview.style.top=Math.max(0,Math.min(view.height-height,center-height/2))+'px'
 conversationPreview.style.left=rail.right-view.left+'px'
}
function syncConversationTicks(){
 const count=conversationStops.length
 while(conversationRail.children.length>count)conversationRail.lastElementChild.remove()
 const added=document.createDocumentFragment()
 for(let index=conversationRail.children.length;index<count;index++){
   const tick=make('button',null,'conversation-tick')
   tick.type='button'
   tick.tabIndex=-1
   tick.dataset.index=index
   tick.setAttribute('aria-controls',article.id)
   tick.setAttribute('aria-label',`跳到第 ${index+1} 条提问`)
   tick.style.setProperty('--tick-index',index)
   added.append(tick)
 }
 conversationRail.append(added)
}
function refreshConversationNavigation(){
 const turns=[]
 if(article.clientHeight>0&&conversationScrollRange()>1){
   state.messages.forEach((message,index)=>{
     if(message.role==='user')turns.push({question:message,index})
     else if(message.role==='assistant'&&message.phase!=='commentary'&&message.text?.trim()&&turns.length)turns.at(-1).answer=message
   })
 }
 conversationStops=turns.length>=3?turns:[]
 const viewTop=article.getBoundingClientRect().top-article.scrollTop
 for(const stop of conversationStops)stop.top=Math.round(messageRows[stop.index].getBoundingClientRect().top-viewTop)
 syncConversationTicks()
 updateConversationNavigation()
 updateConversationPreview(true)
}
conversationRail.addEventListener('click',event=>{
 const tick=event.target.closest('.conversation-tick')
 if(!tick)return
 article.scrollTop=conversationStops[Number(tick.dataset.index)].top
 updateConversationNavigation()
})
for(const event of ['pointerover','pointerleave','scroll']){
 conversationRail.addEventListener(event,()=>updateConversationPreview())
}
conversationRail.addEventListener('focusin',event=>{
 setConversationTabStop(event.target)
 updateConversationPreview()
})
conversationRail.addEventListener('focusout',()=>queueMicrotask(()=>updateConversationPreview()))
conversationRail.addEventListener('keydown',event=>{
 const tick=event.target
 const next={ArrowUp:tick.previousElementSibling,ArrowDown:tick.nextElementSibling,
   Home:conversationRail.firstElementChild,End:conversationRail.lastElementChild}[event.key]
 if(!next)return
 event.preventDefault()
 keepConversationTickVisible(next)
 next.focus({preventScroll:true})
})
article.addEventListener('scroll',updateConversationNavigation,{passive:true})
new ResizeObserver(refreshConversationNavigation).observe(article)
backToBottom.addEventListener('click',()=>{
 article.focus({preventScroll:true})
 article.scrollTop=conversationScrollRange()
 updateConversationNavigation()
})
const searchInput=$('#sessionSearch'),searchResults=$('#searchResults'),searchStatus=$('#searchStatus'),searchMatches=$('#searchMatches')
let searchTimer,searchRequest,searchTarget
let cwd='',permission='workspace-write',model='',effort='',attachments=[],browse=null
let selectionRev=0,trackedModel='',trackedEffort=''
function trackModelSelection(){
 if(!model||model===trackedModel&&effort===trackedEffort)return
 const m=modelItem(model)
 if(!m)return
 trackedModel=model
 trackedEffort=effort
 const rev=++selectionRev
 rpc('modelSelection',{model,effort:m.efforts?.length?effort:m.defaultEffort||'',selectionRev:rev})
   .catch(()=>{if(rev===selectionRev)trackedModel=''})
}
let nameSource='email',nameCustom=''
let panelAnchor=null,lastAnchor=null
const PLANS={plus:'Plus',pro:'Pro',prolite:'Pro Lite',team:'Team',business:'Business',enterprise:'Enterprise',edu:'Edu',free:'Free',go:'Go'}
const EFFORTS={none:'无',minimal:'极低',low:'低',medium:'中',high:'高',xhigh:'超高',max:'最大',ultra:'极致',persistent:'持久'}
async function saveName(source,custom=nameCustom){
 try{await rpc('display',{source,custom})}
 catch(e){panel.close();warn('名称保存失败：'+e.message);return}
 nameSource=source;nameCustom=custom;panel.close();draw()
}
function store(k,v){try{localStorage.setItem(k,v)}catch{}}
function readStore(k){try{return localStorage.getItem(k)||''}catch{return ''}}
function make(tag,text,cls=''){
 const el=document.createElement(tag);if(text!=null)el.textContent=text;if(cls)el.className=cls;return el
}
function icon(name,cls=''){const i=make('i','',cls);i.innerHTML=svg(name);return i}
function baseName(p){const s=String(p||'').replace(/[\\/]+$/,'');const parts=s.split(/[\\/]/);return parts[parts.length-1]||String(p||'')}
function samePath(a,b){return String(a||'').replace(/[\\/]+$/,'').toLowerCase()===String(b||'').replace(/[\\/]+$/,'').toLowerCase()}
function pathAbs(p){return /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(String(p||''))}
function joinPath(dir,name){return /[\\/]$/.test(dir)?dir+name:dir+(dir.includes('\\')?'\\':'/')+name}
function permInfo(pid){return state.permissions.find(p=>p.id===pid)||{id:pid,label:pid==='workspace-write'?'工作区可写':pid==='danger-full-access'?'完全访问':'只读模式',hint:''}}
function modelItem(mid){return state.models.find(x=>x.id===mid)}
function modelName(mid){const m=modelItem(mid);return m?m.name:(mid||'Codex')}
function effortLabel(e){return EFFORTS[e]||e||''}
function effortList(mid){const m=modelItem(mid);return m&&m.efforts?m.efforts:[]}
function defaultEffortFor(mid){const m=modelItem(mid);if(!m)return '';return m.defaultEffort||(m.efforts&&m.efforts[0]?m.efforts[0].id:'')}
function planLabel(p){p=String(p||'').toLowerCase();return PLANS[p]||(p?p[0].toUpperCase()+p.slice(1):'')}
function defaultModelId(data){const list=(data&&data.models)||[];const m=list.find(x=>x.isDefault)||list[0];return m?m.id:''}
function nameValue(a,source){
 if(!a)return ''
 if(source==='email')return a.email||''
 if(source==='emailLocal')return a.email?String(a.email).split('@')[0]:''
 if(source==='custom')return nameCustom
 return ''
}
function displayName(){return nameValue(state.account,nameSource)}

$('#choices').innerHTML=skins.map((s,i)=>'<button data-skin-id="'+i+'" title="'+s.name+'  ·  '+(i+1)+'"><span class="thumb" style="background-image:url(../../art/'+s.id+'.png)"></span>'+s.name+'</button>').join('')
function selectSkin(i,preview=false){
 const s=skins[i]
 if(!s)return
 body.dataset.skin=s.id
 ;['base','surface','a','heading'].forEach((k,j)=>document.documentElement.style.setProperty('--'+k,s.c[j]))
 body.style.setProperty('--radius',s.radius+'px')
 $('#wall').style.backgroundImage='url("../../art/'+s.id+'.png")'
 $('#number').textContent='0'+(i+1)+' / 03'
 $('h1').innerHTML=s.title
 if(s.id==='navigator'||s.id==='ueg')$('h1').prepend(bootTheme.emblem(s.id))
 $('#sub').textContent=s.sub
 $('#tag').textContent=s.tag
 $('#serial').textContent='0'+(i+1)+'  /  '+s.code
 $('.mini').innerHTML=s.c.map(c=>'<span style="background:'+c+'" title="'+c+'"></span>').join('')
 all('#choices button').forEach((e,j)=>e.setAttribute('aria-pressed',j===i))
 if(compactWindow.matches)body.classList.remove('compact-sidebar-open')
 if(!preview)bootTheme(s.id)
}
function choose(i){
 selectSkin(i)
 if(online)rpc('skin',{skin:i}).catch(err=>warn(err.message))
 else store('skin',i)
}
function themedConfirm(title,description,accept,details='',timeout=0){
 return new Promise(resolve=>{
   const dialog=make('dialog','','moss-confirm')
   dialog.setAttribute('aria-label',title)
   const cancel=make('button','取消')
   const approve=make('button',accept,'primary')
   const actions=make('div','','confirm-actions')
   const countdown=make('small')
   actions.append(countdown,cancel,approve)
   dialog.append(make('strong',title),make('p',description))
   if(details)dialog.append(make('div',details,'confirm-details'))
   dialog.append(actions)
   body.append(dialog)
   let timer
   if(timeout){
     const end=Date.now()+timeout
     const tick=()=>{
       const seconds=Math.ceil((end-Date.now())/1000)
       countdown.textContent=seconds+' 秒后取消'
       if(seconds<=0)dialog.close()
     }
     timer=setInterval(tick,500)
     tick()
   }
   cancel.onclick=()=>dialog.close()
   approve.onclick=()=>dialog.close('allow')
   dialog.onclose=()=>{
     clearInterval(timer)
     dialog.remove()
     resolve(dialog.returnValue==='allow')
   }
   dialog.showModal()
   cancel.focus()
 })
}
const accessWarning='允许读写本机任意文件并执行命令。'
let accessPrompt=null
function confirmAccess(title,reason,label,fields){
 if(accessPrompt){
   accessPrompt.focus()
   return Promise.resolve(false)
 }
 return new Promise(resolve=>{
   const card=make('section',null,'note awaiting')
   card.id='accessPrompt'
   card.setAttribute('aria-label',title)
   const content=make('div',null,'body')
   renderApproval(content,{approvalInfo:{title,reason,fields}})
   const actions=make('div',null,'approval-actions')
   const cancel=make('button','取消','btn'),approve=make('button',label,'btn primary')
   actions.append(cancel,approve)
   card.append(content,actions)
   const finish=allowed=>{
     if(accessPrompt?.card!==card)return
     accessPrompt=null
     draw()
     if(card.contains(document.activeElement)||document.activeElement===body)input.focus()
     resolve(allowed)
   }
   cancel.onclick=()=>finish(false)
   approve.onclick=()=>finish(true)
   accessPrompt={card,cancel:cancel.onclick,focus:()=>{
     article.scrollTop=article.scrollHeight
     cancel.focus({preventScroll:true})
   }}
   draw()
   accessPrompt.focus()
 })
}
async function takeGrant(fields,queued=false){
 const thread=fields.id,dir=fields.cwd||cwd,epoch=state.accountEpoch
 if(thread!==id||dir!==cwd)throw Error('请核对当前会话和目录。')
 const selected=permission
 // Reviews and queued messages can inherit a previous turn's broader permission.
 if(selected!=='danger-full-access'){
   const task=fields.text?.slice(0,180)||fields.target?.instructions?.slice(0,180)||(fields.target?'代码审查':'执行计划或附件任务')
   const details=[['目录',dir],['任务',task]]
   if(fields.files?.length)details.push(['附件',fields.files.length+' 个'])
   if(!await confirmAccess(queued?'允许这条排队消息使用完全访问？':'允许本轮完全访问？',queued?'当前任务结束后，这条消息可以自动以完全访问启动下一轮。':accessWarning,queued?'确认排队':'允许本轮',details))
     throw Error('本轮完全访问已取消。')
 }
 // Keep the server ticket single-use. Its lifetime starts at submission.
 const result=await rpc('authorizeFullAccess',{id:thread,cwd:dir,confirm:true})
 if(thread!==id||dir!==cwd||epoch!==state.accountEpoch||selected!==permission)throw Error('当前会话、目录或权限已变化，请重新确认。')
 return result.token
}
async function rpc(action,fields={},cancel){
 if((['send','review','planExecute'].includes(action)||action==='queue'&&['start','add'].includes(fields.operation))&&(fields.expectedPermission??fields.permission)==='danger-full-access'){
   fields={...fields,grant:await takeGrant(fields,action==='queue'&&fields.operation==='add')}
 }
 if(globalThis.mossNativeWindow && (action==='window'||action==='dropFiles'))
   return globalThis.mossNativeWindow(action,fields)
 let ms=8000
 if(['tokenUsage','search','resume','goal','threadAttachment','olderHistory','olderItems','skills','mcp'].includes(action))ms=140000
 if(['send','planExecute','queue','review','answer','plugins','apps','settingsAction','preferences'].includes(action))ms=240000
 if(['stop','steer','accountUsage','compact','approval'].includes(action))ms=48000
 if(action==='browse')ms=20000
 if(['terminal','readerSync','threads','memory','remote','maintenance','library','background'].includes(action))ms=145000
 const timeout=AbortSignal.timeout(ms)
 const headers={'Content-Type':'application/json','X-Moss':token}
 if(action==='previewSave'||action==='previewFormat')headers['X-Moss-Editor']='1'
 const response=await fetch('/rpc',{method:'POST',headers,body:JSON.stringify({action,...fields}),signal:cancel?AbortSignal.any([cancel,timeout]):timeout})
 let data
 try{data=await response.json()}catch{throw Error('未能读取本机服务的响应，请先核对任务状态。')}
 if(!response.ok)throw Error(data?.error||'本机服务不可用，请从 MOSS.exe 重新打开。')
 return data
}
function libraryRequest(operation,params={},signal){
 return rpc('library',{...params,operation,accountEpoch:state.accountEpoch||0},signal)
}
let noticeTimer
function warn(message=''){
 clearTimeout(noticeTimer)
 const el=$('#notice')
 el.hidden=!message
 el.textContent=message
 if(message)noticeTimer=setTimeout(warn,6000)
}

function searchExcerpt(text,keyword){
 const excerpt=make('span','','excerpt'),lower=text.toLowerCase(),needle=keyword.toLowerCase()
 let start=0,offset=lower.indexOf(needle)
 while(offset>=0){
   excerpt.append(text.slice(start,offset),make('mark',text.slice(offset,offset+keyword.length)))
   start=offset+keyword.length
   offset=lower.indexOf(needle,start)
 }
 excerpt.append(text.slice(start))
 return excerpt
}
function searchResult(hit,keyword){
 const result=make('button','','search-match')
 const kind={title:'会话标题',user:'你的消息',assistant:'Codex 回复',message:'会话消息',file:'文件'}[hit.kind]
 result.type='button'
 result.append(make('strong',hit.title),make('small',[kind,cwdLabel(hit.cwd,hit),hit.archived?'已归档':''].filter(Boolean).join(' · ')),searchExcerpt(hit.text,keyword))
 result.title=hit.text
 result.onclick=async()=>{
   if(!await openThread(hit.id,hit.archived,true))return
   searchTarget={hit,keyword}
   revealSearchTarget()
 }
 result.oncontextmenu=event=>showContextMenu(event,result,hit,()=>editName(result,hit))
 return result
}
function revealSearchTarget(){
 if(!searchTarget||searchTarget.hit.id!==id||rev<0)return
 const {hit,keyword,find}=searchTarget
 article.querySelector('.search-target')?.classList.remove('search-target')
 if(hit.kind==='title'){searchTarget=null;return}
 const inTurn=m=>!hit.turnId||m.turnId===hit.turnId
 let index=hit.itemId?state.messages.findIndex(m=>inTurn(m)&&m.itemId===hit.itemId):-1
 if(index<0&&!hit.itemId){
   index=state.messages.findLastIndex(m=>inTurn(m)&&m.text?.replace(/\s+/g,' ').toLowerCase().includes(keyword.toLowerCase()))
 }
 const foundTurn=hit.turnId&&state.messages.some(inTurn)
 if(index<0&&foundTurn){
   if(state.messages.some(m=>inTurn(m)&&m.role==='history')){
     void loadOlderItems(hit.turnId)
     return
   }
   index=state.messages.findIndex(inTurn)
 }
 if(index<0&&hit.kind==='job'){
   const partial=state.messages.findLast(m=>m.role==='history'&&m.turnId)
   if(partial){void loadOlderItems(partial.turnId);return}
 }
 if(index<0&&state.historyMore){
   void loadOlderHistory()
   return
 }
 searchTarget=null
 if(index<0&&(hit.kind==='user'||hit.kind==='assistant')){
   index=state.messages.findLastIndex(m=>m.role===hit.kind&&m.text?.replace(/\s+/g,' ').toLowerCase().includes(keyword.toLowerCase()))
 }
 const row=messageRows[index]
 if(!row){
   if(hit.kind==='job')warn('暂时找不到这项任务的命令记录。')
   return
 }
 if(hit.kind==='job'){
   const detail=row.querySelector('.command-activity')
   if(detail)detail.open=true
 }
 const group=row.closest('.turn-process')
 if(group)group.open=true
 row.classList.add('search-target')
 if(!find)article.focus({preventScroll:true})
 row.scrollIntoView({block:'center'})
 if(find)window.mossReading?.highlight(row,keyword,hit.occurrence)
}
async function streamRpc(action,fields,signal,receive){
 const response=await fetch('/rpc',{method:'POST',headers:{'Content-Type':'application/json','X-Moss':token},
   body:JSON.stringify({action,...fields}),signal})
 if(!response.ok||!response.body)throw Error('无法连接本机服务。')
 const reader=response.body.pipeThrough(new TextDecoderStream()).getReader()
 let buffer=''
 try{
   while(true){
     const {value,done}=await reader.read()
     if(done||signal.aborted)return
     const lines=(buffer+value).split('\n')
     buffer=lines.pop()
     for(const line of lines){
       if(!line)continue
       const page=JSON.parse(line)
       if(page.error)throw Error(page.error)
       receive(page)
     }
   }
 }finally{await reader.cancel().catch(()=>{})}
}
async function streamMatches(keyword,signal){
 let complete=false
 await streamRpc('searchStream',{keyword},AbortSignal.any([signal,AbortSignal.timeout(140000)]),page=>{
   const count=page.matches.length
   complete=!page.partial
   searchMatches.replaceChildren(...page.matches.map(hit=>searchResult(hit,keyword)))
   searchStatus.textContent=page.partial?'搜索中 · 已找到 '+count+' 条':
     page.limited?'显示前 '+count+' 条结果':count?'找到 '+count+' 条结果':'没有找到匹配结果'
 })
 if(!complete)throw Error('搜索中断。')
}
async function runSearch(keyword,signal){
 if(window.mossWorkspace?.active())return window.mossWorkspace.search(keyword,signal)
 const filesOnly=$('#searchFiles').getAttribute('aria-pressed')==='true'
 if(state.nativeSearch&&!filesOnly){
   try{return await streamMatches(keyword,signal)}
   catch{
     if(signal.aborted)return
     searchMatches.replaceChildren()
     searchStatus.textContent='正在逐页搜索会话…'
   }
 }
 let scanned=0,total=0,unavailable=0
 try{
   for(const archived of [false,true]){
     let cursor=null
     const cursors=new Set()
     do{
       const page=await rpc('search',{keyword,cursor,archived,filesOnly},signal)
       if(signal.aborted)return
       if(page.nextCursor&&(typeof page.nextCursor!=='string'||cursors.has(page.nextCursor)))throw Error('无法继续读取会话列表。')
       cursor=page.nextCursor
       if(cursor)cursors.add(cursor)
       scanned+=page.scanned;total+=page.total;unavailable+=page.unavailable
       const remaining=100-searchMatches.childElementCount
       searchMatches.append(...page.matches.slice(0,remaining).map(hit=>searchResult(hit,keyword)))
       searchStatus.textContent=`已搜索 ${scanned} 个会话，找到 ${total} 条…`
     }while(cursor)
   }
   const count=searchMatches.childElementCount
   const summary=total>count?`找到 ${total} 条，显示前 ${count} 条`:total?`找到 ${total} 条结果`:'没有找到匹配结果'
   searchStatus.textContent=summary+(unavailable?` · ${unavailable} 个会话无法读取`:'')
 }catch(e){
   if(!signal.aborted)searchStatus.textContent=`搜索未完成 · ${e.message}`
 }
}
function queueSearch(delay=200){
 clearTimeout(searchTimer)
 searchRequest?.abort()
 searchTarget=null
 const local=window.mossWorkspace?.active()
 const keyword=local?searchInput.value:searchInput.value.trim().replace(/\s+/g,' ')
 const visible=!!keyword||local
 $('#quickFile').hidden=!!visible
 $('#searchClear').hidden=!visible
 $('#sessionLists').hidden=!!visible
 searchResults.hidden=!visible
 searchMatches.replaceChildren()
 searchMatches.scrollTop=0
 window.mossWorkspace?.resetResults()
 if(!keyword.trim()){
   searchStatus.textContent=local?'输入关键词开始搜索':''
   return
 }
 if(!online){searchStatus.textContent='请从 MOSS.exe 启动以使用搜索。';return}
 searchStatus.textContent=local?'正在检索工作区…':'正在搜索会话…'
 searchRequest=new AbortController()
 const {signal}=searchRequest
 searchTimer=setTimeout(()=>runSearch(keyword,signal),delay)
}
function clearSearch(){
 searchInput.value=''
 window.mossWorkspace?.selectScope('messages')
 queueSearch()
 searchInput.focus()
}
searchInput.addEventListener('input',e=>{if(!e.isComposing)queueSearch()})
searchInput.addEventListener('compositionend',()=>queueSearch())
searchInput.addEventListener('keydown',e=>{
 if(e.isComposing||e.keyCode===229)return
 if(e.key==='Escape'){e.preventDefault();clearSearch();return}
 if(window.mossWorkspace?.navigate(e))return
 if(e.key==='Enter'){e.preventDefault();queueSearch(0)}
})
$('#searchClear').onclick=clearSearch
for(const button of all('.search-sources button'))button.onclick=()=>{
 window.mossWorkspace.selectScope(button.dataset.scope)
 queueSearch(0)
 searchInput.focus()
}

let winFrameless=false,winMaxed=false
function setMaxed(on){
 if(winMaxed===!!on)return
 winMaxed=!!on
 body.classList.toggle('maxed',winMaxed)
 const b=$('#winMax');if(!b)return
 b.title=winMaxed?'还原':'最大化';b.setAttribute('aria-label',b.title)
 const i=b.querySelector('i');if(i){const name=winMaxed?'winRestore':'winMax';i.dataset.icon=name;i.innerHTML=svg(name)}
}
let clipTimer
function syncFrame(){
 clearTimeout(clipTimer)
 if(!winFrameless)return
 clipTimer=setTimeout(()=>{
   if(outerHeight>0&&innerWidth>0){
     const ratio=innerHeight/innerWidth
     rpc('window',{op:'clip',ratio}).then(r=>setMaxed(r.max)).catch(e=>warn(e.message))
   }
 },100)
}
addEventListener('resize',syncFrame)
addEventListener('focus',syncFrame)
function setFrameless(on){
 if(winFrameless===on)return
 winFrameless=!!on;syncFrame()
 body.classList.toggle('frameless',winFrameless)
 if(winFrameless)rpc('window',{op:'info'}).then(r=>setMaxed(!!r.max)).catch(()=>{})
}
let windowPointer=null,captionPress=null
function beginWindowGesture(e,edge){
 if(e.pointerType==='mouse'||!e.pointerType){
  rpc('window',{op:'gesture',edge}).catch(err=>warn(err.message))
  return
 }
 if(!e.isPrimary||windowPointer)return
 e.currentTarget.setPointerCapture(e.pointerId)
 const pointer={id:e.pointerId,edge,x:e.screenX,y:e.screenY,scale:window.devicePixelRatio||1}
 windowPointer=pointer
 rpc('window',{op:'info'}).then(({x,y,w,h})=>{
  pointer.start={x,y,w,h}
  updateWindowPointer(pointer)
 }).catch(err=>{if(windowPointer===pointer)windowPointer=null;warn(err.message)})
}
function updateWindowPointer(pointer){
 if(windowPointer!==pointer||!pointer.start||!pointer.pending||pointer.busy)return
 const delta=pointer.pending
 pointer.pending=null
 pointer.busy=true
 rpc('window',{op:'pointerBounds',edge:pointer.edge,...pointer.start,...delta})
  .catch(err=>warn(err.message)).finally(()=>{
   pointer.busy=false
   updateWindowPointer(pointer)
  })
}
function beginDrag(e){
 if(!winFrameless||e.button!==0)return
 if(e.target.closest('button,input,textarea,a,select,label,[data-action]'))return
 if(e.pointerType==='mouse'||!e.pointerType){
  captionPress={id:e.pointerId,x:e.screenX,y:e.screenY}
 }else if(!winMaxed)beginWindowGesture(e,'move')
}
function beginResize(e){
 if(!winFrameless||winMaxed||e.button!==0)return
 const edge=e.currentTarget.dataset.edge
 if(!edge)return
 e.preventDefault();e.stopPropagation()
 beginWindowGesture(e,edge)
}

function fmtTok(n){
 if(n==null||!Number.isFinite(n))return'—'
 if(n>=1e6)return(n>=1e7?Math.round(n/1e6):Math.round(n/1e5)/10)+'M'
 if(n>=1000)return(n>=1e5?Math.round(n/1000):Math.round(n/100)/10)+'k'
 return String(Math.round(n))
}
function fmtCountdown(sec){
 if(!sec)return''
 const diff=Math.max(0,Math.round(sec-Date.now()/1000))
 if(diff<=0)return'即将重置'
 const d=Math.floor(diff/86400),h=Math.floor((diff%86400)/3600),m=Math.floor((diff%3600)/60)
 if(d>0)return d+'d'+h+'h'
 if(h>0)return h+'h'+m+'m'
 return Math.max(1,m)+'m'
}
function quotaWindows(){
 return (state.limits?.windows||[]).map((window,index,windows)=>{
   const mins=window.windowMins
   if(mins===10080)return {...window,shortLabel:'周',label:'周额度'}
   if(mins==null){
     const label=windows.length===1?'额度':'额度 '+(index+1)
     return {...window,shortLabel:label,label}
   }
   const [unit,shortUnit,labelUnit]=[[1440,'d','天'],[60,'h','小时'],[1,'m','分钟']].find(([unit])=>mins%unit===0)
   return {...window,shortLabel:mins/unit+shortUnit,label:mins/unit+' '+labelUnit}
 })
}
function quotaBadge(quotas){
 const low=Math.min(...quotas.map(quota=>quota.remaining))
 if(low>=60)return{text:'充裕',cls:'ok'}
 if(low>=25)return{text:'正常',cls:'mid'}
 if(low>0)return{text:'偏紧',cls:'warn'}
 return{text:'耗尽',cls:'empty'}
}
const usageCard=$('#usageCard')
const routeTip=$('#routeTip')
let usageHideTimer=0
function routeFingerprint(route){
 const {provider,model,returnedModel,serviceTier,effort,rerouted,verifications}=route
 const slug=returnedModel||model||'—'
 const parts=[provider?provider+'/'+slug:slug]
 if(rerouted?.from)parts.push('来自 '+rerouted.from+(rerouted.reason?' ('+rerouted.reason+')':''))
 if(serviceTier)parts.push('tier:'+serviceTier)
 if(effort)parts.push('effort:'+effort)
 if(verifications?.length)parts.push(verifications.join(','))
 return parts.join(' · ')
}
function hideRouteTip(){if(routeTip)routeTip.hidden=true}
function showRouteTip(anchor,text){
 if(!routeTip||!anchor||!text)return
 routeTip.textContent=text
 routeTip.hidden=false
 const r=anchor.getBoundingClientRect(),tw=routeTip.offsetWidth,th=routeTip.offsetHeight
 const left=Math.max(12,Math.min(window.innerWidth-tw-12,r.left))
 const top=r.top-th-8>=12?r.top-th-8:Math.min(window.innerHeight-th-12,r.bottom+8)
 routeTip.style.left=left+'px'
 routeTip.style.top=top+'px'
}
function syncRouteOverflow(){
 const row=usageCard&&usageCard.querySelector('.uc-model-id')
 const txt=row&&row.querySelector('.uc-route-text')
 if(!row||!txt)return
 const over=txt.scrollWidth>txt.clientWidth+1
 row.classList.toggle('is-overflow',over)
 if(!over)hideRouteTip()
}
function renderUsageCard(){
 if(!usageCard)return
 const u=state.usage
 const ctxRaw=u&&u.contextPct!=null?Math.max(0,Math.min(100,u.contextPct)):null
 const ctxPct=ctxRaw==null?null:Math.round(ctxRaw)
 const ctxRem=ctxPct==null?null:Math.max(0,100-ctxPct)
 const win=u&&u.contextWindow?u.contextWindow:null
 const totalTok=u&&u.totalTokens!=null?u.totalTokens:null
 const rateNum=u&&u.rate!=null?u.rate.toFixed(1):'—'
 const ttftNum=u&&u.ttftSec!=null?u.ttftSec.toFixed(2):'—'
 const cacheHit=u&&u.cacheHit!=null?u.cacheHit.toFixed(1)+'%':'—'
 const cacheAvg=u&&u.cacheAvg!=null?'均值 '+Math.round(u.cacheAvg)+'%':''
 const route=id&&state.meta?.id===id?state.meta.lastRoute:null
 const mid=route?.returnedModel||route?.model
 const mTitle=mid?(route.returnedModel?'上一轮 · ':'上一轮配置 · ')+modelName(mid):'暂无上一轮模型记录'
 const effText=route?.effort?effortLabel(route.effort):''
 const cachedTok=u&&u.cachedTokens!=null?u.cachedTokens:0
 const uncachedTok=u&&u.inputTokens!=null?Math.max(0,u.inputTokens-cachedTok):0
 const outTok=u&&u.outputTokens!=null?u.outputTokens:0
 const denom=win||Math.max(1,cachedTok+uncachedTok+outTok)
 const segPct=v=>win?Math.min(100,v/denom*100):0
 const pCache=segPct(cachedTok),pIn=segPct(uncachedTok),pOut=segPct(outTok)
 const scaleBase=win||512000
 const ticks=[.75,.5,.25].map(f=>fmtTok(scaleBase*f))
 const quotas=quotaWindows()

 usageCard.replaceChildren()
 // 左侧：黑曜棱镜实体试管
 const left=make('div','','uc-left')
 const lHead=make('div','','uc-left-head')
 lHead.append(make('span','CTX'),make('strong',ctxPct==null?'—':ctxPct+'%'))
 const tWrap=make('div','','uc-tube-wrap')
 const tube=make('div','','uc-tube')
 const tInner=make('div','','uc-tube-inner')
 const liq=make('div','','uc-liquid'+(ctxRaw>0?' has-fill':''))
 liq.style.setProperty('--pct',String(ctxRaw||0))
 liq.append(make('span','','uc-meniscus'))
 for(let i=1;i<=10;i++)liq.append(make('span','','uc-bubble b'+i))
 tInner.append(liq)
 tube.append(tInner)
 const scale=make('div','','uc-scale')
 const activeTick=ctxRaw!=null&&ctxRaw>0?[75,50,25].reduce((best,p)=>Math.abs(ctxRaw-p)<Math.abs(ctxRaw-best)?p:best,25):null
 for(const pct of [87.5,75,62.5,50,37.5,25,12.5]){
   const major=pct%25===0
   const sp=make('span',major?fmtTok(scaleBase*(pct/100)):'',major?(activeTick===pct?'active':''):'minor')
   sp.style.top=(100-pct)+'%'
   scale.append(sp)
 }
 tWrap.append(tube,scale)
 const lFoot=make('div','','uc-left-foot')
 lFoot.append(document.createTextNode(rateNum),make('em','tok/s'))
 left.append(lHead,tWrap,lFoot)

 // 右侧：上下文分布 + 指标 + 额度
 const right=make('div','','uc-right')
 const head=make('div','','uc-head')
 head.append(make('span','上下文窗口','uc-title'))

 const hero=make('div','','uc-hero')
 const heroLeft=make('div','')
 heroLeft.append(make('span',ctxPct==null?'—':ctxPct+'%','uc-pct'),make('span',ctxPct==null?'暂无本轮上下文数据':'已用 · '+ctxRem+'% 剩余','uc-pct-sub'))
 hero.append(heroLeft,make('span',totalTok!=null&&win?fmtTok(totalTok)+' / '+fmtTok(win):win?'— / '+fmtTok(win):'—','uc-tokens'))

 const mod=make('div','','uc-model')
 const mTop=make('div','','uc-model-top')
 mTop.append(make('b',''),make('span',mTitle+(effText?' ('+effText+')':'')))
 const fpText=route?routeFingerprint(route):""
 const mId=make('div','','uc-model-id')
 const fpEl=make('span',fpText,'uc-route-text')
 mId.append(make('span','⚡','uc-bolt'),fpEl)
 mId.addEventListener('mouseenter',()=>{if(fpEl.scrollWidth>fpEl.clientWidth+1)showRouteTip(mId,fpText)})
 mId.addEventListener('mouseleave',hideRouteTip)
 mod.append(mTop)
 if(route)mod.append(mId)

 const bar=make('div','','uc-seg-bar')
 const s1=make('span','','uc-seg s-cache');s1.style.width=pCache.toFixed(2)+'%'
 const s2=make('span','','uc-seg s-in');s2.style.width=pIn.toFixed(2)+'%'
 const s3=make('span','','uc-seg s-out');s3.style.width=pOut.toFixed(2)+'%'
 bar.append(s1,s2,s3,make('span','','uc-seg-mark'))

 const legend=make('div','','uc-legend')
 const leg=(cls,label,val)=>{const s=make('span','');s.title=label+'：'+fmtTok(val);s.append(make('b','',cls),document.createTextNode(label));return s}
 legend.append(leg('s-cache','缓存',cachedTok),leg('s-in','输入',uncachedTok),leg('s-out','输出',outTok))

 const metrics=make('div','','uc-metrics')
 const mCell=(label,val,unit)=>{
   const c=make('div','','uc-metric')
   const v=make('div','','uc-mval')
   v.append(make('strong',val))
   if(unit)v.append(make('em',unit))
   c.append(make('label',label),v)
   return c
 }
 metrics.append(mCell('速率',rateNum,'tok/s'),mCell('首字',ttftNum,'s'),mCell('缓存 · 单轮',cacheHit,cacheAvg))

 right.append(head,hero,mod,bar,legend,metrics)
 if(quotas.length){
   const plan=planLabel(state.limits.planType)
   const badge=quotaBadge(quotas)
   const qHead=make('div','','uc-quota-head')
   qHead.append(make('strong',plan?'Codex · '+plan:'Codex'),make('span',badge.text,'uc-badge '+badge.cls))
   const qRows=make('div','','uc-quota-rows')
   for(const {label,remaining,resetsAt} of quotas){
     const row=make('div','','uc-qrow')
     const rem=Math.round(remaining)+'%'
     const track=make('div','','uc-qtrack')
     const fill=make('div','','uc-qfill');fill.style.width=rem
     track.append(fill)
     const val=make('span',rem,'uc-qval')
     const cd=fmtCountdown(resetsAt)
     if(cd)val.append(make('em',' · '+cd))
     row.append(make('span',label),track,val)
     qRows.append(row)
   }
   right.append(make('hr','','uc-divider'),qHead,qRows)
 }
 usageCard.append(left,right)
}
function positionUsageCard(){
 const anchor=$('#usage')
 if(!usageCard||!anchor||usageCard.hidden)return
 const r=anchor.getBoundingClientRect(),cw=usageCard.offsetWidth,ch=usageCard.offsetHeight
 const left=Math.max(12,Math.min(window.innerWidth-cw-12,r.right-cw))
 const top=Math.max(12,r.top-ch-10)
 usageCard.style.left=left+'px'
 usageCard.style.top=top+'px'
 syncRouteOverflow()
}
function showUsageCard(){
 clearTimeout(usageHideTimer)
 renderUsageCard()
 usageCard.hidden=false
 positionUsageCard()
}
function hideUsageCard(immediate){
 clearTimeout(usageHideTimer)
 if(immediate){hideRouteTip();if(usageCard)usageCard.hidden=true;return}
 usageHideTimer=setTimeout(()=>{hideRouteTip();if(usageCard)usageCard.hidden=true},140)
}
if(usageCard){
 const uBox=$('#usage')
 uBox.addEventListener('mouseenter',showUsageCard)
 uBox.addEventListener('mouseleave',()=>hideUsageCard(false))
 usageCard.addEventListener('mouseenter',()=>clearTimeout(usageHideTimer))
 usageCard.addEventListener('mouseleave',()=>hideUsageCard(false))
 addEventListener('resize',positionUsageCard)
}
function ringSvg(pct){
 const r=6.4,c=2*Math.PI*r,v=pct==null?0:Math.max(0,Math.min(100,pct))
 const ns='http://www.w3.org/2000/svg'
 const svg=document.createElementNS(ns,'svg')
 svg.setAttribute('viewBox','0 0 18 18');svg.setAttribute('width','14');svg.setAttribute('height','14');svg.setAttribute('aria-hidden','true')
 const bg=document.createElementNS(ns,'circle')
 for(const [el,off,cls] of [[bg,0,'ring-bg'],[document.createElementNS(ns,'circle'),c*(1-v/100),'ring-fg']]){
   el.setAttribute('cx','9');el.setAttribute('cy','9');el.setAttribute('r',String(r));el.setAttribute('fill','none')
   el.setAttribute('stroke-width','2.2');el.setAttribute('stroke-dasharray',String(c));el.setAttribute('stroke-dashoffset',String(off))
   if(cls==='ring-fg'){el.setAttribute('stroke-linecap','round');el.setAttribute('transform','rotate(-90 9 9)')}
   el.setAttribute('class',cls)
   svg.append(el)
 }
 return svg
}
function sepDot(){return make('span','·','sep')}
function renderUsage(){
 const box=$('#usage');box.replaceChildren()
 const u=state.usage
 const rate=u&&u.rate!=null?(u.rate<10?u.rate.toFixed(1):String(Math.round(u.rate))):'—'
 const cache=u&&u.cacheHit!=null?Math.round(u.cacheHit)+'%':'—'
 const ctxPct=u&&u.contextPct!=null?Math.round(u.contextPct):null
 const add=(node)=>{if(box.children.length)box.append(sepDot());box.append(node)}
 const stat=(label,val)=>{const s=make('span','','u');s.append(make('em',label),make('b',val));return s}
 for(const {shortLabel,remaining} of quotaWindows())add(stat(shortLabel,Math.round(remaining)+'%'))
 const rateEl=make('span','','u')
 rateEl.title='按服务端输出 token 数和本机收到的流式增量时间估算'
 rateEl.append(make('b',rate),make('em','tok/s'))
 add(rateEl)
 add(stat('缓存',cache))
 const ctx=make('span','','u ctx')
 ctx.append(ringSvg(ctxPct),make('b',ctxPct==null?'—':ctxPct+'%'))
 add(ctx)
 if(usageCard&&!usageCard.hidden){renderUsageCard();positionUsageCard()}
}
function drawAccount(){
 const a=state.account
 const name=displayName()
 profileEl.title=(nameSource==='email'&&a?.email?a.email+' · ':'')+'点击选择显示名称来源'
 $('#avatar').textContent=name?name.trim().slice(0,1):'?'
 $('#userName').textContent=name||(a?'未选择名称':'未登录')
 $('#account').textContent=a&&a.type==='chatgpt'&&a.planType?planLabel(a.planType):a&&a.type==='apiKey'?'API':(state.ready?'已连接':'离线')
 const hello=$('#hello');hello.replaceChildren()
 if(name)hello.append(make('b',name))
 hello.append(document.createTextNode(name?'，今天要做什么？':'今天要做什么？'))
}
function lamp(){
 window.mossVoice?.sync()
 window.mossPreview?.syncPlanAction()
 const key=state.state==='execute'?'execute':state.state==='think'?'think':'wait'
 body.dataset.phase=key
 $('#status').textContent=!state.ready?'未连接':state.reviewing?'审查中':({wait:'等待输入',execute:'执行中',think:'思考中'})[key]
 syncDraftActions()
 $('#access span').textContent=permInfo(permission).label
 $('#access').classList.toggle('full-access',permission==='danger-full-access')
 const activeMeta=id&&state.meta&&state.meta.id===id?state.meta:null
 const activeMid=model||(activeMeta&&activeMeta.model)||''
 $('#modelName').textContent=modelName(activeMid)
 const eff=effort||(activeMeta&&activeMeta.effort)||''
 const emEl=$('#modelEffort');emEl.textContent=eff?effortLabel(eff):'';emEl.hidden=!eff
 emEl.dataset.effort=eff
 const connText=!online?'未连接':({connecting:'连接中',connected:'已连接',login:'待登录',failed:'连接失败',disconnected:'未连接'})[state.conn]||(state.ready?'已连接':'未连接')
 const connEl=$('#connection');connEl.textContent=connText
 const connWrap=connEl.parentElement
 if(connWrap){connWrap.dataset.conn=connText;connWrap.title=state.note||connText}
 $('#server').textContent=state.ready?state.version:online?state.note||'正在连接…':'运行 MOSS.exe 连接 Codex'
 renderUsage()
}
function projectName(p){return state.aliases?.[p.replace(/[\\/]+$/,'').toLowerCase()]||baseName(p)}
function isStandaloneCwd(p,thread){
 return !p||samePath(p,state.work)||!!(thread?.projectless&&samePath(p,thread.cwd))
}
function cwdLabel(p,thread){return isStandaloneCwd(p,thread)?'不在项目':projectName(p)}
function drawBars(){
 const active=id&&state.meta&&state.meta.id===id?state.meta:null
 const ctx=(active&&active.cwd)||cwd||''
 const dir=cwd||state.work||''
 $('#dirLabel').textContent=cwdLabel(dir,active)
 $('#dirBtn').title='新对话的项目目录：'+dir+'（点击选择 Codex 项目或浏览其他目录）'
 $('#project').textContent=ctx?cwdLabel(ctx,active):'工作区'
 $('#project').title=ctx||''
 window.mossPreview?.setProject(ctx)
 window.mossWorkspace?.sync()
 $('#thread').textContent=active?active.title:'新对话'
}
function projectGroups(rows){
 const threads=rows||[...(state.threads||[])]
 const meta=!rows&&id&&state.meta&&state.meta.id===id?state.meta:null
 if(meta&&!meta.archived&&!threads.some(t=>t.id===id))threads.unshift(meta)
 const map=new Map(),standalone=[]
 for(const t of threads){
   const c=t.cwd||''
   if(isStandaloneCwd(c,t)){standalone.push(t);continue}
   const key=String(c).replace(/[\\/]+$/,'').toLowerCase()
   let g=map.get(key)
   if(!g){g={path:c,name:projectName(c),threads:[]};map.set(key,g)}
   g.threads.push(t)
 }
 return {projects:[...map.values()],standalone}
}
function sideItem(button,item){
 const row=make('div','','side-item'),edit=make('button','','rename')
 const project=!!item.path,label=project?'重命名项目':'重命名会话'
 const current=project?item.name:item.title
 edit.type='button';edit.append(icon('pencil'));edit.title=label
 edit.setAttribute('aria-label',label+' '+current)
 row.append(button)
 if(project){
   const add=make('button','','project-new')
   add.type='button';add.append(icon('plus'))
   add.title='在「'+current+'」中新建对话'
   add.setAttribute('aria-label',add.title)
   add.onclick=()=>newConversation(item.path)
   row.append(add)
 }
 row.append(edit)
 edit.onclick=()=>editName(edit,item)
 button.oncontextmenu=event=>showContextMenu(event,button,item,edit.onclick)
 return row
}
function editName(anchor,item){
 const project=!!item.path
 const label=project?'重命名项目':'重命名会话'
 const current=project?item.name:item.title
   modal('',anchor)
   $('#head').textContent=label
   const form=make('form','','nameform'),field=make('input'),save=make('button','保存','btn primary')
   field.maxLength=120;field.required=true;field.value=current||''
   field.setAttribute('aria-label',label)
   const hint=make('p',project?'仅修改 MOSS 显示名称，保留原目录。':'')
   form.append(field,save);info.append(form,hint)
   form.onsubmit=async e=>{
     e.preventDefault()
     const name=field.value.trim()
     if(!name){hint.textContent='请输入名称';field.focus();return}
     if(save.disabled)return
     save.disabled=true
     try{
       const target=project?{kind:'project',path:item.path}:{kind:'thread',threadId:item.id}
       const result=await rpc('rename',{...target,name})
       state.aliases=result.aliases
       if(!project)window.mossLibrary.renamed(item.id,result.name)
       rev=-1
       if(form.isConnected)panel.close()
       draw()
     }catch(err){save.disabled=false;hint.textContent=err.message}
   }
   positionPanel();field.select()
}
const contextMenu=make('div','','context-menu')
contextMenu.hidden=true
contextMenu.setAttribute('aria-label','右键操作')
body.append(contextMenu)
let contextAnchor=null
function closeContextMenu(restoreFocus=false){
 contextMenu.hidden=true
 if(restoreFocus&&contextAnchor?.isConnected)contextAnchor.focus({preventScroll:true})
 contextAnchor=null
}
function openMenu(event,anchor,fill){
 event.preventDefault()
 contextAnchor=anchor
 contextMenu.replaceChildren()
 function action(label,run,{disabled=false,danger=false}={}){
   const button=make('button',label,danger?'danger':'')
   button.type='button'
   button.disabled=disabled
   button.onclick=()=>{
     closeContextMenu(true)
     run()
   }
   contextMenu.append(button)
 }
 fill(action)
 if(!contextMenu.childElementCount)return
 contextMenu.hidden=false
 const bounds=anchor.getBoundingClientRect()
 const x=event.detail===0&&!event.clientX?bounds.left:event.clientX
 const y=event.detail===0&&!event.clientY?bounds.bottom:event.clientY
 contextMenu.style.left=Math.max(4,Math.min(x,innerWidth-contextMenu.offsetWidth-4))+'px'
 contextMenu.style.top=Math.max(4,Math.min(y,innerHeight-contextMenu.offsetHeight-4))+'px'
 contextMenu.querySelector('button:not(:disabled)')?.focus({preventScroll:true})
}
function showContextMenu(event,anchor,item,rename){
 openMenu(event,anchor,action=>{
   const busy=!!state.running?.[item.id]
   const readOnly=state.meta?.id===item.id&&state.meta.readOnly&&!item.archived
   if(!item.archived)action(item.path?'重命名项目':'重命名会话',rename,{disabled:!state.ready||readOnly})
   if(item.path)action('在此项目新建对话',()=>newConversation(item.path))
   action(item.path?'复制项目路径':'复制会话 ID',()=>copyText(item.path||item.id))
   if(item.path)return
   const disabled=busy||readOnly||!state.ready
   window.mossLibrary?.menu(action,item,anchor,disabled)
   if(state.goals&&!item.archived)action('会话目标…',async()=>{
     if(id===item.id||await openThread(item.id))openGoal()
   },{disabled:!state.ready||submitting||switching})
   const archiveAction=item.archived?'unarchive':'archive'
   if(state.threadActions?.includes(archiveAction)){
     action(item.archived?'取消归档':'归档会话',()=>updateThread(item,archiveAction).catch(err=>warn(err.message)),{disabled})
   }
   if(state.threadActions?.includes('delete')){
     action('删除会话…',()=>confirmDeleteThread(item,anchor),{disabled:disabled||submitting||switching,danger:true})
   }
 })
}
async function copyText(text){
 try{await navigator.clipboard.writeText(text);warn('已复制。')}
 catch{warn('无法写入剪贴板。')}
}
function confirmDeleteThread(item,anchor){
 modal('',anchor)
 $('#head').textContent='永久删除会话？'
 const cancel=make('button','取消','btn'),remove=make('button','永久删除','btn primary')
 const message=make('p','「'+(item.title||'未命名会话')+'」的对话记录将永久删除，无法恢复。')
 const actions=make('div','','revert-actions')
 cancel.onclick=()=>panel.close()
 remove.onclick=async()=>{
   remove.disabled=true
   try{await updateThread(item,'delete',true);panel.close()}
   catch(err){message.textContent=err.message;remove.disabled=false}
 }
 actions.append(cancel,remove)
 info.replaceChildren(message,actions)
 positionPanel()
 cancel.focus()
}
async function updateThread(item,operation,confirm=false){
 if(submitting||switching)throw Error('正在提交或切换会话，请稍候。')
 switching=true
 try{
   await rpc('manageThread',{threadId:item.id,operation,confirm})
   state.threads=state.threads.filter(thread=>thread.id!==item.id)
   if(operation==='delete'){
     drafts.delete(item.id)
     draftValues.set(item.id,'null')
     draftVersions.delete(item.id)
     draftConflicts.delete(item.id)
     failedDrafts.delete(item.id)
   }
   if(id===item.id){
     if(operation==='delete'){input.value='';attachments=[];replyQuotes=[];draftPlan=false}
     changeThread('')
     state.meta=null
     state.messages=[]
     renderAttachments()
   }
   rev=-1
   draw()
   if(searchInput.value)queueSearch(0)
   window.mossLibrary?.refresh()
 }finally{switching=false}
}
const sidebarThreads=new Map()
const collapsedProjects=new Set(),expandedProjectThreads=new Set()
const projectThreadLimit=5
function syncSidebarSelection(){
 const showingChat=!body.matches('.token-view,.extensions-view')
 const newButton=$('nav .new')
 if(showingChat&&!id)newButton.setAttribute('aria-current','page')
 else newButton.removeAttribute('aria-current')
 for(const [tid,button] of sidebarThreads){
   if(showingChat&&tid===id)button.setAttribute('aria-current','page')
   else button.removeAttribute('aria-current')
 }
}
function syncSidebarStatus(){
 for(const [tid,button] of sidebarThreads){
   const phase=state.running?.[tid]
   const badge=button.querySelector('.task-phase')
   badge.hidden=!phase
   if(phase){
     const label=phase==='execute'?'执行中':'思考中'
     if(badge.textContent!==label)badge.textContent=label
   }
   button.querySelector('.unread-dot').hidden=!!phase||!unread.has(tid)
 }
}
function threadButton(t,sub){
 const b=make('button','','thread'+(sub?' sub':''));b.type='button'
 b.append(icon('chat'),make('span',t.title||'未命名会话'))
 b.title=(t.title||'')+(t.cwd?'\n'+t.cwd:'')
 const dot=make('small','','unread-dot')
 dot.title='任务已结束，尚未查看'
 dot.setAttribute('role','img')
 dot.setAttribute('aria-label',dot.title)
 b.append(make('small','','task-phase'),dot)
 b.dataset.threadId=t.id
 b.onclick=()=>openThread(t.id,!!t.archived)
 sidebarThreads.set(t.id,b)
 const wrapper=sideItem(b,t)
 if(t.archived)wrapper.querySelector('.rename')?.remove()
 window.mossLibrary?.drag(wrapper,t)
 return wrapper
}
function drawSidebar(){
 window.mossLibrary?.draw()
 syncSidebarSelection()
 syncSidebarStatus()
}
function renderProjects({projects,standalone},onlyUnread=false){
 const pl=$('#projectList');pl.replaceChildren()
 for(const [index,g] of projects.entries()){
   const key=g.path.replace(/[\\/]+$/,'').toLowerCase()
   const b=make('button','','proj');b.type='button'
   const wrap=make('div','','proj-threads')
   wrap.id='project-threads-'+index
   b.append(icon('right','project-chevron'),icon('folder'),make('span',g.name))
   window.mossLibrary?.badge(b,g.threads,g.path)
   b.title=g.path
   b.setAttribute('aria-controls',wrap.id)
   const updateProject=()=>{
     wrap.hidden=collapsedProjects.has(key)
     b.setAttribute('aria-expanded',String(!wrap.hidden))
   }
   b.onclick=()=>{
     if(collapsedProjects.has(key))collapsedProjects.delete(key)
     else collapsedProjects.add(key)
     window.mossLibrary?.persist()
     updateProject()
   }
   updateProject()
   for(const t of g.threads.slice(0,projectThreadLimit))wrap.append(threadButton(t,true))
   const overflow=g.threads.slice(projectThreadLimit)
   if(overflow.length){
     const more=make('div','','proj-threads-more')
     more.id=wrap.id+'-more'
     for(const t of overflow)more.append(threadButton(t,true))
     const toggle=make('button','','project-threads-toggle')
     toggle.type='button'
     toggle.setAttribute('aria-controls',more.id)
     const updateOverflow=()=>{
       more.hidden=!expandedProjectThreads.has(key)
       toggle.setAttribute('aria-expanded',String(!more.hidden))
       toggle.textContent=more.hidden?'展开其余 '+overflow.length+' 个会话':'收起其余会话'
     }
     toggle.onclick=()=>{
       if(expandedProjectThreads.has(key))expandedProjectThreads.delete(key)
       else expandedProjectThreads.add(key)
       updateOverflow()
     }
     updateOverflow()
     wrap.append(more,toggle)
   }
   window.mossLibrary?.projectMore(wrap,g)
   pl.append(sideItem(b,g),wrap)
 }
 if(!projects.length&&!onlyUnread)pl.append(make('div',state.ready?'暂无项目会话':'连接后显示 Codex 原始项目','empty'))
 const hl=$('#history');hl.replaceChildren()
 $('#standaloneLabel').hidden=onlyUnread&&!standalone.length
 if(!standalone.length&&!onlyUnread)hl.append(make('div',state.ready?'暂无不在项目的会话':'连接后显示 Codex 原始会话','empty'))
 else for(const t of standalone)hl.append(threadButton(t,false))
}
function showVideoFrame(url,preview){
 const video=document.createElement('video')
 video.muted=true
 video.preload='auto'
 let timer
 function finish(frame){
   clearTimeout(timer)
   video.onloadeddata=video.onerror=null
   video.removeAttribute('src');video.load()
   if(frame)preview.replaceChildren(frame)
   else preview.textContent='预览不可用'
 }
 video.onloadeddata=()=>{
   if(!video.videoWidth||!video.videoHeight)return finish()
   const frame=document.createElement('canvas')
   const scale=Math.min(1,244/video.videoWidth,152/video.videoHeight)
   frame.width=Math.max(1,Math.round(video.videoWidth*scale))
   frame.height=Math.max(1,Math.round(video.videoHeight*scale))
   frame.setAttribute('role','img');frame.setAttribute('aria-label','视频第一帧')
   try{frame.getContext('2d').drawImage(video,0,0,frame.width,frame.height)}catch{return finish()}
   finish(frame)
 }
 video.onerror=()=>finish()
 timer=setTimeout(()=>finish(),12000)
 video.src=url
}
async function showAttachmentPreview(chip,file){
 if(!online)return
 let source
 try{source=await rpc('preview',{path:file})}catch{return}
 if(!source.url||!chip.isConnected)return
 const preview=make('span','正在载入…','attachment-preview')
 chip.prepend(preview)
 if(source.kind==='video'){
   showVideoFrame(source.url,preview)
 }else{
   const img=document.createElement('img');img.alt='';img.decoding='async'
   img.onload=()=>preview.replaceChildren(img)
   img.onerror=()=>{preview.textContent='预览不可用'}
   img.src=source.url
 }
}
const historyPreviews=new IntersectionObserver(entries=>{
 for(const entry of entries){
   if(!entry.isIntersecting)continue
   historyPreviews.unobserve(entry.target)
   showAttachmentPreview(entry.target,entry.target.title)
 }
},{root:article})
function attachmentChip(name,file){
 const chip=make('span','','attach-chip');chip.title=file||name
 chip.append(make('span',name,'attachment-name'))
 return chip
}
function messageAttachments(message){
 if(!message.previews?.length&&!message.skillIndexes?.length)return make('div','附件：'+message.files.join('、'),'files')
 const box=make('div','','files attachment-list')
 const paths=new Map((message.previews||[]).map(entry=>[entry.index,entry.path]))
 message.files.forEach((name,index)=>{
   const file=paths.get(index),chip=attachmentChip(name,file)
   if(message.skillIndexes?.includes(index))chip.classList.add('skill-chip')
   box.append(chip)
   if(file)historyPreviews.observe(chip)
 })
 return box
}
const imageViewer=$('#imageViewer'),imageViewerContent=$('#imageViewerContent'),imageViewerActions=$('#imageViewerActions')
const generatedPreviews=new IntersectionObserver(entries=>{
 for(const entry of entries){
   if(!entry.isIntersecting)continue
   const button=entry.target
   generatedPreviews.unobserve(button)
   loadGeneratedImage(button,button.imageRef,button.imageActions)
 }
},{root:article,rootMargin:'200px 0px'})
function generatedImageFields(ref){return {id:ref.id,itemId:ref.itemId,index:ref.index}}
function makeImageActions(ref){
 const element=make('div',null,'image-actions')
 const download=make('button','下载')
 const location=make('button','打开图片位置')
 const status=make('span',null,'image-action-status')
 status.setAttribute('role','status')
 status.hidden=true
 download.type=location.type='button'
 location.disabled=true
 async function run(button,action){
   button.disabled=true
   status.hidden=true
   try{await action()}
   catch(error){status.textContent=error.message;status.hidden=false}
   finally{button.disabled=false}
 }
 download.onclick=()=>run(download,async()=>{
   const source=await rpc('generatedImage',{...generatedImageFields(ref),download:true})
   if(!source.url)throw Error('图片文件不可下载。')
   const link=make('a')
   link.href=source.url
   link.download=''
   element.append(link)
   link.click()
   link.remove()
 })
 location.onclick=()=>run(location,()=>rpc('openGeneratedImageLocation',generatedImageFields(ref)))
 element.append(download,location,status)
 return {element,location}
}
async function loadGeneratedImage(target,ref,actions,isCurrent=()=>target.isConnected){
 let source
 try{source=await rpc('generatedImage',generatedImageFields(ref))}catch{}
 if(!isCurrent())return
 if(actions){
   actions.location.disabled=!source?.hasLocation
   actions.location.title=source?.hasLocation?'在资源管理器中定位原始图片':'这张图片没有可定位的本地文件'
 }
 if(!source?.url){target.textContent='图片预览不可用';return}
 const image=document.createElement('img')
 image.alt=ref.name
 image.decoding='async'
 image.onload=()=>{if(isCurrent())target.replaceChildren(image)}
 image.onerror=()=>{if(isCurrent())target.textContent='图片预览不可用'}
 image.src=source.url
}
let viewerRequest=0
function openGeneratedImage(ref){
 const request=++viewerRequest
 $('#imageViewerName').textContent=ref.name
 imageViewerContent.textContent='正在载入…'
 const actions=makeImageActions(ref)
 imageViewerActions.replaceChildren(actions.element)
 imageViewer.showModal()
 loadGeneratedImage(imageViewerContent,ref,actions,()=>imageViewer.open&&viewerRequest===request)
}
$('#imageViewerClose').onclick=()=>imageViewer.close()
imageViewer.addEventListener('click',event=>{if(event.target===imageViewer)imageViewer.close()})
imageViewer.addEventListener('close',()=>{
 if(imageViewer.open)return
 imageViewerContent.replaceChildren()
 imageViewerActions.replaceChildren()
})
function makeImagePreview(ref,className,actions=null){
 const button=make('button','正在载入…',className)
 button.type='button'
 button.imageRef=ref
 button.imageActions=actions
 button.setAttribute('aria-label','放大图片：'+ref.name)
 button.onclick=()=>openGeneratedImage(ref)
 generatedPreviews.observe(button)
 return button
}
function syncMessageImages(row,message){
 const images=message.images
 if(!images?.length)return
 const key=JSON.stringify([message.itemId,images])
 if(row.dataset.images===key)return
 row.dataset.images=key
 row.querySelector('.message-images')?.remove()
 const list=make('div',null,'message-images')
 images.forEach(({name},index)=>{
   const ref={id,itemId:message.itemId,index,name}
   const card=make('div',null,'message-image-card')
   const actions=makeImageActions(ref)
   card.append(makeImagePreview(ref,'message-image',actions),actions.element)
   list.append(card)
 })
 row.append(list)
}
function clearConversation(){
 historyPreviews.disconnect()
 generatedPreviews.disconnect()
 if(imageViewer.open)imageViewer.close()
 messageRows.length=0
 drawnItemsRevision=0
 drawnReaderRevision=0
 processGroups.clear()
 approvalGroups.clear()
 article.replaceChildren()
}
async function loadOlderHistory(){
 if(!id||!state.historyMore||historyRequest||switching)return
 const request=historyRequest={id,page:state.historyPage}
 updateHistoryButton()
 try{await rpc('olderHistory',{id:request.id,page:request.page})}
 catch(error){
   if(historyRequest!==request)return
   historyRequest=null
   if(id===request.id){searchTarget=null;warn(error.message);updateHistoryButton()}
 }
}
async function loadOlderItems(turnId){
 if(!id||historyRequest||switching)return
 const request=historyRequest={id,turnId,revision:state.itemsRevision}
 updateHistoryButton()
 try{await rpc('olderItems',request)}
 catch(error){
   if(historyRequest!==request)return
   historyRequest=null
   if(id===request.id){searchTarget=null;warn(error.message);updateHistoryButton()}
 }
}
const historyButton=make('button','加载更早的消息','history-more')
historyButton.type='button'
historyButton.onclick=loadOlderHistory
function updateHistoryButton(){
 historyButton.disabled=!!historyRequest
 historyButton.textContent=historyRequest?'正在加载…':'加载更早的消息'
 for(const button of article.querySelectorAll('.turn-history')){
   button.disabled=!!historyRequest
   button.textContent=button.dataset.turn===historyRequest?.turnId?'正在加载…':'加载本轮更早的记录'
 }
}
let draftChips=new Map()
function renderAttachments(){
 showDraftConflict()
 renderReplyQuotes()
 const box=$('#attachments'),nextChips=new Map()
 for(const file of attachments){
   let chip=draftChips.get(file)
   if(!chip){
     const name=file.name||baseName(file.path)
     chip=attachmentChip(file.kind==='skill'?'$'+name:file.kind==='app'?'@'+name:name,file.path)
     const x=make('button','×');x.type='button';x.title='移除附件';x.setAttribute('aria-label','移除 '+name)
     x.onclick=()=>{if(submitting)return;attachments.splice(attachments.indexOf(file),1);renderAttachments();lamp();input.focus()}
     chip.append(x)
     if(file.kind==='skill'||file.kind==='app'){
       chip.classList.add('skill-chip')
       x.title=file.kind==='skill'?'移除技能':'移除应用'
     }else if(file.image){
       const preview=make('span','','attachment-preview')
       const img=document.createElement('img')
       const url=URL.createObjectURL(file.image)
       img.onload=img.onerror=()=>URL.revokeObjectURL(url)
       img.src=url
       preview.append(img);chip.prepend(preview)
     }else{
       showAttachmentPreview(chip,file.path)
       const pin=make('button',null,'remember-file')
       pin.type='button'
       pin.title='保存到会话引用'
       pin.setAttribute('aria-label','保存到会话引用 · '+name)
       pin.append(icon('plus'))
       pin.onclick=()=>window.mossSessions.remember(file,pin)
       chip.insertBefore(pin,x)
     }
   }
   const pin=chip.querySelector('.remember-file')
   if(pin)pin.hidden=!id||!state.threadAttachments||state.meta?.readOnly||state.meta?.id!==id
   nextChips.set(file,chip)
 }
 draftChips=nextChips
 box.replaceChildren(...nextChips.values())
 box.hidden=!attachments.length
}
function setCwd(p){
 if(!samePath(p,cwd)){
   accessPrompt?.cancel()
   if(permission==='danger-full-access')permission=defaultPermission()
 }
 cwd=p;store('moss.cwd',p);drawBars();saveDraft()
}
const globeIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>'
const fileLinkIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6zM14 3v5h5"/></svg>'
const undoIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/></svg>'
const forkIcon='<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2.2"/><circle cx="18" cy="5" r="2.2"/><circle cx="12" cy="19" r="2.2"/><path d="M6 7.2V10a4 4 0 0 0 4 4h4a4 4 0 0 0 4-4V7.2M12 14v2.8"/></svg>'
function isWebUrl(s){return /^https?:\/\/[^\s<>]+$/i.test(String(s||'').trim())}
function isCardFile(s){return /\.(html?|cmd|bat|ps1|exe|url)$/i.test(String(s||'').replace(/#.*$/,''))}
function locateLocalFile(filePath,baseCwd){
 if(window.mossPreview){window.mossPreview(filePath,baseCwd||cwd);return}
 if(!online){warn('离线预览无法定位本地文件。');return}
 rpc('locateFile',{path:filePath,cwd:baseCwd||cwd||''}).catch(e=>warn(e.message))
}
function linkReviewLocations(text){
 return text.replace(/^(\s*-\s+\[P\d+\].*?\s+—\s+)((?:[a-z]:[\\/]|\/|\\\\)[^\r\n<>]+?):(\d+)(?:-(\d+))?[ \t]*$/gim,
   (_,prefix,file,start,end)=>prefix+'['+baseName(file).replace(/[\[\]]/g,'')+':'+start+
     (end&&end!==start?'–'+end:'')+'](<'+file+'#L'+start+(end?'-L'+end:'')+'>)')
}
function openExternalUrl(url){
 if(!online){window.open(url,'_blank','noopener,noreferrer');return}
 rpc('openUrl',{url}).catch(e=>warn(e.message))
}
function appendInlineRich(parent,text,baseCwd,cards){
 const re=/(`[^`\n]+`)|(\[([^\]\r\n]+)\]\((<[^<>\r\n]+>|[a-z]:[\\/][^)\r\n]+|[^)\s]+)\))|(\*\*([^*\n]+)\*\*)|(https?:\/\/[^\s<>()]+)/gi
 let last=0,m
 while((m=re.exec(text))){
   if(m.index>last)parent.append(document.createTextNode(text.slice(last,m.index)))
   if(m[1]){
     parent.append(make('code',m[1].slice(1,-1),'md-code'))
   }else if(m[2]){
     const label=m[3],target=m[4].trim()
     const href=target.startsWith('<')?target.slice(1,-1):target
     if(isWebUrl(href)){
       const a=make('a','','md-link md-web')
       a.href=href;a.title='打开链接：'+href
       a.innerHTML=globeIcon
       a.append(document.createTextNode(label))
       a.onclick=e=>{e.preventDefault();openExternalUrl(href)}
       parent.append(a)
       if(!cards.some(c=>c.href===href))cards.push({kind:'web',label,href})
     }else{
       const btn=make('button','','md-link md-file')
       btn.type='button';btn.title='预览文件：'+href
       btn.innerHTML=fileLinkIcon
       btn.append(document.createTextNode(label))
       btn.onclick=()=>locateLocalFile(href,baseCwd)
       parent.append(btn)
       if(isCardFile(href)&&!cards.some(c=>c.href===href))cards.push({kind:'file',label,href})
     }
   }else if(m[5]){
     parent.append(make('strong',m[6]))
   }else if(m[7]){
     const href=m[7].replace(/[.,;:!?。，；：！？]+$/,'')
     const trail=m[7].slice(href.length)
     const a=make('a','','md-link md-web')
     a.href=href;a.title='打开链接：'+href
     a.innerHTML=globeIcon
     a.append(document.createTextNode(href))
     a.onclick=e=>{e.preventDefault();openExternalUrl(href)}
     parent.append(a)
     if(trail)parent.append(document.createTextNode(trail))
     if(!cards.some(c=>c.href===href))cards.push({kind:'web',label:href.replace(/^https?:\/\//,'').replace(/\/$/,''),href})
   }
   last=re.lastIndex
 }
 if(last<text.length)parent.append(document.createTextNode(text.slice(last)))
}
function splitTableRow(line){
 const cells=['']
 const trimmed=line.trim()
 for(const token of trimmed.match(/\\.|[^\\|]+|[\\|]/g)||[]){
   if(token==='|')cells.push('')
   else cells[cells.length-1]+=token==='\\|'?'|':token
 }
 if(cells.length===1)return null
 if(trimmed.startsWith('|'))cells.shift()
 if(cells.at(-1)==='')cells.pop()
 return cells.map(cell=>cell.trim())
}
function appendRichBlocks(parent,text,baseCwd,cards){
 const lines=text.split(/\r?\n/)
 let start=0
 for(let i=0;i+1<lines.length;i++){
   if(/^(?: {4}|\t)/.test(lines[i]))continue
   const header=splitTableRow(lines[i])
   const rules=splitTableRow(lines[i+1])
   if(!header?.length||rules?.length!==header.length||!rules.every(rule=>/^:?-+:?$/.test(rule)))continue
   appendInlineRich(parent,lines.slice(start,i).join('\n').replace(/\n+$/,''),baseCwd,cards)
   const wrapper=make('div','','md-table-wrap')
   const table=make('table','','md-table')
   const thead=make('thead'),tbody=make('tbody')
   const align=rules.map(rule=>rule.endsWith(':')?(rule.startsWith(':')?'center':'right'):'left')
   function appendRow(section,cells,heading=false){
     const row=make('tr')
     align.forEach((alignment,index)=>{
       const cell=make(heading?'th':'td')
       if(heading)cell.scope='col'
       cell.style.textAlign=alignment
       appendInlineRich(cell,cells[index]||'',baseCwd,cards)
       row.append(cell)
     })
     section.append(row)
   }
   appendRow(thead,header,true)
   i+=2
   while(i<lines.length){
     const cells=splitTableRow(lines[i])
     if(!cells?.length)break
     appendRow(tbody,cells)
     i++
   }
   table.append(thead,tbody)
   wrapper.append(table)
   parent.append(wrapper)
   start=i
   i--
 }
 appendInlineRich(parent,lines.slice(start).join('\n').replace(start? /^\n+/:/^$/,''),baseCwd,cards)
}
function renderMarkdownBody(bodyEl,text,baseCwd){
 const raw=String(text||'')
 const cards=[]
 if(bodyEl.dataset.raw===raw&&bodyEl.dataset.markdownCwd===baseCwd)return null
 bodyEl.dataset.raw=raw
 bodyEl.dataset.markdownCwd=baseCwd
 bodyEl.replaceChildren()
 const fence=/```([^\n`]*)\n([\s\S]*?)```/g
 let last=0,m
 while((m=fence.exec(raw))){
   if(m.index>last)appendRichBlocks(bodyEl,raw.slice(last,m.index),baseCwd,cards)
   const pre=make('pre','','md-pre')
   const code=make('code',m[2].replace(/\n$/,''))
   const copyBtn=make('button','复制','md-copy')
   copyBtn.type='button'
   copyBtn.onclick=()=>{
     navigator.clipboard?.writeText(code.textContent).then(()=>{
       copyBtn.textContent='已复制';setTimeout(()=>{copyBtn.textContent='复制'},1200)
     }).catch(()=>{})
   }
   pre.append(code,copyBtn)
   bodyEl.append(pre)
   last=fence.lastIndex
 }
 if(last<raw.length)appendRichBlocks(bodyEl,raw.slice(last),baseCwd,cards)
 return cards
}
function renderDiffCode(code,diff){
 code.replaceChildren()
 code.scrollTop=code.scrollLeft=0
 if(!diff){
   code.append(make('div','此文件没有可显示的文本差异','diff-empty'))
   return
 }
 const lines=diff.split(/\r?\n/)
 if(lines.at(-1)==='')lines.pop()
 const sheet=make('div','','diff-sheet')
 let oldLine,newLine
 for(let i=0;i<lines.length;i++){
   const line=lines[i]
   const hunk=/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
   if(hunk){
     oldLine=Number(hunk[1])
     newLine=Number(hunk[2])
     sheet.append(make('div',line,'diff-hunk'))
     continue
   }
   if(line.startsWith('--- ')&&lines[i+1]?.startsWith('+++ ')&&lines[i+2]?.startsWith('@@ ')){
     i++
     oldLine=newLine=undefined
     continue
   }
   const sign=line[0]
   const kind=sign==='+'?'add':sign==='-'?'del':''
   const row=make('div','','diff-line '+kind)
   const numbered=oldLine!==undefined&&['+','-',' '].includes(sign)
   const gutter=make('span','','diff-gutter')
   gutter.setAttribute('aria-hidden','true')
   gutter.append(make('span',numbered&&sign!=='+'?oldLine++:''),
                 make('span',numbered&&sign!=='-'?newLine++:''),
                 make('span',kind?sign:''))
   row.append(gutter,make('span',kind||numbered?line.slice(1):line,'diff-source'))
   sheet.append(row)
 }
 code.append(sheet)
}
function openDiffViewer(edits,focusPath,baseCwd,liveTurnId){
 const viewer=make('dialog','','diff-viewer')
 viewer.setAttribute('aria-label','查看变更')
 const bar=make('div','','diff-bar row')
 const totals=make('span','','msg-diff-stat')
 const heading=make('strong',liveTurnId?'实时变更':'查看变更')
 const count=make('span',null,'diff-count')
 const close=make('button','','icon end')
 close.append(icon('close'))
 close.setAttribute('aria-label','关闭变更')
 close.onclick=()=>viewer.close()
 bar.append(icon('git'),heading,count,totals,close)
 const files=make('div','','diff-files')
 const pane=make('div','','diff-pane')
 const tools=make('div','','diff-tools row')
 const pathLabel=make('span','','diff-path')
 const wrap=make('button','自动换行')
 wrap.setAttribute('aria-pressed','true')
 const locate=make('button','预览文件')
 locate.prepend(icon('folder'))
 const code=make('div','','diff-code wrap')
 code.tabIndex=0
 code.setAttribute('aria-label','代码差异')
 wrap.onclick=()=>wrap.setAttribute('aria-pressed',String(code.classList.toggle('wrap')))
 tools.append(pathLabel,wrap,locate)
 pane.append(tools,code)
 let selectedPath='',shownDiff
 function selectFile(index){
   const file=edits[index]
   files.querySelector('[aria-current]')?.removeAttribute('aria-current')
   if(!file){
     selectedPath='';shownDiff=undefined;pathLabel.textContent='';pathLabel.title=''
     locate.disabled=true
     code.replaceChildren(make('div','暂无文件变更','diff-empty'))
     return
   }
   files.children[index].setAttribute('aria-current','true')
   pathLabel.textContent=file.name||file.path
   pathLabel.title=file.path
   locate.disabled=false
   locate.onclick=()=>{viewer.close();locateLocalFile(file.path,baseCwd)}
   const sameFile=selectedPath===file.path
   if(!sameFile||shownDiff!==file.diff){
     const {scrollTop,scrollLeft}=code
     renderDiffCode(code,file.diff)
     if(sameFile){code.scrollTop=scrollTop;code.scrollLeft=scrollLeft}
   }
   selectedPath=file.path;shownDiff=file.diff
 }
 function populate(next){
   edits=next
   count.textContent=edits.length+' 个文件'
   const added=edits.reduce((sum,file)=>sum+file.added,0)
   const removed=edits.reduce((sum,file)=>sum+file.removed,0)
   totals.replaceChildren(make('span','+'+added,'add'),make('span','−'+removed,'del'))
   const scrollTop=files.scrollTop
   files.replaceChildren()
   edits.forEach((file,index)=>{
   const entry=make('button','','diff-entry')
   const name=file.name||file.path
   const split=Math.max(name.lastIndexOf('/'),name.lastIndexOf('\\'))
   const label=make('span','','diff-name')
   label.append(make('span',name.slice(split+1)))
   if(split>0)label.append(make('small',name.slice(0,split)))
   const stat=make('span','','msg-diff-stat')
   stat.append(make('span','+'+file.added,'add'),make('span','−'+file.removed,'del'))
   entry.append(icon('file'),label,stat)
   entry.title=file.path
   entry.onclick=()=>selectFile(index)
   files.append(entry)
   })
   viewer.classList.toggle('single',edits.length===1)
   selectFile(Math.max(0,edits.findIndex(file=>file.path===(selectedPath||focusPath))))
   files.scrollTop=scrollTop
 }
 viewer.append(bar,files,pane)
 document.body.append(viewer)
 viewer.onclose=()=>{
   if(liveDiffDialog?.viewer===viewer)liveDiffDialog=null
   viewer.remove()
 }
 viewer.onclick=event=>{
   if(event.target!==viewer)return
   const rect=viewer.getBoundingClientRect()
   if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)viewer.close()
 }
 populate(edits)
 if(liveTurnId){
   let signature=JSON.stringify(edits)
   liveDiffDialog={viewer,thread:id,update(){
     const active=liveTurnId===state.activeTurnId&&state.state!=='wait'
     heading.textContent=active?'实时变更':'本轮变更'
     const final=state.messages.findLast(row=>row.turnId===liveTurnId&&(row.turnDiff?.length||row.edits?.length))
     const next=active?state.liveEdits:final?.turnDiff||final?.edits||[]
     const nextSignature=JSON.stringify(next||[])
     if(nextSignature!==signature){signature=nextSignature;populate(next||[])}
   }}
 }
 viewer.showModal()
 files.querySelector('[aria-current]')?.scrollIntoView({block:'nearest',inline:'nearest'})
}
function planTitle(text){
 const heading=text.match(/^#{1,3}[ \t]+(.+)$/m)?.[1]
 return heading?.replace(/[*_`]/g,'').trim().slice(0,90)||'计划文档'
}
function planReference(message){
 return {id,turnId:message.turnId,itemId:message.itemId}
}
function syncMessageCards(row,m,linkCards,baseCwd){
 const edits=m.turnDiff||m.edits||[]
 const plan=m.planDocument?planReference(m):null
 const canUndo=!!(m.edits?.length&&m.turnId&&online&&!state.meta?.readOnly&&state.state==='wait'&&!submitting)
 const sig=JSON.stringify({plan,title:plan&&planTitle(m.text),links:linkCards||[],edits,baseCwd,canUndo,turnId:m.turnId})
 if(row._cardsSig===sig)return
 row._cardsSig=sig
 row.querySelector('.msg-cards')?.remove()
 const original=row.querySelector('.body')
 if(original)original.hidden=!!plan
 if(!plan&&!linkCards?.length&&!edits.length)return
 const box=make('div','','msg-cards')
 if(plan){
   const card=make('button',null,'msg-link-card plan-link')
   card.type='button'
   card.append(icon('bulb'),make('strong',planTitle(m.text)),make('span','查看计划','end'),icon('right'))
   card.onclick=()=>window.mossPreview.openPlan(plan)
   box.append(card)
   const reveal=make('button','展开原文','plan-original')
   reveal.type='button'
   reveal.setAttribute('aria-expanded','false')
   reveal.onclick=()=>{
     original.hidden=!original.hidden
     reveal.textContent=original.hidden?'展开原文':'收起原文'
     reveal.setAttribute('aria-expanded',String(!original.hidden))
   }
   box.append(reveal)
 }
 for(const item of linkCards||[]){
   const card=make('div','','msg-link-card')
   const ico=make('span','','msg-link-icon')
   ico.innerHTML=item.kind==='web'?globeIcon:fileLinkIcon
   const meta=make('div','','msg-link-meta')
   meta.append(make('strong',item.label),make('small',item.href))
   const act=make('button',item.kind==='web'?'打开':'预览','msg-card-btn')
   act.type='button'
   act.onclick=()=>item.kind==='web'?openExternalUrl(item.href):locateLocalFile(item.href,baseCwd)
   card.append(ico,meta,act)
   box.append(card)
 }
 if(edits.length){
   const totalAdd=edits.reduce((s,e)=>s+(e.added||0),0)
   const totalDel=edits.reduce((s,e)=>s+(e.removed||0),0)
   const card=make('div','','msg-edits-card')
   const head=make('div','','msg-edits-head')
   const sum=make('div','','msg-edits-sum')
   const stat=make('span','','msg-diff-stat')
   stat.append(make('span','+'+totalAdd,'add'),make('span','-'+totalDel,'del'))
   sum.append(make('strong','已编辑 '+edits.length+' 个文件'),stat)
   const viewBtn=make('button','查看变更','msg-card-btn')
   viewBtn.type='button'
   viewBtn.onclick=()=>openDiffViewer(edits,'',baseCwd)
   const acts=make('div','','msg-edits-acts')
   if(canUndo){
     const undoBtn=make('button','撤销 ↩','msg-card-btn ghost')
     undoBtn.type='button';undoBtn.title='撤销本轮文件改动（优先使用轮次快照，其次反向应用差异）'
     undoBtn.onclick=()=>confirmRevertFiles(m.turnId,m.edits)
     acts.append(undoBtn)
   }
   acts.append(viewBtn)
   head.append(make('span','±','msg-edits-ico'),sum,acts)
   const list=make('div','','msg-edits-list')
   for(const ed of edits){
     const rBtn=make('button','','msg-edit-row')
     rBtn.type='button';rBtn.title='查看变更：'+ed.path
     const rStat=make('span','','msg-diff-stat')
     rStat.append(make('span','+'+ed.added,'add'),make('span','-'+ed.removed,'del'))
     rBtn.append(make('span',ed.name||baseName(ed.path)),rStat)
     rBtn.onclick=()=>openDiffViewer(edits,ed.path,baseCwd)
     list.append(rBtn)
   }
   card.append(head,list)
   box.append(card)
 }
 row.append(box)
}
function recoverySelection(files){
 const list=make('div','','revert-files')
 const selected=new Set()
 for(const file of files){
   const label=make('label','','revert-check')
   const check=document.createElement('input')
   check.type='checkbox'
   check.onchange=()=>check.checked?selected.add(file):selected.delete(file)
   label.append(check,document.createTextNode(file))
   list.append(label)
 }
 info.append(make('p','仅还原勾选的文件。本轮新建的文件可能被删除，冲突文件会跳过。'),list)
 return selected
}
function confirmRevertFiles(turnId,edits){
 if(!id||!turnId)return
 panelAnchor=null;browse=null
 panel.classList.remove('wide')
 $('#head').textContent='撤销本轮文件改动'
 info.replaceChildren()
 const selected=recoverySelection(new Set(edits.map(e=>e.path)))
 const acts=make('div','','revert-actions')
 const cancel=make('button','取消','btn');cancel.type='button';cancel.onclick=()=>panel.close()
 const ok=make('button','确认撤销','btn primary');ok.type='button'
 ok.onclick=async()=>{
   ok.disabled=true
   try{
     if(!selected.size)throw Error('请先勾选需要还原的文件。')
     const res=await rpc('revertFiles',{threadId:id,turnId,selected:[...selected]})
     panel.close()
     const msg='已还原 '+(res.restored?.length||0)+' 个文件'+(res.skipped?.length?'，跳过 '+res.skipped.length+' 个（'+res.skipped.map(s=>baseName(s.path)+':'+s.reason).join('；')+'）':'')
     warn(msg)
   }catch(e){ok.disabled=false;warn(e.message)}
 }
 acts.append(cancel,ok)
 info.append(acts)
 if(!panel.open)panel.showModal()
 positionPanel()
}
function confirmRevertTurn(turnId){
 if(!id||!turnId)return
 const rows=state.messages||[]
 const idx=rows.findIndex(m=>m.turnId===turnId)
 const affectedTurns=new Set()
 const fileMap=new Map()
 if(idx>=0){
   for(let i=idx;i<rows.length;i++){
     if(rows[i].turnId)affectedTurns.add(rows[i].turnId)
     for(const e of rows[i].edits||[])fileMap.set(e.path.toLowerCase(),e.path)
   }
 }
 panelAnchor=null;browse=null
 panel.classList.remove('wide')
 $('#head').textContent='回撤到本轮之前'
 info.replaceChildren()
 info.append(make('p','将回撤本轮及之后的对话历史（共 '+Math.max(1,affectedTurns.size)+' 轮），并把原问题填回输入框。'))
 const selected=fileMap.size?recoverySelection(fileMap.values()):new Set()
 const acts=make('div','','revert-actions')
 const cancel=make('button','取消','btn');cancel.type='button';cancel.onclick=()=>panel.close()
 const ok=make('button','确认回撤','btn primary');ok.type='button'
 ok.onclick=async()=>{
   ok.disabled=true
   try{
     const res=await rpc('revertThread',{threadId:id,beforeTurnId:turnId,selected:[...selected]})
     panel.close()
     if(res.promptText&&!input.value.trim()){input.value=res.promptText;fitDraft()}
     rev=-1;await poll(false)
     if(res.fileResult){
       const r=res.fileResult
       warn('对话已回撤，已还原 '+(r.restored?.length||0)+' 个文件'+(r.skipped?.length?'，跳过 '+r.skipped.length+' 个':''))
     }else warn()
     input.focus()
   }catch(e){ok.disabled=false;warn(e.message)}
 }
 acts.append(cancel,ok)
 info.append(acts)
 if(!panel.open)panel.showModal()
 positionPanel()
}
async function doForkTurn(turnId){
 if(!id||!turnId)return
 if(submitting||switching)return warn('正在处理当前对话，请稍候。')
 switching=true
 try{
   const meta=await rpc('forkThread',{threadId:id,lastTurnId:turnId})
   warn()
   changeThread(meta.id);rev=-1;state.messages=[];state.meta=meta
   renderAttachments()
   clearConversation()
   await poll(false)
   input.focus()
 }catch(e){warn(e.message)}finally{switching=false}
}
const messageClock=new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const messageFullClock=new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'medium'})
function formatMessageTime(date,now=new Date()){
 if(date.toDateString()!==now.toDateString())return messageClock.format(date)
 const minutes=Math.max(0,Math.floor((now-date)/60000))
 if(minutes===0)return '刚刚'
 if(minutes<60)return `${minutes} 分钟以前`
 return `${Math.floor(minutes/60)} 小时 ${minutes%60} 分钟以前`
}
function refreshMessageTimes(){
 const now=new Date()
 for(const time of article.querySelectorAll('.msg-turn-time')){
   const label=formatMessageTime(new Date(time.dateTime),now)
   if(time.textContent!==label)time.textContent=label
 }
}
setInterval(refreshMessageTimes,15000)
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshMessageTimes()})
function messageText(message){
 if(message.text?.trim())return message.text
 if(message.files?.length)return '附件：'+message.files.join('、')
 if(message.images?.length)return '图片：'+message.images.map(image=>image.name).join('、')
 return ''
}
function quoteMessage(message){
 if(input.readOnly||switching)return
 const text=messageText(message).trim()
 if(!text)return
 const quote=text.replace(/\r\n?/g,'\n').split('\n').map(line=>'> '+line).join('\n')
 const room=input.maxLength-input.value.length-replyQuotes.reduce((total,item)=>total+item.quote.length+2,0)-2
 if(room<5)return warn('输入框已接近长度上限，请先缩短草稿。')
 const quoted=quote.length>room?quote.slice(0,room-1).toWellFormed()+'…':quote
 const excerpt=text.replace(/\s+/g,' ')
 replyQuotes.push({quote:quoted,excerpt:excerpt.length>140?excerpt.slice(0,139).toWellFormed()+'…':excerpt})
 renderReplyQuotes()
 input.focus()
 if(quote.length>room)warn('引用已按输入框可用长度截短。')
}
function renderReplyQuotes(){
 syncDraftActions()
 saveDraft()
 const box=$('#replyQuotes')
 box.replaceChildren(...replyQuotes.map((entry,index)=>{
   const row=make('div','','reply-quote')
   const remove=make('button','×')
   remove.type='button';remove.title='删除引用';remove.setAttribute('aria-label','删除回复引用 '+(index+1))
   remove.onclick=()=>{
     if(submitting||switching)return
     replyQuotes.splice(index,1);renderReplyQuotes();input.focus()
   }
   row.append(make('span','引用'),make('span',entry.excerpt,'reply-quote-excerpt'),remove)
   return row
 }))
 box.hidden=!replyQuotes.length
}
function syncTurnActions(row,m,canAct,canQuote){
 if(m.role!=='user'&&m.role!=='assistant')return
 if(m.phase==='commentary'){
   delete row.dataset.turnActSig
   row.querySelector('.msg-turn-actions')?.remove()
   return
 }
 row.turnMessage=m
 const question=m.role==='user'
 const turnAction=canAct&&m.turnId
 const hasText=!!messageText(m)
 const date=new Date(m.timestamp)
 const hasTime=Number.isFinite(m.timestamp)&&!Number.isNaN(date.getTime())
 const showQuote=!question&&canQuote
 const sig=JSON.stringify([m.role,turnAction,hasText,showQuote,hasTime?m.timestamp:null])
 if(row.dataset.turnActSig===sig){
   const cur=row.querySelector('.msg-turn-actions')
   if(cur&&row.lastElementChild!==cur)row.append(cur)
   return
 }
 row.dataset.turnActSig=sig
 row.querySelector('.msg-turn-actions')?.remove()
 if(!turnAction&&!hasText&&!hasTime)return
 const bar=make('div','','msg-turn-actions')
 if(turnAction&&question){
   const rb=make('button','','msg-turn-btn')
   rb.type='button';rb.title='回撤到本轮之前（可同时回滚文件改动）'
   rb.innerHTML=undoIcon;rb.append(document.createTextNode('回撤'))
   rb.onclick=()=>confirmRevertTurn(m.turnId)
   bar.append(rb)
 }else if(turnAction){
   const fb=make('button','','msg-turn-btn')
   fb.type='button';fb.title='保留原会话，从此处分叉一个新对话'
   fb.innerHTML=forkIcon;fb.append(document.createTextNode('分叉'))
   fb.onclick=()=>doForkTurn(m.turnId)
   bar.append(fb)
 }
 if(hasText){
   const copy=make('button','复制','msg-turn-btn')
   copy.type='button';copy.title='复制这条消息'
   copy.prepend(icon('copy'))
   const label=copy.lastChild
   let copiedTimer
   copy.onclick=async()=>{
     try{
       await navigator.clipboard.writeText(messageText(row.turnMessage))
       clearTimeout(copiedTimer)
       label.textContent='已复制'
       copiedTimer=setTimeout(()=>{label.textContent='复制'},1200)
     }catch{warn('无法复制消息，请检查剪贴板权限。')}
   }
   if(question)bar.prepend(copy)
   else bar.append(copy)
   if(showQuote){
     const quote=make('button','引用','msg-turn-btn')
     quote.type='button';quote.title='引用到输入框'
     quote.onclick=()=>quoteMessage(row.turnMessage)
     bar.append(quote)
   }
 }
 if(hasTime){
   const time=make('time',formatMessageTime(date),'msg-turn-time')
   time.dateTime=date.toISOString()
   time.title=(question?'发起时间 · ':'本轮结束时间 · ')+messageFullClock.format(date)
   if(question)bar.prepend(time)
   else bar.append(time)
 }
 row.append(bar)
}
function syncMessageOrder(parent,rows){
 let next=parent.firstChild
 for(const row of rows){
   if(row!==next)parent.insertBefore(row,next)
   next=row.nextSibling
 }
 while(next){
   const obsolete=next
   next=next.nextSibling
   obsolete.remove()
 }
}
function formatTurnDuration(ms){
 const seconds=Math.floor(ms/1000)
 if(seconds<1)return '不到 1 秒'
 const parts=[]
 if(seconds>=3600)parts.push(`${Math.floor(seconds/3600)} 小时`)
 if(seconds%3600>=60)parts.push(`${Math.floor(seconds%3600/60)} 分`)
 if(seconds%60)parts.push(`${seconds%60} 秒`)
 return parts.join(' ')
}
function refreshProcessElapsed(){
 const group=processGroups.get(state.activeTurnId)
 if(state.meta?.id!==id||!group||group.elapsed.hidden)return
 const ms=Math.max(0,Date.now()-state.activeTurnStartedAt)
 const label=ms<1000?'0 秒':formatTurnDuration(ms)
 if(group.elapsed.textContent!==label)group.elapsed.textContent=label
}
setInterval(refreshProcessElapsed,1000)
function getProcessGroup(key){
 let group=processGroups.get(key)
 if(group)return group
 const element=make('details',null,'turn-process')
 const summary=make('summary')
 const arrow=icon('right')
 const label=make('span')
 const elapsed=make('span',null,'turn-process-elapsed')
 elapsed.hidden=true
 elapsed.title='本轮已用时间'
 summary.append(label,elapsed,arrow)
 const content=make('div',null,'turn-process-messages')
 element.append(summary,content)
 element.addEventListener('toggle',refreshConversationNavigation)
 group={element,label,elapsed,content}
 processGroups.set(key,group)
 return group
}
const activityLabels={
 commands:['已运行','条命令'],imagesViewed:['已查看','张图像'],imagesGenerated:['已生成','张图片'],
 filesChanged:['已修改','个文件'],fileReads:['已读取文件','次'],directoryLists:['已列出目录','次'],
 localSearches:['已在本地搜索','次'],webSearches:['已搜索网页','次'],webActions:['已执行','项网页操作'],
 pagesOpened:['已打开','个网页'],pageFinds:['已在网页内查找','次'],tools:['已调用工具','次'],
 agentsStarted:['已启动','个子代理'],collaboration:['已协调代理','次'],computer:['已操作界面','次'],
 reviews:['已发起审查','次'],compaction:['已整理上下文','次'],waits:['已等待','次']
}
function syncActivityRow(row,message){
 if(message.command){
   syncCommandRow(row,message.command)
   return
 }
 const counts=message.activityCounts
 const labels=[]
 for(const [key,[verb,unit]] of Object.entries(activityLabels)){
   const count=counts[key]
   if(!count)continue
   labels.push(key==='commands'&&count===1&&Number.isFinite(message.commandDurationMs)
     ?`命令已在 ${formatTurnDuration(message.commandDurationMs)}内运行完成`
     :`${verb} ${count} ${unit}`)
 }
 const text=labels.join(' · ')
 const images=message.images||[]
 if(!row.firstChild||(images.length>0&&!row.gallery)){
   const withImages=images.length>0
   row.label=make('span')
   const line=make(withImages?'summary':'div',null,'turn-activity-line')
   const symbol=message.activityType==='imageView'||message.activityType==='imageGeneration'?'file':
     message.activityType==='webSearch'?'search':message.activityType==='fileChange'?'pencil':'terminal'
   line.append(icon(symbol),row.label)
   if(withImages){
     line.append(icon('right','activity-chevron'))
     row.gallery=make('div',null,'turn-viewed-images')
     const section=make('details',null,'turn-viewed')
     section.open=true
     section.append(line,row.gallery)
     section.addEventListener('toggle',refreshConversationNavigation)
     row.replaceChildren(section)
   }else row.append(line)
 }
 if(row.label.textContent!==text)row.label.textContent=text
 if(row.gallery){
   for(let index=row.gallery.children.length;index<images.length;index++){
     const ref={id,itemId:message.itemId,index,name:images[index].name}
     row.gallery.append(makeImagePreview(ref,'turn-viewed-image'))
   }
 }
 if(message.edits?.length&&!row.editsButton){
   row.editsButton=make('button','查看变更','activity-diff')
   row.append(row.editsButton)
 }
 if(row.editsButton)row.editsButton.onclick=()=>openDiffViewer(message.edits,'',state.meta?.cwd||cwd)
}
function syncCommandRow(row,command){
 if(!row.commandUi){
   const details=make('details',null,'command-activity')
   const title=make('summary',null,'turn-activity-line')
   const label=make('span',null,'command-label'),status=make('span',null,'command-status')
   const output=make('pre',null,'command-output')
   output.tabIndex=0
   output.setAttribute('aria-label','命令输出')
   title.append(icon('terminal'),label,status,icon('right','activity-chevron'))
   details.append(title,output)
   details.addEventListener('toggle',refreshConversationNavigation)
   row.replaceChildren(details)
   row.commandUi={label,status,output}
 }
 const {label,status,output}=row.commandUi
 const name=command.label||'命令输出'
 if(label.textContent!==name){label.textContent=name;label.title=name}
 const phase=({inProgress:'运行中',completed:'已结束',failed:'失败',declined:'已拒绝',interrupted:'已中断'})[command.status]||'已结束'
 const detail=Number.isInteger(command.exitCode)?phase+' · 退出码 '+command.exitCode:phase
 if(status.textContent!==detail)status.textContent=detail
 const clean=command.output.replace(/\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g,'')
 const text=(command.truncated?'较早的输出已省略\n':'')+(clean||(command.status==='inProgress'?'等待输出…':'无输出'))
 if(output.textContent!==text){
   const follow=output.scrollTop+output.clientHeight>=output.scrollHeight-12
   output.textContent=text
   if(follow)output.scrollTop=output.scrollHeight
 }
}
const goalBar=$('#threadGoal'),goalDialog=$('#goalDialog'),goalObjective=$('#goalObjective')
const goalBudget=$('#goalBudget'),goalSpent=$('#goalSpent')
const goalForm=goalDialog.querySelector('form'),goalError=goalDialog.querySelector('.goal-error')
const goalClear=goalDialog.querySelector('[data-goal="clear"]'),goalSave=goalDialog.querySelector('[type="submit"]')
const goalStatuses={active:'进行中',paused:'已暂停',blocked:'受阻',usageLimited:'用量受限',budgetLimited:'预算已用尽',complete:'已完成'}
let goalRun=null,goalDialogThread='',confirmGoalClear=false
function goalErrorText(text=''){
 goalError.hidden=!text
 goalError.textContent=text
}
function openGoal(){
 if(!id||state.meta?.id!==id||!state.goals)return false
 goalDialogThread=id
 confirmGoalClear=false
 goalClear.textContent='清除目标'
 goalObjective.value=state.goal?.objective||''
 goalBudget.value=state.goal?.tokenBudget??''
 goalErrorText()
 syncGoal()
 if(!goalDialog.open)goalDialog.showModal()
 return true
}
function syncGoal(){
 const meta=state.meta?.id===id?state.meta:null
 const goal=id&&meta&&state.goals?state.goal:null
 const reading=!!meta?.readOnly||!!meta?.archived
 const locked=!state.ready||!!goalRun||reading
 $('#goalBudgetRow').hidden=!state.goalBudget
 goalBudget.readOnly=locked
 const usage=goal?.tokensUsed!=null?goal.tokensUsed.toLocaleString('zh-CN'):'—'
 const budget=goal?.tokenBudget?.toLocaleString('zh-CN')
 goalSpent.textContent=goal?'已使用 '+usage+' Token':''
 goalBar.hidden=!goal
 if(goal){
   const edit=goalBar.querySelector('[data-goal="edit"]')
   if(edit.textContent!==goal.objective)edit.textContent=goal.objective
   edit.title=goal.objective
   const badge=goalBar.querySelector('.goal-status')
   const meter=goalBar.querySelector('.goal-usage')
   meter.hidden=!budget
   meter.textContent=budget?usage+' / '+budget:''
   meter.title=budget?'已使用 '+usage+' / '+budget+' Token':''
   edit.title=goal.objective+(budget?' · '+meter.title:'')
   badge.textContent=goalStatuses[goal.status]||goal.status
   badge.dataset.status=goal.status
   const toggle=goalBar.querySelector('[data-goal="toggle"]')
   toggle.hidden=reading||goal.status==='complete'
   toggle.disabled=locked
   toggle.textContent=goal.status==='active'?'暂停':'恢复'
 }
 if(goalDialog.open&&goalDialogThread!==id)goalDialog.close()
 goalObjective.readOnly=locked
 goalClear.hidden=reading||!goal
 goalClear.disabled=locked
 goalSave.hidden=reading
 goalSave.disabled=locked
}
async function updateGoal(operation,objective,tokenBudget){
 if(!id||goalRun||state.meta?.id!==id||state.meta.readOnly)return
 const thread=id
 goalRun=thread
 goalErrorText()
 syncGoal()
 try{
   const result=await rpc('goal',{id:thread,operation,objective,tokenBudget})
   if(thread!==id)return
   state.goal=result.goal
   rev=-1
   if(goalDialog.open)goalDialog.close()
   warn()
 }catch(err){
   if(thread===id){
     if(goalDialog.open)goalErrorText(err.message)
     else warn(err.message)
   }
 }finally{goalRun=null;syncGoal()}
}
goalBar.querySelector('[data-goal="edit"]').onclick=openGoal
goalBar.querySelector('[data-goal="toggle"]').onclick=()=>updateGoal(state.goal?.status==='active'?'pause':'resume')
goalDialog.querySelector('[data-goal="cancel"]').onclick=()=>goalDialog.close()
goalClear.onclick=()=>{
 if(confirmGoalClear){void updateGoal('clear');return}
 confirmGoalClear=true
 goalClear.textContent='确认清除'
 goalErrorText('清除后，后续轮次将不再按该目标继续推进。')
}
goalForm.onsubmit=event=>{
 event.preventDefault()
 const budget=goalBudget.value.trim()
 if(state.goalBudget&&budget&&(!/^\d+$/.test(budget)||!Number.isSafeInteger(Number(budget))||Number(budget)<1))
   return goalErrorText('Token 预算须为正整数，留空可取消预算。')
 const amount=budget?Number(budget):null
 if(goalDialogThread===id)void updateGoal('save',goalObjective.value,state.goalBudget?amount:undefined)
}
function renderApproval(bodyEl,message){
 const info=message.approvalInfo
 const header=make('div',null,'approval-head')
 header.append(icon('shield'),make('strong',info.title))
 if(info.server||info.tool)header.append(make('code',[info.server,info.tool].filter(Boolean).join(' / ')))
 header.append(make('small',message.canApprove===false?'仅可拒绝':message.onceOnly?'仅限本次':'等待确认'))
 bodyEl.replaceChildren(header)
 if(info.reason)bodyEl.append(make('div',info.reason,'approval-reason'))
 if(info.form)window.mossExtensions.renderForm(bodyEl,info.form)
 if(info.origin)bodyEl.append(make('div','将在系统浏览器中打开 '+info.origin+'，请核对授权站点。','approval-reason'))
 if(info.fields.length){
   const fields=make('dl',null,'approval-fields')
   for(const [label,value] of info.fields){
     const inline=typeof value==='string'?value:JSON.stringify(value)
     const detail=typeof value!=='string'&&inline.length>100?JSON.stringify(value,null,2):inline
     fields.append(make('dt',label),make('dd',detail))
   }
   bodyEl.append(fields)
 }
}
function followingConversation(){
 return article.scrollTop+article.clientHeight>=article.scrollHeight-60
}
let drawnReaderRevision=0
function draw(){
 const atEnd=followingConversation()
 trackModelSelection()
 const meta=id&&state.meta&&state.meta.id===id?state.meta:null
 const reading=!!meta?.readOnly
 syncGoal()
 window.mossSessions?.sync()
 $('#reader').hidden=!reading
 $('#reader').textContent=meta?.archived?'只读 · 已归档会话。':
   state.historyPage||state.itemsRevision?'只读 · 正在查看已展开的历史。再次点击会话查看最新回复。':
   state.readerError?'只读 · 刷新失败，保留上次内容，稍后自动重试。':
   '只读 · 会话已在其他窗口打开。自动刷新回复，再次点击会话可尝试恢复编辑。'
 $('.composer').style.display=reading?'none':''
 $('.chatbar').style.display=reading?'none':''
 input.readOnly=reading||submitting
 refreshMessageQueue()
 const rows=id?(state.messages||[]):[]
 const pendingQuestion=$('#pendingQuestion')
 const pending=meta&&!reading?rows.find(row=>row.question&&!row.question.async)||rows.find(row=>row.question):null
 renderQuestion(pendingQuestion,pending?.question)
 const hasMsg=rows.length>0||!!accessPrompt
 body.classList.toggle('has-msg',hasMsg)
 body.classList.toggle('chat',!!id||hasMsg)
 if(!hasMsg||messageRows.length>rows.length)clearConversation()
 const historyCount=meta?state.historyPrepended||0:0
 const prepend=historyCount>drawnHistory&&messageRows.length?historyCount-drawnHistory:0
 const loadedItems=meta&&(state.itemsRevision!==drawnItemsRevision||state.readerRevision!==drawnReaderRevision)&&messageRows.length
 const followReader=reading&&atEnd&&state.readerRevision!==drawnReaderRevision
 drawnReaderRevision=state.readerRevision||0
 const anchor=prepend||loadedItems?[...article.children].find(row=>row!==historyButton&&!row.classList.contains('turn-history')&&row.getBoundingClientRect().bottom>article.getBoundingClientRect().top):null
 const anchorTop=anchor?.getBoundingClientRect().top
 if(prepend)messageRows.splice(0,0,...Array(prepend))
 if(loadedItems){
   const previous=new Map()
   for(const row of messageRows)if(row?._historyKey)previous.set(row._historyKey,row)
   messageRows.length=0
   rows.forEach((m,i)=>{messageRows[i]=previous.get(historyKey(m))})
 }
 drawnItemsRevision=state.itemsRevision||0
 drawnHistory=historyCount
 updateHistoryButton()
 const topRows=meta&&state.historyMore?[historyButton]:[],groupRows=new Map(),turnApprovals=new Map()
 const activeTurnId=meta?state.activeTurnId:''
 let activePromptRow
 let turnStart=-1,userTurnId
 const fullApprovalPrefix='已通过本轮完整授权。\n'
 function addProcessRow(message,row){
   const key=message.turnId||turnStart
   let group=groupRows.get(key)
   if(!group){
     const ui=getProcessGroup(key)
     group={ui,rows:[]}
     groupRows.set(key,group)
     topRows.push(ui.element)
   }
   if(Number.isFinite(message.turnDurationMs))group.duration=message.turnDurationMs
   group.rows.push(row)
 }
 function historyKey(m){
   if(m.turnId&&m.itemId)return JSON.stringify([m.turnId,m.role,m.itemId])
 }
 rows.forEach((m,i)=>{
   if(m.role==='user'){
     turnStart=i
     userTurnId=m.turnId
   }
   let row=messageRows[i]
   if(row&&row._role!==m.role)row=null
   if(m.role==='history'){
     row??=make('button',m.text,'history-more turn-history')
     row.type='button'
     row._role=m.role
     row.dataset.turn=m.turnId
     row.onclick=()=>loadOlderItems(m.turnId)
     row.disabled=!!historyRequest
     messageRows[i]=row
     topRows.push(row)
     return
   }
   if(m.role==='activity'){
     row??=make('div',null,'turn-activity')
     row._role=m.role
     row._historyKey=historyKey(m)
     messageRows[i]=row
     syncActivityRow(row,m)
     addProcessRow(m,row)
     return
   }
   if(!row){
     row=make('section','',m.role==='user'?'question':m.role==='note'?'note':'reply')
     if(m.role==='user'){
       const bubble=make('div','','q-bubble')
       bubble.append(make('div','','body'))
       if(m.files?.length)bubble.append(messageAttachments(m))
       row.append(bubble)
     }else{
       if(m.role==='assistant')row.append(make('div','Codex','author'))
       row.append(make('div','','body'))
     }
     messageRows[i]=row
   }
   row._role=m.role
   row._historyKey=historyKey(m)
   const bodyEl=row.querySelector('.body')
   const baseCwd=(meta&&meta.cwd)||cwd||state.work||''
   const fullApproval=m.role==='note'&&!m.approval&&(m.fullApproval||m.text?.startsWith(fullApprovalPrefix))
   if(m.role==='assistant'){
     row.querySelector('.author').textContent=m.review?'代码审查':'Codex'
     const text=m.text||''
     const parsedLinks=bodyEl?renderMarkdownBody(bodyEl,m.review?linkReviewLocations(text):text,baseCwd):null
     if(parsedLinks!==null)row._linkCards=parsedLinks
     syncMessageCards(row,m,row._linkCards||[],baseCwd)
   }else if(bodyEl&&m.role==='user'){
     renderMarkdownBody(bodyEl,m.text||'',baseCwd)
     const label=bodyEl.querySelector(':scope > .message-plan')
     if(m.plan&&!label){
       const badge=make('span',null,'message-plan')
       badge.append(icon('bulb'),'Plan ')
       bodyEl.prepend(badge)
     }else if(!m.plan)label?.remove()
   }else if(bodyEl&&m.approval&&m.approvalInfo){
     if(row.dataset.approval!==String(m.approval))renderApproval(bodyEl,m)
   }else if(bodyEl){
     const text=m.text||''
     const detail=fullApproval&&text.startsWith(fullApprovalPrefix)?text.slice(fullApprovalPrefix.length):text
     if(bodyEl.textContent!==detail)bodyEl.textContent=detail
   }
   const commentary=m.role==='assistant'&&m.phase==='commentary'
   const canTurnAct=!commentary&&online&&!reading&&state.state==='wait'&&!submitting
   syncMessageImages(row,m)
   syncTurnActions(row,m,canTurnAct,!input.readOnly)
   if(row.dataset.approval!==String(m.approval||'')){
     row.querySelector('.approval-actions')?.remove()
     row.dataset.approval=String(m.approval||'')
     row.classList.toggle('awaiting',!!m.approval)
     if(m.approval){
       const actions=make('div','','approval-actions'),thread=id
       const feedback=make('span',null,'mcp-error')
       if(m.approvalInfo?.form){
         feedback.setAttribute('role','alert')
         actions.append(feedback)
         bodyEl.querySelector('.mcp-form').oninput=()=>{feedback.textContent=''}
       }
       actions.setAttribute('role','group')
       actions.setAttribute('aria-label',m.approvalInfo?.title||'操作授权')
       const decisions=[[false,'拒绝']]
       if(m.canApprove!==false){
         if(m.onceOnly)decisions.push([true,m.approvalInfo?.form?'提交表单':m.approvalInfo?.origin?'打开授权页面':'仅授权此次'])
         else decisions.push(['turn','完整授权（本轮）'])
       }
       for(const [allow,label] of decisions){
         const btn=make('button',label,allow?'btn primary':'btn')
         btn.type='button'
         if(allow==='turn')btn.title='自动批准当前任务的命令、文件修改和额外权限请求'
         btn.onclick=async()=>{
           for(const el of actions.children)el.disabled=true
           try{
             const content=allow&&m.approvalInfo?.form?bodyEl.querySelector('.mcp-form').values():undefined
             await rpc('approval',{id:thread,key:m.approval,allow,content})
           }
           catch(e){
             for(const el of actions.children)el.disabled=false
             if(m.approvalInfo?.form)feedback.textContent=e.message
             else if(thread===id)warn(e.message)
           }
         }
         actions.append(btn)
       }
       row.append(actions)
     }
   }
   if(m.question&&!reading)return
   if(activeTurnId&&m.role==='user'&&m.turnId===activeTurnId&&!activePromptRow)activePromptRow=row
   if(fullApproval){
     const key=m.turnId||userTurnId||turnStart
     if(!turnApprovals.has(key)){
       turnApprovals.set(key,[])
       let group=approvalGroups.get(key)
       if(!group){
         const element=make('details',null,'turn-approvals')
         const summary=make('summary')
         const content=make('div',null,'turn-approval-messages')
         element.append(summary,content)
         element.addEventListener('toggle',refreshConversationNavigation)
         group={element,summary,content}
         approvalGroups.set(key,group)
       }
       topRows.push(group.element)
     }
     turnApprovals.get(key).push(row)
   }else if(commentary)addProcessRow(m,row)
   else topRows.push(row)
 })
 if(activeTurnId&&!groupRows.has(activeTurnId)){
   const ui=getProcessGroup(activeTurnId)
   groupRows.set(activeTurnId,{ui,rows:[]})
   const promptIndex=topRows.indexOf(activePromptRow)
   topRows.splice(promptIndex<0?topRows.length:promptIndex+1,0,ui.element)
 }
 for(const [key,{ui,rows,duration}] of groupRows){
   const active=key===activeTurnId&&duration==null
   const label=duration!=null?'用时 '+formatTurnDuration(duration):
     active?(state.liveEdits?.length?'处理中 · '+state.liveEdits.length+' 个文件变更':'处理中'):'过程更新'
   if(ui.label.textContent!==label)ui.label.textContent=label
   ui.element.classList.toggle('processing',active)
   ui.elapsed.hidden=!active||!Number.isFinite(state.activeTurnStartedAt)
   ui.element.title=duration!=null?'本轮总用时':''
   if(active&&state.liveEdits?.length){
     ui.diffButton??=make('button',null,'activity-diff')
     const title='实时变更 · '+state.liveEdits.length+' 个文件'
     if(ui.diffButton.textContent!==title)ui.diffButton.textContent=title
     ui.diffButton.onclick=()=>openDiffViewer(state.liveEdits,'',meta.cwd,key)
     if(ui.diffButton.parentNode!==ui.element)ui.element.insertBefore(ui.diffButton,ui.content)
   }else ui.diffButton?.remove()
   syncMessageOrder(ui.content,rows)
 }
 for(const key of processGroups.keys())if(!groupRows.has(key))processGroups.delete(key)
 for(const [key,group] of approvalGroups){
   const approvals=turnApprovals.get(key)
   if(!approvals){
     approvalGroups.delete(key)
     continue
   }
   const label=`本轮已完整授权 · 已批准 ${approvals.length} 项`
   if(group.summary.textContent!==label)group.summary.textContent=label
   syncMessageOrder(group.content,approvals)
 }
 if(accessPrompt)topRows.push(accessPrompt.card)
 syncMessageOrder(article,topRows)
 if(liveDiffDialog){
   if(liveDiffDialog.thread!==id)liveDiffDialog.viewer.close()
   else liveDiffDialog.update()
 }
 refreshProcessElapsed()
 if(followReader)article.scrollTop=article.scrollHeight
 else if(anchor?.isConnected)article.scrollTop+=anchor.getBoundingClientRect().top-anchorTop
 else if(atEnd)article.scrollTop=article.scrollHeight
 refreshConversationNavigation()
 lamp();drawAccount();drawBars();drawSidebar()
}
async function openThread(tid,archived=false,fromSearch=false){
 if(tid===id&&!state.meta?.readOnly){
   window.mossReading?.opening(tid)
   document.dispatchEvent(new Event('moss:conversation'))
   return true
 }
 if(submitting||switching||resolvingDrop){warn('正在处理当前对话，请稍候。');return false}
 switching=true
 try{
   input.readOnly=true
   const meta=await rpc('resume',{threadId:tid,archived})
   window.mossReading?.opening(tid)
   warn()
   changeThread(tid);rev=-1;state.messages=[];state.meta=meta
   state.goal=meta.goal??null
   historyRequest=null;drawnHistory=0;state.historyMore=false
   readableMarkers=new Set(meta.readableMarkers)
   if(!meta.readOnly){
     if(meta.model)model=meta.model
     permission=defaultPermission()
     effort=meta.effort||defaultEffortFor(model)||effort
     if(meta.cwd&&pathAbs(meta.cwd)){cwd=meta.cwd;store('moss.cwd',meta.projectless?state.work:cwd)}
   }
   renderAttachments()
   clearConversation()
   document.dispatchEvent(new Event('moss:conversation'))
   if(panel.open)panel.close()
   draw()
   if(fromSearch)article.focus({preventScroll:true});else input.focus()
   if(compactWindow.matches)body.classList.remove('compact-sidebar-open')
   return true
 }catch(e){warn(e.message);return false}finally{switching=false;input.readOnly=!!state.meta?.readOnly||submitting}
}
function defaultPermission(){
 const pref=state.preferences?.values?.permission||'workspace-write'
 return state.permissions?.some(p=>p.id===pref)?pref:'read-only'
}
function chooseDefaultModel(){
 const pref=state.preferences?.values
 if(!pref?.model||!modelItem(pref.model))return
 model=pref.model
 effort=effortList(model).some(e=>e.id===pref.effort)?pref.effort:defaultEffortFor(model)
}
function newConversation(directory=state.work||'',section=null){
 if(submitting||switching||resolvingDrop)return warn('正在处理当前对话，请稍候。')
 if(online)rpc('detach').catch(()=>{})
 window.mossLibrary?.chooseDraft(section)
 cwd=directory;store('moss.cwd',cwd)
 permission=defaultPermission();chooseDefaultModel();warn();changeThread('');rev=-1;state.messages=[];state.meta=null
 state.goal=null
 historyRequest=null;drawnHistory=0;state.historyMore=false
 renderAttachments()
 clearConversation()
 document.dispatchEvent(new Event('moss:conversation'))
 if(panel.open)panel.close()
 draw();input.focus()
}
async function poll(repeat=true){
 try{
   const from=id,prev=rev
   const readMarkers=id&&rev>=0&&state.ready&&state.meta?.id===id&&window.mossReading?.visible()
     ?unreadMarkers.filter(marker=>!state.meta.readOnly||readableMarkers.has(marker))
     :[]
   const data=await rpc('state',{id,rev,readMarkers})
   if(typeof data.win==='boolean')setFrameless(data.win)
   if(data.preferences)bootTheme.configure(data.preferences.values)
   if(data.ready||data.conn==='login')bootTheme.connectionReady()
   if(initial){
     initial=false
     if(data.display){nameSource=data.display.source;nameCustom=data.display.custom}
     selectSkin(typeof data.skin==='number'?data.skin:0)
     if(!cwd&&data.work&&pathAbs(data.work))cwd=data.work
     if(!cwd&&data.work)cwd=data.work
   }
   if(data.conn==='failed'||data.conn==='disconnected')
     bootTheme.connectionFailed(data.note||'无法连接 Codex，请重新启动 MOSS。')
   if(from===id&&prev===rev){
     unread=new Set(data.unreadIds)
     unreadMarkers=data.unreadMarkers
     state.localUnread=data.localUnread
   }
   if(from===id&&prev===rev&&!data.same){
     // Older versions saved Desktop's per-chat folder as the next draft's project.
     if(!state.ready&&data.ready&&!id&&cwd){
       const previous=data.threads.filter(t=>samePath(t.cwd,cwd))
       if(previous.length&&previous.every(t=>t.projectless))setCwd(data.work)
     }
     const finishedTurn=state.meta?.id===id&&state.state!=='wait'&&data.state==='wait'
     const previousTurn=state.activeTurnId
     const firstReady=!state.ready&&data.ready
     const accountChange=state.accountEpoch!=null&&state.accountEpoch!==data.accountEpoch
     const before=state
     state=data;rev=data.rev
     window.mossReading?.sync(before)
     if(firstReady&&!id)permission=defaultPermission()
     if(accountChange){
       accessPrompt?.cancel()
       model=effort=trackedModel=trackedEffort=''
       permission=defaultPermission()
       if(id&&!submitting&&!switching&&!state.running?.[id])newConversation()
     }
     window.mossSettings?.sync()
     window.mossRemote?.sync()
     window.mossMaintenance?.sync()
     window.mossTerminal?.sync(accountChange)
     window.mossExtensions?.sync()
     if(historyRequest?.id===id&&(historyRequest.turnId
       ?data.itemsRevision!==historyRequest.revision:!data.historyMore||data.historyPage!==historyRequest.page))historyRequest=null

     if(state.permissions?.length&&!state.permissions.some(p=>p.id===permission)){
       const first=state.permissions.find(p=>p.id==='workspace-write')
       permission=first?first.id:'read-only'
     }
     if(!model&&state.models?.length){
       const saved=state.modelSelection
       selectionRev=saved?.selectionRev||0
       model=saved?.model||defaultModelId(state)
       effort=saved?.effort||defaultEffortFor(model)
       if(!id)chooseDefaultModel()
     }
     if(model){
       const list=effortList(model)
       if(list.length&&!list.some(e=>e.id===effort))effort=defaultEffortFor(model)||list[0].id
     }
     if(!cwd&&state.work)cwd=state.work
     draw()
     if(finishedTurn&&$('#filePreview').hidden&&!body.matches('.extensions-view,.token-view')&&!state.meta?.readOnly&&!state.messages.some(row=>row.question)){
       const plan=state.messages.findLast(row=>row.planDocument&&(!previousTurn||row.turnId===previousTurn))
       if(plan&&plan.turnId===state.messages.findLast(row=>row.role==='user')?.turnId)
         window.mossPreview?.openPlan(planReference(plan))
     }
     revealSearchTarget()
   }else drawSidebar()
   window.mossReading?.check()
   if(blocked){blocked=false;warn()}
 }catch(e){
   bootTheme.connectionFailed('本机服务没有响应。请重新打开 MOSS.exe。')
   window.mossPreview?.stopWatch()
   blocked=true;rev=-1;state.ready=false;state.conn='disconnected';state.note='连接中断';lamp()
   warn('本机服务没有响应。请重新打开 MOSS.exe，并先检查原会话中是否已有提交。')
 }finally{if(repeat)setTimeout(poll,document.hidden?2000:state.state==='wait'&&!submitting?420:115)}
}
async function send(stop=false){
 if(switching)return warn('正在切换会话，请稍候。')
 if(resolvingDrop)return warn('正在添加拖放的引用，请稍候。')
 if(state.meta?.readOnly)return warn('只读会话不能发送消息或停止任务。')
 if(!online)return warn('当前为离线预览。请双击 MOSS.exe 打开可发送消息的窗口。')
 const busy=state.state!=='wait'
 if(busy&&stop){try{await rpc('stop',{id})}catch(e){warn(e.message)};return}
 if(accessPrompt)return accessPrompt.focus()
 if(draftPlan&&busy)return warn('请等当前任务结束，再发送计划。')
 const action=busy?'queue':'send'
 if(action==='queue'&&!state.queue)return warn('当前版本无法排队，请等待任务结束。')
 if(busy&&!state.activeTurnId)return warn('尚未收到任务编号，草稿已保留，请稍后再试。')
 if(!draftPlan&&await runSlashCommand())return
 if(!state.ready||blocked)return warn(state.note||'等待连接 Codex。')
 if(submitting)return
 if(draftPlan&&!state.plan)return warn('当前 Codex 版本不支持原生计划模式。')
 const plan=draftPlan
 const text=[...replyQuotes.map(entry=>entry.quote),input.value].filter(Boolean).join('\n\n')
 if(!text.trim()&&!attachments.length)return
 if(text.length>input.maxLength)return warn('正文和回复引用合计超过长度上限，请缩短正文或删除引用。')
 const uploaded=[],expectedTurnId=state.activeTurnId
 warn();submitting=true;input.readOnly=true;lamp()
 try{
   const files=[]
   for(const attachment of attachments){
     if(!attachment.image){
       const {kind,path,name}=attachment
       files.push(['skill','app'].includes(kind)?{kind,path,name}:{path})
       continue
     }
     const response=await fetch('/clipboard-image',{method:'POST',
       headers:{'Content-Type':attachment.image.type,'X-Moss':token},
       body:attachment.image,signal:AbortSignal.timeout(15000)})
     const saved=await response.json()
     if(!response.ok)throw Error(saved.error||'无法保存剪贴板图片。')
     uploaded.push(saved.path)
     files.push({path:saved.path})
   }
   window.mossVoice?.end()
   const result=await rpc(action,{text,id,model,permission:busy?state.activePermission:permission,effort,files,cwd,expectedTurnId,operation:'add',plan})
   const sentFrom=id
   drafts.delete(sentFrom)
   draftPlan=false
   input.value=''
   attachments=[]
   replyQuotes=[]
   const cleared=saveDraft(sentFrom,null)
   if(action!=='send'){
     fitDraft();renderAttachments()
     await cleared
     rev=-1
     if(action==='queue')refreshMessageQueue(true)
     return
   }
   id=result.id;rev=-1;fitDraft()
   if(!sentFrom)window.mossLibrary?.created(id)
   state.state='think';state.activeTurnId=result.activeTurnId||'';state.activePermission=result.permission
   state.running={...state.running,[id]:'think'}
   renderAttachments()
   if(result.model)model=result.model
   if(result.effort)effort=result.effort
   state.meta={lastRoute:state.meta?.id===result.id?state.meta.lastRoute:null,id:result.id,title:result.title,cwd:result.cwd,projectless:result.projectless,model:result.model,permission:result.permission,effort:result.effort||''}
   draw();article.scrollTop=article.scrollHeight;input.focus()
   await cleared
 }catch(e){
   if(action==='send'||!/超时|连接|退出|abort|fetch/i.test(e.message))
     for(const path of uploaded)rpc('discardImage',{path}).catch(()=>{})
   warn(e.message)
 }
 finally{submitting=false;input.readOnly=!!state.meta?.readOnly;lamp();input.focus()}
}
function stopOnClick(){
 return state.state!=='wait'&&!input.value.trim()&&!attachments.length&&!replyQuotes.length
}
function syncDraftActions(){
 const btn=$('.send'),stop=stopOnClick(),label=stop?'停止当前任务':'发送'
 if(btn.getAttribute('aria-label')!==label){
   btn.innerHTML=stop?'<span class="stop"></span>':'<i>'+svg('up')+'</i>'
   btn.title=label;btn.setAttribute('aria-label',label)
 }
 btn.disabled=submitting||!!accessPrompt&&!stop
}

let queueViewKey='',queueViewRequest=0
const queueEdits=new Map()
async function refreshMessageQueue(force=false){
 const panel=$('#messageQueue'),thread=id,expectedTurnId=state.activeTurnId
 const key=state.queue&&state.ready&&thread&&state.meta?.id===thread&&!state.meta.readOnly?
   JSON.stringify([thread,state.queueRevision,state.state==='wait',expectedTurnId]):''
 if(!force&&queueViewKey===key)return
 queueViewKey=key
 const version=++queueViewRequest
 if(panel.dataset.thread!==thread||!key){panel.replaceChildren();panel.hidden=true;queueEdits.clear()}
 panel.dataset.thread=thread
 if(!key)return
 try{
   const {entries}=await rpc('queue',{id:thread,operation:'list'})
   if(thread!==id||version!==queueViewRequest)return
   const follow=followingConversation()
   const active=panel.contains(document.activeElement)?document.activeElement:null
   const previousScroll=panel.scrollTop
   for(const entryId of queueEdits.keys()){
     if(!entries.some(entry=>entry.id===entryId))queueEdits.delete(entryId)
   }
   panel.replaceChildren()
   panel.hidden=!entries.length
   if(follow)queueMicrotask(()=>{if(thread===id)article.scrollTop=article.scrollHeight})
   if(!entries.length)return
   const heading=make('strong',null,'queue-heading')
   heading.append(icon('timer'),make('span','排队中'),make('small',String(entries.length)))
   panel.append(heading)
   for(const [index,entry] of entries.entries()){
     const row=make('div',null,'queued-message'),controls=make('div',null,'queue-controls')
     const summary=[entry.text,...entry.attachments].filter(Boolean).join(' · ')
     const label=make('div',summary||'附件消息','queue-text')
     label.title=summary
     row.append(label)
     const button=(title,handler)=>{
       const btn=make('button',title,'btn')
       btn.type='button';btn.onclick=handler;controls.append(btn)
       return btn
     }
     const change=async(operation,fields)=>{
       if(thread!==id||controls.inert||submitting)return
       controls.inert=true
       try{
         await rpc('queue',{id:thread,entryId:entry.id,operation,permission,...fields})
         if(thread===id){
           if(operation==='update'||operation==='delete')queueEdits.delete(entry.id)
           void refreshMessageQueue(true)
         }
       }catch(error){
         if(thread===id){
           void refreshMessageQueue(true)
           warn(error.message)
         }
       }
       finally{controls.inert=false}
     }
     if(state.state==='wait')button('立即发送',()=>change('start',{text:entry.text,files:entry.attachments})).classList.add('queue-primary')
     else if(expectedTurnId&&state.steer)button('插入本轮',()=>change('steer',{expectedTurnId})).classList.add('queue-primary')
     function edit(resuming=false){
       if(row.querySelector('textarea'))return
       const draft=queueEdits.get(entry.id)||{original:entry.text,text:entry.text}
       queueEdits.set(entry.id,draft)
       const editor=make('textarea');editor.value=draft.text;editor.maxLength=30000
       editor.dataset.entry=entry.id
       editor.oninput=()=>{draft.text=editor.value}
       editor.setAttribute('aria-label','编辑排队消息')
       label.replaceWith(editor)
       if(!resuming)editor.focus()
       else if(active?.dataset.entry===entry.id){
         editor.focus({preventScroll:true})
         editor.setSelectionRange(active.selectionStart,active.selectionEnd)
       }
       const existing=[...controls.children];existing.forEach(btn=>btn.hidden=true)
       button('保存',()=>change('update',{text:editor.value,expectedText:draft.original}))
       button('取消',()=>{
         queueEdits.delete(entry.id)
         editor.replaceWith(label)
         controls.replaceChildren(...existing)
         existing.forEach(btn=>btn.hidden=false)
       })
     }
     button('编辑',()=>edit())
     button('移除',()=>change('delete'))
     for(const [offset,title] of [[-1,'上移'],[1,'下移']]){
       if(!entries[index+offset])continue
       const move=button(offset<0?'↑':'↓',()=>{
         const order=entries.map(item=>item.id)
         const neighbor=order[index+offset]
         order[index+offset]=entry.id
         order[index]=neighbor
         change('reorder',{order})
       })
       move.title=title;move.setAttribute('aria-label',title)
     }
     row.append(controls);panel.append(row)
     if(queueEdits.has(entry.id))edit(true)
   }
   panel.scrollTop=previousScroll
 }catch(error){
   if(thread===id&&version===queueViewRequest){
     const retry=make('button','无法读取队列 · 重试','btn')
     retry.type='button'
     retry.onclick=()=>refreshMessageQueue(true)
     panel.replaceChildren(retry);panel.hidden=false;warn(error.message)
   }
 }
}

function renderQuestion(panel,request){
 const key=request?JSON.stringify([id,request.key]):''
 if((panel.dataset.question||'')===key)return
 panel.dataset.question=key
 panel.replaceChildren()
 panel.hidden=!request
 if(!request)return

 const thread=id,form=make('form',null,'question-form')
 const bar=make('div',null,'question-bar')
 const heading=make('span')
 bar.append(icon('questionCircle'),heading)
 const pager=make('div',null,'question-pager')
 const counter=make('span')
 function pageButton(title,step){
   const button=make('button')
   button.type='button'
   button.title=title
   button.setAttribute('aria-label',title)
   button.append(icon('right'))
   button.onclick=()=>showPage(page+step)
   return button
 }
 const previous=pageButton('上一题',-1),next=pageButton('下一题',1)
 pager.append(previous,counter,next)
 pager.hidden=request.questions.length===1
 bar.append(pager)

 const content=make('div',null,'question-content')
 const footer=make('div',null,'question-footer')
 const action=make('button',null,'question-action')
 action.type='button'
 const pages=request.questions.map((question,index)=>{
   const group=make('fieldset')
   const title=make('legend',question.question)
   title.tabIndex=-1
   group.append(title)
   const options=question.options||[]
   const radios=[]
   function radio(){
     const input=make('input')
     input.type='radio'
     input.name='question-'+index
     radios.push(input)
     return input
   }
   for(const [number,option] of options.entries()){
     const label=make('label',null,'question-option')
     const copy=make('span',null,'question-option-copy')
     copy.append(make('span',option.label))
     if(option.description)copy.append(make('small',option.description))
     const badge=make('span',String(number+1),'question-number')
     badge.setAttribute('aria-hidden','true')
     label.append(radio(),badge,copy,icon('check'))
     group.append(label)
   }
   let custom,free
   if(question.isOther||!options.length){
     custom=make('div',null,'question-custom')
     free=make('input')
     free.type=question.isSecret?'password':'text'
     free.maxLength=4000
     free.placeholder=options.length?'或填写其他回答':'填写回答'
     free.autocomplete='off'
     free.setAttribute('aria-label',question.question+' · '+free.placeholder)
     if(options.length){
       const other=radio()
       other.setAttribute('aria-label','自定义回答')
       other.onchange=()=>free.focus()
       free.oninput=()=>{other.checked=true}
       free.onfocus=()=>{
         if(free.value){other.checked=true;updateAction()}
       }
       custom.append(other)
     }
     custom.append(icon('pencil'),free)
     footer.append(custom)
   }
   content.append(group)
   function answer(){
     const selected=radios.findIndex(input=>input.checked)
     if(options.length&&selected<0)return ''
     return options[selected]?.label??free?.value??''
   }
   return {question,group,title,custom,answer}
 })
 footer.append(action)
 form.append(bar,content,footer)
 panel.append(form)
 let page=0,sending=false
 function firstMissing(){
   return pages.findIndex(item=>!item.answer().trim())
 }
 function updateAction(){
   const last=page===pages.length-1
   const missing=firstMissing()
   const jump=last&&missing>=0&&missing!==page
   const label=sending?'提交中…':jump?'去第 '+(missing+1)+' 题':last?'提交回答':'下一题'
   if(action.textContent!==label)action.replaceChildren(label,icon(last&&!jump?'up':'right'))
   action.disabled=sending||!pages[page].answer().trim()
   previous.disabled=sending||page===0
   next.disabled=sending||last
 }
 function showPage(index,focus=true){
   if(sending||!pages[index])return
   const follow=followingConversation()
   page=index
   const current=pages[page]
   heading.textContent=current.question.header||'问题'
   counter.textContent=(page+1)+' / '+pages.length
   for(const item of pages){
     item.group.hidden=item!==current
     if(item.custom)item.custom.hidden=item!==current
   }
   content.scrollTop=0
   updateAction()
   if(focus)current.title.focus({preventScroll:true})
   if(follow)article.scrollTop=article.scrollHeight
 }
 form.oninput=updateAction
 form.onchange=updateAction
 form.onsubmit=event=>event.preventDefault()
 action.onclick=async()=>{
   if(thread!==id||sending||action.disabled)return
   if(page<pages.length-1)return showPage(page+1)
   const missing=firstMissing()
   if(missing>=0)return showPage(missing)
   const answers=Object.fromEntries(pages.map(item=>[item.question.id,item.answer()]))
   sending=true
   updateAction()
   for(const input of form.querySelectorAll('input'))input.disabled=true
   try{
     await rpc('answer',{id:thread,key:request.key,answers})
     rev=-1
   }catch(error){
     if(thread!==id||!form.isConnected)return
     sending=false
     for(const input of form.querySelectorAll('input'))input.disabled=false
     updateAction()
     warn(error.message)
   }
 }
 showPage(0,false)
}

function positionPanel(){
 if(!panel.open)return
 const w=panel.offsetWidth,h=panel.offsetHeight,vw=window.innerWidth,vh=window.innerHeight,gap=8,pad=8
 const a=panelAnchor&&panelAnchor.isConnected?panelAnchor.getBoundingClientRect():null
 let left,top
 if(a&&(a.width||a.height)){
   left=a.left+a.width/2-w/2
   left=Math.max(pad,Math.min(left,vw-w-pad))
   if(a.top-gap-h>=pad)top=a.top-gap-h
   else if(a.bottom+gap+h<=vh-pad)top=a.bottom+gap
   else top=Math.max(pad,Math.min(vh-h-pad,vh/2-h/2))
 }else{left=(vw-w)/2;top=(vh-h)/2}
 panel.style.left=Math.round(left)+'px';panel.style.top=Math.round(top)+'px'
}
function modal(kind,anchor){
 if(anchor)lastAnchor=anchor
 panelAnchor=anchor||lastAnchor
 browse=null
 panel.classList.remove('wide')
 const box=info;box.replaceChildren()
 const titles={access:'权限模式',model:'模型与思考强度',projects:'选择项目',name:'显示名称来源'}
 $('#head').textContent=titles[kind]||''
 if(kind==='access'){
   let list=state.permissions||[]
   if(!list.length)list=[{id:'read-only',label:'只读模式',hint:'可以读取文件，不能修改或写入'},{id:'workspace-write',label:'工作区可写',hint:'只能在当前项目目录内修改文件'}]
   for(const p of list){
     const b=make('button','','opt'+(p.id===permission?' cur':''));b.type='button'
     b.append(make('b',p.label),make('small',p.id===permission?'当前':''))
     if(p.hint)b.title=p.hint
     b.onclick=async()=>{
       panel.close()
       if(p.id==='danger-full-access'&&permission!=='danger-full-access'){
         const thread=id,dir=cwd,epoch=state.accountEpoch
         const reason=accessWarning+' 当前对话后续消息和排队任务将自动批准命令、文件修改和额外权限请求。切换对话、目录或权限后失效。'
         if(!await confirmAccess('为当前对话开启完全访问？',reason,'确认开启完全访问',[['目录',dir]]))return
         if(thread!==id||dir!==cwd||epoch!==state.accountEpoch)return warn('当前会话或目录已变化，请重新确认。')
       }
       applyPermission(p.id)
     }
     box.append(b)
   }
   box.append(make('p','完全访问在当前对话中持续生效。其他模式下，选择「完整授权（本轮）」可批准本轮后续的命令、文件修改和额外权限请求。','hint'))
 }else if(kind==='model'){
   const list=state.models||[]
   if(!list.length)box.append(make('p','登录并连接 Codex 后可读取官方模型列表。'))
   else{
     const wrap=make('div','','model-list');wrap.setAttribute('role','listbox');wrap.setAttribute('aria-label','模型列表')
     for(const m of list){
       const b=make('button','','opt model-opt');b.type='button';b.dataset.modelId=m.id
       const small=make('small','')
       b.append(make('b',m.name||m.id),small)
       if(m.description)b.title=m.description
       b._small=small
       b.onclick=()=>{
         if(model===m.id)return
         model=m.id
         const el=effortList(model)
         if(el.length&&!el.some(e=>e.id===effort))effort=defaultEffortFor(model)||el[0].id
         if(!el.length)effort=defaultEffortFor(model)
         warn();syncModelList();buildEffort();draw()
       }
       wrap.append(b)
     }
     box.append(wrap)
     let effortBox=null
     function syncModelList(){
       for(const b of wrap.children){
         const cur=b.dataset.modelId===model
         b.classList.toggle('cur',cur);b.setAttribute('aria-selected',String(cur))
         b._small.textContent=(cur?'当前 · ':'')+b.dataset.modelId
       }
     }
     function buildEffort(){
       if(effortBox){effortBox.remove();effortBox=null}
       const el=effortList(model)
       if(!el.length)return
       const curIdx=Math.max(0,el.findIndex(e=>e.id===effort))
       const DEFDESC={low:'快速响应，适合简单问题与轻量改动',medium:'常规任务的默认强度',high:'更充分的推理与自检',xhigh:'深度推理，适合复杂改动',max:'最大思考预算，耗时更长',ultra:'极致推理，最全面但最慢',persistent:'持续深度思考，适合长链路任务'}
       effortBox=make('div','','effort')
       const head=make('div','','effort-head')
       const val=make('span','','effort-val')
       head.append(make('span','思考强度','subhead'),val)
       const slider=document.createElement('input');slider.type='range';slider.className='effort-range'
       slider.min='0';slider.max=String(Math.max(0,el.length-1));slider.step='1';slider.value=String(curIdx)
       slider.setAttribute('aria-label','思考强度')
       const tubeWrap=make('div','','effort-slider')
       const tube=make('div','','effort-tube')
       const liquid=make('div','','effort-liquid')
       for(let p=0;p<9;p++)liquid.append(make('i','','particle p'+(p+1)))
       const knob=make('div','','effort-knob')
       tube.append(liquid)
       tubeWrap.append(tube,knob,slider)
       const ticks=make('div','','effort-ticks')
       for(const item of el){
         const tick=make('span',effortLabel(item.id))
         tick.dataset.effort=item.id
         ticks.append(tick)
       }
       const desc=make('p','','effort-desc')
       function paint(){
         const i=Math.max(0,Math.min(el.length-1,Number(slider.value)||0))
         const item=el[i]
         effort=item.id
         const frac=el.length>1?i/(el.length-1):0
         ticks.querySelector('.cur')?.classList.remove('cur')
         ticks.children[i].classList.add('cur')
         effortBox.style.setProperty('--frac',String(frac))
         effortBox.style.setProperty('--flow',(3.8-frac*3.15).toFixed(2)+'s')
         effortBox.style.setProperty('--heat',String(frac))
         effortBox.dataset.level=String(i)
         effortBox.dataset.effort=item.id
         val.textContent=effortLabel(item.id)
         slider.setAttribute('aria-valuetext',val.textContent)
         desc.textContent=item.description||DEFDESC[item.id]||''
       }
       slider.oninput=()=>{paint();draw()}
       effortBox.append(head,tubeWrap,ticks,desc)
       box.append(effortBox)
       paint()
     }
     syncModelList()
     buildEffort()
     requestAnimationFrame(()=>{
       const cur=wrap.querySelector('.opt.cur')
       if(cur&&cur.scrollIntoView)cur.scrollIntoView({block:'nearest'})
     })
   }
 }else if(kind==='projects'){
   const {projects}=projectGroups()
   const cur=cwd||state.work||''
   const standalone=isStandaloneCwd(cur,state.meta)
   const workBtn=make('button','','opt'+(standalone?' cur':''));workBtn.type='button'
   workBtn.append(make('b','不在项目'),make('small',standalone&&!samePath(cur,state.work)?'当前 · 会话专用目录':(standalone?'当前 · ':'')+'默认工作目录'))
   workBtn.title='新对话使用内置工作目录 '+(state.work||'')
   workBtn.onclick=()=>{if(state.work)setCwd(state.work);warn();panel.close();draw()}
   const list=make('div','','project-options')
   for(const g of projects){
     const sel=!standalone&&samePath(cur,g.path)
     const b=make('button','','opt'+(sel?' cur':''));b.type='button'
     b.append(make('b',g.name),make('small',(sel?'当前 · ':'')+g.threads.length+' 个会话'))
     b.title=g.path
     b.onclick=()=>{setCwd(g.path);warn();panel.close();draw()}
     list.append(b)
   }
   if(cur&&!standalone&&!projects.some(g=>samePath(g.path,cur))){
     const b=make('button','','opt cur');b.type='button'
     b.append(make('b',projectName(cur)),make('small','当前 · 其他目录'));b.title=cur;list.append(b)
   }
   if(list.childElementCount)box.append(list,make('hr','','project-divider'))
   box.append(workBtn)
   const browseBtn=make('button','','opt');browseBtn.type='button'
   browseBtn.append(make('b','浏览其他目录…'),make('small','本机文件夹'))
   browseBtn.onclick=()=>openBrowser('dir',cur||state.work||'',path=>{setCwd(path);warn()},lastAnchor)
   box.append(browseBtn)
   box.append(make('p','选择「不在项目」时，新对话使用内置工作目录。继续已有会话时保留原工作目录。','hint'))
 }else if(kind==='name'){
   const a=state.account
   if(!a){box.append(make('p','连接 Codex 后可读取账号字段。'))}
   else{
     const opts=[
       ['email','邮箱地址',a.email],
       ['emailLocal','邮箱前缀',a.email?String(a.email).split('@')[0]:''],
       ['none','不显示名称','（问候语不带名称）'],
     ]
     for(const [key,label,val] of opts){
       const missing=key!=='none'&&(val==null||val==='')
       const b=make('button','','opt'+(nameSource===key?' cur':''));b.type='button'
       b.append(make('b',label),make('small',missing?(key==='none'?'':'未提供'):String(val)))
       if(missing){b.disabled=true;b.title='account/read 未返回该字段或值为 null'}
       else{
         b.title=String(val)
         b.onclick=()=>saveName(key)
       }
       box.append(b)
     }
     box.append(make('p','名称偏好保存在本机。','hint'))
     const form=make('div','','nameform')
     const inp=document.createElement('input');inp.type='text';inp.maxLength=40;inp.placeholder='自定义显示名称';inp.value=nameCustom
     inp.setAttribute('aria-label','自定义显示名称')
     const save=make('button','保存并设为自定义','btn primary');save.type='button'
     save.onclick=()=>{const v=inp.value.trim();if(!v)return;saveName('custom',v)}
     inp.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();save.click()}}
     form.append(inp,save)
     box.append(form)
   }
 }else if(kind){
   box.append(make('p','此项功能已移除。'))
 }
 if(!panel.open)panel.showModal()
 positionPanel()
}
function applyPermission(pid){accessPrompt?.cancel();permission=pid;warn();draw()}

async function openBrowser(mode,start,onPick,anchor){
 if(anchor)lastAnchor=anchor
 panelAnchor=anchor||lastAnchor
 browse={mode,path:'',parent:null,entries:[],drives:[],selected:new Map(),onPick,loading:true,error:'',truncated:false}
 panel.classList.add('wide')
 $('#head').textContent=mode==='dir'?'选择项目目录':mode==='replace'?'重新关联 · 选择新文件或目录':'添加文件'
 info.replaceChildren()
 if(!panel.open)panel.showModal()
 await browseGo(start)
}
async function browseGo(target){
 const b=browse;if(!b)return
 b.loading=true;b.error=''
 renderBrowse()
 try{
   const r=await rpc('browse',{path:target||''})
   if(browse!==b)return
   if(b.mode==='replace')b.selected.clear()
   b.path=r.path||'';b.parent=r.parent||null;b.entries=r.entries||[];b.drives=r.drives||[];b.truncated=!!r.truncated
 }catch(e){if(browse===b)b.error=e.message||'无法读取该目录'}
 b.loading=false
 if(browse===b){renderBrowse();positionPanel()}
}
function renderBrowse(){
 const b=browse;if(!b)return
 const wrap=make('div','','browser')
 const row=make('div','','pathrow')
 const pathInput=document.createElement('input');pathInput.type='text';pathInput.value=b.path
 pathInput.placeholder='输入绝对路径，回车跳转';pathInput.setAttribute('aria-label','当前路径')
 pathInput.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();browseGo(pathInput.value.trim())}}
 const go=make('button','前往','btn');go.type='button';go.onclick=()=>browseGo(pathInput.value.trim())
 const up=make('button','上级','btn');up.type='button';up.disabled=!b.parent;if(b.parent)up.onclick=()=>browseGo(b.parent)
 row.append(pathInput,go,up)
 wrap.append(row)
 if(b.drives&&b.drives.length){
   const dr=make('div','','drives')
   for(const d of b.drives){const btn=make('button',d,'btn');btn.type='button';btn.onclick=()=>browseGo(d);dr.append(btn)}
   wrap.append(dr)
 }
 const list=make('div','','list')
 if(b.loading)list.append(make('div','正在读取目录…','msg'))
 else if(b.error)list.append(make('div','无法读取：'+b.error,'msg err'))
 else{
   const entries=b.entries.filter(e=>b.mode==='dir'?e.isDirectory:(e.isDirectory||e.isFile))
   if(!entries.length)list.append(make('div',b.mode==='dir'?'此目录下没有子目录':'此目录下没有可选文件','msg'))
   for(const e of entries){
     const full=joinPath(b.path,e.name)
     const selected=b.selected.has(full)
     const item=make('button','','item');item.type='button';item.setAttribute('aria-selected',String(!!selected))
     item.append(icon(e.isDirectory?'folder':'file'),make('span',e.name))
     if(e.isDirectory&&b.mode==='file')item.append(make('small','进入'))
     else if(selected)item.append(make('small','已选'))
     item.onclick=()=>{
       if(e.isDirectory){browseGo(full);return}
       if(b.mode==='dir')return
       if(b.selected.has(full))b.selected.delete(full)
       else{
         if(b.mode==='replace')b.selected.clear()
         b.selected.set(full,e.name)
       }
       renderBrowse()
     }
     list.append(item)
   }
   if(b.truncated)list.append(make('div','目录条目过多，仅显示前 600 项，可直接输入子路径跳转。','msg'))
 }
 wrap.append(list)
 const foot=make('div','','foot')
 if(b.mode==='file')foot.append(make('small',b.selected.size?'已选 '+b.selected.size+' 个文件':'点击文件进行多选'))
 const cancel=make('button','取消','btn');cancel.type='button';cancel.onclick=()=>panel.close();foot.append(cancel)
 const caption=b.mode==='replace'?(b.selected.size?'关联所选文件':'关联当前目录'):b.mode==='dir'?'选择此目录':'添加'+(b.selected.size?' ('+b.selected.size+')':'')
 const confirm=make('button',caption,'btn primary');confirm.type='button'
 confirm.disabled=b.loading||!!b.error||!b.path||(b.mode==='file'&&!b.selected.size)
 confirm.onclick=()=>{
   if(b.mode==='replace')b.onPick(b.selected.keys().next().value||b.path)
   else if(b.mode==='dir')b.onPick(b.path)
   else b.onPick([...b.selected.entries()].map(([p,name])=>({path:p,name})))
   panel.close()
 }
 foot.append(confirm)
 if(b.mode==='file'&&id&&state.threadAttachments)window.mossSessions?.addReferenceList(wrap,b)
 wrap.append(foot)
 info.replaceChildren(wrap)
 positionPanel()
}
function attachmentBlock(){
 if(!online||!state.ready)return '请先通过 MOSS.exe 启动并连接 Codex 后再添加引用。'
 if(state.meta?.readOnly)return '只读会话无法添加引用。'
 if(switching||resolvingDrop)return '正在处理当前对话，请稍候。'
 if(state.state!=='wait'||submitting)return '任务进行中，请稍后再添加引用。'
 return ''
}
function addAttachments(list,overflow=false,skipped=0){
 for(const entry of list){
   if(attachments.some(a=>a.kind===entry.kind&&samePath(a.path,entry.path)))continue
   if(attachments.length>=20){overflow=true;continue}
   attachments.push(entry)
 }
 renderAttachments();lamp()
 const notes=[]
 if(overflow)notes.push('一次最多添加 20 个引用，多余的未加入。')
 if(skipped)notes.push('有 '+skipped+' 项无法读取，请检查本地原件。')
 warn(notes.join(' '))
}
function pickFiles(anchor){
 const reason=attachmentBlock()
 if(reason)return warn(reason)
 openBrowser('file',cwd||state.work||'',addAttachments,anchor)
}

input.addEventListener('paste',async event=>{
 const images=Array.from(event.clipboardData?.items||[])
   .filter(item=>item.kind==='file'&&item.type.startsWith('image/'))
   .map(item=>item.getAsFile()).filter(Boolean)
 if(!images.length)return
 event.preventDefault()
 const reason=attachmentBlock()
 if(reason)return warn(reason)
 const available=20-attachments.length
 if(!available)return addAttachments([],true)
 const added=[]
 for(const image of images.slice(0,available)){
   if(!image.size||image.size>20*1024*1024)return warn('单张剪贴板图片必须大于 0 且最多 20 MB。')
   if(!/^image\/(png|jpeg|webp|gif|bmp)$/.test(image.type))return warn('剪贴板图片格式不受支持。')
   const name='截图-'+crypto.randomUUID().slice(0,8)+'.'+image.type.split('/')[1]
   added.push({name,path:name,image})
 }
 addAttachments(added,images.length>available)
})

const dropArea=$('.workspace')
const dropHint=$('#dropHint')
function isFileDrag(event){return event.dataTransfer?.types.includes('Files')}
function insideDropArea(event){return !panel.open&&dropArea.contains(event.target)}
function clearDropHint(){dropHint.hidden=true;dropArea.classList.remove('dropping')}
function showDropHint(event){
 if(!isFileDrag(event))return
 event.preventDefault()
 const allowed=insideDropArea(event)&&!attachmentBlock()
 event.dataTransfer.dropEffect=allowed?'copy':'none'
 dropHint.hidden=!allowed
 dropArea.classList.toggle('dropping',allowed)
}
document.addEventListener('dragenter',showDropHint,true)
document.addEventListener('dragover',showDropHint,true)
document.addEventListener('dragleave',event=>{
 if(!event.relatedTarget||!dropArea.contains(event.relatedTarget))clearDropHint()
},true)
window.addEventListener('blur',clearDropHint)
document.addEventListener('drop',async event=>{
 clearDropHint()
 if(!isFileDrag(event))return
 event.preventDefault()
 if(!insideDropArea(event))return
 const reason=attachmentBlock()
 if(reason)return warn(reason)
 const files=event.dataTransfer.files
 if(!files.length)return warn('没有可引用的本地文件。')
 const count=files.length
 globalThis.mossDroppedFiles=Array.from(files).slice(0,20)
 resolvingDrop=true
 try{
   const {files:entries,skipped}=await rpc('dropFiles')
   addAttachments(entries,count>20,Math.max(skipped,globalThis.mossDroppedFiles.length-entries.length))
   input.focus({preventScroll:true})
 }catch(e){warn(e.message)}
 finally{delete globalThis.mossDroppedFiles;resolvingDrop=false}
},true)
panel.addEventListener('close',()=>{browse=null;panel.classList.remove('wide')})
panel.addEventListener('click',e=>{
 if(e.target!==panel)return
 const r=panel.getBoundingClientRect()
 if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)panel.close()
})
addEventListener('resize',()=>{if(panel.open)positionPanel()})

all('[data-action]').forEach(button=>button.onclick=()=>{
 const key=button.dataset.action
 const commands={close:()=>panel.close(),send:()=>send(stopOnClick()),new:newConversation,sidebar:toggleSidebar,attach:()=>pickFiles(button),dir:()=>modal('projects',button),access:()=>modal('access',button),model:()=>modal('model',button)}
 if(commands[key])commands[key]()
})
profileEl.onclick=()=>modal('name',profileEl)
all('#choices button').forEach((el,i)=>el.onclick=()=>choose(i))
if(online){
 let listPending=false,readerPending=false,lastList=0
 function refreshVisible(force=false){
   if(!state.ready||document.hidden||switching)return
   if(!listPending&&(force||Date.now()-lastList>=15000)){
     listPending=true
     lastList=Date.now()
     rpc('threads',{passive:true}).then(()=>window.mossLibrary?.refresh()).catch(()=>{}).finally(()=>{listPending=false})
   }
   if(readerPending||!id||state.meta?.id!==id||!state.meta.readOnly||state.meta.archived||
     state.historyPage||state.itemsRevision||historyRequest||body.matches('.token-view,.extensions-view'))return
   const reader=id,epoch=state.accountEpoch
   readerPending=true
   const current=()=>reader===id&&epoch===state.accountEpoch&&state.meta?.readOnly&&!switching
   rpc('readerSync',{id:reader}).then(async data=>{
     if(!data.changed||!current())return
     await poll(false)
     if(current()&&!state.historyPage&&!state.itemsRevision)
       for(const marker of data.readableMarkers)readableMarkers.add(marker)
   }).catch(()=>{}).finally(()=>{readerPending=false})
 }
 setInterval(refreshVisible,3000)
 addEventListener('focus',()=>refreshVisible(true))
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshVisible(true)})
 all('[data-win]').forEach(b=>b.onclick=()=>{
  const op=b.dataset.win
  if(op==='close'){void window.mossRequestClose();return}
  rpc('window',{op}).then(r=>{if(typeof r.max==='boolean')setMaxed(r.max)}).catch(e=>warn(e.message))
 })
 for(const zone of [$('header'),$('.brand')]){
  if(!zone)continue
  zone.addEventListener('pointerdown',beginDrag)
  zone.addEventListener('dblclick',e=>{
   if(!winFrameless||e.target.closest('button,input,textarea,a,select,[data-action]'))return
   rpc('window',{op:'max'}).then(r=>setMaxed(!!r.max)).catch(err=>warn(err.message))
  })
 }
 all('#resize b').forEach(b=>b.addEventListener('pointerdown',beginResize))
 addEventListener('pointermove',e=>{
  if(captionPress?.id===e.pointerId){
   if(!(e.buttons&1)){captionPress=null;return}
   if(Math.hypot(e.screenX-captionPress.x,e.screenY-captionPress.y)>=4){
    captionPress=null
    beginWindowGesture(e,'move')
   }
   return
  }
  const pointer=windowPointer
  if(pointer?.id!==e.pointerId)return
  pointer.pending={dx:Math.round((e.screenX-pointer.x)*pointer.scale),dy:Math.round((e.screenY-pointer.y)*pointer.scale)}
  updateWindowPointer(pointer)
 })
 for(const event of ['pointerup','pointercancel','lostpointercapture']){
  addEventListener(event,e=>{
   if(captionPress?.id===e.pointerId)captionPress=null
   if(windowPointer?.id===e.pointerId)windowPointer=null
  })
 }
 addEventListener('blur',()=>{captionPress=null;windowPointer=null})
}
const expand=$('#expandDraft')
const draftPlanButton=$('#draftPlan')
function clearDraftPlan(){
 if(submitting||input.readOnly)return
 draftPlan=false
 fitDraft()
 input.focus()
}
draftPlanButton.onclick=clearDraftPlan
let expanded=false,draftWidth=0,draftFitFrame=0
function fitDraft(){
 saveDraft()
 draftPlanButton.hidden=!draftPlan
 syncDraftActions()
 if(!input.clientWidth)return
 const line=parseFloat(getComputedStyle(input).lineHeight)
 if(draftPlan)draftPlanButton.style.setProperty('--draft-line-height',line+'px')
 const offset=input.scrollTop
 input.style.height='0px'
 const needed=input.scrollHeight
 expand.hidden=needed<=Math.ceil(line*4)
 if(expand.hidden)expanded=false
 const limit=expanded?Math.min(line*12,innerHeight*.34):line*4
 input.style.height=Math.ceil(Math.max(line*2,Math.min(needed,limit)))+'px'
 input.scrollTop=offset
 if(expand.getAttribute('aria-expanded')===String(expanded))return
 expand.title=expanded?'收起':'展开'
 expand.setAttribute('aria-label',expand.title)
 expand.replaceChildren(icon(expanded?'collapse':'expand'))
 expand.setAttribute('aria-expanded',String(expanded))
}
expand.onclick=()=>{expanded=!expanded;fitDraft();input.focus()}
input.addEventListener('input',fitDraft)
function scheduleDraftFit(){
 if(draftFitFrame)return
 draftFitFrame=requestAnimationFrame(()=>{draftFitFrame=0;fitDraft()})
}
addEventListener('resize',scheduleDraftFit)
new ResizeObserver(([entry])=>{
 if(entry.contentRect.width!==draftWidth){draftWidth=entry.contentRect.width;scheduleDraftFit()}
}).observe(input)
input.maxLength=30000
const slashCommands=[
 ['plan','计划','使用计划模式','bulb'],
 ['goal','会话目标','设置当前会话要持续推进的目标','timer'],
 ['review','代码审查','选择改动、分支、提交或自定义要求','shield'],
 ['new','新建对话','开启一个新会话','new'],
 ['model','模型','选择模型与思考强度','settings'],
 ['permissions','权限','选择访问权限','shield'],
 ['status','用量状态','查看上下文与用量','timer'],
 ['compact','压缩上下文','压缩当前会话上下文','collapse']
]
const slashMenu=$('#slashCommands')
let slashPrefix=''
function slashMatch(){
 if(draftPlan||input.selectionStart!==input.selectionEnd)return null
 return /^\/([a-z]*)$/.exec(input.value.slice(0,input.selectionStart))
}
function renderSlashCommands(){
 const match=slashMatch()
 slashPrefix=match?.[0]||''
 const entries=match?slashCommands.filter(([name])=>name.startsWith(match[1])):[]
 slashMenu.replaceChildren(...entries.map(([name,title,description,symbol])=>{
   const button=make('button')
   const label=make('span','','slash-name')
   label.append(icon(symbol),title)
   button.title='/'+name
   button.append(label,make('span',description,'slash-description'))
   button.type='button'
   button.onclick=()=>{
     if(slashMatch()?.[0]!==match[0])return
     const end=match[0].length
     slashMenu.hidden=true
     input.focus()
     if(name==='plan'){
       if(submitting||switching||resolvingDrop||state.state!=='wait')return warn('请等待当前任务完成。')
       if(input.readOnly||state.meta?.readOnly)return warn('请先打开可编辑的会话。')
       if(!online||!state.ready||blocked)return warn('请等待 Codex 连接。')
       if(!state.plan)return warn('当前 Codex 版本不支持原生计划模式。')
       input.setRangeText('',0,end,'start')
       draftPlan=true
       warn()
       fitDraft()
     }else runSlashCommand('/'+name,end)
   }
   return button
 }))
 slashMenu.firstElementChild?.classList.add('active')
 slashMenu.hidden=!entries.length
}
async function runSlashCommand(command=input.value, end=input.value.length){
 const match=/^\/([a-z]+)(?:\s+([\s\S]*))?$/.exec(command.trim())
 if(!match||!slashCommands.some(([name])=>name===match[1]))return false
 const [,name,argument='']=match
 if(name==='plan')return false
 if(name==='goal'){
   if(!state.goals)warn('当前 Codex 不支持会话目标。')
   else if(argument)warn('请在会话目标窗口中填写目标。')
   else if(!openGoal())warn('请先打开一个已有会话。')
   else{input.setRangeText('',0,end,'start');slashMenu.hidden=true;fitDraft()}
   return true
 }
 if(submitting||switching||resolvingDrop||state.state!=='wait'){warn('请等待当前任务完成。');return true}
 if(state.meta?.readOnly){warn('请先打开可编辑的会话。');return true}
 if(argument){warn('/'+name+' 无需附加参数。');return true}
 if(name==='new'&&(attachments.length||replyQuotes.length)){warn('请先处理当前草稿的附件和引用。');return true}
 if(name==='review'){
   if(!online||!state.ready||blocked){warn('请等待 Codex 连接。');return true}
   if(!state.review){warn('当前 Codex 版本不支持原生代码审查。');return true}
   if(!id||state.meta?.id!==id){warn('请先打开一个已有会话。');return true}
   window.mossSessions.openReview(end)
   return true
 }
 if(name==='compact'){
   const draft=input.value,thread=id
   try{await rpc('compact',{id});warn('已请求压缩当前会话上下文。')}
   catch(e){warn(e.message);return true}
   if(id!==thread||input.value!==draft)return true
 }
 input.setRangeText('',0,end,'start');slashMenu.hidden=true;fitDraft()
 if(name==='new')newConversation()
 if(name==='model')modal('model',$('#model'))
 if(name==='permissions')modal('access',$('#access'))
 if(name==='status')showUsageCard()
 return true
}
input.addEventListener('input',renderSlashCommands)
input.addEventListener('selectionchange',()=>{
 if(!slashMenu.hidden&&(slashMatch()?.[0]||'')!==slashPrefix)renderSlashCommands()
})
input.onkeydown=e=>{
 if(window.mossExtensions?.handleKey(e))return
 const box=slashMenu
 if(e.key==='Escape'){box.hidden=true;return}
 if(draftPlan&&e.key==='Backspace'&&!e.isComposing&&e.keyCode!==229&&!input.selectionStart&&!input.selectionEnd){
   e.preventDefault();clearDraftPlan();return
 }
 if(!box.hidden && !e.isComposing && e.keyCode!==229){
   const active=box.querySelector('.active')
   if(active && (e.key==='ArrowDown'||e.key==='ArrowUp')){
     e.preventDefault()
     const next=e.key==='ArrowDown'?(active.nextElementSibling||box.firstElementChild):(active.previousElementSibling||box.lastElementChild)
     active.classList.remove('active')
     next.classList.add('active')
     next.scrollIntoView({block:'nearest'})
     return
   }
   if(active && e.key==='Enter' && !e.shiftKey){e.preventDefault();active.click();return}
 }
 if(e.key==='Enter'&&!e.isComposing&&!e.shiftKey&&e.keyCode!==229){e.preventDefault();send()}
}
addEventListener('contextmenu',event=>{
 event.preventDefault()
 if(!event.target.closest('.side-item,.search-match,.context-menu,.section-head'))closeContextMenu()
})
addEventListener('pointerdown',event=>{
 if(!contextMenu.contains(event.target))closeContextMenu()
},true)
addEventListener('resize',()=>closeContextMenu())
addEventListener('blur',()=>closeContextMenu())
addEventListener('scroll',event=>{
 if(contextAnchor&&(event.target===document||event.target?.contains?.(contextAnchor)))closeContextMenu()
},true)
addEventListener('wheel',event=>{
 if(event.ctrlKey||event.metaKey)event.preventDefault()
},{passive:false})
addEventListener('keydown',event=>{
 const key=event.key.toLowerCase()
 if(key==='escape'&&accessPrompt&&!document.querySelector('dialog[open]')&&contextMenu.hidden){
   event.preventDefault()
   event.stopPropagation()
   accessPrompt.cancel()
   return
 }
 if(key==='escape'&&!contextMenu.hidden){
   event.preventDefault()
   event.stopPropagation()
   closeContextMenu(true)
   return
 }
 const ctrl=event.ctrlKey||event.metaKey
 if(ctrl&&!event.altKey&&!event.isComposing&&!document.querySelector('dialog[open]')){
   const files=key==='p'&&!event.shiftKey
   const content=key==='f'&&event.shiftKey
   if(files||content||key==='f'&&id){
     event.preventDefault()
     event.stopPropagation()
     if(files||content)window.mossWorkspace.open(content?'content':'files')
     else window.mossReading?.find()
     return
   }
 }
 if(key==='f3'&&!ctrl&&!event.altKey&&!event.isComposing&&!document.querySelector('dialog[open]')){
   event.preventDefault()
   const step=event.shiftKey?-1:1
   if(!$('#conversationFind').hidden||!window.mossWorkspace?.cycle(step))window.mossReading?.repeat(step)
   return
 }
 const browserFunction=['f1','f3','f5','f6','f7','f10','f11','f12','browserback','browserforward','browserrefresh','browserhome'].includes(key)
 const browserKeys=['r','l','t','w','n','p','q','s','o','f','j','d','g','h','u','b','k','e','+','=','-','tab','pagedown','pageup']
 const devToolsShortcut=event.shiftKey&&['i','c'].includes(key)
 const browserCommand=ctrl&&(browserKeys.includes(key)||/^[0-9]$/.test(key)||devToolsShortcut)
 const browserNavigation=event.altKey&&['arrowleft','arrowright','home','d'].includes(key)
 if(browserFunction||browserCommand||browserNavigation){
   event.preventDefault()
   event.stopPropagation()
 }
},true)
let saved=0
try{saved=Number(localStorage.getItem('skin'))}catch{}
cwd=readStore('moss.cwd');if(cwd&&!pathAbs(cwd))cwd=''
selectSkin(!online&&[1,2].includes(saved)?saved:0,online)
draw();renderAttachments()
if(online){void restoreDraft('');poll()}
else warn('当前为离线预览。请双击 MOSS.exe 启动可连接 Codex 的窗口。')
