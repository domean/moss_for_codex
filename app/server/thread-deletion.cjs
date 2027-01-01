'use strict'
const fs=require('node:fs'),path=require('node:path'),os=require('node:os')
const {createHash}=require('node:crypto')
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

function open(file,readOnly){
 const {DatabaseSync}=require('node:sqlite')
 const db=new DatabaseSync(file,{readOnly})
 db.exec('PRAGMA busy_timeout=1500')
 return db
}

function checkRegistration(home,id){
 const key='electron-local-thread-registrations'
 const settings=path.join(home,'.codex-global-state.sqlite')
 let registered=false
 if(fs.existsSync(settings)){
   const db=open(settings,true)
   try{
     registered=db.prepare('SELECT value FROM settings WHERE key=?').all(key)
       .some(row=>Object.hasOwn(JSON.parse(row.value),id))
   }finally{db.close()}
 }else{
   const file=path.join(home,'.codex-global-state.json')
   if(fs.existsSync(file))registered=Object.hasOwn(JSON.parse(fs.readFileSync(file,'utf8'))[key]||{},id)
 }
 if(registered)throw Error('此会话还登记在 Codex 账户列表。当前 MOSS 无法同步移除账户条目，已保留会话。')
}

// Mirror the local catalog writer's sequence, scan marker and visible revision.
// A rollback exercises the installed schema and writer lock before deleting history.
function removeCatalogEntry(home,id,commit){
 const file=path.join(home,'sqlite','codex.db')
 if(!fs.existsSync(file))return
 const db=open(file,false)
 try{
   db.exec('BEGIN IMMEDIATE')
   const entry=db.prepare("SELECT missing_candidate FROM local_thread_catalog WHERE host_id='local' AND thread_id=?").get(id)
   const sync=db.prepare("UPDATE local_thread_catalog_sync_state SET observation_sequence=observation_sequence+1 WHERE host_id='local'")
   const mark=db.prepare(`INSERT INTO local_thread_catalog_scan_entries(host_id,thread_id,removed)
     SELECT 'local',?,1 WHERE EXISTS (SELECT 1 FROM local_thread_catalog_scan_checkpoints WHERE host_id='local')
     ON CONFLICT(host_id,thread_id) DO UPDATE SET removed=1`)
   const remove=db.prepare("DELETE FROM local_thread_catalog WHERE host_id='local' AND thread_id=?")
   const revise=db.prepare('UPDATE local_thread_catalog_metadata SET catalog_revision=catalog_revision+1 WHERE id=1')
   if(entry&&sync.run().changes!==1)throw Error('Codex 本机会话目录尚未就绪。')
   mark.run(id)
   if(entry){
     remove.run(id)
     if(entry.missing_candidate===0&&revise.run().changes!==1)throw Error('Codex 本机会话目录缺少版本记录。')
   }
   db.exec(commit?'COMMIT':'ROLLBACK')
 }finally{db.close()}
}

function threadDeletion(dataDir,home=process.env.CODEX_HOME||path.join(os.homedir(),'.codex')){
 const scope=createHash('sha256').update(path.resolve(home).toLowerCase()).digest('hex')
 const pending=path.join(dataDir,'pending-thread-deletions',scope)
 function absentFromState(id){
   const file=path.join(home,'state_5.sqlite')
   if(!fs.existsSync(file))return false
   const db=open(file,true)
   try{return !db.prepare('SELECT 1 FROM threads WHERE id=?').get(id)}
   finally{db.close()}
 }
 function finish(id){
   removeCatalogEntry(home,id,true)
   fs.rmSync(path.join(pending,id),{force:true})
 }
 return {
   async delete(id,rpc){
     if(typeof id!=='string'||id.length!==36||!uuid.test(id))throw Error('会话编号无效。')
     checkRegistration(home,id)
     removeCatalogEntry(home,id,false)
     fs.mkdirSync(pending,{recursive:true})
     fs.writeFileSync(path.join(pending,id),'')
     try{await rpc('thread/delete',{threadId:id})}
     catch(error){
       if(/forked history still references it/i.test(error.message)){
         fs.rmSync(path.join(pending,id),{force:true})
         throw Error('有分叉会话仍引用这段历史，Codex 已保留原会话。可改用归档。')
       }
       throw error
     }
     try{
       fs.writeFileSync(path.join(pending,id),'deleted')
       finish(id)
     }catch{throw Error('会话正文已删除，本机列表清理待重试。MOSS 会在刷新会话列表时重试。')}
   },
   async reconcile(rpc){
     if(!fs.existsSync(pending))return
     for(const id of fs.readdirSync(pending).filter(name=>name.length===36&&uuid.test(name))){
       let status
       try{status=fs.readFileSync(path.join(pending,id),'utf8')}
       catch(err){if(err.code==='ENOENT')continue;throw err}
       if(status==='deleted'){finish(id);continue}
       try{await rpc('thread/read',{threadId:id,includeTurns:false})}
       catch(error){
         // Timeout, connection failure or an active thread is not proof of deletion.
         if(error.message.includes('no rollout found for thread id '+id)||error.message==='thread not found: '+id||
            error.message==='thread not loaded: '+id&&absentFromState(id)){
           finish(id)
         }
       }
     }
   }
 }
}
module.exports={threadDeletion,removeCatalogEntry}
