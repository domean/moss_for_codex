'use strict'
const fs=require('node:fs'), os=require('node:os'), path=require('node:path')
const {execFileSync}=require('node:child_process')
// 本皮肤用到的 Codex app-server 官方方法 → 期望的参数结构名
const requests={
 'thread/start':'ThreadStartParams',
 'thread/read':'ThreadReadParams',
 'thread/resume':'ThreadResumeParams',
 'thread/unsubscribe':'ThreadUnsubscribeParams',
 'thread/list':'ThreadListParams',
 'thread/name/set':'ThreadSetNameParams',
 'turn/start':'TurnStartParams',
 'turn/interrupt':'TurnInterruptParams',
 'account/read':'GetAccountParams',
 'config/read':'ConfigReadParams',
 'model/list':'ModelListParams',
 'permissionProfile/list':'PermissionProfileListParams',
 'fs/readDirectory':'FsReadDirectoryParams'
}
const notes={'turn/started':'TurnStartedNotification','turn/completed':'TurnCompletedNotification','item/started':'ItemStartedNotification','item/completed':'ItemCompletedNotification','item/agentMessage/delta':'AgentMessageDeltaNotification','thread/tokenUsage/updated':'ThreadTokenUsageUpdatedNotification','account/rateLimits/updated':'AccountRateLimitsUpdatedNotification','thread/name/updated':'ThreadNameUpdatedNotification'}
function learn(req,events){
 const calls=new Map(),incoming=new Map()
 for(const [source,expected,mapping] of [[req,requests,calls],[events,notes,incoming]]){
   const entries=source.oneOf.map(v=>[v.properties.method.enum?.[0]||v.properties.method.const,v.properties.params?.$ref?.split('/').pop()])
   for(const [name,ref] of Object.entries(expected)){
     const known=entries.find(([method,shape])=>method===name&&shape===ref)
     const matches=entries.filter(([method,shape])=>method&&shape===ref)
     // Only remap a method when its known payload has a single matching name.
     const match=known||(matches.length===1&&matches[0])
     if(!match)throw Error('接口不兼容 '+name)
     if(mapping===calls)mapping.set(name,match[0]);else mapping.set(match[0],name)
   }
 }
 return {calls,incoming}
}
function validate(schema,name,keys){
 const data=schema.definitions[name]
 if(!data||!data.properties)throw Error('缺少协议结构 '+name)
 if(!keys.every(k=>Object.hasOwn(data.properties,k)))throw Error('缺少必要字段 '+name)
}
function inspect(exe){
 const tmp=fs.realpathSync(os.tmpdir())
 const folder=fs.mkdtempSync(path.join(tmp,'moss-schema-'))
 try{
   execFileSync(exe,['app-server','generate-json-schema','--out',folder],{timeout:20000,windowsHide:true,stdio:'ignore'})
   const read=name=>JSON.parse(fs.readFileSync(path.join(folder,name+'.json'),'utf8'))
   const req=read('ClientRequest'),events=read('ServerNotification')
   const {calls,incoming}=learn(req,events)
   const has=(schema,name)=>schema.oneOf.some(v=>(v.properties.method.enum?.[0]||v.properties.method.const)===name)
   const supports=(schema,name,keys)=>keys.every(key=>schema.definitions[name]?.properties?.[key])
   const skills=has(req,'skills/list')&&supports(req,'SkillsListParams',['cwds','forceReload'])
   const skillWrite=skills&&has(req,'skills/config/write')&&supports(req,'SkillsConfigWriteParams',['path','enabled'])
   const mcp=has(req,'mcpServerStatus/list')&&supports(req,'ListMcpServerStatusParams',['cursor','limit','threadId'])
   const optional=(method,type,keys)=>has(req,method)&&supports(req,type,keys)
   const workspace={
     files:optional('fuzzyFileSearch','FuzzyFileSearchParams',['query','roots']),
     stream:false,
     watch:optional('fs/watch','FsWatchParams',['watchId','path'])&&optional('fs/unwatch','FsUnwatchParams',['watchId'])&&
       has(events,'fs/changed')&&supports(events,'FsChangedNotification',['watchId','changedPaths'])
   }
   const library={
     sections:optional('threadSection/list','ThreadSectionListParams',['cursor','limit'])&&
       supports(req,'ThreadListParams',['sectionId','sortKey','sortDirection','cursor'])&&
       req.definitions.ThreadSortKey?.enum?.includes('section_position')===true,
     create:optional('threadSection/create','ThreadSectionCreateParams',['name','appearance']),
     update:optional('threadSection/update','ThreadSectionUpdateParams',['sectionId','name','appearance']),
     remove:optional('threadSection/delete','ThreadSectionDeleteParams',['sectionId']),
     move:optional('thread/section/move','ThreadSectionMoveParams',['threadId','sectionId','beforeThreadId']),
     owners:optional('thread/attachmentOwner/list','ThreadAttachmentOwnerListParams',['attachmentType','identityKey','cursor','limit']),
     byId:supports(req,'ThreadListParams',['includedThreadIds']),
     indexed:supports(req,'ThreadListParams',['useStateDbOnly']),
     receipts:false,find:false
   }
   const background={list:false,terminate:false,clean:false}
   const sharedDefaults=optional('config/batchWrite','ConfigBatchWriteParams',['edits','expectedVersion'])&&
     supports(req,'ConfigReadParams',['includeLayers'])&&supports(req,'ConfigEdit',['keyPath','value','mergeStrategy'])&&
     !!req.definitions.MergeStrategy?.enum?.includes('upsert')
   const login=has(req,'account/login/start')&&optional('account/login/cancel','CancelLoginAccountParams',['loginId'])&&
     has(events,'account/login/completed')&&!!req.definitions.LoginAccountParams?.oneOf?.some(p=>p.properties?.type?.enum?.includes('chatgpt'))
   const logout=has(req,'account/logout')
   const sandboxRead=has(req,'windowsSandbox/readiness')
   const terminal=sandboxRead&&optional('command/exec','CommandExecParams',['command','cwd','sandboxPolicy','timeoutMs'])&&
     ['readOnly','workspaceWrite'].every(mode=>req.definitions.SandboxPolicy?.oneOf?.some(v=>v.properties?.type?.enum?.includes(mode)))
   const sandboxSetup=sandboxRead&&optional('windowsSandbox/setupStart','WindowsSandboxSetupStartParams',['mode','cwd'])&&
     has(events,'windowsSandbox/setupCompleted')&&['elevated','unelevated'].every(mode=>req.definitions.WindowsSandboxSetupMode?.enum?.includes(mode))
   const plugins=optional('plugin/installed','PluginInstalledParams',['cwds'])
   const pluginCatalog=optional('plugin/list','PluginListParams',['cwds','forceRefetch'])
   const pluginRead=optional('plugin/read','PluginReadParams',['pluginName','marketplacePath','remoteMarketplaceName'])
   const pluginInstall=pluginCatalog&&pluginRead&&optional('plugin/install','PluginInstallParams',['pluginName','marketplacePath','remoteMarketplaceName'])
   const pluginRemove=plugins&&optional('plugin/uninstall','PluginUninstallParams',['pluginId'])
   const pluginToggle=plugins&&optional('config/value/write','ConfigValueWriteParams',['keyPath','mergeStrategy','value','expectedVersion'])&&
     supports(req,'ConfigReadParams',['includeLayers'])&&!!req.definitions.MergeStrategy?.enum?.includes('upsert')
   const apps=optional('app/list','AppsListParams',['cursor','limit','threadId','forceRefetch'])
   const appRuntime=optional('app/installed','AppsInstalledParams',['threadId','forceRefresh'])
   const appInput=apps&&appRuntime&&!!req.definitions.UserInput?.oneOf?.some(({properties:p})=>
     (p?.type?.enum?.includes('mention')||p?.type?.const==='mention')&&p.name&&p.path)
   const mcpReload=mcp&&has(req,'config/mcpServer/reload')
   const mcpLogin=mcp&&has(req,'mcpServer/oauth/login')&&supports(req,'McpServerOauthLoginParams',['name','threadId','environmentId'])&&
     has(events,'mcpServer/oauthLogin/completed')
   const skillInput=skills&&!!req.definitions.UserInput?.oneOf?.some(({properties:p})=>
     (p?.type?.enum?.includes('skill')||p?.type?.const==='skill')&&p.name&&p.path)
   if(has(req,'turn/steer')&&supports(req,'TurnSteerParams',['threadId','input','expectedTurnId']))calls.set('turn/steer','turn/steer')
   const review=req.definitions.ReviewStartParams?.properties
   const targetFields={uncommittedChanges:'type',commit:'sha',baseBranch:'branch',custom:'instructions'}
   const reviewTargets=has(req,'review/start')&&review?.threadId&&review.target?
     (req.definitions.ReviewTarget?.oneOf||[]).flatMap(({properties})=>{
       const type=properties?.type?.enum?.[0]||properties?.type?.const
       return Object.hasOwn(targetFields,type)&&properties[targetFields[type]]?[type]:[]
     }):[]
   if(reviewTargets.length)calls.set('review/start','review/start')
   const turns=req.definitions.ThreadTurnsListParams?.properties
   if(has(req,'thread/turns/list')&&turns?.cursor&&turns.limit&&turns.itemsView&&turns.sortDirection&&
      req.definitions.TurnItemsView?.oneOf?.some(view=>view.enum?.includes('full'))&&
      req.definitions.ThreadResumeParams?.properties?.excludeTurns)
     calls.set('thread/turns/list','thread/turns/list')
   let queue=false,userInput=false,defaultUserInput=false,plan=false,planContext=false,goals=false,goalBudget=false
   let attachments=false,nativeSearch=false,itemPages=false,accountUsage=false
   let memoryStatus=false,memoryRead=false,memoryMode=false,memoryReset=false
   let realtime=false,voiceRTC=false,voicePCM=false,voiceList=false
   let voiceRead=false,voiceWrite=false
   const remote={}
   const tools={}
   try{
     execFileSync(exe,['app-server','generate-json-schema','--experimental','--out',folder],{timeout:20000,windowsHide:true,stdio:'ignore'})
     const experimental=read('ClientRequest')
     const fields=(shape,keys)=>supports(experimental,shape,keys)
     const notices=read('ServerNotification')
     const enabled=method=>has(experimental,method)
     workspace.stream=enabled('fuzzyFileSearch/sessionStart')&&fields('FuzzyFileSearchSessionStartParams',['sessionId','roots'])&&
       enabled('fuzzyFileSearch/sessionUpdate')&&fields('FuzzyFileSearchSessionUpdateParams',['sessionId','query'])&&
       enabled('fuzzyFileSearch/sessionStop')&&fields('FuzzyFileSearchSessionStopParams',['sessionId'])&&
       has(notices,'fuzzyFileSearch/sessionUpdated')&&has(notices,'fuzzyFileSearch/sessionCompleted')
     library.receipts=enabled('thread/readState/update')&&fields('ThreadReadStateUpdateParams',['threadId','expectedRevision','operation'])
     library.find=enabled('thread/searchOccurrences')&&fields('ThreadSearchOccurrencesParams',['threadId','searchTerm','cursor','limit'])
     background.list=enabled('thread/backgroundTerminals/list')&&fields('ThreadBackgroundTerminalsListParams',['threadId','cursor','limit'])
     background.terminate=background.list&&enabled('thread/backgroundTerminals/terminate')&&fields('ThreadBackgroundTerminalsTerminateParams',['threadId','processId'])
     background.clean=background.list&&enabled('thread/backgroundTerminals/clean')&&fields('ThreadBackgroundTerminalsCleanParams',['threadId'])
     tools.markets=enabled('config/read')
     tools.add=enabled('marketplace/add')&&fields('MarketplaceAddParams',['source','refName'])
     tools.remove=enabled('marketplace/remove')&&fields('MarketplaceRemoveParams',['marketplaceName'])
     tools.upgrade=enabled('marketplace/upgrade')&&fields('MarketplaceUpgradeParams',['marketplaceName'])
     tools.detect=enabled('externalAgentConfig/detect')&&fields('ExternalAgentConfigDetectParams',['cwds','includeHome'])
     tools.migrate=tools.detect&&enabled('externalAgentConfig/import')&&fields('ExternalAgentConfigImportParams',['migrationItems'])&&
       enabled('externalAgentConfig/import/readHistories')
     tools.diagnostics=enabled('server/diagnostics')
     tools.save=enabled('feedback/save')&&fields('FeedbackSaveParams',['classification','reason','includeLogs','savePath'])
     tools.upload=enabled('feedback/upload')&&fields('FeedbackUploadParams',['classification','reason','includeLogs'])
     remote.status=enabled('remoteControl/status/read')
     remote.toggle=remote.status&&enabled('remoteControl/enable')&&enabled('remoteControl/disable')
     remote.pair=remote.status&&enabled('remoteControl/pairing/start')&&enabled('remoteControl/pairing/status')&&
       fields('RemoteControlPairingStartParams',['manualCode'])&&fields('RemoteControlPairingStatusParams',['pairingCode'])
     remote.clients=remote.status&&enabled('remoteControl/client/list')&&fields('RemoteControlClientsListParams',['environmentId','cursor','limit'])
     remote.revoke=remote.clients&&enabled('remoteControl/client/revoke')&&fields('RemoteControlClientsRevokeParams',['clientId','environmentId'])
     remote.projects=enabled('project/list')&&fields('ProjectListParams',['limit','cursor'])
     remote.environment=enabled('environment/status')&&enabled('environment/info')
     remote.add=remote.environment&&enabled('environment/add')&&fields('EnvironmentAddParams',['environmentId','execServerUrl','authBearerToken','connectTimeoutMs'])
     remote.tasks=remote.environment&&fields('ThreadStartParams',['environments','ephemeral'])&&
       fields('TurnStartParams',['environments','sandboxPolicy'])&&fields('TurnEnvironmentParams',['environmentId','cwd'])
     const live=name=>has(experimental,'thread/realtime/'+name)
     const event=name=>has(notices,'thread/realtime/'+name)
     const formats=experimental.definitions.ThreadRealtimeStartTransport?.oneOf||[]
     const accepts=type=>formats.some(t=>t.properties?.type?.enum?.includes(type))
     voiceList=live('listVoices')
     voiceRead=has(experimental,'account/voiceSettings/read')
     voiceWrite=voiceRead&&has(experimental,'account/voiceSettings/write')&&fields('AccountVoiceSettingsWriteParams',['voice'])
     voiceRTC=accepts('webrtc')&&event('sdp')&&supports(notices,'ThreadRealtimeSdpNotification',['threadId','sdp'])
     voicePCM=accepts('websocket')&&live('appendAudio')&&event('outputAudio/delta')&&
       fields('ThreadRealtimeAudioChunk',['data','numChannels','sampleRate','samplesPerChannel'])&&
       fields('ThreadRealtimeAppendAudioParams',['threadId','audio'])
     realtime=live('start')&&live('stop')&&(voicePCM||voiceRTC)&&fields('ThreadStartParams',['ephemeral'])&&
       fields('ThreadRealtimeStartParams',['threadId','outputModality','transport','includeStartupContext','clientManagedHandoffs'])&&
       ['started','transcript/delta','transcript/done','error','closed'].every(event)
     memoryStatus=has(experimental,'memory/status')&&fields('MemoryStatusParams',['minConsolidatedThreads'])
     memoryRead=has(experimental,'thread/memory/read')&&fields('ThreadMemoryReadParams',['threadId'])
     memoryMode=has(experimental,'thread/memoryMode/set')&&fields('ThreadMemoryModeSetParams',['threadId','mode'])&&
       ['enabled','disabled'].every(mode=>experimental.definitions.ThreadMemoryMode?.enum?.includes(mode))
     memoryReset=memoryStatus&&has(experimental,'memory/reset')
     attachments=['add','list','remove'].every(action=>has(experimental,'thread/attachment/'+action))&&
       fields('ThreadAttachmentAddParams',['threadId','attachmentType','identityKey','payload'])&&
       fields('ThreadAttachmentListParams',['threadId','cursor','limit'])&&
       fields('ThreadAttachmentRemoveParams',['threadId','attachmentType','identityKey'])
     nativeSearch=['thread/search/stream','thread/search/stream/cancel','thread/searchOccurrences'].every(name=>has(experimental,name))&&
       fields('ThreadSearchParams',['searchTerm','archived','cursor','limit'])&&fields('ThreadSearchCancelParams',['requestId'])&&
       fields('ThreadSearchOccurrencesParams',['threadId','searchTerm','cursor','limit'])
     itemPages=calls.has('thread/turns/list')&&has(experimental,'thread/items/list')&&
       fields('ThreadItemsListParams',['threadId','turnId','cursor','limit','sortDirection'])&&
       experimental.definitions.TurnItemsView?.oneOf?.some(view=>view.enum?.includes('notLoaded'))
     accountUsage=has(experimental,'account/usage/read')&&fields('GetAccountTokenUsageParams',['threadId'])
     const goalSet=experimental.definitions.ThreadGoalSetParams?.properties
     goals=['get','set','clear'].every(action=>has(experimental,'thread/goal/'+action))&&
       !!goalSet?.objective&&!!goalSet.status&&
       ['active','paused'].every(status=>experimental.definitions.ThreadGoalStatus?.enum?.includes(status))&&
       !!goalSet.origin&&experimental.definitions.ThreadGoalMutationOrigin?.enum?.includes('user')&&
       !!experimental.definitions.ThreadGoalClearParams?.properties?.origin
     goalBudget=!!(goals&&goalSet.tokenBudget)
     planContext=!!experimental.definitions.TurnStartParams?.properties?.additionalContext&&
       !!experimental.definitions.AdditionalContextKind?.enum?.includes('application')
     const modeKinds=experimental.definitions.ModeKind?.enum
     plan=!!(experimental.definitions.TurnStartParams?.properties?.collaborationMode&&
       modeKinds?.includes('plan')&&modeKinds.includes('default')&&experimental.definitions.Settings?.properties?.model)
     queue=Object.entries({
       Add:['input','clientUserMessageId'],List:['cursor'],Update:['input','queuedSubmissionId'],
       Delete:['queuedSubmissionId'],Reorder:['queuedSubmissionIds'],Start:['queuedSubmissionId']
     }).every(([name,keys])=>has(experimental,'thread/queue/'+name.toLowerCase())&&fields('ThreadQueue'+name+'Params',['threadId',...keys]))
     const serverRequests=read('ServerRequest')
     userInput=has(serverRequests,'item/tool/requestUserInput')&&!!serverRequests.definitions.ToolRequestUserInputParams?.properties?.questions
   }catch{}
   if(userInput){
     try{
       const features=execFileSync(exe,['features','list'],{encoding:'utf8',timeout:10000,windowsHide:true})
       defaultUserInput=/^default_mode_request_user_input\s/m.test(features)
     }catch{}
   }
   if(req.oneOf.some(v=>v.properties.method.enum?.includes('thread/compact/start')))calls.set('thread/compact/start','thread/compact/start')
   for(const [method,shape] of [['archive','ThreadArchiveParams'],['unarchive','ThreadUnarchiveParams'],['delete','ThreadDeleteParams'],['revert','ThreadRevertParams'],['fork','ThreadForkParams']]){
     const name='thread/'+method
     if(method==='fork'&&!supports(req,shape,['approvalPolicy']))continue
     if(req.definitions[shape]?.properties?.threadId&&req.oneOf.some(v=>(v.properties.method.enum?.[0]||v.properties.method.const)===name))calls.set(name,name)
   }
   const concise=!!req.definitions.TurnStartParams?.properties?.summary&&
     !!req.definitions.ReasoningSummary?.oneOf?.some(v=>v.enum?.includes('concise'))
   validate(req,'ThreadStartParams',['sandbox','cwd','approvalPolicy'])
   validate(req,'ThreadResumeParams',['threadId','approvalPolicy'])
   validate(req,'ThreadListParams',['limit'])
   validate(req,'ThreadSetNameParams',['threadId','name'])
   validate(req,'TurnStartParams',['threadId','input','sandboxPolicy','model','approvalPolicy'])
   validate(req,'TurnInterruptParams',['threadId','turnId'])
   validate(req,'ModelListParams',['limit'])
   validate(req,'FsReadDirectoryParams',['path'])
   for(const n of ['ItemStartedNotification','ItemCompletedNotification'])validate(events,n,['threadId','item'])
   validate(events,'TurnCompletedNotification',['threadId','turn'])
   const modes=req.definitions.SandboxMode.enum
   if(!modes.includes('read-only'))throw Error('缺少只读权限模式')
   const items=events.definitions.ThreadItem.oneOf.map(v=>v.properties?.type?.enum?.[0]||v.properties?.type?.const).filter(Boolean)
   if(!items.includes('agentMessage'))throw Error('无法解析回复')
   const experimentalApi=!!(workspace.stream||library.receipts||library.find||background.list||
     Object.values(remote).some(Boolean)||realtime||queue||userInput||plan||goals||attachments||nativeSearch||itemPages||accountUsage||memoryStatus||memoryRead||memoryMode||calls.has('thread/turns/list'))
   return {calls,incoming,workspace,library,background,concise,queue,userInput,defaultUserInput,plan,planContext,goals,goalBudget,
     experimentalApi,reviewTargets,attachments,nativeSearch,itemPages,accountUsage,skills,skillWrite,skillInput,mcp,mcpReload,mcpLogin,
     plugins,pluginCatalog,pluginRead,pluginInstall,pluginRemove,pluginToggle,apps,appRuntime,appInput,
     sharedDefaults,login,logout,sandboxRead,sandboxSetup,terminal,
     memoryStatus,memoryRead,memoryMode,memoryReset,
     realtime,voicePCM,voiceRTC,voiceList,voiceRead,voiceWrite,remote,tools,
     modes:new Set(modes),canWrite:modes.includes('workspace-write'),
     extraTools:new Set(items.filter(i=>/ToolCall$|Execution$|^subAgentActivity$/.test(i)))}
 }finally{
   if(path.dirname(folder)===tmp&&path.basename(folder).startsWith('moss-schema-')&&fs.realpathSync(folder)===folder)
     fs.rmSync(folder,{recursive:true,force:true})
 }
}
module.exports={inspect}
