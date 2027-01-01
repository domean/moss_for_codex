'use strict'
const {createHash}=require('node:crypto')
const fingerprint=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

// A paged operation must stay in the account that started it, including between RPCs.
function ensureSession(bridge,q){
  if(!bridge.ready||bridge.stopped||bridge.login||bridge.settingsChanging||q.accountEpoch!==(bridge.accountEpoch||0))
    throw Error('账户或连接已变化，请重新打开。')
}
function scopedRpc(bridge,q,verify){
  const check=()=>{
    ensureSession(bridge,q)
    verify?.()
  }
  check()
  return async(method,params,options)=>{
    check()
    const result=await bridge.rpc(method,params,options)
    check()
    return result
  }
}
module.exports={ensureSession,scopedRpc,fingerprint}
