'use strict'
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto')
const {fileURLToPath}=require('node:url')
const {projectFile,maxFileBytes,textBytes}=require('./workspace.cjs')
const hash=value=>crypto.createHash('sha256').update(value).digest('hex')

module.exports=async function preview(q,previews){
  const read=q.action==='previewRead'
  const root=fs.realpathSync.native(q.cwd)
  let target=q.path||'.'
  if(read&&!q.since&&!q.literal){
    if(/^file:\/\//i.test(target))target=fileURLToPath(target)
    target=target.replace(/#L\d+(?:-L?\d+)?$/i,'').replace(/:\d+(?::\d+)?$/,'')
  }
  let file,stat
  try{
    file=projectFile(root,target)
    stat=fs.statSync(file)
  }catch(error){
    if(q.since&&['ENOENT','ENOTDIR'].includes(error.code))return {missing:true}
    throw error
  }
  if(q.action==='previewList'||read&&stat.isDirectory()){
    const files=fs.readdirSync(file,{withFileTypes:true})
      .filter(x=>!x.name.startsWith('.')&&x.name.toLowerCase()!=='node_modules'&&!x.isSymbolicLink())
      .map(x=>({name:x.name,path:path.join(file,x.name),directory:x.isDirectory()}))
    return {path:file,parent:path.relative(root,file)?path.dirname(file):null,files}
  }
  if(!stat.isFile())throw Error('暂不支持此文件类型')
  const html=read&&previews&&/\.html?$/i.test(file)
  if(read&&previews){
    // Large HTML and media are streamed. Check their stamp before issuing another URL.
    const version='media:'+stat.ino+':'+stat.size+':'+stat.mtimeMs+':'+stat.ctimeMs
    if(q.since===version)return {same:true}
    if(html&&stat.size>maxFileBytes)return {path:file,version,size:stat.size,...previews.registerHtml(file)}
    if(!html&&!/\.svg$/i.test(file)){
      const media=previews.register(file)
      if(media.url)return {path:file,version,...media}
    }
  }
  if(stat.size>maxFileBytes)throw Error('文本预览上限为 5 MB（5,242,880 字节）')
  const bytes=fs.readFileSync(file)
  if(!textBytes(bytes))throw Error('暂不支持此二进制文件或非 UTF-8 编码的文本。')
  const version=hash(bytes)
  if(read){
    if(q.since===version)return {same:true}
    return {path:file,text:bytes.toString('utf8'),version,url:html?previews.registerHtml(file).url:undefined}
  }
  if(typeof q.text!=='string'||Buffer.byteLength(q.text)>maxFileBytes)throw Error('文本编辑上限为 5 MiB')
  if(q.action==='previewSave'){
    if(version!==q.version||path.relative(file,path.resolve(root,target)))throw Error('文件已被外部修改，请刷新后合并内容')
    // An external deletion between the version check and the write must not recreate the file.
    const fd=fs.openSync(file,'r+')
    try{
      const present=fs.fstatSync(fd)
      if(present.ino!==stat.ino||present.dev!==stat.dev||present.size!==stat.size||present.mtimeMs!==stat.mtimeMs)
        throw Error('文件已被外部修改，请刷新后合并内容')
      fs.writeFileSync(fd,q.text,'utf8')
      fs.ftruncateSync(fd,Buffer.byteLength(q.text))
    }finally{fs.closeSync(fd)}
    return {version:hash(q.text)}
  }
  if(q.action==='previewFormat'){
    const prettier=require('../web/vendor/node_modules/prettier')
    return {text:await prettier.format(q.text,{filepath:file})}
  }
  throw Error('未知预览操作。')
}
