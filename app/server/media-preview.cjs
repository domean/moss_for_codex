'use strict'
const fs=require('node:fs/promises'),path=require('node:path')
const {randomBytes}=require('node:crypto')
const {pipeline}=require('node:stream/promises')

const mediaTypes=new Map(Object.entries({
 '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif',
 '.webp':'image/webp','.bmp':'image/bmp','.avif':'image/avif','.svg':'image/svg+xml',
 '.ico':'image/x-icon','.tif':'image/tiff','.tiff':'image/tiff','.heic':'image/heic','.heif':'image/heif',
 '.mp4':'video/mp4','.m4v':'video/mp4','.mov':'video/quicktime','.webm':'video/webm',
 '.ogv':'video/ogg','.mkv':'video/x-matroska','.avi':'video/x-msvideo','.wmv':'video/x-ms-wmv',
 '.mpg':'video/mpeg','.mpeg':'video/mpeg','.3gp':'video/3gpp'
}))
function mediaType(file){
 if(typeof file!=='string'||!path.isAbsolute(file)||file.includes('\0'))return
 return mediaTypes.get(path.extname(file).toLowerCase())
}
function byteRange(header,size){
 const match=/^bytes=(\d*)-(\d*)$/.exec(header)
 if(!match||(!match[1]&&!match[2])||!size)return null
 const start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2]))
 const end=match[1]&&match[2]?Math.min(size-1,Number(match[2])):size-1
 return start<=end?{start,end}:null
}
function inlineImage(data){
 if(!data||data.length>48*1024*1024)return
 const base64=data.replace(/^data:image\/[a-z0-9.+-]+;base64,/i,'')
 const prefix=Buffer.from(base64.slice(0,24),'base64')
 let type
 if(prefix.subarray(0,8).toString('hex')==='89504e470d0a1a0a')type='image/png'
 else if(prefix.subarray(0,3).toString('hex')==='ffd8ff')type='image/jpeg'
 else if(/^GIF8[79]a/.test(prefix.toString('ascii')))type='image/gif'
 else if(prefix.toString('ascii',0,4)==='RIFF'&&prefix.toString('ascii',8,12)==='WEBP')type='image/webp'
 if(type)return {base64,type}
}
async function imageFile(image){
 const file=image?.file
 const type=mediaType(file)
 if(type?.startsWith('image/')&&(await fs.stat(file).catch(()=>null))?.isFile())return {file,type}
}
function downloadHeader(entry){
 const extension=entry.file?path.extname(entry.file):entry.type==='image/jpeg'?'.jpg':'.'+entry.type.slice('image/'.length)
 const fallback='generated-image'+extension
 const name=entry.file?path.basename(entry.file):fallback
 const encoded=encodeURIComponent(name.toWellFormed()).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())
 return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`
}
function mediaPreviews(){
 const tickets=new Map()
 function ticket(entry){
   const key=randomBytes(16).toString('hex')
   if(tickets.size>=512)tickets.delete(tickets.keys().next().value)
   tickets.set(key,entry)
   return {url:'/media-preview/'+key,kind:entry.html?'html':entry.type.startsWith('image/')?'image':'video'}
 }
 // Only file-preview can issue an HTML ticket, after resolving the project boundary.
 function registerHtml(file){
   return ticket({file,html:true,type:'text/html; charset=utf-8'})
 }
 function register(file){
   const type=mediaType(file)
   return type?ticket({file,type}):{}
 }
 async function registerImage(image,download=false){
   if(!image)return {}
   const file=await imageFile(image)
   const source=file||inlineImage(image.data)
   return source?{...ticket({...source,download}),hasLocation:!!file}:{}
 }
 async function serve(req,res,key){
   const entry=tickets.get(key)
   const fail=(status,headers={})=>{res.writeHead(status,headers);res.end()}
   if(!entry||req.headers['sec-fetch-site']==='cross-site')return fail(404)
   if(entry.html&&req.headers['sec-fetch-dest']!=='iframe')return fail(404)
   let file
   try{
     const data=entry.base64?Buffer.from(entry.base64,'base64'):null
     let size=data?.length
     if(!data){
       if(entry.html&&await fs.realpath(entry.file)!==entry.file)return fail(404)
       if(!(await fs.stat(entry.file)).isFile())return fail(404)
       file=await fs.open(entry.file,'r')
       const stat=await file.stat()
       if(!stat.isFile())return fail(404)
       size=stat.size
     }
     const range=req.headers.range
     const bounds=range?byteRange(range,size):null
     if(range&&!bounds)return fail(416,{'Content-Range':'bytes */'+size})
     const headers={
       'Content-Type':entry.type,'Accept-Ranges':'bytes',
       'Content-Length':bounds?bounds.end-bounds.start+1:size,
       'Content-Security-Policy':entry.html
         ? "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
         : "sandbox; default-src 'none'",
       'Cross-Origin-Resource-Policy':'same-origin'
     }
     if(bounds)headers['Content-Range']='bytes '+bounds.start+'-'+bounds.end+'/'+size
     if(entry.download)headers['Content-Disposition']=downloadHeader(entry)
     if(res.destroyed)return
     res.writeHead(bounds?206:200,headers)
     if(data)res.end(bounds?data.subarray(bounds.start,bounds.end+1):data)
     else await pipeline(file.createReadStream({autoClose:false,...bounds}),res)
   }catch{
     if(!res.headersSent&&!res.destroyed)fail(404)
   }finally{
     await file?.close().catch(()=>{})
   }
 }
 return {register,registerHtml,registerImage,serve}
}
module.exports={mediaType,mediaPreviews,imageFile}
