'use strict'
const {authLink}=require('./extensions.cjs')
const record=x=>x&&typeof x==='object'&&!Array.isArray(x)
const strings=x=>Array.isArray(x)&&x.every(s=>typeof s==='string')
function optionsFor(schema){
  const source=schema.type==='array'?schema.items:schema
  if(!record(source))return null
  const pairs=schema.type==='array'?source.anyOf:source.oneOf
  if(Array.isArray(pairs)&&pairs.every(p=>typeof p?.const==='string'&&typeof p.title==='string'))
    return pairs.map(p=>({value:p.const,label:p.title}))
  if(strings(source.enum))
    return source.enum.map((value,i)=>({value,label:typeof source.enumNames?.[i]==='string'?source.enumNames[i]:value}))
  return null
}
function fieldsFor(schema){
  if(schema?.type!=='object'||!record(schema.properties)||!strings(schema.required??[]))return null
  const names=Object.keys(schema.properties)
  if(names.length>50||schema.required?.some(k=>!names.includes(k)))return null
  const fields=[]
  for(const key of names){
    const s=schema.properties[key]
    if(!key||!record(s)||!['boolean','string','integer','number','array'].includes(s.type))return null
    const options=optionsFor(s)
    if((s.type==='array'||s.enum||s.oneOf)&&(!options?.length||options.length>200||
      new Set(options.map(o=>o.value)).size!==options.length))return null
    if(s.format&&!['email','uri','date','date-time'].includes(s.format))return null
    if(s.type==='string'&&/password|passphrase|api[_ -]?key|access[_ -]?token|secret|密码|密钥/i.test([key,s.title,s.description].join(' ')))return null
    const min=s.type==='array'?s.minItems:s.type==='string'?s.minLength:s.minimum
    const max=s.type==='array'?s.maxItems:s.type==='string'?s.maxLength:s.maximum
    if((min!=null&&!Number.isFinite(min))||(max!=null&&!Number.isFinite(max))||(min!=null&&max!=null&&min>max))return null
    fields.push({key,type:s.type,label:typeof s.title==='string'&&s.title?s.title:key,
      hint:typeof s.description==='string'?s.description:'',required:schema.required?.includes(key)||false,
      options,format:s.format,min,max,initial:s.default})
  }
  return fields
}
function validDate(value){
  if(!/^\d{4}-\d\d-\d\d$/.test(value)||!Number.isFinite(Date.parse(value)))return false
  return new Date(value).toISOString().slice(0,10)===value
}
function formatted(value,format){
  if(!format)return true
  if(format==='email')return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)
  if(format==='uri')return URL.canParse(value)
  if(format==='date')return validDate(value)
  return validDate(value.slice(0,10))&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/i.test(value)&&Number.isFinite(Date.parse(value))
}
function validate(fields,content){
  if(!record(content)||Object.keys(content).some(k=>!fields.some(f=>f.key===k)))throw Error('表单字段不匹配。')
  const out=Object.create(null)
  for(const field of fields){
    const {key,type,options,min,max,label}=field
    if(!Object.hasOwn(content,key)){
      if(field.required)throw Error('请填写「'+label+'」。')
      continue
    }
    const value=content[key],allowed=v=>typeof v==='string'&&(!options||options.some(o=>o.value===v))
    const valid=type==='array'?Array.isArray(value)&&value.every(allowed)&&new Set(value).size===value.length:
      type==='boolean'?typeof value==='boolean':type==='string'?allowed(value)&&formatted(value,field.format):
        type==='integer'?Number.isSafeInteger(value):Number.isFinite(value)
    if(!valid)throw Error('请检查「'+label+'」的格式或选项。')
    const size=type==='array'?value.length:type==='string'?[...value].length:value
    if(min!=null&&size<min||max!=null&&size>max)throw Error('「'+label+'」的值、长度或选择数量超出范围。')
    out[key]=value
  }
  return out
}
function elicitation(p){
  if(!p.serverName||p._meta?.codex_approval_kind)return null
  const base={server:p.serverName,reason:p.message,fields:[]}
  if(p.mode==='url'&&typeof p.elicitationId==='string'&&p.elicitationId){
    const link=authLink(p.url)
    if(link)return {approvalInfo:{...base,title:'MCP 外部授权',origin:link.origin},url:link.url}
  }
  if(p.mode==='form'){
    const form=fieldsFor(p.requestedSchema)
    if(form)return {approvalInfo:{...base,title:'MCP 表单',form}}
  }
  return null
}
module.exports={elicitation,validate}
