import {useEffect,useRef,useState} from 'react';import {Camera,Images,FileImage,Trash,Upload,ZoomIn} from './icons';import {Button,Modal} from './ui';
export function ImageLightbox({open,src,title,alt,onClose}:{open:boolean;src:string;title:string;alt:string;onClose:()=>void}){
 const [fullSize,setFullSize]=useState(false);
 useEffect(()=>{if(!open)setFullSize(false)},[open]);
 return <Modal presentation="workspace" open={open&&!!src} title={title||'原图预览'} description="点击切换缩放或关闭预览。" onClose={onClose} footer={<div className="flex items-center justify-between gap-2"><Button size="sm" variant="secondary" onClick={()=>setFullSize(v=>!v)}>{fullSize?'适应窗口':'原始比例 (100%)'}</Button><Button size="sm" onClick={onClose}>关闭</Button></div>}>
  <div className="overflow-auto max-h-[75vh] flex items-center justify-center bg-canvas rounded-lg p-2">
   <img src={src} alt={alt} className={fullSize?'max-w-none max-h-none block cursor-zoom-out':'max-h-[72vh] max-w-full object-contain block cursor-zoom-in'} onClick={()=>setFullSize(v=>!v)}/>
  </div>
 </Modal>;
}
export function PhotoPicker({file,onChange,disabled=false,compact=false,simplified=false}:{file:File|null;onChange:(f:File|null)=>void;disabled?:boolean;compact?:boolean;simplified?:boolean}){
 const camera=useRef<HTMLInputElement>(null),album=useRef<HTMLInputElement>(null),files=useRef<HTMLInputElement>(null);const [url,setUrl]=useState(''),[error,setError]=useState(''),[lightboxOpen,setLightboxOpen]=useState(false);
 useEffect(()=>{if(!file){setUrl('');setLightboxOpen(false);return}const u=URL.createObjectURL(file);setUrl(u);return()=>URL.revokeObjectURL(u)},[file]);
 function take(e:React.ChangeEvent<HTMLInputElement>){const f=e.target.files?.[0];e.target.value='';if(!f)return;if(f.size>20_000_000||(!f.type.startsWith('image/')&&!/\.(jpe?g|png|webp|heic|heif|avif)$/i.test(f.name))){setError('请选择 20 MB 以内的图片。');return}setError('');onChange(f)}
 const pickButtons=simplified
  ?[{label:'拍照',Icon:Camera,ref:camera},{label:'上传文件',Icon:Upload,ref:album}]
  :[...(file?[{label:'拍照',Icon:Camera,ref:camera}]:[]),{label:'从相册选择',Icon:Images,ref:album},{label:'选择文件',Icon:FileImage,ref:files}];
 const removeBtn=simplified
  ?<Button variant="ghost" size="icon" aria-label="移除照片" title="移除照片" className="text-danger studio-danger-ghost" disabled={disabled} onClick={()=>{setError('');onChange(null)}}><Trash/></Button>
  :<Button variant="ghost" size="sm" disabled={disabled} onClick={()=>{setError('');onChange(null)}}>移除照片</Button>;
 return <div className={simplified&&!file?'space-y-2':compact&&file?'studio-upload space-y-2 py-2.5':'studio-upload space-y-3'}>
  <input ref={camera} data-testid="receipt-camera" aria-label="相机图片" type="file" accept="image/*" capture="environment" className="!hidden" onChange={take}/>
  <input ref={album} data-testid="receipt-album" aria-label="相册图片" type="file" accept="image/*" className="!hidden" onChange={take}/>
  <input ref={files} data-testid="receipt-file" aria-label="本地图片文件" type="file" accept=".jpg,.jpeg,.png,.webp,.heic,.heif,.avif" className="!hidden" onChange={take}/>
  {file&&compact&&<div className="flex flex-wrap items-center gap-2.5">
   <button type="button" className="studio-photo-thumb relative w-12 h-12 shrink-0 rounded-lg overflow-hidden bg-sage border border-line" aria-label="放大查看元件照片" onClick={()=>url&&setLightboxOpen(true)}>
    <img src={url||undefined} alt="待识别元件照片" loading="lazy" decoding="async" className="w-full h-full object-cover" onError={()=>setError('无法预览此格式，可选择 JPEG 或 PNG。')}/>
    <span aria-hidden="true" className="studio-photo-zoom-badge"><ZoomIn/></span>
   </button>
   <div className="min-w-0 flex-1">
    <span className="block text-sm font-medium truncate">{file.name}</span>
    <span className="text-xs text-muted">{simplified?'切换图片':'重新选图或更换照片'}</span>
   </div>
   <div className="flex flex-wrap items-center gap-1.5">
    {pickButtons.map(({label,Icon,ref})=><Button key={label} size="sm" variant="secondary" disabled={disabled} onClick={()=>ref.current?.click()}><Icon/>{label}</Button>)}
    {removeBtn}
   </div>
  </div>}
  {file&&!compact&&<>
   <div className="space-y-2">
    <button type="button" className="studio-photo-preview relative w-full rounded-xl overflow-hidden bg-sage border border-line" aria-label="点击放大查看元件照片" onClick={()=>url&&setLightboxOpen(true)}>
     <img src={url||undefined} alt="待识别元件照片" decoding="async" className="max-h-52 w-full object-contain block" onError={()=>setError('无法预览此格式，可选择 JPEG 或 PNG。')}/>
     <span aria-hidden="true" className="studio-photo-zoom-hint"><ZoomIn/></span>
    </button>
    <div className="flex items-center justify-between gap-2">
     <span className="text-sm break-all min-w-0">{file.name}</span>
     {!simplified&&removeBtn}
    </div>
   </div>
   <div className="flex flex-wrap items-center gap-2">
    {pickButtons.map(({label,Icon,ref})=><Button key={label} size="sm" variant="secondary" disabled={disabled} className="flex-1 min-w-24" onClick={()=>ref.current?.click()}><Icon/>{label}</Button>)}
    {simplified&&removeBtn}
   </div>
  </>}
  {!file&&(simplified
   ?<div className="grid grid-cols-2 gap-2.5">
    <Button variant="ghost" className="studio-drop-tile flex-col gap-1.5 text-sm font-medium text-ink" disabled={disabled} onClick={()=>camera.current?.click()}><Camera/><span>拍照</span><span className="text-xs font-normal text-muted">拍摄标签或元件</span></Button>
    <Button variant="ghost" className="studio-drop-tile flex-col gap-1.5 text-sm font-medium text-ink" disabled={disabled} onClick={()=>album.current?.click()}><Upload/><span>上传文件</span><span className="text-xs font-normal text-muted">相册或本地图片</span></Button>
   </div>
   :<><Button aria-label="拍照" variant="tertiary" className="studio-photo-capture w-full" disabled={disabled} onClick={()=>camera.current?.click()}><Camera/><strong>添加元件照片</strong><span className="text-xs text-muted">包装标签、二维码或元件本体</span></Button><div className="grid grid-cols-2 gap-2">{pickButtons.map(({label,Icon,ref})=><Button key={label} variant="secondary" disabled={disabled} className="min-h-20 flex-col gap-2 text-sm" onClick={()=>ref.current?.click()}><Icon />{label}</Button>)}</div></>)}
  {error&&<p role="alert" className="text-sm text-warn">{error}</p>}
  <ImageLightbox open={lightboxOpen} src={url} title={file?.name??'待识别元件照片'} alt="待识别元件照片（放大）" onClose={()=>setLightboxOpen(false)}/>
 </div>
}
export function photoData(file:File,bounds?:import('../../src/photo-intake').LabelBounds):Promise<string>{return new Promise((resolve,reject)=>{const u=URL.createObjectURL(file),img=new Image();img.onerror=()=>{URL.revokeObjectURL(u);reject(Error('无法读取照片，请使用 JPEG 或 PNG'))};img.onload=()=>{try{if(img.naturalWidth*img.naturalHeight>40_000_000)throw Error('照片像素超过处理上限');const x=bounds?Math.max(0,Math.floor(bounds[0]*img.naturalWidth)):0,y=bounds?Math.max(0,Math.floor(bounds[1]*img.naturalHeight)):0,w=bounds?Math.min(img.naturalWidth-x,Math.ceil(bounds[2]*img.naturalWidth)):img.naturalWidth,h=bounds?Math.min(img.naturalHeight-y,Math.ceil(bounds[3]*img.naturalHeight)):img.naturalHeight;const scale=Math.min(1,2400/Math.max(w,h));const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));const ctx=canvas.getContext('2d');if(!ctx)throw Error('无法处理照片');ctx.drawImage(img,x,y,w,h,0,0,canvas.width,canvas.height);let data=canvas.toDataURL('image/jpeg',.94);if(data.length>12_000_000)data=canvas.toDataURL('image/jpeg',.85);if(data.length>12_000_000)throw Error('照片超过处理上限');resolve(data)}catch(e){reject(e)}finally{URL.revokeObjectURL(u)}};img.src=u})}

