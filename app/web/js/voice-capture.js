'use strict'
// AudioContext resamples the device to 24 kHz. Batch 80 ms at a time.
class VoiceCapture extends AudioWorkletProcessor{
 constructor(){
   super()
   this.frame=new DataView(new ArrayBuffer(1920*2))
   this.count=0
 }
 process(inputs){
   const mono=inputs[0]?.[0]
   if(!mono)return true
   for(const sample of mono){
     const value=Math.min(1,Math.max(-1,sample))
     this.frame.setInt16(this.count*2,Math.round(value*(value<0?32768:32767)),true)
     if(++this.count===1920){
       this.port.postMessage(this.frame.buffer)
       this.count=0
     }
   }
   return true
 }
}
registerProcessor('moss-voice',VoiceCapture)
