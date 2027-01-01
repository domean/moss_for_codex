'use strict'
;(()=>{
 const page=$('#tokenPage'),entry=$('#tokenEntry')
 const number=n=>new Intl.NumberFormat('zh-CN',{maximumFractionDigits:0}).format(n||0)
 const percent=n=>Number.isFinite(n)?(n*100).toFixed(1)+'%':'暂无数据'
 const day=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
 const el=(tag,text,cls)=>make(tag,text,cls)
 let report,busy=false,opened=false,initialized=false,refreshQueued=false
 page.innerHTML=`<div class="token-heading row"><div><h1>Token 用量</h1><p>本地会话记录中的实际用量</p></div><button type="button" id="tokenBack" class="btn end">返回对话</button></div>
 <div class="token-filters"><label>时间范围<select id="tokenRange"><option value="today">今日</option><option value="yesterday">昨日</option><option value="week">近 7 天</option><option value="month">本月</option><option value="all">全部历史</option><option value="custom">自定义</option></select></label><label>开始日期<input type="date" id="tokenStart"></label><label>结束日期<input type="date" id="tokenEnd"></label><label>项目<select id="tokenProject"><option value="">全部项目</option></select></label><label>模型<select id="tokenModel"><option value="">全部模型</option></select></label><button type="button" class="btn" id="tokenRefresh">刷新</button><button type="button" class="btn" id="tokenExport" disabled>导出 CSV</button></div>
 <p id="tokenStatus" role="status"></p><div id="tokenAlerts" role="status"></div><div id="tokenDetails"></div>
 <details class="token-box" id="tokenSettingsPanel"><summary>费用估算与用量提醒设置</summary><form id="tokenSettingsForm"><p>按每百万 Token 填写模型单价。金额按所选币种计算，单价留空的模型显示未配置。</p><div class="token-filters"><label>币种<select id="tokenCurrency"><option>USD</option><option>CNY</option></select></label><label>每日 Token 阈值<input type="number" min="0" step="1" id="tokenDailyLimit"></label><label>每月 Token 阈值<input type="number" min="0" step="1" id="tokenMonthlyLimit"></label></div><p>阈值为 0 时关闭该项提醒，提醒覆盖所有项目和模型。</p><div class="token-table-wrap"><table><thead><tr><th>模型</th><th>普通输入</th><th>缓存输入</th><th>输出</th></tr></thead><tbody id="tokenPrices"></tbody></table></div><button type="submit" class="btn primary">保存设置</button><span id="tokenSaveStatus" role="status"></span></form></details>`
 const accountPanel=el('details',null,'token-box')
 accountPanel.id='accountUsage'
 const accountTools=el('div',null,'row')
 const accountContent=el('div')
 accountContent.setAttribute('role','status')
 const totalButton=el('button','账户总览','btn')
 const threadButton=el('button','当前会话','btn')
 accountTools.append(totalButton,threadButton)
 accountPanel.append(el('summary','Codex 账户用量'),accountTools,accountContent)
 $('#tokenSettingsPanel').before(accountPanel)
 let usageRequest=0
 const measured=n=>Number.isFinite(n)?number(n):'—'
 const micros=n=>Number.isFinite(n)?(n/1e6).toLocaleString('zh-CN',{maximumFractionDigits:6}):'—'
 async function loadAccountUsage(thread){
   const request=++usageRequest
   totalButton.setAttribute('aria-pressed',String(!thread))
   threadButton.setAttribute('aria-pressed',String(!!thread))
   accountContent.replaceChildren(el('p','正在查询 Codex…'))
   try{
     const result=await rpc('accountUsage',thread?{id:thread}:{})
     if(request!==usageRequest||!opened||!accountPanel.open||thread&&id!==thread)return
     accountContent.replaceChildren()
     if(thread){
       const data=result.threadUsage
       accountContent.append(el('p','估算积分 '+micros(data.estimatedUsageCreditsMicros)+' · 估算美元 '+micros(data.estimatedUsageUsdMicros)+
         ' · 实际美元 '+micros(data.nativeUsageUsdMicros)))
       accountContent.append(table(['模型','思考强度','输入','缓存','输出','合计','估算积分'],(data.groups||[]).map(row=>[
         row.model||'—',row.reasoningEffort||'—',measured(row.inputTokens),measured(row.cachedInputTokens),
         measured(row.outputTokens),measured(row.totalTokens),micros(row.estimatedUsageCreditsMicros)])))
     }else{
       const summary=result.summary
       const cards=el('div',null,'token-cards')
       cards.append(card('累计 Token',measured(summary.lifetimeTokens)),card('单日峰值',measured(summary.peakDailyTokens)),
         card('连续使用天数',measured(summary.currentStreakDays),'最长 '+measured(summary.longestStreakDays)+' 天'),
         card('最长任务',Number.isFinite(summary.longestRunningTurnSec)?formatTurnDuration(summary.longestRunningTurnSec*1000):'—'))
       accountContent.append(cards)
       if(result.dailyUsageBuckets?.length){
         const days=[...result.dailyUsageBuckets].sort((a,b)=>b.startDate.localeCompare(a.startDate))
         accountContent.append(table(['日期','账户 Token'],days.map(row=>[row.startDate,measured(row.tokens)])))
       }
     }
   }catch(error){
     if(request===usageRequest)accountContent.replaceChildren(el('p','查询失败 · '+error.message))
   }
 }
 totalButton.onclick=()=>loadAccountUsage()
 threadButton.onclick=()=>loadAccountUsage(id)
 accountPanel.ontoggle=()=>{if(accountPanel.open&&opened)void loadAccountUsage()}
 function close(){
   usageRequest++
   accountPanel.open=false
   accountContent.replaceChildren()
   opened=false
   body.classList.remove('token-view')
   page.hidden=true
   entry.setAttribute('aria-expanded','false')
   syncSidebarSelection()
 }
 function open(){
   window.mossPreview?.hide()
   document.dispatchEvent(new Event('moss:usage'))
   opened=true
   body.classList.add('token-view')
   page.hidden=false
   accountPanel.hidden=!state.accountUsage
   threadButton.hidden=!id||id!==state.meta?.id
   entry.setAttribute('aria-expanded','true')
   syncSidebarSelection()
   page.focus()
   if(compactWindow.matches)body.classList.remove('compact-sidebar-open')
   refresh()
 }
 entry.onclick=open;$('#tokenBack').onclick=()=>{close();input.focus()}
 document.addEventListener('moss:conversation',close)
 document.addEventListener('moss:extensions',close)
 document.addEventListener('moss:preview',close)
 function range(){
   const end=new Date(),start=new Date();const value=$('#tokenRange').value
   for(const selector of ['#tokenStart','#tokenEnd'])$(selector).parentElement.hidden=value!=='custom'
   if(value==='custom')return
   if(value==='yesterday'){start.setDate(start.getDate()-1);end.setDate(end.getDate()-1)}
   if(value==='week')start.setDate(start.getDate()-6)
   if(value==='month')start.setDate(1)
   $('#tokenStart').value=value==='all'?'':day(start);$('#tokenEnd').value=value==='all'?'':day(end)
 }
 range()
 $('#tokenRange').onchange=()=>{range();refresh()}
 for(const selector of ['#tokenStart','#tokenEnd'])$(selector).onchange=()=>{$('#tokenRange').value='custom';refresh()}
 for(const selector of ['#tokenProject','#tokenModel'])$(selector).onchange=()=>refresh()
 $('#tokenRefresh').onclick=()=>{
   if(accountPanel.open)void loadAccountUsage(threadButton.getAttribute('aria-pressed')==='true'?id:null)
   refresh()
 }
 function options(select,values,label){
   const current=select.value
   select.replaceChildren(el('option',label));select.firstChild.value=''
   for(const value of values){if(!value)continue;const option=el('option',value);option.value=value;select.append(option)}
   select.value=values.includes(current)?current:''
 }
 function settings(data){
   $('#tokenCurrency').value=data.settings.currency
   $('#tokenDailyLimit').value=data.settings.dailyLimit
   $('#tokenMonthlyLimit').value=data.settings.monthlyLimit
   const rows=$('#tokenPrices');rows.replaceChildren()
   for(const model of [...new Set([...data.options.models,...Object.keys(data.settings.prices)])]){
     const row=el('tr');row.dataset.model=model;row.append(el('td',model))
     for(const key of ['input','cached','output']){
       const field=el('input');field.type='number';field.min='0';field.step='any';field.dataset.rate=key
       field.setAttribute('aria-label',model+' '+({input:'普通输入',cached:'缓存输入',output:'输出'})[key]+'单价')
       field.value=data.settings.prices[model]?.[key]??'';field.placeholder='未配置'
       const cell=el('td');cell.append(field);row.append(cell)
     }
     rows.append(row)
   }
 }
 $('#tokenSettingsForm').onsubmit=async e=>{
   e.preventDefault();const status=$('#tokenSaveStatus'),prices={}
   for(const row of $('#tokenPrices').children){
     const fields=[...row.querySelectorAll('input')]
     if(fields.every(f=>f.value===''))continue
     if(fields.some(f=>f.value==='')){status.textContent='请填写该模型的三项单价。';return}
     prices[row.dataset.model]=Object.fromEntries(fields.map(f=>[f.dataset.rate,Number(f.value)]))
   }
   try{
     await rpc('tokenSettings',{settings:{prices,currency:$('#tokenCurrency').value,dailyLimit:Number($('#tokenDailyLimit').value),monthlyLimit:Number($('#tokenMonthlyLimit').value)}})
     status.textContent='已保存';await refresh()
   }catch(err){status.textContent=err.message}
 }
 function box(title){const section=el('section',null,'token-box');section.append(el('h2',title));return section}
 function card(label,value,detail){const card=el('div',null,'token-card');card.append(el('span',label),el('strong',value),el('small',detail||''));return card}
 function table(headers,rows){
   const wrap=el('div',null,'token-table-wrap'),table=el('table'),head=el('thead'),tr=el('tr'),tbody=el('tbody')
   for(const header of headers)tr.append(el('th',header))
   head.append(tr);table.append(head,tbody);wrap.append(table)
   for(const cells of rows){const row=el('tr');for(const value of cells){const cell=el('td');cell.append(value instanceof Node?value:String(value));row.append(cell)}tbody.append(row)}
   if(!rows.length){const cell=el('td','暂无数据');cell.colSpan=headers.length;const row=el('tr');row.append(cell);tbody.append(row)}
   return wrap
 }
function money(row,showPartial=true){return row.unpriced&&row.unpriced===row.total?'未配置单价':`${report.settings.currency} ${row.cost.toFixed(4)}`+(showPartial&&row.unpriced?'（部分）':'')}
 let rankingSort={column:3,direction:-1}
 const ratio=(part,total)=>total?part/total:NaN
 function composition(title,part,whole,label,rest){
   const row=el('div',null,'token-composition'),track=el('div',null,'token-stack')
   const fill=el('span');fill.style.width=(whole?Math.min(100,part/whole*100):0)+'%';track.append(fill)
   row.append(el('h3',title),track,el('p',label+' '+number(part)+' · '+percent(ratio(part,whole))),el('p',rest+' '+number(Math.max(0,whole-part))+' · '+percent(ratio(whole-part,whole))))
   return row
 }
 function trend(data){
   const hourly=!!data.hourly,section=box(hourly?'每小时用量':'每日用量')
   const indexed=new Map((data.hourly||data.daily).map(row=>[row.name,row]))
   const keys=hourly?Array.from({length:24},(_,i)=>String(i).padStart(2,'0')+':00'):[...indexed.keys()]
   const legend=el('p',null,'token-trend-legend')
   for(const [label,kind] of [['输入','input'],['输出','output'],['总量','total']])legend.append(el('span',label,'token-legend-'+kind))
   section.append(legend)
   if(!indexed.size){section.append(el('p','暂无数据'));return section}
   const scroll=el('div',null,'token-plot-scroll'),plot=el('div',null,'token-plot')
   const peak=Math.max(1,...Array.from(indexed.values(),row=>row.total))
   const values=keys.map(key=>indexed.get(key)||{input:0,output:0,total:0})
   for(const [i,key] of keys.entries()){
     const row=values[i],column=el('div',null,'token-column'),space=el('div',null,'token-column-space'),bar=el('div',null,'token-column-bars')
     column.title=key+' · 输入 '+number(row.input)+' · 输出 '+number(row.output)+' · 总量 '+number(row.total)
     column.tabIndex=0;column.setAttribute('aria-label',column.title)
     for(const metric of ['input','output']){const segment=el('span',null,'token-segment-'+metric);segment.style.height=(row[metric]/peak*100)+'%';bar.append(segment)}
     const dot=el('span',null,'token-trend-dot');dot.style.bottom=(row.total/peak*100)+'%'
     space.append(bar,dot);column.append(space,el('small',hourly?key.slice(0,2):key.slice(5)));plot.append(column)
   }
   const line=el('canvas',null,'token-trend-line');line.setAttribute('aria-hidden','true');plot.append(line)
   scroll.append(plot);section.append(scroll)
   requestAnimationFrame(()=>{
     if(!line.isConnected)return
     const width=line.clientWidth,height=line.clientHeight,dpr=devicePixelRatio
     line.width=width*dpr;line.height=height*dpr
     const ctx=line.getContext('2d');ctx.scale(dpr,dpr);ctx.strokeStyle=getComputedStyle(line).color;ctx.lineWidth=1.5;ctx.beginPath()
     values.forEach((row,i)=>ctx.lineTo((i+.5)*width/values.length,height-(row.total/peak)*(height-3)-1));ctx.stroke()
   })
   return section
 }
 let heatYear=0,heatRange=''
 function activityHeatmap(data){
   const section=box('活跃热力图')
   const last=data.range.end||data.daily.at(-1)?.name||data.range.start||day(new Date())
   const first=data.range.start||data.daily[0]?.name||last
   const firstYear=Number(first.slice(0,4)),lastYear=Number(last.slice(0,4))
   const rangeKey=first+' / '+last
   if(rangeKey!==heatRange){heatYear=lastYear;heatRange=rangeKey}
   const totals=new Map(data.daily.map(row=>[row.name,row.total]))
   const peak=data.daily.reduce((max,row)=>Math.max(max,row.total),0)
   const caption='每格代表一天',detail=el('span',caption)
   const scroll=el('div',null,'token-heat-scroll'),grid=el('div',null,'token-calendar')
   const legend=el('div',null,'token-heat-legend'),footer=el('div',null,'token-heat-footer')
   function tile(level){
     const node=el('span',null,'token-heat-tile')
     node.dataset.level=level
     return node
   }
   legend.setAttribute('aria-label','每日 Token 用量从少到多')
   legend.append(tile('outside'),el('span','范围外'),el('span','少'))
   for(let level=0;level<=4;level++)legend.append(tile(level))
   legend.append(el('span','多'));footer.append(detail,legend)
   const previous=el('button','上一年','btn'),next=el('button','下一年','btn'),yearLabel=el('strong')
   const nav=el('div',null,'token-heat-nav');nav.append(yearLabel)
   if(firstYear!==lastYear){
     previous.type=next.type='button'
     previous.onclick=()=>{heatYear--;render()};next.onclick=()=>{heatYear++;render()}
     nav.append(previous,next)
   }
   function render(){
     grid.replaceChildren();detail.textContent=caption;yearLabel.textContent=heatYear+' 年'
     previous.disabled=heatYear<=firstYear;next.disabled=heatYear>=lastYear
     const year=String(heatYear).padStart(4,'0')
     const start=Date.parse(year+'-01-01'),end=Date.parse(year+'-12-31')
     const dayMs=86400000,offset=(new Date(start).getUTCDay()+6)%7
     const weeks=Math.ceil((offset+(end-start)/dayMs+1)/7)
     grid.style.gridTemplateColumns='32px repeat('+weeks+',minmax(13px,1fr))'
     const weekdays=['周一','周二','周三','周四','周五','周六','周日']
     function place(node,column,row){node.style.gridColumn=column;node.style.gridRow=row;grid.append(node)}
     for(const i of [0,2,4,6])place(el('span',weekdays[i]),1,i+2)
     for(let index=0;index<weeks*7;index++){
       const time=start+(index-offset)*dayMs
       const date=new Date(time),key=date.toISOString().slice(0,10),column=2+Math.floor(index/7)
       const inYear=time>=start&&time<=end
       if(inYear&&date.getUTCDate()===1)place(el('span',date.getUTCMonth()+1+'月','token-heat-month'),column,1)
       const outside=!inYear||(data.range.start&&key<data.range.start)||(data.range.end&&key>data.range.end)
       const value=totals.get(key)||0,node=tile(outside?'outside':value?Math.ceil(4*Math.sqrt(value/peak)):0)
       node.title=key+' '+weekdays[index%7]+' · '+(outside?'范围外':number(value)+' Token')
       node.setAttribute('role','img');node.setAttribute('aria-label',node.title)
       place(node,column,index%7+2)
     }
   }
   const inspect=e=>{detail.textContent=e.target.closest('[title]')?.title||caption}
   grid.onpointerover=inspect;grid.onclick=inspect;grid.onpointerleave=()=>{detail.textContent=caption}
   render();scroll.append(grid);section.append(nav,scroll,footer);return section
 }
 function breakdown(title,rows,total,isModel,sessionCount){
   const section=box(title),colors=['var(--a)','#64bfd0','#a898eb','#e6bb73','#80c69b','#7b8495']
   const label=row=>isModel?row.name:(row.name?projectName(row.name):'未记录项目')
   const top=rows.slice(0,5).map(row=>({label:label(row),total:row.total}))
   if(rows.length>5)top.push({label:'其他',total:rows.slice(5).reduce((n,row)=>n+row.total,0)})
   const overview=el('div',null,isModel?'token-model-overview':'token-project-bars'),legend=el('div',null,'token-chart-legend')
   let offset=0
   const stops=top.map((row,i)=>{
     const start=offset;offset+=row.total/total*100
     const item=el('div',null,'token-category'),name=el('span',row.label),value=el('strong',number(row.total)+' · '+percent(ratio(row.total,total)))
     name.style.color=colors[i];item.append(name,value)
     if(!isModel){const track=el('div',null,'token-category-track'),fill=el('span');fill.style.width=(offset-start)+'%';fill.style.background=colors[i];track.append(fill);item.append(track)}
     legend.append(item)
     return colors[i]+' '+start+'% '+offset+'%'
   })
   if(isModel&&top.length){
     const ring=el('div',null,'token-ring');ring.style.background='conic-gradient('+stops.join(',')+')'
     ring.append(el('span',number(rows.length)+' 个模型'));overview.append(ring)
   }
   overview.append(legend);section.append(overview)
   section.append(table([isModel?'模型':'项目','总量','用量占比','输入','输出','缓存命中率','会话数','估算费用'],rows.map(row=>[
     label(row),number(row.total),percent(ratio(row.total,total)),number(row.input),number(row.output),
     percent(ratio(row.cached,row.input)),number(row.sessions)+' · '+percent(ratio(row.sessions,sessionCount)),money(row)
   ])))
   if(rows.length)section.append(el('p','用量占比以筛选总量为分母。会话占比以筛选范围内的去重会话数为分母。'))
   return section
 }
 function draw(data){
   const target=$('#tokenDetails'),s=data.summary
   const openCoverage=$('#tokenCoverage')?.open
   target.replaceChildren()
   const cards=el('div',null,'token-cards'),change=data.yesterday.total?(data.today.total/data.yesterday.total-1):NaN
   cards.append(card('总 Token',s.total?number(s.total):'暂无数据','输入 '+number(s.input)+' · 输出 '+number(s.output)),
     card('缓存命中率',percent(ratio(s.cached,s.input)),'缓存输入 '+number(s.cached)+' / '+number(s.input)),
     card('活跃会话数',number(data.threads.length),'筛选范围内的去重会话'),
    card('估算费用',money(s,false),'单价覆盖 '+percent(ratio(s.total-s.unpriced,s.total))+(s.unpriced>0&&s.unpriced<s.total?'（部分）':'')))
   target.append(cards,el('p','全部项目今日 '+number(data.today.total)+' · 较昨日 '+percent(change)+' · 本月 '+number(data.month.total),'token-today'))
   const charts=el('div',null,'token-chart-grid'),parts=box('用量构成')
   parts.append(composition('输入构成',s.cached,s.input,'缓存输入','普通输入'),composition('输出构成',s.reasoning,s.output,'推理输出','其他输出'))
   charts.append(trend(data),parts);target.append(charts)
   target.append(activityHeatmap(data))
   const groups=el('div',null,'token-group-grid')
   groups.append(breakdown('项目用量',data.projects,s.total,false,data.threads.length),breakdown('模型用量',data.models,s.total,true,data.threads.length));target.append(groups)
   const ranking=box('会话用量排行'),headers=['会话','项目','模型','总 Token','用量占比','缓存命中率','最近用量时间']
   const sorted=[...data.threads].sort((a,b)=>{
     const value=row=>[row.title,row.project,row.models.join(' / '),row.total,row.total,row.input?row.cached/row.input:-1,row.at][rankingSort.column]
     const left=value(a),right=value(b)
     return rankingSort.direction*(typeof left==='number'?left-right:String(left).localeCompare(String(right),'zh-CN'))
   })
   const rankingTable=table(headers,sorted.map(row=>{
     const link=el('button',row.title+(row.archived?' · 已归档':''),'token-thread');link.type='button';link.onclick=()=>openThread(row.name,row.archived)
     return [link,row.project?projectName(row.project):'未记录项目',row.models.join(' / '),number(row.total),percent(ratio(row.total,s.total)),percent(ratio(row.cached,row.input)),new Date(row.at).toLocaleString()]
   }))
   rankingTable.querySelectorAll('th').forEach((th,i)=>{
     const active=rankingSort.column===i,direction=rankingSort.direction
     if(active)th.setAttribute('aria-sort',direction>0?'ascending':'descending')
     const button=el('button',headers[i]+(active?(direction>0?' ↑':' ↓'):''));button.type='button'
     button.onclick=()=>{rankingSort={column:i,direction:active?-direction:(i<3?1:-1)};draw(data);$('#tokenRanking').querySelectorAll('th button')[i]?.focus({preventScroll:true})}
     th.replaceChildren(button)
   })
   ranking.id='tokenRanking';ranking.append(rankingTable);target.append(ranking)
   const coverage=el('details',null,'token-box');coverage.id='tokenCoverage';coverage.open=!!openCoverage
   coverage.append(el('summary','统计范围与数据完整性'),el('p','已读取 '+data.coverage.files+' 个本地会话文件（含归档），'+data.coverage.events+' 条用量记录，最早日期 '+(data.coverage.from||'暂无数据')+'。'),el('p',data.coverage.empty+' 个文件暂无用量，'+data.coverage.unavailable+' 个文件无法读取，'+data.coverage.bad+' 条记录格式异常。'))
   const quotas=quotaWindows()
   if(quotas.length)coverage.append(el('p','订阅额度 · '+quotas.map(({label,remaining})=>label+'剩余 '+Math.round(remaining)+'%').join(' · ')))
   target.append(coverage)
 }
 function alerts(data){
   const notices=[]
   if(data.settings.dailyLimit&&data.today.total>=data.settings.dailyLimit)notices.push(`今日已用 ${number(data.today.total)} Token，达到每日阈值 ${number(data.settings.dailyLimit)}`)
   if(data.settings.monthlyLimit&&data.month.total>=data.settings.monthlyLimit)notices.push(`本月已用 ${number(data.month.total)} Token，达到每月阈值 ${number(data.settings.monthlyLimit)}`)
   $('#tokenAlerts').replaceChildren(...notices.map(n=>el('p',n,'token-alert')))
   $('#tokenAlertDot').hidden=!notices.length
 }
 async function refresh(){
   $('#tokenExport').disabled=true
   if(busy){refreshQueued=true;return}
   if(!online){$('#tokenStatus').textContent='请从 MOSS.exe 启动以读取本地用量。';return}
   const start=$('#tokenStart').value,end=$('#tokenEnd').value
   if(start&&end&&start>end){$('#tokenStatus').textContent='开始日期应早于或等于结束日期。';return}
   busy=true
   $('#tokenRefresh').disabled=true;$('#tokenStatus').textContent='正在读取用量记录…'
   try{
     const data=await rpc('tokenUsage',{start,end,project:$('#tokenProject').value,model:$('#tokenModel').value})
     if(refreshQueued)return
     data.range={start,end};report=data
     options($('#tokenProject'),data.options.projects,'全部项目');options($('#tokenModel'),data.options.models,'全部模型')
     if(!initialized){settings(data);initialized=true}
     else{
       const existing=new Set([...$('#tokenPrices').children].map(row=>row.dataset.model))
       for(const model of data.options.models){
         if(existing.has(model))continue
         const row=el('tr');row.dataset.model=model;row.append(el('td',model))
         for(const key of ['input','cached','output']){
           const field=el('input');field.type='number';field.min='0';field.step='any';field.dataset.rate=key;field.placeholder='未配置'
           field.setAttribute('aria-label',model+' '+key+'单价')
           const cell=el('td');cell.append(field);row.append(cell)
         }
         $('#tokenPrices').append(row)
       }
     }
     draw(data);alerts(data)
     $('#tokenStatus').textContent='最后更新 '+new Date(data.updatedAt).toLocaleString()+' · 每 10 秒自动刷新'
     $('#tokenExport').disabled=false
   }catch(err){if(!refreshQueued)$('#tokenStatus').textContent='读取失败 · '+err.message}
   finally{busy=false;$('#tokenRefresh').disabled=false;if(refreshQueued){refreshQueued=false;refresh()}}
 }
 $('#tokenExport').onclick=()=>{
   if(!report)return
   const rows=[['类别','名称','输入','缓存输入','输出','推理','总量','费用估算','币种','未配置单价的Token']]
   for(const [type,items] of [['汇总',[{name:'所选范围',...report.summary}]],['每日',report.daily],['每小时',report.hourly||[]],['项目',report.projects],['模型',report.models],['会话',report.threads]]){
     for(const row of items)rows.push([type,type==='会话'?row.title:row.name,row.input,row.cached,row.output,row.reasoning,row.total,row.cost,report.settings.currency,row.unpriced])
   }
   const csv=rows.map(row=>row.map(value=>'"'+String(value??'').replace(/^[=+\-@\t\r]/,"'$&").replace(/"/g,'""')+'"').join(',')).join('\r\n')
   const url=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'})),a=el('a');a.href=url;a.download='Token用量-'+day(new Date())+'.csv';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
 }
 setInterval(()=>{if(!document.hidden&&(opened||initialized)&&!busy)refresh()},10000)
 if(online)setTimeout(refresh,2000)
})()
