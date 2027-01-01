'use strict'

// Cursors are opaque and valid only with the original filter and sort order.
function nextCursor(page,cursor,seen,error='分页数据无效，请刷新后重试。'){
  const next=page?.nextCursor
  if(!Array.isArray(page?.data)||next!=null&&(typeof next!=='string'||!next||next===cursor||seen?.has(next)))
    throw Error(error)
  return next||null
}

async function collectPages(load,{limit=100,maxPages=1000,error,start=null}={}){
  const rows=[],seen=new Set()
  let cursor=start,loaded=0
  if(start)seen.add(start)
  do{
    const page=await load({cursor,limit})
    cursor=nextCursor(page,cursor,seen,error)
    if(cursor)seen.add(cursor)
    if(++loaded>=maxPages&&cursor)throw Error('分页数量超出限制，请缩小范围。')
    rows.push(...page.data)
  }while(cursor)
  return rows
}

module.exports={nextCursor,collectPages}
