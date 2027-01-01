'use strict'
const {randomBytes}=require('node:crypto')
const path=require('node:path')

function fullAccessGate(){
 let pending
 function issue(id,cwd){
   const token=randomBytes(32).toString('hex')
   pending={token,id,cwd:path.resolve(cwd),expires:Date.now()+60000}
   return {token,expires:pending.expires}
 }
 function consume({id,cwd,grant}){
   if(!pending||pending.token!==grant)throw Error('请重新确认本轮完全访问。')
   const approved=pending
   pending=null
   if(approved.expires<=Date.now()||approved.id!==id||approved.cwd!==path.resolve(cwd))
     throw Error('授权已过期或会话目录已变化，请重新确认。')
 }
 return {issue,consume}
}
module.exports={fullAccessGate}
