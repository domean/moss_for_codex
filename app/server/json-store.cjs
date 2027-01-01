'use strict'
const path=require('node:path')
const fs=require('node:fs')
const {randomUUID}=require('node:crypto')

function read(file,missing=null){
  try{return JSON.parse(fs.readFileSync(file,'utf8'))}
  catch(e){if(e.code==='ENOENT')return missing;throw Error('本机文件无法读取，请先检查 '+path.basename(file)+'。')}
}
function write(file,data,indent=2){
  fs.mkdirSync(path.dirname(file),{recursive:true})
  const tmp=file+'.'+randomUUID()+'.tmp'
  const fd=fs.openSync(tmp,'wx')
  try{
    try{fs.writeFileSync(fd,JSON.stringify(data,null,indent))}
    finally{fs.closeSync(fd)}
    fs.renameSync(tmp,file)
  }catch(e){
    try{fs.unlinkSync(tmp)}catch{}
    throw e
  }
}
module.exports={read,write}
