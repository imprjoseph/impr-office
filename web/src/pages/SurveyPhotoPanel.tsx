import { useEffect, useRef, useState } from "react";
import { call } from "../api";

type Photo = { id:string; slot:string; width:number; height:number; bytes:number; file_name:string; note:string; created_at:string; created_by:string };
type Slot = { id:string; title:string; hint:string; photo:Photo|null };
type Status = { slots:Slot[]; missing:{id:string;title:string}[]; required:number; uploaded:number; ready:boolean };

/** Canvas re-encodes photo and strips EXIF location. Never store original image in localStorage. */
async function jpeg(file:File):Promise<string>{
 if(file.size>25*1024*1024)throw new Error("照片太大，請改拍一般相機照片（25MB 內）。");
 const u=URL.createObjectURL(file);
 try{
   const img=new Image();img.src=u;await img.decode();
   if(Math.min(img.naturalWidth,img.naturalHeight)<720||Math.max(img.naturalWidth,img.naturalHeight)<1024)throw new Error("解析度不足，請重拍：至少 1024×720（短邊 720）。");
   const scale=Math.min(1,1600/Math.max(img.naturalWidth,img.naturalHeight));
   const canvas=document.createElement("canvas");canvas.width=Math.round(img.naturalWidth*scale);canvas.height=Math.round(img.naturalHeight*scale);
   const ctx=canvas.getContext("2d");if(!ctx)throw new Error("裝置無法處理照片。");
   ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
   let out="";
   for(let quality=.86;quality>=.42;quality-=.08){out=canvas.toDataURL("image/jpeg",quality).split(",")[1]||"";if(out.length<=740000)break;}
   if(!out||out.length>740000)throw new Error("照片資訊太複雜，請改用較小照片，仍要看得清楚。");
   return out;
 }finally{URL.revokeObjectURL(u);}
}
export function SurveyPhotoPanel({survey,onReadyChange,showDesign=true}:{survey:any;onReadyChange?:(ok:boolean)=>void;showDesign?:boolean}){
 const [data,setData]=useState<Status|null>(null),[error,setError]=useState(""),[uploading,setUploading]=useState(""),
       [notes,setNotes]=useState<Record<string,string>>({}),[onlyMissing,setOnlyMissing]=useState(false),
       [preview,setPreview]=useState<{src:string;title:string}|null>(null),[design,setDesign]=useState(false),
       [brief,setBrief]=useState(""),[output,setOutput]=useState(""),[generating,setGenerating]=useState(false),[outputInfo,setOutputInfo]=useState("");
 const generation=useRef(0),inFlight=useRef(false);
 const update=(s:Status)=>{setData(s);onReadyChange?.(s.ready);};
 const refresh=async()=>{const v=++generation.current;try{const s=await call<Status>("survey.photoStatus",{id:survey.id});if(v===generation.current){update(s);setError("");}}catch(e:any){if(v===generation.current){setError(e.message||"無法讀取照片");onReadyChange?.(false);}}};
 useEffect(()=>{setData(null);setPreview(null);setOutput("");setDesign(false);setNotes({});onReadyChange?.(false);refresh();const timer=setInterval(()=>{if(!document.hidden&&!inFlight.current)refresh();},20000);return()=>{generation.current++;clearInterval(timer);};},[survey.id,survey.venue_setting,survey.event_type]); // eslint-disable-line
 const upload=async(slot:Slot,file:File)=>{
   if(inFlight.current)return;inFlight.current=true;setUploading(slot.id);setError("");
   const v=++generation.current;
   try{
     const base64=await jpeg(file);
     const s=await call<Status>("survey.uploadPhoto",{id:survey.id,slot:slot.id,base64,file_name:file.name,note:notes[slot.id]??slot.photo?.note??""});
     if(v===generation.current){update(s);setOutput("");setPreview(null);setError(s.ready?"":"請在離場前補齊下列缺少的照片。");}
   }catch(e:any){if(v===generation.current)setError(e.message||"無法處理照片，請重拍 JPEG 或重新選取。");}
   finally{inFlight.current=false;setUploading("");}
 };
 const view=async(slot:Slot)=>{if(!slot.photo)return;try{setError("");const r=await call<any>("survey.getPhoto",{id:survey.id,photo_id:slot.photo.id});setPreview({src:"data:image/jpeg;base64,"+r.base64,title:slot.title});}catch(e:any){setError(e.message||"照片讀取失敗");}};
 const enterDesign=async()=>{setDesign(true);try{const r=await call<any>("survey.spaceDesignLatest",{id:survey.id});if(r?.text){setOutput(r.text);setOutputInfo((r.stale?"舊版分析（場勘資料已更新，須重新分析）":"已保存分析")+"・"+String(r.created_at||"").slice(0,16));}}catch(e:any){setError(e.message||"未能讀取上次設計");}};
 const go=async()=>{
   if(!data?.ready||generating)return;
   if(!confirm("將此場勘照片與量測資料交給系統既有 Claude AI 進行空間分析？請先確認照片不含不應分享的臉孔、證件或機密資料。"))return;
   setGenerating(true);setError("");setOutput("");setOutputInfo("");
   try{const r=await call<any>("survey.spaceDesign",{id:survey.id,extra:brief});setOutput(r.text||"");setOutputInfo("已保存至同案 AI 工作紀錄・"+r.jobId);}
   catch(e:any){setError(e.message||"設計分析暫時失敗，請重試；已上傳照片仍保留。");}
   finally{setGenerating(false);}
 };
 const download=()=>{const a=document.createElement("a");const u=URL.createObjectURL(new Blob([output],{type:"text/markdown;charset=utf-8"}));a.href=u;a.download="IMPR-會展空間設計-"+survey.id+".md";a.click();setTimeout(()=>URL.revokeObjectURL(u),1000);};
 return <section className="card photo-survey" aria-label="必拍照片上傳">
   <div className="toolbar"><h3>場勘必拍照片｜現場上傳及缺漏確認</h3><span className="spacer"/><button className="btn small" onClick={refresh} disabled={!!uploading}>重新確認</button></div>
   <p className="muted small">手機可直接開啟相機或選取照片；每個角度各一張。圖片存於私人公司文件，會依場勘地點分類。每次上傳即檢核解析度、相同照片及剩餘項目；不公開照片網址。</p>
   {error&&<p className="error" role="alert">{error}</p>}
   {!data?<p className="muted">讀取拍攝清單中…如未成功請重新確認。</p>:<>
     <div className={"photo-progress "+(data.ready?"complete":"incomplete")} role="status" aria-live="polite">
       <b>{data.ready?"照片項目已齊全":"還缺 "+data.missing.length+" 張，請現在補拍"}（{data.uploaded}/{data.required}）</b>
       <progress max={data.required} value={data.uploaded}/>
       {!data.ready&&<ul>{data.missing.map(s=><li key={s.id}>{s.title}</li>)}</ul>}
       {data.ready&&<small>數量、尺寸和重複檢核已通過；實際取景與清晰度仍須人工或 AI 內容查核。</small>}
     </div>
     <label className="svl-filter"><input type="checkbox" checked={onlyMissing} onChange={e=>setOnlyMissing(e.target.checked)}/>只顯示未上傳</label>
     <div className="photo-grid">{data.slots.filter(s=>!onlyMissing||!s.photo).map(s=><article key={s.id} className={"photo-slot "+(s.photo?"done":"missing")}>
       <b>{s.photo?"✓":"待補"}｜{s.title}</b><small className="muted block">{s.hint}</small>
       {!s.photo&&<small className="red block">請拍攝此角度，不以其他照片替代。</small>}
       {s.photo&&<small className="muted block">{s.photo.width} × {s.photo.height} px・{Math.round(s.photo.bytes/1024)} KB</small>}
       <label>照片備註（選填）<input value={notes[s.id]??s.photo?.note??""} maxLength={500} onChange={e=>setNotes(p=>({...p,[s.id]:e.target.value}))} placeholder="尺寸、方向、無設施原因或需確認事項"/></label>
       {survey.status!=="取消"&&<label className="btn primary photo-file">{uploading===s.id?"正在上傳…":s.photo?"補拍／更新":"拍照／上傳"}<input type="file" accept="image/*" capture="environment" disabled={!!uploading} onChange={e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value="";if(f)upload(s,f);}}/></label>}
       {survey.status!=="取消"&&<label className="btn small photo-file">選擇相簿<input type="file" accept="image/*" disabled={!!uploading} onChange={e=>{const f=e.currentTarget.files?.[0];e.currentTarget.value="";if(f)upload(s,f);}}/></label>}
       {s.photo&&<button type="button" className="btn small" onClick={()=>view(s)}>查看照片</button>}
     </article>)}</div>
     {preview&&<div className="photo-preview"><h4>{preview.title}</h4><img src={preview.src} alt={preview.title}/><button type="button" className="btn" onClick={()=>setPreview(null)}>關閉預覽</button><a className="btn" href={preview.src} download={preview.title+".jpg"}>下載照片</a></div>}
     {showDesign&&<section className="photo-design">
       <h3>IMPR AI 專業會展空間設計模式</h3>
       <p className="muted">必拍照片齊全後即可轉入；空間設計前另檢查廳房長寬、淨高／戶外範圍等實測數值。AI 會逐項檢視照片、指出視角或內容不足，條列多方案配置、動線、舞台及設備風險。只作提案概念，不是施工圖。</p>
       <button className="btn primary" disabled={!data.ready||!!uploading} onClick={enterDesign}>進入專業會展空間設計模式</button>
       {design&&<div><label>補充活動／設計需求<textarea value={brief} maxLength={3000} onChange={e=>setBrief(e.target.value)} placeholder="人數、佈置風格、舞台、報到、攤位、預算限制等"/></label><button className="btn primary" disabled={generating||!data.ready||!!uploading} onClick={go}>{generating?"AI 分析場勘照片與量測資料…":"送交 AI 空間分析（需確認）"}</button></div>}
       {output&&<div className="photo-output"><h4>AI 會展空間設計初稿</h4><p className="muted small">{outputInfo}</p><pre>{output}</pre><button className="btn" onClick={download}>下載設計交接稿（Markdown）</button></div>}
     </section>}
   </>}
 </section>;
}
