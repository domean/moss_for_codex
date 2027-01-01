'use strict'
const fs=require('node:fs'),os=require('node:os'),path=require('node:path')

// Desktop stores sidebar membership separately from App Server's thread.cwd.
function desktopSettings(home){
 const file=path.join(home,'.codex-global-state.sqlite')
 if(fs.existsSync(file)){
   let db
   try{
     db=new (require('node:sqlite').DatabaseSync)(file,{readOnly:true})
     const rows=db.prepare("SELECT key,value FROM settings WHERE scope='global' AND key IN ('projectless-thread-ids','thread-project-assignments','local-projects')").all()
     if(rows.length)return Object.fromEntries(rows.map(({key,value})=>[key,JSON.parse(value)]))
   }catch{}finally{db?.close()}
 }
 try{return JSON.parse(fs.readFileSync(path.join(home,'.codex-global-state.json'),'utf8'))||{}}catch{return {}}
}
function dirKey(dir){
 return String(dir||'').replace(/\\/g,'/').replace(/^\/\/\?\//,'').replace(/\/+$/,'').toLowerCase()
}
function readProjectless(home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex')){
 const settings=desktopSettings(home)
 const ids=settings['projectless-thread-ids']
 const standalone=new Set(Array.isArray(ids)?ids:[])
 const assignments=settings['thread-project-assignments']||{}
 const roots=new Set(Object.values(settings['local-projects']||{}).flatMap(p=>Array.isArray(p?.rootPaths)?p.rootPaths.map(dirKey):[]))
 return ({id,cwd,projectId})=>{
   if(projectId||assignments[id]?.projectId)return false
   if(standalone.has(id))return true
   // Older clients and newly created chats may lack a saved assignment.
   const dir=dirKey(cwd)
   return !roots.has(dir)&&/\/documents\/codex\/\d{4}-\d{2}-\d{2}\/[^/]+$/.test(dir)
 }
}
module.exports={readProjectless}
