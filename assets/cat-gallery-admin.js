(() => {
  const form=document.querySelector("#cat-upload");
  const fileInput=document.querySelector("#cat-file");
  const preview=document.querySelector("#cat-upload-preview");
  const status=document.querySelector("#cat-upload-status");
  const button=document.querySelector("#cat-upload-button");
  const list=document.querySelector("#cat-admin-grid");
  const adminStatus=document.querySelector("#cat-admin-status");
  const videoPreview=document.querySelector("#cat-video-preview");
  // Messenger downloads may arrive without a MIME type or file extension.
  // Let the container reader inspect those files before accepting them.
  const isClip=file=>file.type.startsWith("video/")||/\.(mp4|mov|m4v|webm)$/i.test(file.name)||
    ((!file.type||file.type==="application/octet-stream")&&!/\.(jpe?g|png|heic|heif|webp|gif)$/i.test(file.name));
  let previewUrl=null;
  function clearPreview(){
    videoPreview.pause();videoPreview.hidden=true;videoPreview.removeAttribute("src");videoPreview.load();
    button.textContent="Publish";
    if(previewUrl)URL.revokeObjectURL(previewUrl);
    previewUrl=null;preview.hidden=true;preview.removeAttribute("src");
  }
  fileInput.addEventListener("change",()=>{
    status.textContent="";clearPreview();
    const file=fileInput.files?.[0];
    if(file){
      previewUrl=URL.createObjectURL(file);
      const video=isClip(file);
      const target=video?videoPreview:preview;
      target.src=previewUrl;target.hidden=false;
      button.textContent=video?"Publish video":"Publish photo";
      if(video)status.textContent="A still for The Weekly Mush will be saved automatically.";
    }
  });
  async function toJpeg(file){
    const url=URL.createObjectURL(file);
    try{
      const img=new Image();
      await new Promise((resolve,reject)=>{
        img.onload=resolve;img.onerror=()=>reject(new Error("This photo format could not be opened. Try a JPEG."));
        img.src=url;
      });
      return await frameJpeg(img,img.naturalWidth,img.naturalHeight);
    } finally{URL.revokeObjectURL(url);}
  }
  async function frameJpeg(source,width,height){
    if(!width||!height)throw new Error("Photo could not be decoded.");
    const scale=Math.min(1,1600/Math.max(width,height));
    const canvas=document.createElement("canvas");
    canvas.width=Math.max(1,Math.round(width*scale));
    canvas.height=Math.max(1,Math.round(height*scale));
    const context=canvas.getContext("2d");
    if(!context)throw new Error("Unable to prepare image.");
    context.drawImage(source,0,0,canvas.width,canvas.height);
    // JPEG re-encoding through canvas normally removes embedded GPS/EXIF metadata.
    const output=await new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",0.82));
    if(!output)throw new Error("Unable to convert image to JPEG.");
    if(output.size>5*1024*1024)throw new Error("Photo too large after resizing; please choose another.");
    return new File([output],"drogo.jpg",{type:"image/jpeg"});
  }
  async function poster(clip){
    const video=document.createElement("video");
    video.muted=true;video.playsInline=true;video.preload="auto";
    const url=URL.createObjectURL(clip);
    let timer;
    try{
      await new Promise((resolve,reject)=>{
        const fail=()=>reject(new Error("Couldn’t read the video. Try an H.264 MP4."));
        timer=setTimeout(fail,20000);
        video.onerror=fail;
        video.onloadedmetadata=()=>{video.currentTime=Math.min(1,video.duration/3)};
        video.onseeked=resolve;
        video.src=url;
        video.load();
      });
      return await frameJpeg(video,video.videoWidth,video.videoHeight);
    }finally{
      clearTimeout(timer);video.removeAttribute("src");video.load();URL.revokeObjectURL(url);
    }
  }
  async function refresh(){
    adminStatus.textContent="Loading published portraits…";
    list.replaceChildren();
    try{
      const r=await fetch("/api/gallery/admin",{cache:"no-store"});
      const isJson=(r.headers.get("content-type")||"").includes("application/json");
      const data=isJson?await r.json():null;
      if(!r.ok) {
        const message=data?.error||(
          r.status===401||r.status===403?
          "Staff authentication was rejected. Please sign in through Cloudflare Access.":
          "Gallery API returned HTTP "+r.status+"."
        );
        throw new Error(message+" (HTTP "+r.status+")");
      }
      if(!data)throw new Error("Gallery API returned an unexpected response rather than JSON.");
      const photos=Array.isArray(data.photos)?data.photos:[];
      adminStatus.textContent=photos.length+" published posts";
      if(!photos.length)adminStatus.textContent="No posts published yet.";
      for(const photo of photos){
        const card=document.createElement("figure");card.className="cat-photo-card";
        const image=document.createElement("img");
        image.src="/api/gallery/image/"+encodeURIComponent(photo.id);
        image.alt=photo.caption||"Drogo";image.loading="lazy";
        const caption=document.createElement("figcaption");
        caption.textContent=photo.caption||"His Lordship declined to comment.";
        if(photo.is_video){
          const player=document.createElement("video");
          player.controls=true;player.playsInline=true;player.preload="none";
          player.poster=image.src;player.src="/api/gallery/video/"+encodeURIComponent(photo.id);
          player.setAttribute("aria-label",image.alt);
          card.append(player,caption);
        }else card.append(image,caption);
        const actions=document.createElement("div");
        actions.className="cat-photo-actions";
        let feature=null;
        if(photo.is_photo_of_day===1){
          const marker=document.createElement("p");marker.className="cat-photo-badge";
          marker.textContent="✦ CURRENT DAILY PICK";card.append(marker);
        }else{
          feature=document.createElement("button");
          feature.type="button";feature.textContent="Feature today";
          feature.addEventListener("click",async()=>{
            feature.disabled=true;remove.disabled=true;
            try{
              const r=await fetch("/api/gallery/admin",{
                method:"PATCH",headers:{"Content-Type":"application/json"},
                body:JSON.stringify({id:photo.id,action:"feature"})
              });
              const d=await r.json();if(!r.ok)throw new Error(d.error||"Unable to feature");
              await refresh();
            }catch(e){adminStatus.textContent=e.message;feature.disabled=false;remove.disabled=false;}
          });
          actions.append(feature);
        }
        // Staff-only permanent deletion. Do not silently discard the metadata
        // even if the underlying R2 object was previously removed by hand.
        const remove=document.createElement("button");
        remove.type="button";
        remove.className="cat-photo-delete";
        remove.title="Delete post";
        remove.setAttribute("aria-label","Delete post: "+(photo.caption||"Untitled portrait"));
        const icon=document.createElementNS("http://www.w3.org/2000/svg","svg");
        icon.setAttribute("viewBox","0 0 24 24");
        icon.setAttribute("width","18");icon.setAttribute("height","18");
        icon.setAttribute("fill","none");icon.setAttribute("stroke","currentColor");
        icon.setAttribute("stroke-width","2");icon.setAttribute("stroke-linecap","round");
        icon.setAttribute("stroke-linejoin","round");icon.setAttribute("aria-hidden","true");
        const shapes=[
          ["path",{"d":"M3 6h18"}],
          ["path",{"d":"M8 6V4h8v2"}],
          ["path",{"d":"M19 6l-1 14H6L5 6"}],
          ["path",{"d":"M10 10v7"}],
          ["path",{"d":"M14 10v7"}]
        ];
        for(const [tag,attributes] of shapes){
          const child=document.createElementNS("http://www.w3.org/2000/svg",tag);
          for(const [name,value] of Object.entries(attributes))child.setAttribute(name,value);
          icon.append(child);
        }
        remove.append(icon);
        remove.addEventListener("click",async()=>{
          const extra=photo.is_photo_of_day===1?
            "\\n\\nThis is the current daily pick. You'll need to feature another afterwards.":"";
          if(!confirm("Permanently delete this post from the gallery and R2 storage (if present)?"+extra))
            return;
          remove.disabled=true;
          if(feature)feature.disabled=true;
          adminStatus.textContent="Removing post…";
          try{
            const response=await fetch("/api/gallery/admin",{
              method:"DELETE",headers:{"Content-Type":"application/json"},
              credentials:"same-origin",body:JSON.stringify({id:photo.id})
            });
            const isJson=(response.headers.get("content-type")||"").includes("application/json");
            const result=isJson?await response.json():null;
            if(!response.ok)throw new Error((result?.error||"Unable to delete post")+" (HTTP "+response.status+")");
            if(!result?.ok)throw new Error("Gallery API returned an unexpected response.");
            await refresh();
          }catch(error){
            adminStatus.textContent=error.message||"Delete failed. Please retry.";
            remove.disabled=false;
            if(feature)feature.disabled=false;
          }
        });
        actions.append(remove);
        card.append(actions);
        list.append(card);
      }
    }catch(e){adminStatus.textContent=e.message;}
  }
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    if(!fileInput.files?.length)return;
    if(button.disabled)return;
    const file=fileInput.files[0];
    const video=isClip(file);
    const fields=[button,fileInput,form.elements.caption,document.querySelector("#cat-feature")];
    fields.forEach(field=>field.disabled=true);
    videoPreview.pause();
    status.textContent=video?"Preparing video…":"Preparing photo…";
    try{
      const data=new FormData();
      let jpeg;
      if(video){
        const {prepareClip}=await import("./cat-video.js?v=video-1");
        const clip=await prepareClip(file,percent=>status.textContent="Preparing video… "+percent+"%");
        jpeg=await poster(clip);
        data.append("video",clip);
      }else jpeg=await toJpeg(file);
      data.append("photo",jpeg);
      data.append("caption",document.querySelector("#cat-caption").value.trim());
      data.append("featured",document.querySelector("#cat-feature").checked?"true":"false");
      status.textContent=video?"Publishing video…":"Publishing photo…";
      const r=await fetch("/api/gallery/admin",{method:"POST",body:data});
      const response=(r.headers.get("content-type")||"").includes("application/json")?await r.json():null;
      if(!r.ok)throw new Error((response?.error||"Publishing failed")+" (HTTP "+r.status+")");
      if(!response)throw new Error("Upload API returned an unexpected response.");
      status.textContent=video?"Video published! The still is ready too.":"Photo published!";
      form.reset();clearPreview();await refresh();
    }catch(e){status.textContent=e.message||"Upload failed. Please retry."}
    finally{fields.forEach(field=>field.disabled=false)}
  });
  refresh();
})();
