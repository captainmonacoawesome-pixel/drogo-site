// Staff-only photo and video uploads and featured-photo selection.
// Cloudflare Access protects preview host; JWT signature ALSO verified here.
function out(data,status=200){return Response.json(data,{status,headers:{"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}})}
function b64url(s){return Uint8Array.from(atob(s.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(s.length/4)*4,"=")),c=>c.charCodeAt(0))}
async function access(request,env){
  const domain=env.ACCESS_TEAM_DOMAIN, aud=env.ACCESS_AUD;
  if(!domain||!aud||!/^[a-z0-9-]+\.cloudflareaccess\.com$/.test(domain))return false;
  const token=request.headers.get("Cf-Access-Jwt-Assertion")||"";
  const parts=token.split(".");
  if(parts.length!==3)return false;
  let header,claims;
  try{header=JSON.parse(new TextDecoder().decode(b64url(parts[0])));claims=JSON.parse(new TextDecoder().decode(b64url(parts[1])))}
  catch(_){return false}
  const now=Math.floor(Date.now()/1000);
  if(header.alg!=="RS256"||!header.kid||claims.iss!=="https://"+domain||
     !(typeof claims.aud==="string"||Array.isArray(claims.aud))||
     !(Array.isArray(claims.aud)?claims.aud.includes(aud):claims.aud===aud)||
     !Number.isFinite(claims.exp)||claims.exp<=now||
     (claims.nbf&&claims.nbf>now))return false;
  try{
    const r=await fetch("https://"+domain+"/cdn-cgi/access/certs",{cf:{cacheTtl:3600,cacheEverything:true}});
    if(!r.ok)return false;
    const {keys}=await r.json();
    const k=Array.isArray(keys)&&keys.find(x=>x.kid===header.kid&&x.kty==="RSA");
    if(!k)return false;
    const pub=await crypto.subtle.importKey("jwk",k,{name:"RSASSA-PKCS1-v1_5",hash:"SHA-256"},false,["verify"]);
    return crypto.subtle.verify("RSASSA-PKCS1-v1_5",pub,b64url(parts[2]),new TextEncoder().encode(parts[0]+"."+parts[1]));
  }catch(e){console.error("Access verification failed",e);return false}
}
async function guard(request,env){
  if(!await access(request,env))return out({error:"Staff sign-in required"},401);
  if(!env.DB||!env.PHOTOS)return out({error:"Gallery not configured"},503);
  if(request.method!=="GET"&&request.headers.get("Origin")!==new URL(request.url).origin)
    return out({error:"Origin rejected"},403);
  return null;
}
export async function onRequestGet({request,env}){
  const error=await guard(request,env);if(error)return error;
  try{
    const r=await env.DB.prepare("SELECT id,caption,created_at,is_photo_of_day,object_key = 'posters/' || id || '.jpg' AS is_video FROM gallery_photos ORDER BY created_at DESC LIMIT 100").all();
    return out({photos:r.results||[]});
  }catch(e){console.error(e);return out({error:"Unable to load photos"},503)}
}
export async function onRequestPost({request,env}){
  const error=await guard(request,env);if(error)return error;
  if(!(request.headers.get("Content-Type")||"").startsWith("multipart/form-data"))
    return out({error:"Expected a gallery upload"},415);
  const length=Number(request.headers.get("Content-Length")||0);
  // Bound multipart parsing, including the 5 MiB poster and form overhead.
  if(!Number.isSafeInteger(length)||length<=0)return out({error:"Upload length required"},411);
  if(length>30*1024*1024)return out({error:"Upload too large"},413);
  let form;
  try{form=await request.formData()}catch(_){return out({error:"Invalid upload"},400)}
  const photo=form.get("photo");
  const caption=String(form.get("caption")||"").trim();
  const featured=form.get("featured")==="true";
  if(!photo||typeof photo.arrayBuffer!=="function"||photo.type!=="image/jpeg")
    return out({error:"Upload a JPEG photo"},415);
  if(photo.size<300||photo.size>5*1024*1024)
    return out({error:"Photo must be under 5 MB"},413);
  if(caption.length>300)return out({error:"Caption must be under 300 characters"},400);
  const bytes=new Uint8Array(await photo.arrayBuffer());
  if(bytes[0]!==0xff||bytes[1]!==0xd8||bytes[2]!==0xff)
    return out({error:"Invalid JPEG image"},415);
  const video=form.get("video");
  if(video!==null){
    if(video.type!=="video/mp4"||video.size<32)return out({error:"Expected an MP4 clip"},415);
    if(video.size>24*1024*1024)return out({error:"Video exceeds 24 MB after compression"},413);
    const header=new DataView(await video.slice(0,12).arrayBuffer());
    // ISO base media file type box and MP4-compatible major brand.
    if(header.getUint32(0)<16||header.getUint32(0)>video.size||header.getUint32(4)!==0x66747970||
       !["isom","iso2","mp41","mp42"].includes(String.fromCharCode(...new Uint8Array(header.buffer,8))))
      return out({error:"Invalid MP4 clip"},415);
  }
  // The D1 key always points at a JPEG. A poster identifies a paired clip.
  const id=crypto.randomUUID(), key=(video?"posters/":"photos/")+id+".jpg",now=new Date().toISOString();
  const clipKey="videos/"+id+".mp4";
  try{
    await env.PHOTOS.put(key,bytes,{httpMetadata:{contentType:"image/jpeg"}});
    try{
      if(video)await env.PHOTOS.put(clipKey,await video.arrayBuffer(),{httpMetadata:{contentType:"video/mp4"}});
      if(featured){
        await env.DB.batch([
          env.DB.prepare("UPDATE gallery_photos SET is_photo_of_day=0 WHERE is_photo_of_day=1"),
          env.DB.prepare("INSERT INTO gallery_photos(id,object_key,caption,created_at,is_photo_of_day) VALUES(?,?,?,?,1)")
            .bind(id,key,caption,now)
        ]);
      }else{
        await env.DB.prepare("INSERT INTO gallery_photos(id,object_key,caption,created_at) VALUES(?,?,?,?)")
          .bind(id,key,caption,now).run();
      }
    }catch(e){await env.PHOTOS.delete(video?[key,clipKey]:key);throw e}
    return out({ok:true,id,featured},201);
  }catch(e){console.error("Upload failed",e);return out({error:"Could not publish to the gallery"},503)}
}
export async function onRequestPatch({request,env}){
  const error=await guard(request,env);if(error)return error;
  if(!(request.headers.get("Content-Type")||"").startsWith("application/json"))
    return out({error:"JSON required"},415);
  let body;try{const raw=await request.text();if(raw.length>1000) return out({error:"Too large"},413);body=JSON.parse(raw)}
  catch(_){return out({error:"Invalid JSON"},400)}
  const id=String(body.id||"");
  if(!/^[0-9a-f-]{36}$/.test(id)||body.action!=="feature")return out({error:"Invalid request"},400);
  try{
    const p=await env.DB.prepare("SELECT id FROM gallery_photos WHERE id=?").bind(id).first();
    if(!p)return out({error:"Photo not found"},404);
    await env.DB.batch([
      env.DB.prepare("UPDATE gallery_photos SET is_photo_of_day=0 WHERE is_photo_of_day=1"),
      env.DB.prepare("UPDATE gallery_photos SET is_photo_of_day=1 WHERE id=?").bind(id)
    ]);
    return out({ok:true});
  }catch(e){console.error(e);return out({error:"Unable to feature photo"},503)}
}

export async function onRequestDelete({request,env}){
  const error=await guard(request,env);if(error)return error;
  if(!(request.headers.get("Content-Type")||"").startsWith("application/json"))
    return out({error:"JSON required"},415);
  let data;
  try{
    const raw=await request.text();
    if(raw.length>1000)return out({error:"Request too large"},413);
    data=JSON.parse(raw);
  }catch(_){return out({error:"Invalid JSON"},400);}
  const id=typeof data?.id==="string"?data.id:"";
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id))
    return out({error:"Invalid photo ID"},400);
  try{
    const photo=await env.DB.prepare(
      "SELECT object_key,is_photo_of_day FROM gallery_photos WHERE id=?"
    ).bind(id).first();
    if(!photo)return out({error:"Photo no longer exists"},404);
    // Delete only the exact R2 key assigned by our uploader, never an
    // arbitrary object key even if a corrupted DB record points to one.
    const isVideo=photo.object_key==="posters/"+id+".jpg";
    if(!isVideo&&photo.object_key!=="photos/"+id+".jpg"){
      console.error("Refused gallery deletion with unexpected object key");
      return out({error:"Unexpected image storage reference; nothing deleted"},409);
    }
    // R2 delete is idempotent: a previously deleted image can still have
    // its stale D1 metadata removed. Delete the object before its record so
    // an R2 error cannot leave an untracked private file behind.
    await env.PHOTOS.delete(isVideo?[photo.object_key,"videos/"+id+".mp4"]:photo.object_key);
    const result=await env.DB.prepare("DELETE FROM gallery_photos WHERE id=?").bind(id).run();
    if(result.meta.changes!==1)return out({error:"Could not remove gallery entry; please retry"},409);
    // If it was featured, no photo is featured until staff picks another.
    return out({ok:true,was_featured:photo.is_photo_of_day===1});
  }catch(e){
    console.error("Gallery photo deletion failed",e);
    return out({error:"Could not delete this post. Please retry."},503);
  }
}
