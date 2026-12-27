// Loaded only when staff publish a clip. Keep the source file on the device.
import {Input,BlobSource,MP4,QTFF,WEBM,Output,Mp4OutputFormat,BufferTarget,Conversion}
  from "./vendor/mediabunny-1.66.8.min.js";

const maxBytes=24*1024*1024;
export async function prepareClip(file,progress){
  const input=new Input({source:new BlobSource(file),formats:[MP4,QTFF,WEBM]});
  try{
    const track=await input.getPrimaryVideoTrack();
    if(!track)throw new Error("Missing video track");
    const codec=await track.getCodec();
    const duration=await input.getDurationFromMetadata()||await input.computeDuration();
    const compress=file.size>maxBytes*0.97||codec!=="avc";
    const bitrate=Math.min(4000000,Math.floor(maxBytes*8*0.85/duration)-160000);
    if(compress&&bitrate<600000)throw new RangeError();
    const width=await track.getDisplayWidth(),height=await track.getDisplayHeight();
    const scale=Math.min(1,1280/Math.max(width,height));
    const output=new Output({format:new Mp4OutputFormat({fastStart:"in-memory"}),target:new BufferTarget()});
    // Copy compatible tracks losslessly. Strip descriptive tags and skip auxiliary tracks.
    const conversion=await Conversion.init({
      input,output,tracks:"primary",tags:{},
      video:compress?{
        codec:"avc",forceTranscode:true,bitrate,
        width:2*Math.round(width*scale/2),height:2*Math.round(height*scale/2),fit:"contain"
      }:{codec:"avc"},
      audio:{codec:"aac"}
    });
    const audio=await input.getPrimaryAudioTrack();
    if(!conversion.isValid||!conversion.utilizedTracks.includes(track)||
       (audio&&!conversion.utilizedTracks.includes(audio)))throw new Error("Unsupported tracks");
    conversion.onProgress=fraction=>progress(Math.round(fraction*100));
    await conversion.execute();
    if(output.target.buffer.byteLength>maxBytes)throw new RangeError();
    return new File([output.target.buffer],"drogo.mp4",{type:"video/mp4"});
  }catch(error){
    if(error instanceof RangeError)throw new Error("This clip is too large after compression. Trim it to a shorter moment and try again.");
    console.error("Could not prepare video",error);
    throw new Error("This browser couldn’t convert the clip. Try Safari on your iPhone or an H.264 MP4 with AAC sound.");
  }finally{input.dispose()}
}
