'use strict'
;(()=>{
 const page=$('#extensionsPage'),entry=$('#extensionsEntry'),tabs=$('#extTabs')
 const search=$('#extSearch'),scope=$('#extScope'),list=$('#extList'),refresh=$('#extRefresh')
 const status=$('#extStatus'),count=$('#extCount'),project=$('#extProject')
 const confirm=$('#extConfirm'),menu=$('#skillSuggestions')
 const sources={user:'用户',repo:'项目',system:'系统',admin:'管理员',plugin:'插件'}
 const context=()=>window.mossWorkspace.context()
 const directory=()=>context().cwd
 const key=app=>JSON.stringify([id,directory(),state.accountEpoch,state.ready,app?state.appInput:state.skillRevision])
 let section='skills'
 const sections={skills:'技能',mcp:'MCP 服务',plugins:'插件',apps:'应用'}
 let catalog=false
 const revision=()=>section==='skills'?state.skillRevision:section==='mcp'?state.mcpRevision:0
 const viewKey=()=>JSON.stringify([section,id,directory(),revision(),state.ready,section==='apps'?state.accountEpoch:null])
 const origin=s=>s.plugin?'plugin':s.scope
 const label=s=>sources[origin(s)]||'其他'
 const matches=(s,word)=>[s.name,s.title,s.description,s.short,s.plugin,s.path].some(v=>v?.toLowerCase().includes(word))
 let data=null,generation=0,pending=false,seen='',menuGeneration=0,cache=null
 let loadingMenu=false
 function button(text,fn,cls=''){
   const el=make('button',text,cls)
   el.type='button';el.onclick=fn
   return el
 }
 function field(parent,title,value){
   if(!value)return
   const row=make('div','','ext-field')
   row.append(make('span',title),make('span',value))
   parent.append(row)
 }
 function ask(title,description,accept){
   $('#extConfirmTitle').textContent=title
   $('#extConfirmBody').textContent=description
   $('#extAccept').textContent=accept
   return new Promise(resolve=>{
     const finish=value=>{confirm.close();resolve(value)}
     $('#extCancel').onclick=()=>finish(false)
     $('#extAccept').onclick=()=>finish(true)
     confirm.oncancel=()=>resolve(false)
     confirm.showModal()
   })
 }
 function selectSkill(s,match){
   const app=s.kind==='app'
   if(submitting||switching||input.readOnly||state.meta?.readOnly||!(app?state.appInput:state.skillInput))return
   if(attachments.length>=20)return warn('请先移除部分引用。')
   if(match)input.setRangeText('',match.start,match.end,'end')
   hideMenu()
   close()
   addAttachments([{kind:app?'app':'skill',name:s.name,path:s.path}])
   fitDraft()
   input.focus()
 }
 async function toggleSkill(s){
   const event=generation,action=s.enabled?'停用':'启用'
   if(pending||!await ask(action+' $'+s.name+'？','将修改 Codex 共享技能设置，其他使用此路径的客户端也会受影响。已提交的任务不会撤回。\n\n'+s.path,action))return
   if(event!==generation)return
   await load({operation:'toggle',name:s.name,path:s.path,enabled:!s.enabled})
 }
 function skillCard(s){
   const card=make('details','','ext-card')
   const header=make('summary'),copy=make('div','','ext-copy')
   const title=make('div','','row')
   title.append(make('b',s.title),make('small',label(s),'ext-badge'))
   copy.append(title,make('span',s.short||s.description||'$'+s.name,'ext-caption'))
   header.append(make('span','$','ext-symbol'),copy,make('small',s.enabled?'已启用':'已停用',s.enabled?'ext-on':''),make('i','›','ext-arrow'))
   const detail=make('div','','ext-detail')
   field(detail,'引用','$'+s.name)
   field(detail,'说明',s.description)
   field(detail,'示例',s.prompt)
   field(detail,'来源',s.plugin)
   field(detail,'依赖',s.tools.join('、'))
   field(detail,'位置',s.path)
   const controls=make('div','','row ext-actions')
   const toggle=button(s.enabled?'停用':'启用',()=>toggleSkill(s))
   toggle.disabled=!data.canWrite||!pathAbs(s.path)
   if(toggle.disabled)toggle.title='当前版本或来源不支持按路径修改技能'
   const use=button('添加到对话',()=>selectSkill(s),'ext-primary')
   use.disabled=!data.canUse||!s.enabled||!!state.meta?.readOnly||!pathAbs(s.path)||attachments.length>=20
   if(use.disabled)use.title=!data.canUse?'当前版本不支持原生技能引用':!s.enabled?'请先启用技能':'请在可编辑的对话中选择可用的技能'
   controls.append(toggle,use)
   detail.append(controls)
   card.append(header,detail)
   card.ontoggle=()=>{if(card.open)card.scrollIntoView({block:'nearest'})}
   return card
 }
 function rowCard(symbol,title,badge,subtitle,stateText,active){
   const card=make('details','','ext-card'),header=make('summary'),copy=make('div','','ext-copy')
   const top=make('div','','row')
   top.append(make('b',title))
   if(badge)top.append(make('small',badge,'ext-badge'))
   copy.append(top,make('span',subtitle,'ext-caption'))
   header.append(make('span',symbol,'ext-symbol'),copy,make('small',stateText,active?'ext-on':''),make('i','›','ext-arrow'))
   const detail=make('div','','ext-detail')
   card.append(header,detail)
   return {card,detail}
 }
 async function reloadMcp(){
   const event=generation
   if(await ask('重新加载 MCP 服务？','Codex 将重新读取所有 MCP 服务的配置。正在连接的服务可能短暂中断。','重新加载')&&event===generation)
     await load({operation:'reload',confirmed:true})
 }
 async function loginMcp(s){
   const event=generation
   if(!await ask('授权 '+s.name+'？','将为当前服务申请登录地址。请核对服务名称和浏览器中的授权范围。','申请登录')||event!==generation)return
   try{
     status.textContent='正在获取授权地址…'
     const link=await rpc('mcp',{...context(),operation:'login',confirmed:true,name:s.name,environmentId:s.environmentId})
     if(event!==generation)return
     if(await ask('打开系统浏览器？','授权站点\n'+link.origin+'\n\n请在浏览器中完成授权，再返回 MOSS。','打开浏览器')&&event===generation){
       await rpc('openUrl',{url:link.url})
     }
     if(event===generation)void load()
   }catch(e){if(event===generation)status.textContent=e.message}
 }
 function renderMcp(word){
   const labels={starting:'连接中',notStarted:'未启动',connected:'已连接',failed:'连接失败',disabled:'已停用',authenticationRequired:'需要登录',cancelled:'已取消'}
   const auth={unknown:'未知',notLoggedIn:'未登录',unsupported:'无需登录或不支持认证',oAuth:'OAuth 已授权',bearerToken:'已配置令牌'}
   const filtered=data.rows.filter(s=>[s.name,s.title,s.description,s.plugin,...s.tools.flatMap(t=>[t.name,t.description])].some(v=>v.toLowerCase().includes(word)))
   count.textContent=filtered.length+' / '+data.rows.length+' 个服务'
   if(data.canReload)list.append(button('重新加载所有服务',reloadMcp,'ext-reload'))
   if(!filtered.length)list.append(make('p',data.rows.length?'没有匹配的服务或工具。':'尚未配置 MCP 服务。','ext-empty'))
   for(const s of filtered){
     const {card,detail}=rowCard('M',s.title,s.tools.length+' 个工具',s.error||s.description||s.origin||s.name,
       labels[s.status]||'状态未知',s.status==='connected')
     field(detail,'服务',s.name)
     field(detail,'版本',s.version)
     field(detail,'环境',s.environmentId)
     field(detail,'站点',s.origin)
     field(detail,'授权',auth[s.auth]||'未知')
     field(detail,'错误',s.error)
     field(detail,'资源',s.resources+' 项')
     if(s.auth==='notLoggedIn'&&data.canLogin)detail.append(button('登录授权',()=>loginMcp(s),'ext-primary'))
     for(const tool of s.tools){
       const item=make('details','','ext-tool')
       item.append(make('summary',tool.name),make('p',tool.description||'未提供说明'),make('pre',JSON.stringify(tool.schema??{},null,2)))
       detail.append(item)
     }
     list.append(card)
   }
 }
 function appReference(s){return {...s,kind:'app',path:'app://'+s.id}}
 function renderApps(word){
   const filtered=data.rows.filter(s=>matches(s,word)||s.plugins.join(' ').toLowerCase().includes(word))
   count.textContent=filtered.length+' / '+data.rows.length+' 个应用'
   if(!filtered.length&&(data.rows.length||!data.directoryUnavailable))
     list.append(make('p',data.rows.length?'没有匹配的应用。':'当前账户没有可见应用。','ext-empty'))
   for(const s of filtered){
     const stateText=!s.enabled?'已停用':s.canUse?'可调用':!s.known?'状态未知':s.connected?'已连接 · 不可调用':'未连接'
     const {card,detail}=rowCard('@',s.name,'',s.description||s.plugins.join('、')||s.id,stateText,s.canUse)
     field(detail,'说明',s.description)
     field(detail,'插件',s.plugins.join('、'))
     field(detail,'标识',s.id)
     const actions=make('div','','row ext-actions')
     if(s.link){
       const connect=button('连接应用',async()=>{
         if(await ask('连接 '+s.name+'？','将打开系统浏览器，请在授权前核对站点和访问范围。\n\n'+s.link.origin,'打开浏览器')){
           try{await rpc('openUrl',{url:s.link.url});status.textContent='请在浏览器中完成授权，返回后点击刷新。'}
           catch(e){status.textContent=e.message}
         }
       })
       actions.append(connect)
     }
     if(s.canUse){
       const use=button('添加到对话',()=>selectSkill(appReference(s)),'ext-primary')
       use.disabled=!!state.meta?.readOnly||attachments.length>=20
       actions.append(use)
     }
     detail.append(actions)
     list.append(card)
   }
 }
 function pluginRequest(s){return {pluginId:s.id,signature:s.signature}}
 function renderPlugins(word){
   if(data.canBrowse){
     const modes=make('div','','row ext-modes')
     for(const [flag,title] of [[false,'已安装'],[true,'可用目录']]){
       const btn=button(title,()=>{catalog=flag;search.value='';void load({operation:'list'})})
       btn.setAttribute('aria-pressed',String(flag===catalog))
       modes.append(btn)
     }
     list.append(modes)
   }
   for(const error of data.errors)list.append(make('p',error,'ext-error'))
   const rows=data.rows.filter(s=>[s.name,s.title,s.description,s.publisher,s.category,s.marketplace,s.marketTitle].some(v=>v.toLowerCase().includes(word)))
   count.textContent=rows.length+' / '+data.rows.length+' 个插件'
   if(!rows.length)list.append(make('p',data.rows.length?'没有匹配的插件。':catalog?'当前目录没有可用插件。':'暂无已安装插件。','ext-empty'))
   for(const s of rows){
     const {card,detail}=rowCard('◇',s.title,s.category,s.short||s.description||s.marketTitle,
       s.installed?(s.enabled?'已启用':'已停用'):(s.canInstall?'可安装':'不可安装'),s.installed&&s.enabled)
     field(detail,'标识',s.id)
     field(detail,'版本',s.version)
     field(detail,'开发者',s.publisher)
     field(detail,'目录',s.marketTitle+(s.marketplacePath?' · '+s.marketplacePath:''))
     field(detail,'来源',s.source)
     field(detail,'能力',s.capabilities.join('、'))
     field(detail,'说明',s.description)
     field(detail,'限制',({disabled_by_admin:'管理员已禁用',plan_not_eligible:'账户方案不支持',required_app_unavailable:'依赖应用不可用'})[s.reason]||s.reason)
     const extra=make('div'),actions=make('div','','row ext-actions')
     detail.append(extra,actions)
     let info,loading=false
     const action=(operation,title,hint,cls='')=>button(title,async()=>{
       const event=generation
       let details=[hint,'插件 · '+s.id,'目录 · '+(s.marketplacePath||s.marketplace),'来源 · '+s.source]
       if(operation==='install'){
         if(!info)return
         details.push('能力 · '+(s.capabilities.join('、')||'未声明'),'MCP 服务 · '+(info.tools.join('、')||'无'),
           '应用 · '+(info.apps.join('、')||'无'),'钩子 · '+(info.hooks.join('、')||'无'),'定时任务 · '+info.scheduled)
       }
       if(await ask(title+' '+s.title+'？',details.join('\n'),title)&&event===generation){
         await load({operation,confirmed:true,...pluginRequest(s),detailSignature:info?.signature})
       }
     },cls)
     if(s.canRemove)actions.append(action('remove','卸载','将从 Codex 共享配置中卸载并移除插件缓存。'))
     if(s.canToggle)actions.append(action('toggle',s.enabled?'停用':'启用','将修改 Codex 共享配置中这个插件的启用状态。'))
     actions.hidden=s.canInspect
     card.ontoggle=async()=>{
       if(!card.open||!s.canInspect||info||loading)return
       loading=true
       extra.textContent='正在读取组件…'
       try{
         info=await rpc('plugins',{...context(),catalog,operation:'inspect',...pluginRequest(s)})
         if(!card.isConnected)return
         extra.replaceChildren()
         if(info.description!==s.description)field(extra,'详情',info.description)
         field(extra,'技能',info.skills.join('、'))
         field(extra,'MCP',info.tools.join('、'))
         field(extra,'应用',info.apps.join('、'))
         field(extra,'钩子',info.hooks.join('、'))
         if(info.scheduled)field(extra,'任务',info.scheduled+' 项')
         if(s.canInstall)actions.append(action('install','安装','请确认信任来源。插件可能引入代码和外部服务。','ext-primary'))
       }catch(e){extra.textContent=e.message}finally{loading=false;actions.hidden=false}
     }
     list.append(card)
   }
 }
 function render(){
   list.replaceChildren()
   count.textContent=''
   if(!data)return
   const word=search.value.trim().toLowerCase()
   if(section==='mcp')return renderMcp(word)
   if(section==='plugins')return renderPlugins(word)
   if(section==='apps')return renderApps(word)
   const filtered=data.rows.filter(s=>(!scope.value||origin(s)===scope.value)&&matches(s,word))
   count.textContent=filtered.length+' / '+data.rows.length+' 项'
   for(const err of data.errors)list.append(make('p',err.path+' · '+err.message,'ext-error'))
   if(!filtered.length)list.append(make('p',data.rows.length?'未找到匹配的技能。':'此目录暂无技能。','ext-empty'))
   for(const s of filtered)list.append(skillCard(s))
 }
 async function load(options={operation:'list',refresh:section!=='apps'}){
   const current=++generation
   seen=viewKey()
   pending=true
   refresh.disabled=true
   project.textContent=project.title=section==='mcp'?(id?'当前会话的 MCP 连接':'默认 MCP 配置'):
     section==='apps'?'当前账户 · 连接与调用状态':directory()||'未选择目录'
   data=cache=null
   render()
   status.classList.add('ext-loading')
   status.textContent=options.operation==='toggle'?'正在更新共享设置…':'正在读取'+sections[section]+'…'
   try{
     if(!state.ready||!state[section])throw Error(state.ready?'当前 Codex 版本不支持'+sections[section]+'。':'请等待 Codex 连接。')
     const result=await rpc(section,{...context(),...(section==='plugins'?{catalog}:{}),...options})
     if(current!==generation)return
     data=result
     if(section==='plugins'&&options.operation!=='list'){catalog=false;search.value=''}
     status.textContent=section==='skills'&&options.operation==='toggle'?'已'+(options.enabled?'启用':'停用')+' $'+options.name:
       options.operation==='reload'?'已请求 Codex 重新加载 MCP 配置。':data.message||''
     render()
   }catch(e){if(current===generation)status.textContent=e.message}
   finally{
     if(current===generation){
       status.classList.remove('ext-loading')
       refresh.disabled=pending=false
       sync()
     }
   }
 }
 function close(){
   if(page.hidden)return
   if(confirm.open)$('#extCancel').click()
   ++generation
   status.classList.remove('ext-loading')
   page.hidden=true
   body.classList.remove('extensions-view')
   entry.setAttribute('aria-expanded','false')
   syncSidebarSelection()
 }
 function open(){
   window.mossPreview?.hide()
   hideMenu()
   document.dispatchEvent(new Event('moss:extensions'))
   body.classList.add('extensions-view')
   page.hidden=false
   entry.setAttribute('aria-expanded','true')
   syncSidebarSelection()
   if(compactWindow.matches)body.classList.remove('compact-sidebar-open')
   changeSection(section)
   search.focus()
 }
 function changeSection(next){
   section=next
   catalog=false
   search.value=scope.value=''
   search.placeholder='搜索'+sections[section]+(section==='mcp'?'或工具':'')
   scope.hidden=section!=='skills'
   for(const tab of tabs.children)tab.setAttribute('aria-pressed',String(tab.dataset.section===section))
   void load()
 }
 for(const [name,title] of Object.entries(sections)){
   const tab=button(title,()=>changeSection(name))
   tab.dataset.section=name
   tabs.append(tab)
 }
 for(const [value,title] of Object.entries({'':'全部来源',...sources}))scope.add(new Option(title,value))
 entry.onclick=open
 $('#extBack').onclick=()=>{close();input.focus()}
 refresh.onclick=()=>load({operation:'list',refresh:true})
 search.oninput=scope.onchange=render
 for(const event of ['moss:usage','moss:preview','moss:conversation'])document.addEventListener(event,()=>{hideMenu();close()})
 page.addEventListener('keydown',e=>{
   if(e.key==='Escape'&&!confirm.open&&!search.value){e.preventDefault();close();input.focus()}
 })
 function hideMenu(){
   menuGeneration++
   loadingMenu=false
   menu.hidden=true
   menu.replaceChildren()
 }
 function trigger(){
   if(!page.hidden||input.readOnly||!state.ready||document.activeElement!==input||input.selectionStart!==input.selectionEnd)return
   const end=input.selectionStart
   const match=/(?:^|\s)([$@])([\p{L}\p{N}._:-]*)$/u.exec(input.value.slice(0,end))
   if(!match||/^[\p{L}\p{N}._:-]/u.test(input.value.slice(end)))return
   const app=match[1]==='@'
   if(app?state.appInput:state.skillInput)return {app,word:match[2].toLowerCase(),start:end-match[2].length-1,end}
 }
 async function suggest(){
   hideMenu()
   const token=trigger()
   if(!token)return
   const current=menuGeneration,source=key(token.app)
   loadingMenu=true
   if(!cache||cache.app!==token.app||cache.source!==source||Date.now()-cache.at>10000)
     cache={source,app:token.app,at:Date.now(),request:rpc(token.app?'apps':'skills',{...context(),operation:'list'})}
   try{
     const response=await cache.request
     if(current!==menuGeneration||key(token.app)!==source||!trigger())return
     const entries=token.app?response.rows.filter(s=>s.canUse).map(appReference):response.rows.filter(s=>s.enabled&&pathAbs(s.path))
     const rows=entries.filter(s=>matches(s,token.word)&&!attachments.some(a=>a.kind===(s.kind||'skill')&&samePath(a.path,s.path)))
     rows.sort((a,b)=>Number(b.name.toLowerCase().startsWith(token.word))-Number(a.name.toLowerCase().startsWith(token.word)))
     for(const s of rows){
       const el=button('',()=>{
         if(current===menuGeneration&&key(token.app)===source&&trigger()?.start===token.start)selectSkill(s,token)
       })
       el.title=s.path
       el.append(make('span',(token.app?'@':'$')+s.name,'slash-name'),make('span',(token.app?'应用':label(s))+' · '+(s.short||s.description),'slash-description'))
       el.onmousedown=e=>e.preventDefault()
       menu.append(el)
     }
     menu.firstElementChild?.classList.add('active')
     menu.hidden=!rows.length
   }catch(e){if(current===menuGeneration){cache=null;warn(e.message)}}
   finally{if(current===menuGeneration)loadingMenu=false}
 }
 function handleKey(e){
   if(e.isComposing||e.keyCode===229)return false
   if(loadingMenu&&!e.shiftKey&&e.key==='Enter'&&trigger()){
     e.preventDefault()
     return true
   }
   if(menu.hidden)return false
   const active=menu.querySelector('.active')
   if(e.key==='Escape'){hideMenu();return true}
   if(['ArrowUp','ArrowDown'].includes(e.key)){
     e.preventDefault()
     const next=e.key==='ArrowDown'?active.nextElementSibling||menu.firstElementChild:active.previousElementSibling||menu.lastElementChild
     active.classList.remove('active')
     next.classList.add('active')
     next.scrollIntoView({block:'nearest'})
     return true
   }
   if((e.key==='Enter'||e.key==='Tab')&&!e.shiftKey){e.preventDefault();active.click();return true}
   return false
 }
 input.addEventListener('input',suggest)
 input.addEventListener('selectionchange',()=>{if(!menu.hidden&&!trigger())hideMenu()})
 input.addEventListener('blur',hideMenu)
 function sync(){
   if(cache&&cache.source!==key(cache.app)){cache=null;void suggest()}
   if(!page.hidden&&!pending&&seen!==viewKey()&&!confirm.open){
     if(data&&section==='skills'&&data.revision>=revision()&&samePath(data.cwd,directory())&&state.ready)seen=viewKey()
     else void load({operation:'list'})
   }
 }
 function renderForm(root,fields){
   const box=make('div','','mcp-form')
   const entries=[]
   for(const f of fields){
     const row=make('div','','mcp-field')
     const title=f.label+(f.label===f.key?'':' · '+f.key)+(f.required?' *':'')
     row.append(make('span',title))
     const limits=[f.hint,f.format,f.min!=null?'最少 '+f.min:'',f.max!=null?'最多 '+f.max:''].filter(Boolean)
     if(limits.length)row.append(make('small',limits.join(' · ')))
     let read
     if(f.type==='array'){
       const group=make('div','','mcp-options'),options=[]
       for(const {label,value} of f.options){
         const item=make('label',null,'row'),check=make('input')
         check.type='checkbox'
         check.checked=Array.isArray(f.initial)&&f.initial.includes(value)
         item.append(check,make('span',label));group.append(item)
         options.push({check,value})
       }
       row.append(group)
       read=()=>{const a=options.filter(o=>o.check.checked).map(o=>o.value);return a.length?a:undefined}
     }else if(f.type==='boolean'||f.options){
       const choices=f.type==='boolean'?[{label:'是',value:true},{label:'否',value:false}]:f.options
       const select=make('select')
       select.setAttribute('aria-label',title)
       select.add(new Option('请选择',''))
       for(const [i,choice] of choices.entries()){
         select.add(new Option(choice.label,String(i)))
         if(choice.value===f.initial)select.selectedIndex=i+1
       }
       row.append(select)
       read=()=>choices[select.selectedIndex-1]?.value
     }else{
       const el=make('input')
       el.setAttribute('aria-label',title)
       el.autocomplete='off'
       const numeric=f.type!=='string'
       el.type=numeric?'number':f.format==='date'?'date':f.format==='email'?'email':'text'
       if(numeric)el.step=f.type==='integer'?'1':'any'
       if(f.format==='date-time')el.placeholder='2026-12-31T16:00:00+08:00'
       el.value=f.initial??''
       row.append(el)
       read=()=>el.value===''?undefined:numeric?el.valueAsNumber:el.value
     }
     box.append(row)
     entries.push({f,read,row})
   }
   box.append(make('small','仅发送给上方服务，请勿填写密码、密钥或验证码。'))
   root.append(box)
   box.values=()=>{
     const values=Object.create(null)
     for(const {f,read,row} of entries){
       const value=read()
       if(value!==undefined)values[f.key]=value
       else if(f.required){row.querySelector('input,select')?.focus();throw Error('请填写「'+f.label+'」。')}
     }
     return values
   }
 }
 window.mossExtensions={handleKey,sync,renderForm}
})()