export function PhotoReference({file,expanded=false,inline=false}:{file:File;expanded?:boolean;inline?:boolean}){
 const [url,setUrl]=useState(''),[failed,setFailed]=useState(false),[zoomOpen,setZoomOpen]=useState(false);
 useEffect(()=>{const u=URL.createObjectURL(file);setUrl(u);setFailed(false);setZoomOpen(false);return()=>URL.revokeObjectURL(u)},[file]);
 const body=<>
  {url&&!failed&&<button type="button" className="studio-photo-preview relative w-full rounded-lg overflow-hidden bg-sage border border-line" aria-label="点击放大查看原始照片" onClick={()=>setZoomOpen(true)}>
   <img src={url} alt="原始元件照片" decoding="async" className="w-full max-h-56 object-contain block" onError={()=>setFailed(true)}/>
   <span aria-hidden="true" className="studio-photo-zoom-hint"><ZoomIn/></span>
  </button>}
  {failed&&<p className="text-sm text-muted">此格式无法预览，请查看原始文件。</p>}
  <ImageLightbox open={zoomOpen} src={url} title={`原始照片 · ${file.name}`} alt="原始元件照片（放大）" onClose={()=>setZoomOpen(false)}/>
 </>;
 if(inline)return <div className="space-y-2">{body}</div>;
 return <details className="space-y-4" open={expanded||undefined}><summary className="min-h-11 cursor-pointer flex items-center gap-2 text-sm"><FileImage /><span className="min-w-0 break-all">原始照片 · {file.name}</span></summary>{body}</details>;
}
