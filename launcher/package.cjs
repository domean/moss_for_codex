'use strict'
// Run with the x64 Node release specified below. Output must be a new directory.
const fs=require('node:fs'), path=require('node:path'), os=require('node:os')
const {execFileSync}=require('node:child_process')
const {createHash}=require('node:crypto')
const root=path.resolve(__dirname,'..')
if(process.platform!=='win32'||process.arch!=='x64'||process.version!=='v26.13.1')
  throw Error('Use Windows x64 Node.js v26.13.1 to package this release.')
if(!process.argv[2])throw Error('Usage: node launcher/package.cjs NEW_OUTPUT_DIRECTORY')
const out=path.resolve(process.argv[2])
fs.mkdirSync(out)
const stage=fs.mkdtempSync(path.join(os.tmpdir(),'moss-package-'))
const project=path.join(stage,'MOSS')
const copy=name=>fs.cpSync(path.join(root,name),path.join(project,name),{recursive:true})
const nativeShell=path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe')
function archive(name){
  execFileSync(path.join(process.env.SystemRoot,'System32','tar.exe'),['-a','-cf',path.join(out,name),'-C',stage,'MOSS'])
}
function tone(file,hz,seconds){
  const rate=22050, samples=Math.round(rate*seconds)
  const wav=Buffer.alloc(44+2*samples)
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8)
  wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22)
  wav.writeUInt32LE(rate,24);wav.writeUInt32LE(rate*2,28);wav.writeUInt16LE(2,32)
  wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(2*samples,40)
  for(let i=0;i<samples;i++){
    const t=i/rate, envelope=Math.sin(Math.PI*i/samples)**2
    wav.writeInt16LE(Math.round(4200*envelope*Math.sin(2*Math.PI*hz*t)),44+i*2)
  }
  fs.writeFileSync(path.join(project,'art',file),wav)
}
try{
  for(const name of ['app','LICENSE','NOTICE.md','README.md','launcher','Microsoft.Web.WebView2.Core.dll','WebView2Loader.dll'])copy(name)
  for(const art of ['550w.png','550w.svg','navigator-emblem.png','navigator.png','ueg-emblem.png','ueg.png','moss.ico'])copy('art/'+art)
  tone('welcome.wav',460,.45);tone('connection-failed.wav',215,.36);tone('completed.wav',720,.15)
  fs.mkdirSync(path.join(project,'config'));fs.writeFileSync(path.join(project,'config','theme.json'),'0')
  // Publish the operating guide without links to the private working tree's test artifacts.
  const guide=path.join(project,'README.md')
  let readme=fs.readFileSync(guide,'utf8')
  readme=readme.replace(/## 验收记录[\s\S]*?(?=## 权利与使用说明)/,'')
  fs.writeFileSync(guide,readme)
  archive('MOSS-source.zip')
  execFileSync(nativeShell,['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(project,'launcher','Build.ps1')],{stdio:'inherit'})
  const runtime=path.join(project,'runtime')
  fs.mkdirSync(runtime)
  fs.copyFileSync(process.execPath,path.join(runtime,'node.exe'))
  fs.copyFileSync(path.join(project,'launcher','Node-LICENSE.txt'),path.join(runtime,'LICENSE.txt'))
  archive('MOSS-windows-x64.zip')
  const sums=['MOSS-source.zip','MOSS-windows-x64.zip'].map(name=>
    createHash('sha256').update(fs.readFileSync(path.join(out,name))).digest('hex')+'  '+name)
  fs.writeFileSync(path.join(out,'SHA256SUMS.txt'),sums.join('\n')+'\n')
}finally{
  if(path.dirname(stage)===path.resolve(os.tmpdir())&&path.basename(stage).startsWith('moss-package-'))
    fs.rmSync(stage,{recursive:true,force:true})
}
