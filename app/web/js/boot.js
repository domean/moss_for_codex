'use strict'
const bootTheme=(()=>{
 let current,stop=()=>{}
 let connected=false,afterConnection,failureScreen
 let preferences={}
 const startup=(performance.getEntriesByType('navigation')[0]?.type ?? 'navigate')==='navigate'
 const root=document.documentElement
 const releaseCover=()=>root.classList.remove('boot-pending')
 // Cover the first paint while the app reads the saved theme.
 if(startup)root.classList.add('boot-pending')
 function select(skin){
  if(current===skin)return
  const first=current===undefined
  stop()
  current=skin
  if(!first||!startup){
   releaseCover()
   return
  }
  if(extraThemes[skin])return startExtraTheme(skin)
  if(skin!=='550w')return releaseCover()
  const wall=document.querySelector('#wall')
  wall.classList.add('waking')
  const greeting=new Audio('../../art/welcome.wav')
  const layer=document.createElement('div')
  layer.id='boot550'
  layer.tabIndex=-1
  layer.innerHTML=`<div class="field">
   <svg class="dial" viewBox="-150 -150 300 300">
    <circle r="141" stroke-dasharray=".45 2.01" stroke-width="3"/>
    <circle r="135" stroke-dasharray="44 9 1 9"/>
    <circle r="125" stroke="#ed2030" stroke-width="1" stroke-dasharray="24 172.35"/>
    <circle r="118" stroke-dasharray=".6 5.58" stroke-width="2"/>
   </svg>
   <div class="status"><small>550W　 /　 QUANTUM SYSTEMS</small><b></b>　<span></span></div>
   <div class="hint">SPACE　 跳过</div></div>
   <div class="beam"></div><div class="seed"></div>`
  const logo=document.querySelector('#bootLogo').content.querySelector('svg').cloneNode(true)
  logo.classList.add('bootEmblem')
  layer.append(logo)
  const get=s=>layer.querySelector(s)
  const paths=[...logo.querySelectorAll('path')]
  const outlines=paths.map((p,i)=>{
   const line=p.cloneNode()
   line.setAttribute('fill','none')
   line.setAttribute('stroke','#ff2437')
   line.setAttribute('stroke-width',i<3?1.25:.8)
   line.setAttribute('pathLength',1)
   line.style.strokeDasharray='1 1'
   logo.append(line)
   return line
  })
  const target=document.querySelector('h1 img')
  const field=get('.field'),dial=get('.dial'),seed=get('.seed'),beam=get('.beam')
  const stages=['低温系统稳定','量子比特校准','纠错阵列同步','量子核心在线']
  const controller=new AbortController()
  const signal=controller.signal
  let frame,ctx
  let lightFrame
  function lit(){
   cancelAnimationFrame(lightFrame)
   wall.classList.remove('waking')
   wall.style.removeProperty('--darkness')
  }
  function brighten(){
   cancelAnimationFrame(lightFrame)
   if(signal.aborted||greeting.ended)return lit()
   // welcome.wav has a silent tail. Reach full brightness during the last word.
   const p=Math.min(1,greeting.currentTime/1.9)
   wall.style.setProperty('--darkness',1-p*p*(3-2*p))
   if(!greeting.paused)lightFrame=requestAnimationFrame(brighten)
  }
  greeting.addEventListener('playing',brighten,{signal})
  for(const event of ['ended','error','abort'])greeting.addEventListener(event,lit,{signal})
  function clear(){
   cancelAnimationFrame(frame)
   ctx?.close().catch(()=>{})
   ctx=null
   layer.remove()
   target.style.visibility=''
  }
  stop=()=>{
   controller.abort()
   afterConnection=undefined
   lit()
   clear()
   greeting.pause()
   greeting.currentTime=0
  }
  function finish(){
   clear()
   if(preferences.voice===false||readStore('550w.voice')==='off')return lit()
   const speak=()=>{
    wall.classList.add('waking')
    greeting.play().catch(e=>{
     if(e.name==='NotAllowedError'&&!signal.aborted)
      window.addEventListener('click',speak,{once:true,signal})
     else lit()
    })
   }
   // Paint the dark lens before audio starts, including when the intro is skipped.
   const queueSpeech=()=>{frame=requestAnimationFrame(()=>{frame=requestAnimationFrame(speak)})}
   if(online&&!connected)afterConnection=queueSpeech
   else queueSpeech()
  }
  if(preferences.animation===false||matchMedia('(prefers-reduced-motion: reduce)').matches||readStore('550w.boot')==='off'){
   releaseCover()
   frame=requestAnimationFrame(finish)
   return
  }
  document.body.append(layer)
  layer.focus({preventScroll:true})
  target.style.visibility='hidden'
  layer.onclick=e=>{e.stopPropagation();finish()}
  layer.onkeydown=e=>{
   if(['Space','Escape','Enter'].includes(e.code)){
    e.stopPropagation();e.preventDefault();finish()
   }
  }
  // Short electrical transients and a rising compressor hum.
  try{
   ctx=new AudioContext()
   function pulse(at,hz,end,duration,level){
    const osc=ctx.createOscillator(),gain=ctx.createGain(),t=ctx.currentTime+at
    osc.frequency.setValueAtTime(hz,t)
    osc.frequency.exponentialRampToValueAtTime(end,t+duration)
    gain.gain.setValueAtTime(0,t)
    gain.gain.linearRampToValueAtTime(level,t+duration*.12)
    gain.gain.exponentialRampToValueAtTime(.0001,t+duration)
    osc.connect(gain).connect(ctx.destination)
    osc.start(t);osc.stop(t+duration)
   }
   pulse(.22,130,42,.6,.12);pulse(1,130,42,.6,.13)
   pulse(1.5,48,135,6,.11);pulse(1.55,160,1400,1.8,.021)
   pulse(4.7,190,39,1.2,.16);pulse(7.25,1250,780,.15,.04)
  }catch{}
  let start=performance.now()
  const ease=(t,a,b)=>{const x=Math.max(0,Math.min(1,(t-a)/(b-a)));return x*x*(3-2*x)}
  function tick(now){
   const waiting=online&&!connected&&now-start>=7750
   if(waiting)start=now-7750
   const t=(now-start)/1000
   if(t>=9.5)return finish()
   const p=(a,b)=>ease(t,a,b),dock=p(7.85,9.4)
   const box=target.getBoundingClientRect()
   seed.style.opacity=p(0,.25)*(1-p(1.65,2.5))
   seed.style.transform='scale('+(1+.45*Math.sin(t*8)+p(1.4,1.7))+')'
   beam.style.width=88*p(1.5,2.45)+'vw'
   beam.style.opacity=1-p(1.85,2.8)
   const w=Math.min(innerWidth*.52,innerHeight*.8)
   logo.style.width=w+(box.width-w)*dock+'px'
   logo.style.transform=`translate(${(box.left+box.width/2-innerWidth/2)*dock}px,${(box.top+box.height/2-innerHeight/2)*dock}px) scale(${.015+.985*p(1.65,3.75)})`
   logo.style.filter='drop-shadow(0 0 '+(14*(1-p(4.4,5.3)))+'px #ff001866)'
   outlines.forEach((line,i)=>{
    const delay=[3.1,2.45,2.05,2.65,1.65][i]
    line.style.strokeDashoffset=(i<3?-1:1)*(1-p(delay,delay+1.45))
    line.style.opacity=1-p(4.25,4.85)
    paths[i].style.opacity=p(delay+.92,delay+1.65)
   })
   field.style.opacity=1-p(7.95,9.45)
   dial.style.opacity=.62*p(4.25,5.5)*(1-p(7.4,8.35))
   dial.style.transform=`rotate(${-130*(1-p(4.25,7.25))}deg) scale(${.75+.25*p(4.25,5.65)})`
   const stage=Math.min(3,Math.max(0,Math.floor((t-4.85)/.8)))
   get('.status').style.opacity=p(4.6,5)*(1-p(7.75,8.25))
   get('b').textContent='0'+(stage+1)+' / 04'
   get('span').textContent=waiting?'正在连接 Codex…':stages[stage]
   frame=requestAnimationFrame(tick)
  }
  tick(start)
  releaseCover()
 }
 function connectionReady(){
  if(connected)return
  connected=true
  failureScreen?.dismiss()
  afterConnection?.()
  afterConnection=undefined
 }
 function connectionFailed(detail){
  if(!startup||connected||failureScreen)return
  if(extraThemes[current])return showExtraFailure(current,detail)
  if(current!==undefined&&current!=='550w')return
  stop()
  current=null
  const layer=document.createElement('section')
  layer.id='boot550-error'
  layer.setAttribute('role','alert')
  layer.innerHTML='<img src="../../art/550w.svg" alt="550W"><h2>MOSS 链接失败</h2><p></p><button type="button">关闭提示</button>'
  layer.querySelector('p').textContent=detail
  const button=layer.querySelector('button')
  const voice=new Audio('../../art/connection-failed.wav')
  function dismiss(){
   voice.pause()
   layer.remove()
  }
  failureScreen={dismiss}
  button.onclick=dismiss
  layer.onkeydown=e=>{if(e.key==='Escape')dismiss()}
  document.body.append(layer)
  button.focus({preventScroll:true})
  releaseCover()
  if(preferences.voice!==false&&readStore('550w.voice')!=='off')voice.play().catch(()=>{})
 }

 const extraThemes={
  navigator:{
   title:'领航员空间站',subtitle:'THE NAVIGATOR PROJECT',
   stages:['主电源接通','轨道参数校准','通信链路同步','领航员空间站在线'],
   failure:'空间站通信中断',greeting:'领航员空间站已上线，欢迎回来。',
   warning:'领航员空间站通信中断，请检查连接。',
   tones:[72,116,230,520]
  },
  ueg:{
   title:'地球联合政府',subtitle:'UNITED EARTH GOVERNMENT',
   stages:['联合政府终端初始化','全球通信网络接入','数据链路同步','联合政府系统在线'],
   failure:'联合政府终端连接失败',greeting:'欢迎接入地球联合政府。',
   warning:'地球联合政府终端连接失败。',
   tones:[104,156,312,416]
  }
 }
 function speakTheme(skin,words){
  const engine=window.speechSynthesis
  if(!engine||preferences.voice===false||readStore(skin+'.voice')==='off')return ()=>{}
  const utterance=new SpeechSynthesisUtterance(words)
  utterance.lang='zh-CN'
  utterance.rate=skin==='ueg'?.84:.94
  utterance.pitch=skin==='ueg'?.8:1.05
  const chineseVoice=engine.getVoices().find(voice=>voice.localService&&/^zh[-_]CN/i.test(voice.lang))
  if(!chineseVoice)return ()=>{}
  utterance.voice=chineseVoice
  engine.speak(utterance)
  let speaking=true
  utterance.onend=utterance.onerror=()=>{speaking=false}
  return ()=>{if(speaking)engine.cancel()}
 }
 function emblem(skin){
  const mark=document.createElement('span')
  mark.className='theme-emblem'
  mark.style.setProperty('--emblem-url','url("../../art/'+skin+'-emblem.png")')
  mark.setAttribute('aria-hidden','true')
  return mark
 }
 // Artwork coordinates match the transparent margins of the two local emblems.
 function radialCopies(count,shape,offset=0){
  return Array.from({length:count},(_,index)=>
   `<g transform="rotate(${offset+index*360/count})">${shape}</g>`).join('')
 }
 function stationDrawing(){
  const trusses=radialCopies(48,`
   <path d="M160 0L179 11.7 158.6 20.9M160 0H180"/>
   <rect x="163" y="3" width="11" height="5" fill="#b8efff" stroke="none"/>`)
  const arms=radialCopies(4,`
   <path d="M24 -4H164V4H24Z M57 0H164 M107 -4l8 8 8-8 8 8 8-8 8 8 8-8"/>
   <path d="M109 -7h12v14h-12Z M145 -7h10v14h-10Z" fill="#213952"/>
   <path d="M155 -12H183V12H155Z" fill="#112939"/>
   <path d="M160 -9v18m5-18v18m5-18v18m5-18v18"/>`,45)
  return `<svg viewBox="-192 -192 384 384" aria-hidden="true">
   <g class="nav-guide" stroke-width=".8">
    <circle r="211" stroke-dasharray="1 4.52" stroke-width="4"/>
    <circle r="222" stroke-dasharray="65 283.72"/>
    ${radialCopies(4,'<path d="M202 0H236m-12 -4v8"/>')}
   </g>
   <g class="nav-rotor">
    <g class="nav-hull">
     <circle r="187" pathLength="1"/><circle r="180" pathLength="1"/>
     <circle r="160" pathLength="1"/><circle r="102" pathLength="1"/>
    </g>
    <g class="nav-frame">${trusses}${arms}</g>
   </g>
   <g class="nav-hub">
    <circle r="95" stroke-width="9" stroke-dasharray="1 3.97"/>
    <circle r="86"/><circle r="56"/><circle r="51"/>
    ${radialCopies(24,'<path d="M58 0H84m-22 0 20 10" stroke-width=".75"/>')}
    <circle r="26" stroke-width="4"/><circle r="17"/>
    ${radialCopies(4,'<path d="M26 -4H52V4H26Z"/>',45)}
   </g>
   <g class="nav-spine"><path d="M0 -6H157V6H0 M157 -15H190V15H157Z"/>
    <path d="M3 0H186" stroke-width="3"/><circle r="7" fill="white"/></g>
  </svg>`
 }
 function stationSequence(layer){
  const get=selector=>layer.querySelector(selector)
  const drawing=get('.intro-drawing'),rotor=get('.nav-rotor'),hub=get('.nav-hub')
  const hull=get('.nav-hull'),frame=get('.nav-frame'),guide=get('.nav-guide')
  const spine=get('.nav-spine'),dawn=get('.nav-dawn'),sky=get('.nav-sky')
  const badge=get('.intro-mark')
  return p=>{
   const approach=p(.35,4.75),lock=p(4.35,5.85)
   sky.style.transform=`scale(${1+.08*approach})`
   dawn.style.opacity=p(.2,3.6)
   dawn.style.transform=`translateY(${(1-approach)*9}vh)`
   drawing.style.transform=`perspective(1000px) rotateX(${50*(1-approach)}deg) rotateZ(${-24*(1-approach)}deg) scale(${.52+.48*approach})`
   drawing.style.opacity=p(.2,1)*(1-lock)
   guide.style.opacity=.55*p(1,2.25)*(1-p(3.9,5))
   rotor.style.transform=`rotate(${-135*(1-approach)}deg)`
   hub.style.transform=`rotate(${150*(1-p(.2,4.2))}deg)`
   hull.style.strokeDashoffset=1-p(.6,3)
   frame.style.opacity=p(1.45,3.15)*(1-p(4.2,5.45))
   spine.style.transform=`scaleX(${p(2.75,4.2)})`
   badge.style.opacity=p(4.25,5.65)
  }
 }
 function globeDrawing(){
  return `<svg viewBox="-178.5 -178.5 357 357" aria-hidden="true">
   <g transform="translate(0 -26)">
    <g class="meridians">${radialCopies(8,'<path pathLength="1" d="M0 0V-122"/>')}</g>
    ${[24,48,73,96,121].map(r=>`<circle class="latitude" pathLength="1" r="${r}"/>`).join('')}
    <g class="survey">
     <circle r="137" stroke-width=".65"/>
     ${radialCopies(72,'<path d="M142 0h4"/>')}
     ${radialCopies(8,'<path d="M131 0h22m-16 -3v6"/>')}
    </g>
   </g>
  </svg>`
 }
 function governmentSequence(layer){
  const drawing=layer.querySelector('.intro-drawing')
  const circles=[...drawing.querySelectorAll('.latitude')]
  const meridians=drawing.querySelector('.meridians')
  const survey=drawing.querySelector('.survey')
  const mark=layer.querySelector('.intro-mark')
  const map=mark.querySelector('.seal-map'),branches=mark.querySelector('.seal-branches')
  const sheen=mark.querySelector('.seal-sheen')
  const silk=layer.querySelector('.ueg-silk')
  return (p,time)=>{
   silk.style.transform=`translateX(${-5+time*.9}%) scale(1.18)`
   drawing.style.opacity=p(.15,1)*(1-p(3.3,4.7))
   survey.style.opacity=.45*p(.4,1.7)*(1-p(2.65,4.4))
   survey.style.transform=`rotate(${-32*(1-p(.2,4))}deg)`
   meridians.style.strokeDashoffset=1-p(.45,1.85)
   circles.forEach((circle,index)=>{
    circle.style.strokeDashoffset=1-p(.35+index*.21,1.85+index*.23)
   })
   map.style.opacity=p(1.7,3.3)
   map.style.transform=`scale(${.82+.18*p(1.7,3.55)})`
   branches.style.setProperty('--growth',p(2.65,5.25)*120+'%')
   sheen.style.opacity=p(4.5,5.3)*(1-p(5.9,6.65))
   sheen.style.transform=`translateX(${-90+180*p(4.45,6.65)}%)`
  }
 }
 function playThemeEffects(theme){
  let context
  try{
   context=new AudioContext()
   theme.tones.forEach((frequency,index)=>{
    const at=context.currentTime+[.2,1.9,4.4,6.7][index]
    const duration=[1.4,.8,.28,.24][index]
    const oscillator=context.createOscillator(),gain=context.createGain()
    oscillator.frequency.setValueAtTime(frequency,at)
    oscillator.frequency.exponentialRampToValueAtTime(frequency*(index<2?1.25:.78),at+duration)
    gain.gain.setValueAtTime(.0001,at)
    gain.gain.exponentialRampToValueAtTime(index<2?.09:.035,at+.07)
    gain.gain.exponentialRampToValueAtTime(.0001,at+duration)
    oscillator.connect(gain).connect(context.destination)
    oscillator.start(at)
    oscillator.stop(at+duration)
   })
  }catch{}
  return ()=>{if(context)context.close().catch(()=>{})}
 }
 function showExtraFailure(skin,detail){
  stop()
  const theme=extraThemes[skin]
  const layer=document.createElement('section')
  layer.className='theme-intro-error '+skin
  layer.setAttribute('role','alert')
  layer.innerHTML='<h2></h2><p></p><button type="button">关闭提示</button>'
  layer.prepend(emblem(skin))
  layer.querySelector('h2').textContent=theme.failure
  layer.querySelector('p').textContent=detail
  const button=layer.querySelector('button')
  const stopSpeech=speakTheme(skin,theme.warning)
  const dismiss=()=>{
   stopSpeech()
   layer.remove()
  }
  failureScreen={dismiss}
  button.onclick=dismiss
  layer.onkeydown=event=>{if(event.key==='Escape')dismiss()}
  document.body.append(layer)
  button.focus({preventScroll:true})
  releaseCover()
 }
 function startExtraTheme(skin){
  const theme=extraThemes[skin]
  const isStation=skin==='navigator'
  const target=document.querySelector('.hero h1 .theme-emblem')
  const layer=document.createElement('div')
  layer.className='theme-intro '+skin
  layer.tabIndex=-1
  layer.innerHTML=`<div class="intro-scene">
    ${isStation?'<div class="nav-sky"></div><div class="nav-dawn"></div>':'<div class="ueg-silk"></div>'}
   </div>
   <div class="intro-drawing">${isStation?stationDrawing():globeDrawing()}</div>
   <div class="intro-caption">
    <strong>${theme.title}</strong><small>${theme.subtitle}</small>
    <div class="intro-status"><span></span></div>
   </div>
   <button type="button" class="intro-skip">SPACE　跳过</button>`
  const mark=emblem(skin)
  mark.classList.add('intro-mark')
  if(!isStation){
   mark.innerHTML='<i class="seal-map"></i><i class="seal-branches"></i><i class="seal-sheen"></i>'
  }
  layer.append(mark)
  const render=isStation?stationSequence(layer):governmentSequence(layer)
  const caption=layer.querySelector('.intro-caption')
  const status=caption.querySelector('span')
  const scene=layer.querySelector('.intro-scene')
  const skip=layer.querySelector('.intro-skip')
  let frame,finished=false
  let stopSound=()=>{},stopSpeech=()=>{}
  function clear(){
   cancelAnimationFrame(frame)
   stopSound()
   stopSound=()=>{}
   target?.classList.remove('intro-hidden')
   layer.remove()
  }
  stop=()=>{
   afterConnection=undefined
   clear()
   stopSpeech()
  }
  function finish(){
   if(finished)return
   finished=true
   clear()
   const welcome=()=>{stopSpeech=speakTheme(skin,theme.greeting)}
   if(online&&!connected)afterConnection=welcome
   else welcome()
  }
  if(preferences.animation===false||matchMedia('(prefers-reduced-motion: reduce)').matches){
   releaseCover()
   finish()
   return
  }
  document.body.append(layer)
  target?.classList.add('intro-hidden')
  layer.focus({preventScroll:true})
  layer.onclick=event=>{
   event.stopPropagation()
   finish()
  }
  layer.onkeydown=event=>{
   if(['Space','Escape','Enter'].includes(event.code)){
    event.preventDefault()
    event.stopPropagation()
    finish()
   }
  }
  if(preferences.voice!==false)stopSound=playThemeEffects(theme)
  let start=performance.now()
  function tick(now){
   const waiting=online&&!connected&&now-start>=7500
   if(waiting)start=now-7500
   const time=(now-start)/1000
   if(time>=9.5)return finish()
   const progress=(from,to)=>{
    const t=Math.max(0,Math.min(1,(time-from)/(to-from)))
    return t*t*(3-2*t)
   }
   render(progress,time)
   const dock=progress(7.95,9.45)
   if(dock>0){
    const box=target?.getBoundingClientRect()
    if(box?.width&&box.height){
     const x=box.left+box.width/2-innerWidth/2
     const y=box.top+box.height/2-innerHeight*.4
     const scale=1+dock*(box.width/mark.offsetWidth-1)
     mark.style.transform=`translate(${x*dock}px,${y*dock}px) scale(${scale})`
    }else{
     mark.style.opacity=1-dock
    }
   }
   scene.style.opacity=1-progress(7.95,9.48)
   skip.style.opacity=1-progress(7.8,8.15)
   caption.style.opacity=progress(3.6,4.65)*(1-progress(7.75,8.4))
   caption.style.transform=`translateY(${14*(1-progress(3.5,4.9))}px)`
   const lastStage=online&&!connected?2:3
   const stage=Math.max(0,Math.min(lastStage,Math.floor((time-3.85)/1.05)))
   const message=waiting?'正在连接 Codex…':theme.stages[stage]
   if(status.textContent!==message)status.textContent=message
   frame=requestAnimationFrame(tick)
  }
  tick(start)
  releaseCover()
 }
 return Object.assign(select,{connectionReady,connectionFailed,emblem,configure(v){preferences=v||{}}})
})()

