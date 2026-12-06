import type {RefObject} from 'react';
import {Button,Panel} from './ui';
import type {PartSummary,StockDistribution} from '../../src/inventory-provider';

export type SearchResultRow={part:PartSummary;stock?:StockDistribution[];failed?:boolean};

export function LivePartsResults({
 busy,
 moreBusy,
 searched,
 parts,
 unknownCount,
 results,
 selected,
 detailPartId,
 loadMoreRef,
 path,
 onSelectChange,
 onOpenDetail,
 onStartBatch,
}:{
 busy:boolean;
 moreBusy:boolean;
 searched:boolean;
 parts:PartSummary[];
 unknownCount:number;
 results:SearchResultRow[];
 selected:string[];
 detailPartId:string|null;
 loadMoreRef:RefObject<HTMLDivElement|null>;
 path:(id:string|null)=>string;
 onSelectChange:(updater:(prev:string[])=>string[])=>void;
 onOpenDetail:(part:PartSummary)=>void;
 onStartBatch:(items:PartSummary[])=>void;
}){
 return <>
  {busy&&<p role="status">正在搜索元件…</p>}
  {searched&&<p role="status">找到 {parts.length} 种元件</p>}
  {searched&&unknownCount>0&&<p role="status" className="text-sm text-muted">另有 {unknownCount} 种参数未知，未计入严格匹配。</p>}
  {searched&&parts.length===0&&<Panel>没有匹配元件</Panel>}
  {selected.length>0&&<div className="flex items-center justify-between gap-3"><span role="status">已选 {selected.length} 项</span><Button disabled={busy} onClick={()=>onStartBatch(parts.filter(p=>selected.includes(p.id)))}>批量补全资料</Button></div>}
  {results.length>0&&<div className="studio-list-group"><table className="studio-parts-table w-full"><thead><tr><th className="studio-col-check" scope="col"><span className="sr-only">选择</span></th><th scope="col">元件名称</th><th scope="col">规格</th><th scope="col">库位</th><th scope="col" className="text-right">库存</th></tr></thead><tbody>{results.map(({part,stock,failed})=><tr key={part.id} data-active={detailPartId===part.id} data-selection="true" data-selected={selected.includes(part.id)}><td className="studio-col-check"><label className="studio-table-checkbox"><input type="checkbox" aria-label={'选择 '+(part.ipn||part.id)+' 补全'} checked={selected.includes(part.id)} disabled={busy||selected.length>=100&&!selected.includes(part.id)} onChange={e=>onSelectChange(s=>e.target.checked?[...s,part.id]:s.filter(id=>id!==part.id))}/></label></td><td className="studio-col-name"><button type="button" className="studio-table-open" aria-label={'查看 '+(part.ipn||part.id)+' 详情'} aria-expanded={detailPartId===part.id} onClick={()=>onOpenDetail(part)}><strong className="block break-words">{part.name}</strong><span className="text-xs text-muted break-all">{part.ipn||'未设置 IPN'}</span></button></td><td className="studio-col-spec text-sm">{part.description}</td><td className="studio-col-location text-sm">{failed?<span role="alert">库存分布读取失败，不代表零库存。</span>:stock?.length?stock.map(s=><span key={s.locationId??'none'} className="studio-location-chip"><span>{path(s.locationId)}</span><strong className="block">{s.quantity} 件</strong></span>):<span className="text-muted">已建档，暂无库存记录</span>}</td><td className="studio-col-qty"><strong>{failed||stock===undefined?'未知':stock.length?'见库位':'0 件'}</strong></td></tr>)}</tbody></table></div>}
  {results.length<parts.length?<div ref={loadMoreRef} className="py-3 text-center text-xs text-muted">{moreBusy?'正在加载更多…':`向下滚动自动加载（已显示 ${results.length} / ${parts.length}）`}</div>:searched&&parts.length>12&&<p className="py-2 text-center text-xs text-muted">已显示全部 {parts.length} 种元件</p>}
 </>;
}
