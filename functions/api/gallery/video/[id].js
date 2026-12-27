// Only published posters grant access to a clip. Support mobile playback and seeking.
async function serve({params,env,request}){
  const id=String(params.id||"");
  const missing=()=>new Response(null,{status:404});
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))return missing();
  try{
    const row=await env.DB.prepare("SELECT object_key FROM gallery_photos WHERE id=?").bind(id).first();
    if(row?.object_key!=="posters/"+id+".jpg")return missing();
    const key="videos/"+id+".mp4";
    const info=await env.PHOTOS.head(key);
    if(!info)return missing();
    const size=info.size;
    const headers={
      "Content-Type":"video/mp4","X-Content-Type-Options":"nosniff",
      "Accept-Ranges":"bytes","Cache-Control":"public, max-age=3600",
      "Content-Length":String(size)
    };
    if(request.method==="HEAD")return new Response(null,{headers});
    const range=/^bytes=(\d*)-(\d*)$/i.exec(request.headers.get("Range")||"");
    let options;
    if(range&&(range[1]||range[2])){
      const offset=range[1]?Number(range[1]):Math.max(0,size-Number(range[2]));
      const end=range[1]&&range[2]?Math.min(Number(range[2]),size-1):size-1;
      if(offset>end)return new Response(null,{status:416,headers:{"Content-Range":"bytes */"+size}});
      const length=end-offset+1;
      options={range:{offset,length}};
      headers["Content-Length"]=String(length);
      headers["Content-Range"]="bytes "+offset+"-"+end+"/"+size;
    }
    const clip=await env.PHOTOS.get(key,options);
    if(!clip)return missing();
    return new Response(clip.body,{status:options?206:200,headers});
  }catch(e){
    console.error("Gallery video unavailable",e);
    return new Response(null,{status:503});
  }
}
export {serve as onRequestGet,serve as onRequestHead};
