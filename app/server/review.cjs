'use strict'
const path=require('node:path')
const exec=require('node:util').promisify(require('node:child_process').execFile)

async function git(cwd,args,problem){
  try{
    const {stdout}=await exec('git',['--no-optional-locks',...args],{cwd,windowsHide:true,timeout:10000,maxBuffer:8*1024*1024})
    return stdout.trim()
  }catch(error){
    if(error.code==='ENOENT')throw Error('找不到 Git 或工作目录，请检查当前项目。')
    if(/not a git repository/i.test(error.stderr||''))throw Error('当前会话的工作目录不在 Git 仓库中。')
    throw Error(problem)
  }
}

async function prepareReview(cwd,target={type:'uncommittedChanges'},allowed=['uncommittedChanges']){
  if(!path.isAbsolute(cwd)||!allowed.includes(target?.type))throw Error('当前版本不支持此审查方式。')
  const type=target.type
  if(type==='custom'){
    const instructions=typeof target.instructions==='string'?target.instructions.trim():''
    if(!instructions||instructions.length>4000)throw Error('请填写 1 到 4000 个字符的审查要求。')
    return {target:{type,instructions},label:'自定义审查 · '+instructions.slice(0,160)}
  }
  if(type==='uncommittedChanges'){
    const status=await git(cwd,['status','--porcelain','--untracked-files=normal'],'无法读取工作区的 Git 状态。')
    if(!status)throw Error('当前工作区没有未提交的改动。')
    return {target:{type},label:'审查未提交的改动'}
  }
  if(type==='baseBranch'){
    const branch=typeof target.branch==='string'?target.branch.trim():''
    if(!branch||branch.length>255||branch.startsWith('-')||/[\s\x00-\x1f]/.test(branch))throw Error('请输入有效的基准分支。')
    await git(cwd,['check-ref-format','refs/heads/'+branch],'基准分支名称无效。')
    const refs=await git(cwd,['for-each-ref','--format=%(refname)','refs/heads/'+branch,'refs/remotes/'+branch],
      '无法读取本机 Git 分支。')
    if(!refs.split(/\r?\n/).some(ref=>ref==='refs/heads/'+branch||ref==='refs/remotes/'+branch))
      throw Error('本机没有这个分支，请核对名称或先同步远程分支。')
    return {target:{type,branch},label:'对比分支 · '+branch}
  }
  if(type==='commit'){
    const input=typeof target.sha==='string'?target.sha.trim():''
    if(!/^[a-f0-9]{4,64}$/i.test(input))throw Error('请输入有效的提交哈希。')
    const sha=await git(cwd,['rev-parse','--verify','--end-of-options',input+'^{commit}'],'提交不存在或哈希不唯一，请核对完整提交哈希。')
    if(!/^[a-f0-9]{40,64}$/i.test(sha))throw Error('无法定位提交。')
    return {target:{type,sha},label:'审查提交 · '+sha.slice(0,12)}
  }
  throw Error('未知审查方式。')
}
module.exports={prepareReview}
