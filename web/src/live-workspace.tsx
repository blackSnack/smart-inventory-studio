import {loadProfile,saveProfile,clearProfileSecret,validServiceUrl,connectionDiagnostic} from './device-settings';
import {gatewayInventory,gatewayPhotoExtractor,gatewayMatch,gatewayEnrichment,type ManagedGateway,type CatalogPort,type AssociationPort,type MetadataPort,type StockPort} from './gateway-ports';
import {PhotoEvidence,recognizePhoto,type DecodeStatus} from './photo-evidence';import {lcscLabelCodes,isLcscBinCode,isOcrNearMatch,type LabelEvidence,type PackageCandidate} from '../../src/photo-intake';import {matchPhotoInventory,type PhotoInventoryMatch} from '../../src/photo-inventory-match';
import {GatewayNativeRunner} from './gateway-native';
import {GatewayError,type LcscProduct} from './gateway-client';
import {BrowserNativeWorkflow,type NativeWorkInput} from '../../src/browser-native-workflow';import {NativeAcceptanceWorkspace,enrichmentWork,type NativeEntry} from './native-acceptance-workspace';
import {useWorkspaceFrame,type Page} from './workspace-shell';import type {GatewayConfig} from './receiving-page';
import {LiveEnrichmentWorkspace} from './live-enrichment-workspace';import {InvenTreeAssociationReader} from '../../src/inventree-association-read';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';import {DraftReview} from './draft-review';import {PhotoPicker,PhotoReference} from './photo-picker';import {Button,Panel,SearchField,useMediaQuery,Modal} from './ui';import {Download,Filter,Sparkles,X,ArrowLeft} from './icons';import {CabinetMatrix} from './cabinet-matrix';import {IdentityAssociationModal} from './identity-association-modal';import type {IdentityComparisonRow,IdentitySyncChoice,SlotPartOption} from '../../src/identity-sync';import {inferLiveCabinets} from './infer-live-cabinets';import {LivePartDetail} from './live-part-detail';import {LiveWarehouseLayout} from './live-warehouse-layout';import {InvenTreeLocationStockReader} from '../../src/inventree-location-stock';import {InvenTreeMetadataReadAdapter} from '../../src/inventree-metadata-read';import {InvenTreeCatalogReadAdapter} from '../../src/inventree-catalog-read';import type {PartRecord} from '../../src/inventory-contract';import {partitionProviderParts,type NativeFilter} from '../../src/provider-parameter-search';import {InventorySession,type SearchParameterTemplate} from '../../src/inventory-contract';
import {InvenTreeReadAdapter,type LocationSummary,type PartSummary,type StockDistribution} from '../../src/inventory-provider';import type {PhotoDraft} from '../../src/ai-provider';import {validateCatalog} from '../../src/catalog';import {mapLcscParamsToCatalog,extractLabelSupplementParams,type ParamConversionRecord} from '../../src/lcsc-param-map';import {buildCleanNameAndDescription} from '../../src/part-naming';import seed from '../../catalog/electronic-parts.json';
const catalog=validateCatalog(seed);
type Result={part:PartSummary;stock?:StockDistribution[];failed?:boolean};
const failure='请求失败。请检查服务地址、Token、浏览器 CORS、本地网络权限及 HTTPS 兼容性。';
const hasPartialPhotoIdentity=(d:PhotoDraft)=>Boolean((d.mpn?.trim()&&!d.manufacturer?.trim()&&!d.supplier?.trim())||(d.sku?.trim()&&!d.supplier?.trim()&&!d.manufacturer?.trim()));
const normText=(s:string)=>s.normalize('NFKC').trim().toLowerCase();
function mapLcscCategory(catalogName:string|null|undefined,categories:readonly {key:string}[]):string|null{
 const s=(catalogName??'').trim().toLowerCase();if(!s)return null;
 const rules:Array<[RegExp,string]>=[[/chip resistor|resistor array/,'resistor.smd'],[/through.*hole.*resistor/,'resistor.through_hole'],[/ceramic capacitor|mlcc/,'capacitor.ceramic'],[/aluminum electrolytic/,'capacitor.aluminum_electrolytic'],[/tantalum/,'capacitor.tantalum'],[/film capacitor/,'capacitor.film'],[/inductor|choke/,'inductor.fixed'],[/mosfet|fet/,'transistor.fet.single'],[/bipolar|transistor.*bjt/,'transistor.bjt.single'],[/zener/,'diode.zener'],[/schottky|rectifier|switching diode|diode/,'diode.single'],[/ldo|linear.*regulator/,'regulator.ldo'],[/microcontroller|mcu/,'ic.mcu'],[/operational amplifier|opamp/,'ic.op_amp'],[/crystal/,'crystal.quartz']];
 for(const [re,key] of rules)if(re.test(s)&&categories.some(c=>c.key===key))return key;
 return null;
}
function pickBestLcscMatch(products:LcscProduct[],draft:PhotoDraft):LcscProduct|null{
 const target=draft.mpn?.trim()?normText(draft.mpn):'';
 if(!target)return null;
 const exact=products.filter(p=>p.mpn&&normText(p.mpn)===target);
 if(!exact.length)return null;
 const pkg=draft.parameters.package?.trim()?normText(draft.parameters.package):'';
 return [...exact].sort((a,b)=>{
  const score=(p:LcscProduct)=>(pkg&&p.package&&normText(p.package).includes(pkg)?4:0)+(p.datasheetUrl?2:0)+(p.imageUrl?1:0);
  return score(b)-score(a);
 })[0];
}
const TAB_PROD_WRITE_KEY='studio_gateway_prod_write_tab_v1';
const readTabProdWrite=()=>{try{return typeof sessionStorage!=='undefined'&&sessionStorage.getItem(TAB_PROD_WRITE_KEY)==='1'}catch{return false}};
const writeTabProdWrite=(on:boolean)=>{try{if(typeof sessionStorage!=='undefined'){if(on)sessionStorage.setItem(TAB_PROD_WRITE_KEY,'1');else sessionStorage.removeItem(TAB_PROD_WRITE_KEY)}}catch{}};
function buildSpecSearchQuery(draft:PhotoDraft):string|null{
 const parts=[draft.parameters.package?.trim(),draft.parameters.resistance?.trim()?.replace(/\s+/g,''),draft.parameters.capacitance?.trim()?.replace(/\s+/g,''),draft.parameters.inductance?.trim()?.replace(/\s+/g,''),draft.parameters.rated_power?.trim()?.replace(/\s+/g,''),draft.parameters.rated_voltage?.trim()?.replace(/\s+/g,'')].filter((x):x is string=>!!x);
 const catLabel=(catalog.categories.find(c=>c.key===draft.category) as {labelZh?:string}|undefined)?.labelZh;
 if(parts.length<2)return null;
 if(catLabel)parts.push(catLabel);
 return parts.join(' ');
}
function applyLcscProduct(draft:PhotoDraft,evidence:LabelEvidence,product:LcscProduct,qrLcsc?:{sku?:string|null;mpn?:string|null},exactSkuLookup=false):{draft:PhotoDraft;evidence:LabelEvidence;note:string;conversions:Record<string,ParamConversionRecord>}{
 const nextDraft:PhotoDraft={...draft,parameters:{...draft.parameters},sourceUrls:[...draft.sourceUrls],fieldEvidence:{...(draft.fieldEvidence??{})}};
 let nextEvidence=evidence;
 const notes:string[]=[];
 const primaryUrl=product.cnProductUrl??product.productUrl;
 nextDraft.supplier='LCSC';nextDraft.sku=product.productNumber;
 if(product.manufacturer&&(!nextDraft.manufacturer?.trim()||/[\u4e00-\u9fff]/.test(nextDraft.manufacturer)))nextDraft.manufacturer=product.manufacturer;
 const qrMatchesSku=!!qrLcsc?.sku&&normText(qrLcsc.sku)===normText(product.productNumber);
 const qrMatchesMpn=!!qrLcsc?.mpn&&!!product.mpn&&normText(qrLcsc.mpn)===normText(product.mpn);
 if(qrMatchesSku&&nextEvidence.conflicts.some(c=>c.includes('料号'))){
  nextEvidence={...nextEvidence,conflicts:nextEvidence.conflicts.filter(c=>!c.includes('料号'))};
  notes.push(`已结合二维码与立创编码 ${product.productNumber} 核正料号（国内站与海外站 C 编码一致）`);
 }
 const compactEq=(a:string|null|undefined,b:string|null|undefined)=>!!a&&!!b&&normText(a).replace(/[\s\-_]+/g,'')===normText(b).replace(/[\s\-_]+/g,'');
 const mpnNeedsFix=!nextDraft.mpn?.trim()||isLcscBinCode(nextDraft.mpn);
 if(product.mpn&&(mpnNeedsFix||qrMatchesMpn||(qrMatchesSku&&compactEq(nextDraft.mpn,product.mpn))||(exactSkuLookup&&isOcrNearMatch(nextDraft.mpn,product.mpn)))){
  const prevMpn=nextDraft.mpn;
  nextDraft.mpn=product.mpn;
  if(nextEvidence.conflicts.some(c=>c.includes('型号'))){
   nextEvidence={...nextEvidence,conflicts:nextEvidence.conflicts.filter(c=>!c.includes('型号'))};
   notes.push(`核正型号为 ${product.mpn}`);
  }else if(prevMpn&&normText(prevMpn)!==normText(product.mpn)){
   notes.push(`已按立创编号 ${product.productNumber} 纠偏型号为 ${product.mpn}`);
  }
 }
 if(qrLcsc&&product.mpn&&nextDraft.name&&normText(nextDraft.name)!==normText(product.mpn)&&normText(nextDraft.name).includes('bt135'))nextDraft.name=product.mpn;
 if(!nextDraft.parameters.package&&product.package)nextDraft.parameters.package=product.package;
 if(!nextDraft.category){const mapped=mapLcscCategory(product.catalogName,catalog.categories);if(mapped)nextDraft.category=mapped}
 const lcscMapped=mapLcscParamsToCatalog(nextDraft.category,product.parameters??[],catalog);
 for(const [k,v] of Object.entries(lcscMapped.parameters)){
  if(!nextDraft.parameters[k]?.trim())nextDraft.parameters[k]=v;
 }
 if(!nextDraft.datasheetUrl&&product.datasheetUrl){nextDraft.datasheetUrl=product.datasheetUrl;nextDraft.fieldEvidence!.datasheetUrl=[{url:primaryUrl,locator:'立创商品详情 · Datasheet'}]}
 if(!nextDraft.imageUrl&&product.imageUrl){nextDraft.imageUrl=product.imageUrl;nextDraft.fieldEvidence!.imageUrl=[{url:primaryUrl,locator:'立创商品详情 · 商品主图'}]}
 const srcs=[primaryUrl,product.productUrl,product.datasheetUrl,product.imageUrl].filter((u):u is string=>!!u);
 nextDraft.sourceUrls=[...new Set([...nextDraft.sourceUrls,...srcs])].slice(0,100);
 const named=buildCleanNameAndDescription(nextDraft,{lcscMpn:product.mpn,lcscDescription:product.description,catalog});
 nextDraft.name=named.name;nextDraft.description=named.description;
 return {draft:nextDraft,evidence:nextEvidence,note:notes.join('；'),conversions:lcscMapped.conversions};
}
export function LiveWorkspace({page,setPage,gateway,setGateway,onExit,managed}:{page:Page;setPage:(v:Page)=>void;gateway:GatewayConfig;setGateway:(v:GatewayConfig)=>void;onExit:()=>void;managed?:ManagedGateway}){
 const [url,setUrl]=useState(''),[token,setToken]=useState(''),[local,setLocal]=useState(false),[provider,setProvider]=useState<InventorySession|null>(null),[locations,setLocations]=useState<LocationSummary[]>([]),[query,setQuery]=useState(''),[parts,setParts]=useState<PartSummary[]>([]),[results,setResults]=useState<Result[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState(''),[searched,setSearched]=useState(false);
 const [remember,setRemember]=useState(false),[settingsReady,setSettingsReady]=useState(false),[saving,setSaving]=useState(false),[settingsNotice,setSettingsNotice]=useState(''),[settingsError,setSettingsError]=useState('');
 useEffect(()=>{if(__GATEWAY_BUILD__){setSettingsReady(true);return}let active=true;void loadProfile('inventory').then(p=>{if(active){setUrl(p.url);setToken(p.secret);setLocal(p.local);setRemember(p.remember)}}).catch(()=>{if(active)setSettingsError('无法读取本机库存配置，请重新配置。')}).finally(()=>{if(active)setSettingsReady(true)});return()=>{active=false}},[]);
 const [productionRequested,setProductionRequested]=useState(false),[productionEvidence,setProductionEvidence]=useState<unknown>(null),[productionApproval,setProductionApproval]=useState(false),[readinessBusy,setReadinessBusy]=useState(false),[readinessSummary,setReadinessSummary]=useState(''),[isolated,setIsolated]=useState(false),[native,setNative]=useState<BrowserNativeWorkflow|GatewayNativeRunner|null>(null),[nativeEntry,setNativeEntry]=useState<NativeEntry|null>(null),[nativeQueue,setNativeQueue]=useState<NativeWorkInput[]|null>(null),[nativeError,setNativeError]=useState('');
 const [templates,setTemplates]=useState<SearchParameterTemplate[]|null>(null),[templateBusy,setTemplateBusy]=useState(false),[appliedTemplate,setTemplateId]=useState(''),[appliedValue,setFilterValue]=useState(''),[appliedComparison,setComparison]=useState<'eq'|'gte'|'lte'>('eq'),[appliedNumeric,setNumeric]=useState(false),[unknownCount,setUnknownCount]=useState(0),[filterError,setFilterError]=useState('');
 const templateGeneration=useRef(0);const probeInFlight=useRef<Promise<void>|null>(null);
 const [filterOpen,setFilterOpen]=useState(false),[filterDraft,setFilterDraft]=useState({templateId:'',filterValue:'',comparison:'eq' as 'eq'|'gte'|'lte',numeric:false});
 const {url:aiUrl,key,model}=gateway;const aiConfigured=__GATEWAY_BUILD__?managed?.connections.ai.configured===true:!!(aiUrl&&key&&model);const [photo,setPhoto]=useState<File|null>(null),[aiBusy,setAiBusy]=useState(false),[aiError,setAiError]=useState(''),[draft,setDraft]=useState<PhotoDraft|null>(null);
 const [evidence,setEvidence]=useState<LabelEvidence|null>(null),[decodeStatus,setDecodeStatus]=useState<DecodeStatus>('none'),[progress,setProgress]=useState(''),[draftVersion,setDraftVersion]=useState(0),[matched,setMatched]=useState<{result:PhotoInventoryMatch;parts:PartSummary[];draft:PhotoDraft;categoryId?:string;categoryStatus?:string}|null>(null);const [autoLcsc,setAutoLcsc]=useState<LcscProduct|null>(null),[lcscMode,setLcscMode]=useState<'exact'|'reference'>('exact'),[paramConversions,setParamConversions]=useState<Record<string,ParamConversionRecord>>({}),[ocrNote,setOcrNote]=useState(''),[intakeQty,setIntakeQty]=useState<number>(1),[matchedStocks,setMatchedStocks]=useState<Record<string,StockDistribution[]>>({}),[targetLocationId,setTargetLocationId]=useState(''),[pickCabinetId,setPickCabinetId]=useState(''),[evidenceOpen,setEvidenceOpen]=useState(false),[moreBusy,setMoreBusy]=useState(false),[liveOccupancy,setLiveOccupancy]=useState<Record<string,boolean>>({}),[pickerStockBusy,setPickerStockBusy]=useState(false),[manualMode,setManualMode]=useState(false),[identitySyncNote,setIdentitySyncNote]=useState(''),[pendingSlotUpdate,setPendingSlotUpdate]=useState<{partId:string;partName:string;locationId:string;choice:IdentitySyncChoice;changes:IdentityComparisonRow[]}|null>(null),[assocModal,setAssocModal]=useState<{locationId:string;loading:boolean;error:string;slotParts:SlotPartOption[]}|null>(null);const aiAbort=useRef<AbortController|null>(null),aiInFlight=useRef(false),loadMoreRef=useRef<HTMLDivElement|null>(null),liveOccupancyRef=useRef<Record<string,boolean>>({}),pickerStockAbort=useRef<AbortController|null>(null),assocGen=useRef(0),manualReturnRef=useRef<{draft:PhotoDraft;evidence:LabelEvidence|null;decodeStatus:DecodeStatus;autoLcsc:LcscProduct|null;lcscMode:'exact'|'reference';paramConversions:Record<string,ParamConversionRecord>;ocrNote:string;intakeQty:number;matched:{result:PhotoInventoryMatch;parts:PartSummary[];draft:PhotoDraft;categoryId?:string;categoryStatus?:string}|null;matchedStocks:Record<string,StockDistribution[]>;targetLocationId:string;identitySyncNote:string}|null>(null);
 const mergeLiveOccupancy=useCallback((patch:Record<string,boolean>)=>{liveOccupancyRef.current={...liveOccupancyRef.current,...patch};setLiveOccupancy(liveOccupancyRef.current)},[]);
 const inferredCabinets=useMemo(()=>inferLiveCabinets(locations),[locations]);
 const [multipleEvidence,setMultipleEvidence]=useState<LabelEvidence|null>(null),[selectedPackageId,setSelectedPackageId]=useState<string|null>(null),[packageReturn,setPackageReturn]=useState(false);
 const [detailPart,setDetailPart]=useState<PartSummary|null>(null),[detail,setDetail]=useState<PartRecord|null>(null),[detailBusy,setDetailBusy]=useState(false),[detailError,setDetailError]=useState('');
 const [selected,setSelected]=useState<string[]>([]),[batch,setBatch]=useState<PartSummary[]|null>(null);const associationOpen=useRef<(()=>Promise<AssociationPort>)|null>(null);
 const detailGeneration=useRef(0),catalogOpen=useRef<(()=>Promise<CatalogPort>)|null>(null),metadataOpen=useRef<((model:string)=>Promise<MetadataPort>)|null>(null),stockOpen=useRef<(()=>Promise<StockPort>)|null>(null);
 const wide=useMediaQuery('(min-width: 1024px)');const linkedDetail=wide&&!!detailPart&&(page==='parts'||page==='home');
 const closeDetail=()=>{detailGeneration.current++;setDetailPart(null);setDetail(null);setDetailBusy(false);setDetailError('')};
 async function openDetail(part:PartSummary){const open=catalogOpen.current;if(!provider||!open)return;const n=++detailGeneration.current;setDetailPart(part);setDetail(null);setDetailError('');setDetailBusy(true);try{const adapter=await open();if(n!==detailGeneration.current)return;const result=await adapter.getPart(part.id);if(n===detailGeneration.current)setDetail(result)}catch{if(n===detailGeneration.current)setDetailError('详情接口未声明或读取失败。库存搜索仍可使用。')}finally{if(n===detailGeneration.current)setDetailBusy(false)}}
 const generation=useRef(0);const aiGeneration=useRef(0);
 function loadMatchedStocks(items:PartSummary[],aiGen:number,invGen:number){if(!provider||!items.length)return;const p=provider;void Promise.allSettled(items.slice(0,5).map(async item=>[item.id,await p.getStockByPart(item.id)] as const)).then(rows=>{if(aiGen!==aiGeneration.current||invGen!==generation.current)return;const next:Record<string,StockDistribution[]>={};for(const r of rows)if(r.status==='fulfilled')next[r.value[0]]=r.value[1];setMatchedStocks(next)})}
 const invalidate=()=>{aiGeneration.current++;assocGen.current++;aiAbort.current?.abort();aiInFlight.current=false;setAiBusy(false);setEvidenceOpen(false);setAssocModal(null);setIdentitySyncNote('');setPendingSlotUpdate(null);setManualMode(false);manualReturnRef.current=null;setMatched(null);setMatchedStocks({});setTargetLocationId('');pickerStockAbort.current?.abort();setPickerStockBusy(false);liveOccupancyRef.current={};setLiveOccupancy({});setReadinessSummary('');setNative(null);setNativeEntry(null);setNativeQueue(null);setNativeError('');closeDetail();catalogOpen.current=null;associationOpen.current=null;setSelected([]);setBatch(null);metadataOpen.current=null;stockOpen.current=null;generation.current++;templateGeneration.current++;probeInFlight.current=null;setProvider(null);setLocations([]);setParts([]);setResults([]);setMoreBusy(false);setSearched(false);setError('');setBusy(false);setTemplates(null);setTemplateBusy(false);setTemplateId('');setFilterValue('');setUnknownCount(0);setFilterError('')};
 const invalidateAI=()=>{aiGeneration.current++;assocGen.current++;aiAbort.current?.abort();aiInFlight.current=false;setEvidence(null);setEvidenceOpen(false);setAssocModal(null);setIdentitySyncNote('');setPendingSlotUpdate(null);setMultipleEvidence(null);setSelectedPackageId(null);setPackageReturn(false);setMatched(null);setMatchedStocks({});setTargetLocationId('');setIntakeQty(1);setDraft(null);setAutoLcsc(null);setLcscMode('exact');setParamConversions({});setOcrNote('');setAiBusy(false);setAiError('')};
 async function persist(){if(__GATEWAY_BUILD__)return;if(!settingsReady||isolated||productionRequested)return;setSaving(true);setSettingsError('');setSettingsNotice('');try{await saveProfile('inventory',{url,model:'',local,secret:token,remember});setSettingsNotice('已保存本机配置')}catch{setSettingsError('本机配置保存失败，请检查浏览器存储权限。')}finally{setSaving(false)}}
 async function disconnect(){if(__GATEWAY_BUILD__){invalidate();return}invalidate();setToken('');setRemember(false);setSaving(true);setSettingsNotice('');setSettingsError('');try{await clearProfileSecret('inventory');setSettingsNotice('已断开并清除本机 Token')}catch{setSettingsError('无法清除已保存的 Token，请清除此站点数据。')}finally{setSaving(false)}}
 async function connect(){aiGeneration.current++;aiAbort.current?.abort();aiInFlight.current=false;setAiBusy(false);setEvidenceOpen(false);setMatched(null);pickerStockAbort.current?.abort();setPickerStockBusy(false);liveOccupancyRef.current={};setLiveOccupancy({});setNative(null);setNativeEntry(null);setNativeQueue(null);setNativeError('');closeDetail();catalogOpen.current=null;associationOpen.current=null;setSelected([]);setBatch(null);metadataOpen.current=null;stockOpen.current=null;const n=++generation.current;setBusy(true);setError('');setProvider(null);setLocations([]);setParts([]);setResults([]);setMoreBusy(false);setSearched(false);try{
 if(__GATEWAY_BUILD__){if(!managed?.connections.inventree.configured)throw Error('Gateway inventory not configured');const p=gatewayInventory(managed.client),l=await p.session.getLocations();if(n!==generation.current)return;catalogOpen.current=async()=>p.catalog;associationOpen.current=async()=>p.association;metadataOpen.current=async()=>p.metadata;stockOpen.current=async()=>p.stock;setProvider(p.session);setLocations(l);if(readTabProdWrite()&&catalog.status==='approved_for_production')void quickEnableProductionWrite(n);return}
 const u=validServiceUrl(url);if(!u||!token.trim())throw Error('invalid configuration');
 if(!isolated&&!productionRequested){await persist();if(n!==generation.current)return}
 const request:typeof fetch=(input,init)=>fetch(input,{...init,signal:init?.signal?AbortSignal.any([init.signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000),...(local?{targetAddressSpace:'local'}:{})} as RequestInit);
 const adapter=new InvenTreeReadAdapter(u.href,token,request);const p=new InventorySession({instanceId:'read-only:'+crypto.randomUUID(),read:adapter,parameterSearch:adapter,capabilities:()=>adapter.getCapabilities()});const l=await p.getLocations();if(n!==generation.current)return;catalogOpen.current=()=>InvenTreeCatalogReadAdapter.open(u.href,token,request);associationOpen.current=()=>InvenTreeAssociationReader.open(u.href,token,request);metadataOpen.current=locationModel=>InvenTreeMetadataReadAdapter.open({base:u.href,token,locationModel},request);stockOpen.current=()=>InvenTreeLocationStockReader.open(u.href,token,request);setProvider(p);setLocations(l);
 if(isolated||productionRequested){try{const runner=productionRequested?await BrowserNativeWorkflow.openProduction(u.href,token,catalog,productionEvidence,productionApproval,request):await BrowserNativeWorkflow.open(u.href,token,catalog,request);if(n===generation.current)setNative(runner)}catch{if(n===generation.current){setNativeError(productionRequested?'正式写入授权未通过：核对已冻结 v1.0 标准库、现场验收凭证、HTTPS 地址、账号、版本及 schema。当前保持只读。':'隔离写入验收连接未通过。请核对测试实例地址（仅本机回环地址）、版本、API schema 和 Token。当前保持只读。');setPage('settings')}}}
 }catch(e){if(n===generation.current)setError(__GATEWAY_BUILD__?'Gateway 库存读取失败，请在设置中检查已保存的连接和权限。':connectionDiagnostic(e,url,local,location.protocol==='https:'))}finally{if(n===generation.current)setBusy(false)}}
 useEffect(()=>{if(__GATEWAY_BUILD__){invalidate();invalidateAI();setIsolated(false);setProductionRequested(false);setProductionApproval(false);setProductionEvidence(null);setReadinessSummary('');if(managed?.connections.inventree.configured)void connect();else writeTabProdWrite(false)}},[managed?.connections.inventree.updatedAt,managed?.connections.inventree.configured]);
 async function loadProductionReadiness(){if(!managed||readinessBusy||busy)return;const n=generation.current;setReadinessBusy(true);setNative(null);setNativeError('');setReadinessSummary('');try{const r=await GatewayNativeRunner.productionReadiness(managed.client);if(n===generation.current){setProductionEvidence(r.productionEvidence);setReadinessSummary(`${r.targetBase} · InvenTree ${r.softwareVersion} (API ${r.apiVersion}) · 账号 #${r.actorId} · 标准库 v${r.catalogVersion}${r.allowPrivateHttp?' · 局域网 HTTP 已授权':''}`)}}catch{if(n===generation.current)setNativeError('无法生成正式目标核验凭证：请确认上游版本（0.16.7/1.7.4）、Token 权限及连接设置。')}finally{if(n===generation.current)setReadinessBusy(false)}}
 async function quickEnableProductionWrite(expectedGen=generation.current){
  if(!managed||readinessBusy||catalog.status!=='approved_for_production')return;
  setReadinessBusy(true);setNativeError('');
  try{
   const r=await GatewayNativeRunner.productionReadiness(managed.client);
   if(expectedGen!==generation.current)return;
   const runner=await GatewayNativeRunner.open(managed.client,{mode:'production',productionActivationConfirmed:true,productionEvidence:r.productionEvidence});
   if(expectedGen!==generation.current)return;
   setIsolated(false);setProductionRequested(true);setProductionApproval(true);setProductionEvidence(r.productionEvidence);
   setReadinessSummary(`${r.targetBase} · InvenTree ${r.softwareVersion} (API ${r.apiVersion}) · 账号 #${r.actorId} · 标准库 v${r.catalogVersion}${r.allowPrivateHttp?' · 局域网 HTTP 已授权':''}`);
   setNative(runner);writeTabProdWrite(true);
  }catch{
   writeTabProdWrite(false);
   if(expectedGen===generation.current)setNativeError('无法自动开启正式写入：请确认上游版本（0.16.7/1.7.4）、Token 权限及连接设置。');
  }finally{if(expectedGen===generation.current)setReadinessBusy(false)}
 }
 function disableProductionWrite(){writeTabProdWrite(false);setNative(null);setProductionRequested(false);setProductionApproval(false);setProductionEvidence(null);setReadinessSummary('')}
 async function enableManagedNative(){if(!managed||!provider||busy||(!isolated&&!(productionRequested&&productionEvidence&&productionApproval)))return;const n=generation.current;setBusy(true);setNative(null);setNativeError('');try{const runner=await GatewayNativeRunner.open(managed.client,productionRequested?{mode:'production',productionActivationConfirmed:true,productionEvidence}:{mode:'disposable',disposableConfirmed:true});if(n===generation.current){setNative(runner);if(productionRequested)writeTabProdWrite(true)}}catch{if(n===generation.current)setNativeError('写入验收授权未通过：仅允许独立回环测试实例，或满足正式写入全部门禁的目标。当前保持只读。')}finally{if(n===generation.current)setBusy(false)}}
 useEffect(()=>{if(__GATEWAY_BUILD__){invalidateAI();setBatch(null)}},[managed?.connections.ai.updatedAt,managed?.connections.ai.configured]);
 useEffect(()=>()=>{generation.current++;aiGeneration.current++;aiAbort.current?.abort();aiInFlight.current=false;pickerStockAbort.current?.abort()},[]);
 async function recheckNew(approved:PhotoDraft){if(!provider)throw Error('inventory disconnected');if(__GATEWAY_BUILD__){if(!managed||(await gatewayMatch(managed.client,approved)).result.decision!=='new')throw Error('identity changed');return}const g=generation.current,request:typeof fetch=(input,init)=>fetch(input,{...init,signal:AbortSignal.timeout(20000),...(local?{targetAddressSpace:'local'}:{})} as RequestInit);const result=await matchPhotoInventory(url,token,request,approved);if(result.decision!=='new'||g!==generation.current)throw Error('identity changed');const all=await provider.searchParts('');const norm=(s:string)=>s.normalize('NFKC').trim().toLowerCase();if(g!==generation.current||all.some(p=>[approved.mpn,approved.sku].some(v=>v&&p.ipn&&norm(v)===norm(p.ipn))||approved.name&&norm(p.name)===norm(approved.name)))throw Error('existing identity candidate');}
 async function details(p:InventorySession,items:PartSummary[]){return Promise.all(items.map(async part=>{try{return {part,stock:await p.getStockByPart(part.id)}}catch{return {part,failed:true}}}))}
 async function probeParameters(){if(!provider)return;if(probeInFlight.current)return probeInFlight.current;const n=++templateGeneration.current,g=generation.current;setTemplateBusy(true);setFilterError('');let pending!:Promise<void>;pending=(async()=>{try{const t=await provider.probeParameterSearch();if(n===templateGeneration.current&&g===generation.current)setTemplates(t)}catch{if(n===templateGeneration.current&&g===generation.current)setFilterError('参数接口未声明或读取失败，普通搜索仍可使用。')}finally{if(probeInFlight.current===pending)probeInFlight.current=null;if(n===templateGeneration.current&&g===generation.current)setTemplateBusy(false)}})();probeInFlight.current=pending;return pending}
 async function search(next?:typeof filterDraft){const {templateId,filterValue,comparison,numeric}=next??{templateId:appliedTemplate,filterValue:appliedValue,comparison:appliedComparison,numeric:appliedNumeric};if(!provider||busy||!query.trim()&&!templateId)return;const n=++generation.current;setBusy(true);setMoreBusy(false);setError('');setSearched(false);setResults([]);setParts([]);setSelected([]);setUnknownCount(0);setPage('parts');try{let found=await provider.searchParts(query.trim()),unknown=0;if(templateId){const t=templates?.find(x=>x.id===templateId);if(!t||!filterValue.trim())throw Error('parameter selection incomplete');const filter:NativeFilter={templateId,kind:numeric?'decimal':'text',operator:comparison,value:filterValue};const r=partitionProviderParts(found,t,await provider.getSearchParameterValues(templateId),filter);found=r.matches;unknown=r.unknown.length}const first=await details(provider,found.slice(0,12));if(n!==generation.current)return;setParts(found);setResults(first);setUnknownCount(unknown);setSearched(true)}catch{if(n===generation.current)setError(failure)}finally{if(n===generation.current)setBusy(false)}}
 async function more(){if(!provider||busy||moreBusy||results.length>=parts.length)return;const n=++generation.current;setMoreBusy(true);try{const next=await details(provider,parts.slice(results.length,results.length+12));if(n===generation.current)setResults(x=>[...x,...next])}finally{if(n===generation.current)setMoreBusy(false)}}
 useEffect(()=>{
  const el=loadMoreRef.current;
  if(!el||page!=='parts'||busy||moreBusy||results.length>=parts.length||typeof IntersectionObserver==='undefined')return;
  const obs=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting))void more()},{rootMargin:'240px'});
  obs.observe(el);
  return()=>obs.disconnect();
 },[page,busy,moreBusy,results.length,parts.length]);
 function path(id:string|null){if(id===null)return '未指定库位';const names:string[]=[];const visited=new Set<string>();let current:string|null=id;while(current&&!visited.has(current)){visited.add(current);const l:LocationSummary|undefined=locations.find(x=>x.id===current);if(!l){names.unshift('库位 '+current);break}names.unshift(l.name);current=l.parentId}return names.join(' / ')}
 function cancelPhotoRequest(){aiGeneration.current++;aiAbort.current?.abort();aiAbort.current=null;aiInFlight.current=false;setAiBusy(false);setMatched(null);setAiError('已取消当前请求；未生成新的审核结果。')}
 async function enrichDraftAndMatch(rawDraft:PhotoDraft,rawEvidence:LabelEvidence,signal:AbortSignal,aiGen:number,invGen:number):Promise<{draft:PhotoDraft;evidence:LabelEvidence;fetchedProduct:LcscProduct|null;lcscMode:'exact'|'reference';note:string;conversions:Record<string,ParamConversionRecord>;autoMatched:{result:PhotoInventoryMatch;parts:PartSummary[];draft:PhotoDraft;categoryId?:string;categoryStatus?:string}|null}>{
  const sup0=extractLabelSupplementParams(rawEvidence.rawText,rawDraft.category,rawDraft.parameters,catalog);
  let nextDraft:PhotoDraft={...rawDraft,parameters:sup0.parameters},nextEvidence=rawEvidence,fetchedProduct:LcscProduct|null=null,nextLcscMode:'exact'|'reference'='exact',note='';
  let conversions:Record<string,ParamConversionRecord>={...sup0.conversions};
  const qrLcsc=lcscLabelCodes(nextEvidence.codes)[0];
  const rawSku=qrLcsc?.sku??nextDraft.sku;
  if(__GATEWAY_BUILD__&&managed?.client){
   if(rawSku&&/^C[0-9]{2,12}$/i.test(rawSku.trim())){
    const code=rawSku.trim().toUpperCase();
    setProgress('2/3 正在补全立创商品详情…');
    try{
     const resp=await managed.client.lcscProduct(code,signal);
     if(aiGen===aiGeneration.current&&resp?.product){
      fetchedProduct=resp.product;
      const merged=applyLcscProduct(nextDraft,nextEvidence,fetchedProduct,qrLcsc,true);
      nextDraft=merged.draft;nextEvidence=merged.evidence;note=merged.note;
      conversions={...conversions,...merged.conversions};
     }
    }catch{/**/}
   }else if(!managed.connections.lcsc.configured&&nextDraft.mpn?.trim()){
    setProgress('2/3 正在按型号匹配立创商品…');
    try{
     const sr=await managed.client.searchLcsc(nextDraft.mpn.trim(),signal);
     const best=aiGen===aiGeneration.current?pickBestLcscMatch(sr.products,nextDraft):null;
     if(best){
      const resp=await managed.client.lcscProduct(best.productNumber,signal);
      if(aiGen===aiGeneration.current&&resp?.product){
       fetchedProduct=resp.product;
       const merged=applyLcscProduct(nextDraft,nextEvidence,fetchedProduct,qrLcsc);
       nextDraft=merged.draft;nextEvidence=merged.evidence;note=merged.note;
       conversions={...conversions,...merged.conversions};
      }
     }
    }catch{/**/}
   }else if(!managed.connections.lcsc.configured&&!nextDraft.mpn?.trim()&&!nextDraft.sku?.trim()){
    const specQuery=buildSpecSearchQuery(nextDraft);
    if(specQuery){
     setProgress('2/3 正在读取立创类目参数模板…');
     try{
      const sr=await managed.client.searchLcsc(specQuery,signal);
      const firstHit=aiGen===aiGeneration.current?sr.products[0]:null;
      if(firstHit){
       const resp=await managed.client.lcscProduct(firstHit.productNumber,signal);
       if(aiGen===aiGeneration.current&&resp?.product){
        fetchedProduct=resp.product;nextLcscMode='reference';
        const refNamed=buildCleanNameAndDescription(nextDraft,{catalog});
        nextDraft={...nextDraft,name:refNamed.name,description:refNamed.description};
       }
      }
     }catch{/**/}
    }
   }
  }
  const sup1=extractLabelSupplementParams(nextEvidence.rawText,nextDraft.category,nextDraft.parameters,catalog);
  const cleaned=buildCleanNameAndDescription({...nextDraft,parameters:sup1.parameters},{lcscMpn:nextLcscMode==='exact'?fetchedProduct?.mpn:null,lcscDescription:nextLcscMode==='exact'?fetchedProduct?.description:null,catalog});
  nextDraft={...nextDraft,parameters:sup1.parameters,name:cleaned.name,description:cleaned.description};
  conversions={...sup1.conversions,...conversions};
  let autoMatched:{result:PhotoInventoryMatch;parts:PartSummary[];draft:PhotoDraft;categoryId?:string;categoryStatus?:string}|null=null;
  if(fetchedProduct&&nextLcscMode==='exact'&&nextEvidence.conflicts.length===0&&provider&&__GATEWAY_BUILD__&&managed&&invGen===generation.current){
   setProgress('3/3 正在自动核对现有库存…');
   const matchInput:PhotoDraft={...nextDraft,name:nextDraft.name?.trim()||nextDraft.mpn?.trim()||nextDraft.sku?.trim()||null};
   try{
    const mr=await gatewayMatch(managed.client,matchInput,signal);
    if(aiGen===aiGeneration.current&&invGen===generation.current){
     autoMatched={result:mr.result,parts:mr.parts,draft:structuredClone(matchInput),categoryId:mr.categoryId??undefined,categoryStatus:mr.categoryStatus};
    }
   }catch{/**/}
  }
  return {draft:nextDraft,evidence:nextEvidence,fetchedProduct,lcscMode:nextLcscMode,note,conversions,autoMatched};
 }
 async function selectPackage(candidate:PackageCandidate){
  const n=++aiGeneration.current,invGen=generation.current;aiAbort.current?.abort();const ac=new AbortController();aiAbort.current=ac;aiInFlight.current=true;
  setAiBusy(true);setAiError('');setMatched(null);setMatchedStocks({});setTargetLocationId('');setIdentitySyncNote('');setPendingSlotUpdate(null);setAssocModal(null);setAutoLcsc(null);setLcscMode('exact');setParamConversions({});setOcrNote('');setPackageReturn(false);setSelectedPackageId(candidate.id);setProgress('2/3 正在补全立创商品详情…');
  try{
   const resolvedQty=candidate.quantity&&candidate.quantity>0?candidate.quantity:1;
   const out=await enrichDraftAndMatch(structuredClone(candidate.draft),candidate,ac.signal,n,invGen);
   if(n!==aiGeneration.current)return;
   setDraftVersion(v=>v+1);setDraft(out.draft);setAutoLcsc(out.fetchedProduct);setLcscMode(out.lcscMode);setParamConversions(out.conversions);setOcrNote(out.note);setIntakeQty(resolvedQty);setMatched(out.autoMatched);setEvidence(out.evidence);
   if(out.autoMatched?.parts.length)loadMatchedStocks(out.autoMatched.parts,n,invGen);
  }catch{if(n===aiGeneration.current)setAiError('包装详情加载失败，请重试。')}
  finally{if(n===aiGeneration.current){aiInFlight.current=false;setAiBusy(false)}}
 }
 function returnToPackages(){if(!multipleEvidence)return;aiGeneration.current++;assocGen.current++;aiAbort.current?.abort();aiInFlight.current=false;setAiBusy(false);setAiError('');setMatched(null);setMatchedStocks({});setTargetLocationId('');setIdentitySyncNote('');setPendingSlotUpdate(null);setAssocModal(null);setIntakeQty(1);setAutoLcsc(null);setLcscMode('exact');setParamConversions({});setOcrNote('');setDraft(null);setEvidence(multipleEvidence);setSelectedPackageId(null);setPackageReturn(false);setDraftVersion(v=>v+1)}
 async function recognize(){if(!photo||!aiConfigured||aiBusy||aiInFlight.current)return;aiInFlight.current=true;const n=++aiGeneration.current,invGen=generation.current;aiAbort.current?.abort();const ac=new AbortController();aiAbort.current=ac;setAiBusy(true);setAiError('');setDraft(null);setAutoLcsc(null);setLcscMode('exact');setParamConversions({});setOcrNote('');setIdentitySyncNote('');setPendingSlotUpdate(null);setAssocModal(null);setManualMode(false);manualReturnRef.current=null;setMatched(null);setMatchedStocks({});setTargetLocationId('');setEvidence(null);setEvidenceOpen(false);setMultipleEvidence(null);setSelectedPackageId(null);setPackageReturn(false);setProgress('1/3 正在识别照片与标签…');try{const r=await recognizePhoto(photo,gateway,catalog,ac.signal,v=>{if(n===aiGeneration.current)setProgress(v)},__GATEWAY_BUILD__&&managed?gatewayPhotoExtractor(managed.client):undefined);if(n!==aiGeneration.current)return;let nextEvidence=r.evidence,nextDraft=r.evidence.kind==='multiple'?null:structuredClone(r.evidence.draft),fetchedProduct:LcscProduct|null=null,nextLcscMode:'exact'|'reference'='exact',note='',conversions:Record<string,ParamConversionRecord>={},autoMatched:{result:PhotoInventoryMatch;parts:PartSummary[];draft:PhotoDraft;categoryId?:string;categoryStatus?:string}|null=null;
 if(nextDraft){
  const out=await enrichDraftAndMatch(nextDraft,nextEvidence,ac.signal,n,invGen);
  if(n!==aiGeneration.current)return;
  nextDraft=out.draft;nextEvidence=out.evidence;fetchedProduct=out.fetchedProduct;nextLcscMode=out.lcscMode;note=out.note;conversions=out.conversions;autoMatched=out.autoMatched;
 }
 if(n===aiGeneration.current){
  const resolvedQty=nextEvidence.quantity&&nextEvidence.quantity>0?nextEvidence.quantity:1;
  setDraftVersion(v=>v+1);setDraft(nextDraft);setAutoLcsc(fetchedProduct);setLcscMode(nextLcscMode);setParamConversions(conversions);setOcrNote(note);setIntakeQty(resolvedQty);setTargetLocationId('');setMatchedStocks({});setMatched(autoMatched);setEvidence(nextEvidence);setMultipleEvidence(nextEvidence.kind==='multiple'?nextEvidence:null);setDecodeStatus(r.status);
  if(autoMatched?.parts.length)loadMatchedStocks(autoMatched.parts,n,invGen);
 }}catch(e){if(n===aiGeneration.current)setAiError((e instanceof GatewayError&&e.code==='AI_TIMEOUT'||e instanceof Error&&e.name==='TimeoutError')?'识别超时：未生成审核草稿，请重试。':'识别失败：请检查图片格式、网关连接、模型及 JSON 返回能力。')}finally{if(n===aiGeneration.current){aiInFlight.current=false;setAiBusy(false)}}}
 async function matchDraft(approved:PhotoDraft){if(!provider||aiBusy||aiInFlight.current)return;aiInFlight.current=true;const n=++aiGeneration.current,g=generation.current;aiAbort.current?.abort();const ac=new AbortController();aiAbort.current=ac;setAiBusy(true);setAiError('');setMatched(null);setMatchedStocks({});setTargetLocationId('');setIdentitySyncNote('');setPendingSlotUpdate(null);setProgress('查询现有库存身份…');try{
 if(__GATEWAY_BUILD__){if(!managed)throw Error('Gateway session required');const r=await gatewayMatch(managed.client,approved,ac.signal);if(n===aiGeneration.current&&g===generation.current){setMatched({result:r.result,parts:r.parts,draft:structuredClone(approved),categoryId:r.categoryId??undefined,categoryStatus:r.categoryStatus});if(r.parts.length)loadMatchedStocks(r.parts,n,g)}return}
 const request:typeof fetch=(input,init)=>fetch(input,{...init,signal:init?.signal?AbortSignal.any([init.signal,AbortSignal.timeout(20000)]):AbortSignal.timeout(20000),...(local?{targetAddressSpace:'local'}:{})} as RequestInit);
 const cancellable:typeof fetch=(input,init)=>request(input,{...init,signal:ac.signal});const result=await matchPhotoInventory(url,token,cancellable,approved);if(n!==aiGeneration.current||g!==generation.current)return;
 const all=result.decision==='insufficient'?[]:await provider.searchParts('');const ids=new Set(result.ids);const normalize=(v:string)=>v.normalize('NFKC').trim().toLowerCase();const candidates=all.filter(p=>ids.has(p.id)||[approved.sku,approved.mpn].some(v=>v&&p.ipn&&normalize(v)===normalize(p.ipn))||result.decision==='new'&&!!approved.name&&normalize(p.name)===normalize(approved.name));
 if(result.ids.some(id=>!candidates.some(p=>p.id===id)))throw Error('matched part not visible');
 const effective:PhotoInventoryMatch=candidates.some(p=>!ids.has(p.id))?{decision:'candidate',ids:candidates.map(p=>p.id)}:result;
 let categoryId:string|undefined;if(effective.decision==='new'&&catalogOpen.current){try{const cats=await (await catalogOpen.current()).getCategories();const label=catalog.categories.find(c=>c.key===approved.category)?.labelZh;const possible=cats.filter(c=>label&&normalize(c.name)===normalize(label)&&!cats.some(x=>x.parentId===c.id));if(possible.length===1)categoryId=possible[0].id}catch{/* Missing classification must stay unselected. */}}
 if(n===aiGeneration.current&&g===generation.current){setMatched({result:effective,parts:candidates,draft:structuredClone(approved),categoryId});if(candidates.length)loadMatchedStocks(candidates,n,g)}
 }catch{if(n===aiGeneration.current&&g===generation.current)setAiError('库存身份查询失败或接口不完整，不能判定为新元件。请重试。')}finally{if(n===aiGeneration.current){aiInFlight.current=false;setAiBusy(false)}}}
 function handleSearchChange(v:string){setQuery(v);if(!v.trim()&&!appliedTemplate){generation.current++;setSearched(false);setResults([]);setParts([]);setSelected([]);setUnknownCount(0);setError('')}}
 const searchForm=<SearchField label="全局库存搜索" value={query} onChange={handleSearchChange} placeholder="搜索元件名称 / 型号 / IPN" submitDisabled={!provider||busy||(!query.trim()&&!appliedTemplate)||!!appliedTemplate&&!appliedValue.trim()} onSubmit={()=>void search()}/>;
 function startBatch(items:PartSummary[]){if(!provider||!catalogOpen.current||!associationOpen.current||!items.length)return;closeDetail();setBatch(items)}
 async function readPartStocks(partId:string){if(!provider||!stockOpen.current)throw Error('stock unavailable');const p=provider,distribution=await p.getStockByPart(partId),reader=await stockOpen.current();const items=[] as import('../../src/inventree-location-stock').LocationStockRow[];for(const group of distribution){if(group.locationId===null)continue;const rows=(await reader.getLocationStock(group.locationId)).items.filter(x=>x.partId===partId);if(rows.length!==group.stockItemIds.length||rows.some(x=>!group.stockItemIds.includes(x.id)))throw Error('stock distribution changed');items.push(...rows)}return {distribution,items}}
 const readSlotStock=useCallback(async(locationId:string,signal?:AbortSignal)=>{if(!stockOpen.current)throw Error('stock unavailable');const reader=await stockOpen.current();return (reader.getLocationStock as (id:string,signal?:AbortSignal)=>ReturnType<typeof reader.getLocationStock>)(locationId,signal)},[]);
 function openNative(entry:NativeEntry){if(!native)return;closeDetail();setNativeQueue(null);setNativeEntry(entry)}
 async function refreshNative(){liveOccupancyRef.current={};setLiveOccupancy({});if(!provider)return;const n=generation.current;try{const l=await provider.getLocations();if(n===generation.current){setLocations(l);setResults([]);setParts([]);setSearched(false);setSelected([])}}catch{if(n===generation.current)setError(failure)}}
 const pickerShowStandalone=inferredCabinets.cabinets.length>0&&pickCabinetId==='__standalone__';
 const pickerCabinet=inferredCabinets.cabinets.find(c=>c.rootId===pickCabinetId)??inferredCabinets.cabinets[0]??null;
 const showLocationPicker=!!matched&&inferredCabinets.cabinets.length>0&&matched.result.decision!=='conflict'&&!(matched.result.decision==='insufficient'&&!hasPartialPhotoIdentity(matched.draft));
 useEffect(()=>{
  pickerStockAbort.current?.abort();
  if(!showLocationPicker||pickerShowStandalone||!pickerCabinet||!stockOpen.current){setPickerStockBusy(false);return}
  const missing=pickerCabinet.leafIds.filter(id=>!Object.hasOwn(liveOccupancyRef.current,id));
  if(!missing.length){setPickerStockBusy(false);return}
  const ac=new AbortController();pickerStockAbort.current=ac;setPickerStockBusy(true);
  void (async()=>{
   try{
    const reader=await stockOpen.current!();
    if(ac.signal.aborted)return;
    const queue=[...missing];
    const workers=Array.from({length:Math.min(6,queue.length)},async()=>{
     while(queue.length&&!ac.signal.aborted){
      const id=queue.shift();if(!id)break;
      try{
       const res=await reader.getLocationStock(id);
       if(!ac.signal.aborted&&res.locationId===id)mergeLiveOccupancy({[id]:res.hasPositiveQuantity});
      }catch{/**/}
     }
    });
    await Promise.all(workers);
   }catch{/**/}
   finally{if(!ac.signal.aborted)setPickerStockBusy(false)}
  })();
  return()=>ac.abort();
 },[showLocationPicker,pickerShowStandalone,pickerCabinet?.rootId,mergeLiveOccupancy]);
 const source=native?(native.mode==='production'?'当前库存：InvenTree（已授权写入）':'当前库存：隔离实例（验收）'):provider?'当前库存：InvenTree（只读）':'InvenTree 未连接 · 配置库存来源';
 useWorkspaceFrame({source,linkedDetail,workflow:!!(native&&(nativeEntry||nativeQueue)||batch&&provider&&catalogOpen.current&&associationOpen.current)},v=>{closeDetail();setPage(v);if(!__GATEWAY_BUILD__&&!provider&&v!=='settings'){invalidate();invalidateAI();onExit()}},v=>{invalidateAI();setGateway(v)});
 if(native&&(nativeEntry||nativeQueue))return <NativeAcceptanceWorkspace runner={native} catalog={catalog} entry={nativeEntry??undefined} initialQueue={nativeQueue??undefined} readSlotStock={provider?readSlotStock:undefined} knownOccupancy={liveOccupancy} onClose={()=>{setNativeEntry(null);setNativeQueue(null)}} onVerified={()=>void refreshNative()}/>;
 if(batch&&provider&&catalogOpen.current&&associationOpen.current)return <LiveEnrichmentWorkspace key={provider.instanceId} parts={batch} instanceId={provider.instanceId} openCatalog={catalogOpen.current} openAssociation={associationOpen.current} initialGateway={gateway} onGatewayChange={setGateway} managedProvider={__GATEWAY_BUILD__&&managed?.connections.ai.configured?gatewayEnrichment(managed.client,catalog):undefined} catalog={catalog} onClose={()=>setBatch(null)} executionMode={native?.mode} onExecute={native?plan=>{try{setNativeQueue(enrichmentWork(plan,batch));setNativeEntry(null);setBatch(null)}catch{throw Error('审核计划无法转换')}}:undefined}/>;
 function openFilterDialog(){setFilterDraft({templateId:appliedTemplate,filterValue:appliedValue,comparison:appliedComparison,numeric:appliedNumeric});setFilterError('');setFilterOpen(true);if(templates===null)void probeParameters()}
 const partsSearchPanel=<Panel variant="surface" className="space-y-3">{page==='home'&&<h2 className="text-lg font-semibold">库存快速搜索</h2>}{!provider&&<div className="studio-callout flex flex-wrap items-center justify-between gap-2"><span>尚未连接库存系统，请先进入设置。</span><Button size="sm" variant="secondary" onClick={()=>setPage('settings')}>前往库存设置</Button></div>}{searchForm}{page==='home'&&provider&&<div className="flex flex-wrap gap-2 items-center">{native?<><Button size="sm" variant="secondary" onClick={()=>openNative({kind:'receipt'})}>已有元件入库</Button><Button size="sm" variant="secondary" onClick={()=>openNative({kind:'part'})}>新元件 / 批量建档</Button></>:__GATEWAY_BUILD__&&catalog.status==='approved_for_production'?<><span className="text-xs text-muted">当前为只读模式</span><Button size="sm" variant="secondary" disabled={busy||readinessBusy} onClick={()=>void quickEnableProductionWrite()}>{readinessBusy?'启用中…':'启用正式写入'}</Button></>:null}</div>}{page==='parts'&&<><div className="flex flex-wrap items-center gap-2">{provider&&<Button size="sm" variant="secondary" aria-expanded={filterOpen} onClick={openFilterDialog}><Filter/>技术参数筛选</Button>}{!native&&<Button size="sm" variant="ghost" className="ml-auto text-muted" onClick={()=>setPage('settings')}>只读模式 · 权限设置</Button>}</div>{appliedTemplate&&<div className="studio-filter-chips"><span className="inline-flex items-center gap-1.5">{templates?.find(t=>t.id===appliedTemplate)?.name??appliedTemplate} {appliedComparison==='eq'?'=':appliedComparison==='gte'?'≥':'≤'} {appliedValue}<button type="button" aria-label="清除参数筛选" className="text-primary hover:opacity-75 leading-none px-1" onClick={()=>{const next={templateId:'',filterValue:'',comparison:'eq' as const,numeric:false};setTemplateId('');setFilterValue('');setComparison('eq');setNumeric(false);if(query.trim())void search(next);else{setSearched(false);setResults([]);setParts([]);setSelected([]);setUnknownCount(0)}}}>×</button></span></div>}{native&&<details open className="pt-2 border-t border-line space-y-3"><summary className="studio-summary cursor-pointer min-h-9 text-sm font-medium">建档与分类管理</summary><div className="flex flex-wrap gap-2 pt-2"><Button size="sm" variant="secondary" onClick={()=>openNative({kind:'receipt'})}>已有元件入库</Button><Button size="sm" variant="secondary" onClick={()=>openNative({kind:'part'})}>新元件 / 批量建档</Button></div><section aria-label="分类与参数" className="space-y-2"><h3 className="text-sm font-semibold text-muted">分类与参数</h3><div className="flex flex-wrap gap-2"><Button size="sm" variant="secondary" onClick={()=>openNative({kind:'category'})}>创建分类</Button><Button size="sm" variant="secondary" onClick={()=>openNative({kind:'template'})}>创建参数模板</Button><Button size="sm" variant="secondary" onClick={()=>openNative({kind:'associate'})}>关联分类与模板</Button></div></section></details>}</>}<Modal presentation="filter" title="技术参数筛选" open={filterOpen} onClose={()=>setFilterOpen(false)} footer={<div className="grid grid-cols-2 gap-3"><Button variant="secondary" onClick={()=>setFilterOpen(false)}>取消</Button><Button disabled={busy||!!filterDraft.templateId&&!filterDraft.filterValue.trim()} onClick={()=>{setTemplateId(filterDraft.templateId);setFilterValue(filterDraft.filterValue);setComparison(filterDraft.comparison);setNumeric(filterDraft.numeric);setFilterOpen(false);if(query.trim()||filterDraft.templateId)void search(filterDraft);else{setSearched(false);setResults([]);setParts([]);setSelected([]);setUnknownCount(0)}}}>应用参数筛选</Button></div>}><div className="space-y-4">{templateBusy&&<p role="status" className="text-sm text-muted">正在读取参数模板…</p>}{templates!==null&&<><label className="block">参数模板<select value={filterDraft.templateId} disabled={busy} onChange={e=>setFilterDraft(v=>({...v,templateId:e.target.value,filterValue:''}))}><option value="">不限参数</option>{templates.map(t=><option key={t.id} value={t.id}>{t.name}{t.unit?' · '+t.unit:''} ({t.id})</option>)}</select></label>{filterDraft.templateId&&<><label className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={filterDraft.numeric} disabled={busy} onChange={e=>setFilterDraft(v=>({...v,numeric:e.target.checked,comparison:'eq'}))}/>数值比较</label>{filterDraft.numeric&&<label className="block">比较方式<select value={filterDraft.comparison} disabled={busy} onChange={e=>setFilterDraft(v=>({...v,comparison:e.target.value as typeof v.comparison}))}><option value="eq">等于</option><option value="gte">不低于</option><option value="lte">不高于</option></select></label>}<label className="block">参数值<input value={filterDraft.filterValue} disabled={busy} onChange={e=>setFilterDraft(v=>({...v,filterValue:e.target.value}))}/></label></>}</>}<Button variant="secondary" onClick={()=>void probeParameters()}>读取参数模板</Button>{filterError&&<p role="alert" className="text-sm">{filterError}</p>}</div></Modal></Panel>;
 const existingLocIds=new Set(Object.values(matchedStocks).flat().map(s=>s.locationId).filter((x):x is string=>x!==null));
 function exportRawEvidence(){
  const payload={exportedAt:new Date().toISOString(),fileName:photo?.name??null,rawText:evidence?.rawText??null,codes:evidence?.codes??[],quantity:evidence?.quantity??null,conflicts:evidence?.conflicts??[],ocrNote:ocrNote||null,draft,lcscProduct:autoLcsc};
  const u=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));
  const a=document.createElement('a');a.href=u;a.download='raw-photo-evidence.json';a.click();
  setTimeout(()=>URL.revokeObjectURL(u),1000);
 }
 async function handleTargetLocationPick(locationId:string,forceInspect=false){
  if(!forceInspect&&(liveOccupancyRef.current[locationId]===false||!stockOpen.current)){setTargetLocationId(locationId);return}
  if(!stockOpen.current){setTargetLocationId(locationId);return}
  const g=++assocGen.current;
  try{
   const reader=await stockOpen.current();
   if(g!==assocGen.current)return;
   const read=await reader.getLocationStock(locationId);
   if(g!==assocGen.current)return;
   if(read.locationId===locationId)mergeLiveOccupancy({[locationId]:read.hasPositiveQuantity});
   const posItems=read.items.filter(item=>Number(item.quantity)>0);
   if(!posItems.length){setTargetLocationId(locationId);return}
   const qtyByPart=new Map<string,number>();
   for(const item of posItems)qtyByPart.set(item.partId,(qtyByPart.get(item.partId)??0)+Number(item.quantity));
   const partIds=[...qtyByPart.keys()];
   const samePart=!forceInspect&&matched?.result.decision==='reuse'&&matched.parts.length===1&&partIds.length===1&&partIds[0]===matched.parts[0].id;
   if(samePart){setTargetLocationId(locationId);return}
   setAssocModal({locationId,loading:true,error:'',slotParts:[]});
   const cat=catalogOpen.current?await catalogOpen.current().catch(()=>null):null;
   if(g!==assocGen.current)return;
   const resolved=await Promise.all(partIds.slice(0,20).map(async pid=>{
    if(cat){try{return {record:await cat.getPart(pid),quantityInSlot:qtyByPart.get(pid)??0}}catch{/**/}}
    return {record:{id:pid,name:'Part '+pid,ipn:null,description:'',categoryId:null,parameters:[],sources:[],manufacturerParts:[],supplierParts:[]} as PartRecord,quantityInSlot:qtyByPart.get(pid)??0};
   }));
   if(g!==assocGen.current)return;
   setAssocModal({locationId,loading:false,error:'',slotParts:resolved});
  }catch{
   if(g===assocGen.current)setAssocModal({locationId,loading:false,error:'读取目标库位既有库存详情失败，为避免混放，暂不可直接分配该有库存格子；请改选空闲格子或重试。',slotParts:[]});
  }
 }
 function confirmIdentityAssociation(choice:IdentitySyncChoice,slot:SlotPartOption,syncedDraft:PhotoDraft,diffRows:IdentityComparisonRow[]){
  const locId=assocModal?.locationId??'';
  if(!locId)return;
  const summary:PartSummary={id:slot.record.id,name:slot.record.name,ipn:slot.record.ipn??null,description:slot.record.description,categoryId:slot.record.categoryId??null};
  const changes=diffRows.filter(r=>r.different);
  setDraftVersion(v=>v+1);
  setDraft(syncedDraft);
  if(choice==='slot'&&autoLcsc&&syncedDraft.sku!==autoLcsc.productNumber)setAutoLcsc(null);
  setMatched(prev=>({result:{decision:'reuse',ids:[slot.record.id]},parts:[summary],draft:structuredClone(syncedDraft),categoryId:prev?.categoryId,categoryStatus:prev?.categoryStatus}));
  setMatchedStocks({[slot.record.id]:[{partId:slot.record.id,locationId:locId,quantity:String(slot.quantityInSlot),stockItemIds:[]}]});
  setTargetLocationId(locId);
  if(choice==='incoming'){
   setPendingSlotUpdate({partId:slot.record.id,partName:slot.record.name,locationId:locId,choice,changes});
   setIdentitySyncNote(`已关联「${slot.record.name}」· 以待入库参数为准${changes.length?`（待更新既有元件 ${changes.length} 项差异）`:'（参数完全一致）'}`);
  }else{
   setPendingSlotUpdate(null);
   setIdentitySyncNote(`已关联「${slot.record.name}」· 已采用库位既有参数同步当前入库草稿`);
  }
  setAssocModal(null);
  loadMatchedStocks([summary],aiGeneration.current,generation.current);
 }
 function startManualEntry(){
  if(!manualMode&&(draft||evidence||matched)){
   manualReturnRef.current={draft:structuredClone(draft??{name:null,manufacturer:null,mpn:null,supplier:null,sku:null,category:null,parameters:{},sourceUrls:[],datasheetUrl:null,imageUrl:null}),evidence,decodeStatus,autoLcsc,lcscMode,paramConversions,ocrNote,intakeQty,matched,matchedStocks,targetLocationId,identitySyncNote};
  }
  invalidateAI();
  setManualMode(true);
  setDraftVersion(v=>v+1);
  setDraft({name:null,manufacturer:null,mpn:null,supplier:null,sku:null,category:null,parameters:{},sourceUrls:[],datasheetUrl:null,imageUrl:null});
 }
 function exitManualEntry(){
  const snap=manualReturnRef.current;
  manualReturnRef.current=null;
  invalidateAI();
  setManualMode(false);
  if(snap){
   setDraftVersion(v=>v+1);
   setDraft(snap.draft);setEvidence(snap.evidence);setDecodeStatus(snap.decodeStatus);setAutoLcsc(snap.autoLcsc);setLcscMode(snap.lcscMode);setParamConversions(snap.paramConversions);setOcrNote(snap.ocrNote);setIntakeQty(snap.intakeQty);setMatched(snap.matched);setMatchedStocks(snap.matchedStocks);setTargetLocationId(snap.targetLocationId);setIdentitySyncNote(snap.identitySyncNote);
  }
 }
 const homeIntakePanel=<Panel variant="surface" className="space-y-3"><div className="flex items-center justify-between gap-2"><h2 className="text-lg font-semibold">拍照入库</h2>{manualMode&&<div className="flex items-center gap-2"><span className="studio-status-pill" data-tone="neutral">手动录入模式</span><Button size="sm" variant="ghost" onClick={exitManualEntry}><ArrowLeft/>{manualReturnRef.current?'返回识别结果':'返回拍照入库'}</Button></div>}</div>{!aiConfigured&&<div className="studio-callout flex flex-wrap items-center justify-between gap-2"><span>AI 服务未配置，请先完善识别配置。</span><Button size="sm" variant="secondary" onClick={()=>setPage('settings')}>配置 AI 服务</Button></div>}<PhotoPicker file={photo} disabled={aiBusy} compact={!!draft} simplified onChange={f=>{setManualMode(false);manualReturnRef.current=null;invalidateAI();setPhoto(f)}}/>{aiBusy?<Button variant="secondary" aria-label="取消当前 AI 请求" className="w-full studio-cancel-progress" onClick={cancelPhotoRequest}><span className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 w-full"><span aria-hidden="true"/><span className="inline-flex items-center justify-center gap-1 font-medium text-danger whitespace-nowrap"><X/>取消</span><span className="text-xs text-muted truncate justify-self-end max-w-full">{progress||'识别中…'}</span></span></Button>:!draft&&!manualMode&&<div className="grid grid-cols-2 gap-2"><Button variant="primary" aria-label="发送照片并获取草稿" className="w-full" disabled={!aiConfigured||!photo} onClick={()=>void recognize()}><Sparkles/>智能识别</Button><Button variant="secondary" className="w-full" onClick={startManualEntry}>手动录入草稿</Button></div>}{aiError&&<p role="alert" className="text-warn">{aiError}</p>}{evidence?.kind==='multiple'&&!draft&&<><PhotoEvidence evidence={evidence} status={decodeStatus} onSelectPackage={p=>void selectPackage(p)}/><Button variant="secondary" onClick={startManualEntry}>手动录入一个包装</Button></>}{draft&&<>{multipleEvidence&&selectedPackageId&&<section className="space-y-2"><div className="flex flex-wrap items-center justify-between gap-2"><p role="status" className="text-sm">当前选择：包装 {(multipleEvidence.packages??[]).findIndex(p=>p.id===selectedPackageId)+1}</p>{!packageReturn&&<Button size="sm" variant="secondary" aria-label="选择其他包装" disabled={aiBusy} onClick={()=>setPackageReturn(true)}>切换包装</Button>}</div>{packageReturn&&<><p className="text-xs text-warn">返回包装列表将丢弃当前未保存修改。</p><div className="flex gap-2 flex-wrap"><Button size="sm" variant="secondary" aria-label="放弃当前草稿并返回包装列表" onClick={returnToPackages}>返回包装列表</Button><Button size="sm" variant="ghost" onClick={()=>setPackageReturn(false)}>继续当前</Button></div></>}</section>}<DraftReview key={draftVersion} draft={draft} catalog={catalog} photoReview={!!evidence} conflicts={evidence?.conflicts} quantity={evidence?.quantity??null} quantityNotice={!autoLcsc&&evidence?.quantity!=null?`包装标记数量：${evidence.quantity} 件 · 待确认`:null} lcscProduct={autoLcsc} lcscMode={lcscMode} paramConversions={paramConversions} autoMatched={!!matched} onQuantityChange={setIntakeQty} onRetry={photo?()=>void recognize():undefined} onOpenEvidence={photo||evidence?()=>setEvidenceOpen(true):undefined} gateway={__GATEWAY_BUILD__?undefined:gateway} managedResearch={__GATEWAY_BUILD__&&managed?.connections.ai.configured?gatewayEnrichment(managed.client,catalog):undefined} gatewayClient={__GATEWAY_BUILD__?managed?.client:undefined} lcscConfigured={managed?.connections.lcsc.configured===true} onLcscApplied={p=>{setLcscMode('exact');setAutoLcsc(p)}} onChange={d=>{aiGeneration.current++;aiAbort.current?.abort();setAiBusy(false);setMatched(null);setMatchedStocks({});setTargetLocationId('');setIdentitySyncNote('');setPendingSlotUpdate(null);setDraft(d)}} {...(evidence?{onApproved:approved=>void matchDraft(approved),actionLabel:'核对已有库存'}:native?{onApproved:(approved:PhotoDraft)=>openNative({kind:'part',draft:approved}),actionLabel:'核对并新建独立元件'}:{})}/></>}{matched&&<section className="studio-surface space-y-3" aria-label="库存匹配结果"><div className="flex flex-wrap items-center justify-between gap-2"><h3>{matched.result.decision==='reuse'?'已找到相同身份':matched.result.decision==='new'?'未找到关联身份 · 建议新建':matched.result.decision==='insufficient'?'身份信息不足':matched.result.decision==='conflict'?'存在身份冲突':'发现可能匹配的元件'}</h3>{!autoLcsc&&<span className="text-xs text-muted">入库数量：{intakeQty} 件</span>}</div>{identitySyncNote&&<div className="flex flex-wrap items-center justify-between gap-2 bg-sage rounded-lg px-2.5 py-1.5"><span role="status" className="text-xs text-success">{identitySyncNote}</span>{targetLocationId&&<Button size="sm" variant="ghost" onClick={()=>void handleTargetLocationPick(targetLocationId,true)}>调整关联</Button>}</div>}{matched.parts.slice(0,50).map(p=>{const stockRows=matchedStocks[p.id];return <div key={p.id} className="studio-inset space-y-2"><div className="flex flex-wrap items-center justify-between gap-2"><div className="min-w-0"><strong>{p.name}</strong><p className="text-xs text-muted">{p.ipn??p.id}</p></div><div className="flex flex-wrap gap-2"><Button size="sm" variant="secondary" onClick={()=>void openDetail(p)}>查看元件</Button>{native&&matched.result.decision!=='conflict'&&<Button size="sm" onClick={()=>openNative({kind:'receipt',part:p,quantity:evidence?intakeQty:undefined,sourceLocationId:targetLocationId||undefined})}>使用该元件入库</Button>}</div></div>{stockRows&&stockRows.length>0&&<div className="flex flex-wrap gap-1.5 pt-1">{stockRows.map(s=><Button key={s.locationId??'none'} size="sm" variant={s.locationId&&targetLocationId===s.locationId?'primary':'secondary'} disabled={!s.locationId} onClick={()=>{if(s.locationId)void handleTargetLocationPick(s.locationId)}}>现有库存：{path(s.locationId)} · {s.quantity} 件</Button>)}</div>}</div>})}{(matched.result.decision==='new'||(matched.result.decision==='insufficient'&&hasPartialPhotoIdentity(matched.draft)))&&<><p className="text-sm text-muted">{matched.categoryId?'已匹配唯一叶分类，建档时自动预选。':matched.categoryStatus==='unavailable'?'分类接口读取失败，请核对权限后重试。':'未匹配到唯一叶分类，建档时选择分类或先新建分类。'}</p>{native&&matched.categoryStatus!=='unavailable'&&<details open className="text-sm"><summary className="cursor-pointer min-h-9 font-medium text-muted">分类与参数模板维护</summary><div className="flex flex-wrap gap-2 pt-2">{!matched.categoryId&&<Button size="sm" variant="secondary" onClick={()=>openNative({kind:'category'})}>创建缺失分类</Button>}<Button size="sm" variant="secondary" onClick={()=>openNative({kind:'template'})}>创建缺失参数模板</Button><Button size="sm" variant="secondary" onClick={()=>openNative({kind:'associate'})}>关联分类与参数模板</Button></div></details>}{native&&<><Button onClick={()=>openNative({kind:'part',draft:matched.draft,categoryId:matched.categoryId,quantity:evidence?intakeQty:undefined,sourceLocationId:targetLocationId||undefined,receiveAfter:true,beforeCreate:matched.result.decision==='new'?()=>recheckNew(matched.draft):undefined,partialIdentity:matched.result.decision==='insufficient'})}>{matched.result.decision==='new'?'新建元件并入库':'按 Partial 元件独立建档'}</Button>{matched.result.decision==='insufficient'&&<p className="text-xs text-warn">仅按独立 Partial 元件建档。</p>}</>}</>}{matched.result.decision==='insufficient'&&<p className="text-sm text-warn">{hasPartialPhotoIdentity(matched.draft)?'缺少完整制造商/供应商身份，仅可按独立 Partial 元件建档。':'请补充型号/制造商或供应商/料号后重新匹配。'}</p>}{matched.result.decision==='conflict'&&<p role="alert" className="text-sm text-warn">请核对不同身份对应的库存记录。</p>}{showLocationPicker&&<div className="studio-inset space-y-3" aria-label="选择目标入库库位"><div className="flex items-center justify-between gap-2"><strong className="text-sm">选择目标入库库位</strong>{pickerStockBusy&&<span className="text-xs text-muted">读取占用状态…</span>}</div><div className="studio-target-bar" data-selected={Boolean(targetLocationId)}><span className={targetLocationId?'text-xs font-medium text-primary truncate':'text-xs text-muted truncate'}>{targetLocationId?`${path(targetLocationId)} · ${intakeQty} 件`:'未选择库位 · 点击下方柜格分配'}</span>{targetLocationId?<button type="button" className="w-8 h-8 inline-flex items-center justify-center rounded-md text-primary hover:bg-black/5" aria-label="清除已选库位" title="清除已选库位" onClick={()=>{setTargetLocationId('');setPendingSlotUpdate(null);setIdentitySyncNote('')}}><X/></button>:<span aria-hidden="true" className="w-8 h-8"/>}</div><div className="flex flex-wrap gap-1.5">{inferredCabinets.cabinets.map(c=><Button key={c.rootId} size="sm" aria-pressed={!pickerShowStandalone&&pickerCabinet?.rootId===c.rootId} variant={!pickerShowStandalone&&pickerCabinet?.rootId===c.rootId?'primary':'secondary'} onClick={()=>setPickCabinetId(c.rootId)}>{c.title}</Button>)}{inferredCabinets.standalone.length>0&&<Button size="sm" aria-pressed={pickerShowStandalone} variant={pickerShowStandalone?'primary':'secondary'} onClick={()=>setPickCabinetId('__standalone__')}>其他库位（{inferredCabinets.standalone.length}）</Button>}</div>{pickerShowStandalone?<div className="flex flex-wrap gap-1.5">{inferredCabinets.standalone.map(l=><Button key={l.id} size="sm" variant={targetLocationId===l.id?'primary':'secondary'} onClick={()=>void handleTargetLocationPick(l.id)}>{l.name}</Button>)}</div>:pickerCabinet&&<><CabinetMatrix key={pickerCabinet.rootId} cabinet={pickerCabinet.cabinet} names={pickerCabinet.names} showZoom={false} confirmSubcompartment liveOccupancy={liveOccupancy} occupied={id=>existingLocIds.has(id)} selection={id=>id===targetLocationId?'assigned':'available'} onSelect={id=>void handleTargetLocationPick(id)}/>{pickerCabinet.extras.length>0&&<div className="flex flex-wrap gap-1.5">{pickerCabinet.extras.map(x=><Button key={x.id} size="sm" variant={targetLocationId===x.id?'primary':'secondary'} onClick={()=>void handleTargetLocationPick(x.id)}>{x.name}</Button>)}</div>}</>}</div>}{!native&&<div className="flex flex-wrap items-center justify-between gap-2 pt-1"><span className="text-xs text-muted">当前库存只读，不能创建元件或写入库存。</span><Button size="sm" variant="secondary" onClick={()=>{const u=URL.createObjectURL(new Blob([JSON.stringify({review:'reviewed_photo_draft_not_written',draft:matched.draft,quantity:evidence?intakeQty:null,targetLocationId:targetLocationId||null,targetLocationPath:targetLocationId?path(targetLocationId):null,identitySyncNote:identitySyncNote||null,pendingSlotUpdate,match:matched.result},null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=u;a.download='photo-intake-draft.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),1000)}}>导出已核对草稿</Button></div>}</section>}{(draft||manualMode)&&<div className="pt-1 flex flex-wrap items-center gap-2">{draft&&!manualMode&&!aiBusy&&photo&&<Button variant="ghost" size="sm" aria-label="发送照片并获取草稿" disabled={!aiConfigured} onClick={()=>void recognize()}><Sparkles/>重新识别</Button>}{manualMode?<><Button variant="ghost" size="sm" onClick={exitManualEntry}><ArrowLeft/>{manualReturnRef.current?'返回识别结果':'返回拍照入库'}</Button><Button variant="ghost" size="sm" aria-label="手动录入草稿" onClick={startManualEntry}>清空重填</Button></>:<Button variant="ghost" size="sm" onClick={startManualEntry}>手动录入草稿</Button>}</div>}{draft&&<IdentityAssociationModal open={!!assocModal} loading={!!assocModal?.loading} error={assocModal?.error??''} locationPath={assocModal?path(assocModal.locationId):''} draft={draft} catalog={catalog} slotParts={assocModal?.slotParts??[]} onClose={()=>{assocGen.current++;setAssocModal(null)}} onConfirm={confirmIdentityAssociation}/>}<Modal presentation="detail" open={evidenceOpen} title="原始识别数据" description="查看原始照片、OCR识别文本及核对记录。" onClose={()=>setEvidenceOpen(false)} footer={<div className="flex items-center justify-between gap-2"><Button size="sm" variant="secondary" onClick={exportRawEvidence}><Download/>导出原始数据</Button><Button size="sm" onClick={()=>setEvidenceOpen(false)}>关闭</Button></div>}><div className="space-y-4">{photo&&<PhotoReference file={photo} inline/>}{ocrNote&&<p className="text-xs text-muted bg-sage rounded-lg p-2.5">{ocrNote}</p>}{evidence&&<PhotoEvidence evidence={evidence} status={decodeStatus}/>}</div></Modal></Panel>;
 return <>
 {error&&<p role="alert" className="text-warn">{error}</p>}
 {page==='settings'&&__GATEWAY_BUILD__&&<Panel variant="surface" className="space-y-3">
  <div className="flex flex-wrap items-center justify-between gap-2">
   <div className="flex flex-wrap items-center gap-2">
    <h3 className="text-base font-semibold">库存读取与验收</h3>
    <span role="status" className="studio-status-pill" data-tone={native?'ok':provider?'neutral':'warn'}>
     <span className="studio-status-dot"/>
     {native?'已连接 · '+(native.mode==='production'?'正式写入审核':'隔离验收'):provider?'已连接 · 只读':busy?'连接中…':'未连接'}
    </span>
   </div>
   <Button size="sm" variant="secondary" disabled={busy||!managed?.connections.inventree.configured} onClick={()=>void connect()}>重新连接库存</Button>
  </div>
  {provider&&<>
   {native?.mode==='production'
    ?<div className="studio-callout space-y-2" data-tone="ok">
      <div className="flex flex-wrap items-center justify-between gap-2">
       <strong className="text-xs font-semibold">正式写入已启用（当前标签页刷新自动保持）</strong>
       <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={()=>openNative({kind:'category'})}>业务验收与恢复</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={disableProductionWrite}>切回只读</Button>
       </div>
      </div>
      {readinessSummary&&<p className="text-xs break-all opacity-90">{readinessSummary}</p>}
     </div>
    :catalog.status==='approved_for_production'
     ?<div className="rounded-lg bg-canvas border border-line p-3 flex flex-wrap items-center justify-between gap-3">
       <div className="min-w-0 flex-1 space-y-0.5">
        <strong className="block text-sm font-medium text-ink">正式库存写入</strong>
        <span className="block text-xs text-muted">自动核验版本、权限与标准库 v1.0，当前标签页刷新保持；写入仍逐项审核。</span>
       </div>
       <Button size="sm" disabled={busy||readinessBusy} onClick={()=>void quickEnableProductionWrite()}>{readinessBusy?'核验并启用中…':'一键启用正式写入'}</Button>
      </div>
     :<p className="text-sm text-muted">正式写入仍锁定，须冻结标准库并完成现场验收授权。</p>}
   <div className="studio-inset space-y-2.5">
    <label className="flex gap-2 items-center text-sm cursor-pointer"><input type="checkbox" checked={isolated} disabled={busy} onChange={e=>{setNative(null);setIsolated(e.target.checked);if(e.target.checked){setProductionRequested(false);setProductionApproval(false);setProductionEvidence(null);setReadinessSummary('')}}}/>确认当前配置是独立、可丢弃的回环测试实例</label>
    {catalog.status==='approved_for_production'&&<details className="space-y-2 pt-1 border-t border-line">
     <summary className="studio-summary cursor-pointer text-xs font-medium text-muted">高级：手动导入验收凭证 JSON</summary>
     <div className="space-y-2 pt-2">
      <label className="flex gap-2 items-center text-sm"><input type="checkbox" checked={productionRequested} disabled={busy} onChange={e=>{setNative(null);setProductionRequested(e.target.checked);setIsolated(false);setProductionApproval(false);setProductionEvidence(null);setReadinessSummary('')}}/>正式库存写入审核</label>
      {productionRequested&&<><div className="flex flex-wrap items-center gap-2"><Button size="sm" variant="secondary" disabled={busy||readinessBusy} onClick={()=>void loadProductionReadiness()}>{readinessBusy?'读取目标信息…':'自动生成当前目标凭证'}</Button>{readinessSummary&&<span className="text-xs text-success break-all">{readinessSummary}</span>}</div><label className="block text-xs">现场验收授权凭证（JSON）<input type="file" accept=".json,application/json" onChange={e=>{setNative(null);setProductionEvidence(null);setProductionApproval(false);setReadinessSummary('');const file=e.target.files?.[0];if(file&&file.size<=65536)void file.text().then(text=>setProductionEvidence(JSON.parse(text))).catch(()=>setNativeError('授权凭证读取失败'))}}/></label><label className="flex gap-2 items-center text-xs"><input type="checkbox" checked={productionApproval} onChange={e=>{setNative(null);setProductionApproval(e.target.checked)}}/>已核对正式实例备份、权限、验收凭证与授权范围</label></>}
     </div>
    </details>}
    <div className="flex flex-wrap items-center gap-2">
     <Button size="sm" variant="secondary" disabled={busy||readinessBusy||(!isolated&&!(productionRequested&&productionEvidence&&productionApproval))} onClick={()=>void enableManagedNative()}>验证写入验收权限</Button>
     {native&&native.mode!=='production'&&<Button size="sm" variant="secondary" onClick={()=>openNative({kind:'category'})}>业务验收与恢复</Button>}
    </div>
   </div>
  </>}
  {nativeError&&<p role="alert" className="text-sm text-warn">{nativeError}</p>}
 </Panel>}
 {page==='settings'&&!__GATEWAY_BUILD__&&<div className="space-y-4"><Panel variant="surface" className="space-y-3"><div className="flex flex-wrap items-center justify-between gap-2"><h3>InvenTree 连接</h3><span role="status" className={provider?'text-success':error?'text-danger':'text-muted'}>{provider?(native?(native.mode==='production'?'已连接 · 已授权写入':'已连接 · 隔离验收'):'已连接 · 只读'):busy?'连接中…':error?'连接失败':url&&token?'已配置 · 未连接':url?'已保存地址 · 需填写 Token':'未配置'}</span></div><fieldset disabled={!settingsReady||saving||busy} className="space-y-3"><label className="block">服务地址<input type="url" value={url} onChange={e=>{invalidate();setSettingsNotice('');setUrl(e.target.value)}} placeholder="https://inventory.example.com"/></label><label className="block">{productionRequested?'正式 API Token':isolated?'隔离实例 API Token':'只读 API Token'}<input type="password" autoComplete="off" value={token} onChange={e=>{invalidate();setSettingsNotice('');setToken(e.target.value)}}/></label><label className="flex items-center gap-2"><input type="checkbox" checked={local} onChange={e=>{invalidate();setSettingsNotice('');setLocal(e.target.checked)}}/>请求本地网络地址空间（兼容浏览器）</label>{validServiceUrl(url)?.protocol==='http:'&&location.protocol==='https:'&&<p className="text-sm text-warn">HTTPS 页面访问 HTTP 服务可能受浏览器限制。局域网可启用上方选项并授权；推荐使用 HTTPS，且服务须允许当前站点的 CORS。</p>}<label className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={isolated} onChange={e=>{invalidate();setIsolated(e.target.checked);setRemember(false);setToken('');if(e.target.checked){setProductionRequested(false);setProductionApproval(false);setProductionEvidence(null)}}}/>连接独立测试实例进行写入验收</label>{isolated&&<p className="text-sm text-muted">仅支持显式本机回环地址及端口；不要连接生产库存或生产代理。正式库存始终只读。</p>}<label className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={productionRequested} disabled={catalog.status!=='approved_for_production'} onChange={e=>{invalidate();setProductionRequested(e.target.checked);setRemember(false);setToken('');setIsolated(false);setProductionApproval(false);setProductionEvidence(null)}}/>正式库存写入（完成本地验收后授权）</label>{catalog.status!=='approved_for_production'&&<p className="text-sm text-muted">当前参数标准库尚未冻结为 v1.0，正式写入不可启用。</p>}{productionRequested&&<><label className="block">本地验收授权凭证（JSON）<input type="file" accept=".json,application/json" onChange={e=>{invalidate();setProductionApproval(false);setProductionEvidence(null);const file=e.target.files?.[0];if(file&&file.size<=1024*1024)void file.text().then(text=>{try{setProductionEvidence(JSON.parse(text))}catch{setNativeError('验收授权凭证格式无效')}}).catch(()=>setNativeError('验收授权凭证读取失败'))}}/></label><label className="flex items-center gap-2 min-h-11"><input type="checkbox" checked={productionApproval} onChange={e=>{invalidate();setProductionApproval(e.target.checked)}}/>已核对正式实例的备份、权限、验收凭证及授权范围</label></>}{!isolated&&!productionRequested&&<><label className="flex gap-2 items-start min-h-11"><input type="checkbox" checked={remember} onChange={e=>{setSettingsNotice('');setRemember(e.target.checked)}}/>记住本设备 Token</label><p className="text-xs text-muted">地址及本地网络设置保存于本机。仅在可信设备记住 Token：加密存储，但同源脚本仍可能访问；取消勾选并保存后清除已记住的 Token。HTTP 连接中的 Token 不受 TLS 保护。</p><Button variant="secondary" disabled={!settingsReady||saving||busy||!validServiceUrl(url)} onClick={()=>void persist()}>保存库存配置</Button></>}{nativeError&&<p role="alert" className="text-danger">{nativeError}</p>}<Button disabled={!settingsReady||saving||busy||!url||!token||productionRequested&&(!productionEvidence||!productionApproval)} onClick={()=>void connect()}>{busy?'连接中…':'测试并连接'}</Button>{(provider||remember||token)&&<Button variant="secondary" disabled={saving||busy} onClick={()=>void disconnect()}>断开并清除 Token</Button>}</fieldset>{settingsNotice&&<p role="status" className="text-sm text-success">{settingsNotice}</p>}{settingsError&&<p role="alert" className="text-sm text-danger">{settingsError}</p>}<p className="text-sm text-muted">{native?(native.mode==='production'?'凭据仅保留在当前页面。正式写入须逐项审核并验证读回。':'凭据仅保留在当前页面。隔离操作须逐项审核；正式写入未启用。'):'重新打开软件后需要重新测试并连接；不会自动恢复写入授权。'}</p>{native&&<Button variant="secondary" onClick={()=>openNative({kind:'category'})}>业务验收与恢复</Button>}<Button variant="secondary" disabled={saving||busy||aiBusy} onClick={()=>{invalidate();invalidateAI();onExit()}}>使用演示库存</Button></Panel></div>}
 {page==='home'&&<>{homeIntakePanel}{partsSearchPanel}</>}
 {page==='parts'&&<>{partsSearchPanel}{busy&&<p role="status">正在搜索元件…</p>}{searched&&<p role="status">找到 {parts.length} 种元件</p>}{searched&&unknownCount>0&&<p role="status" className="text-sm text-muted">另有 {unknownCount} 种参数未知，未计入严格匹配。</p>}{searched&&parts.length===0&&<Panel>没有匹配元件</Panel>}{selected.length>0&&<div className="flex items-center justify-between gap-3"><span role="status">已选 {selected.length} 项</span><Button disabled={busy} onClick={()=>startBatch(parts.filter(p=>selected.includes(p.id)))}>批量补全资料</Button></div>}{results.length>0&&<div className="studio-list-group"><table className="studio-parts-table w-full"><thead><tr><th className="studio-col-check" scope="col"><span className="sr-only">选择</span></th><th scope="col">元件名称</th><th scope="col">规格</th><th scope="col">库位</th><th scope="col" className="text-right">库存</th></tr></thead><tbody>{results.map(({part,stock,failed})=><tr key={part.id} data-active={detailPart?.id===part.id} data-selection="true" data-selected={selected.includes(part.id)}><td className="studio-col-check"><label className="studio-table-checkbox"><input type="checkbox" aria-label={'选择 '+(part.ipn||part.id)+' 补全'} checked={selected.includes(part.id)} disabled={busy||selected.length>=100&&!selected.includes(part.id)} onChange={e=>setSelected(s=>e.target.checked?[...s,part.id]:s.filter(id=>id!==part.id))}/></label></td><td className="studio-col-name"><button type="button" className="studio-table-open" aria-label={'查看 '+(part.ipn||part.id)+' 详情'} aria-expanded={detailPart?.id===part.id} onClick={()=>void openDetail(part)}><strong className="block break-words">{part.name}</strong><span className="text-xs text-muted break-all">{part.ipn||'未设置 IPN'}</span></button></td><td className="studio-col-spec text-sm">{part.description}</td><td className="studio-col-location text-sm">{failed?<span role="alert">库存分布读取失败，不代表零库存。</span>:stock?.length?stock.map(s=><span key={s.locationId??'none'} className="studio-location-chip"><span>{path(s.locationId)}</span><strong className="block">{s.quantity} 件</strong></span>):<span className="text-muted">已建档，暂无库存记录</span>}</td><td className="studio-col-qty"><strong>{failed||stock===undefined?'未知':stock.length?'见库位':'0 件'}</strong></td></tr>)}</tbody></table></div>}{results.length<parts.length?<div ref={loadMoreRef} className="py-3 text-center text-xs text-muted">{moreBusy?'正在加载更多…':`向下滚动自动加载（已显示 ${results.length} / ${parts.length}）`}</div>:searched&&parts.length>12&&<p className="py-2 text-center text-xs text-muted">已显示全部 {parts.length} 种元件</p>}</>}
 {page==='storage'&&<>{provider&&metadataOpen.current&&stockOpen.current&&<LiveWarehouseLayout key={provider.instanceId} locations={locations} open={metadataOpen.current} openStock={stockOpen.current} openCatalog={catalogOpen.current??undefined} managed={__GATEWAY_BUILD__} canWrite={!!native} sharedOccupancy={liveOccupancy} onOccupancyUpdate={mergeLiveOccupancy} onNewCabinet={()=>openNative({kind:'new-cabinet'})} onCabinetAction={(cabinetIntent,rootId)=>openNative({kind:'layout',cabinetIntent,rootId})} onBatchTransfer={(locationId,stockId)=>openNative({kind:'batch-transfer',sourceLocationId:locationId,stockItemId:stockId})} canMerge={!!native?.stockMergeAllowed} onMerge={(locationId,stockId)=>openNative({kind:'merge',sourceLocationId:locationId,stockItemId:stockId})} onTransfer={(locationId,stockId)=>openNative({kind:'transfer',sourceLocationId:locationId,stockItemId:stockId})}/>}{(!!native||locations.length<=20)&&<Panel variant="surface" className="space-y-3"><details open={!!native||locations.length<=20} className="space-y-3"><summary className="studio-summary cursor-pointer min-h-9 font-semibold">仓储与柜体管理{!native&&provider?'（当前只读）':''}</summary>{!native&&<div className="studio-callout flex flex-wrap items-center justify-between gap-2 pt-2"><span className="text-sm text-muted">{provider?'当前库存只读，写入操作需要授权。':'请先连接库存系统。'}</span><div className="flex flex-wrap gap-2">{__GATEWAY_BUILD__&&provider&&catalog.status==='approved_for_production'&&<Button size="sm" variant="secondary" disabled={busy||readinessBusy} onClick={()=>void quickEnableProductionWrite()}>{readinessBusy?'启用中…':'启用正式写入'}</Button>}<Button size="sm" variant="ghost" onClick={()=>setPage('settings')}>前往库存设置</Button></div></div>}<div className="space-y-3 pt-1"><div className="space-y-2"><h3 className="text-sm font-semibold text-muted">库位与库存</h3><div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={!native} onClick={()=>openNative({kind:'location'})}>创建库位</Button><Button variant="secondary" disabled={!native} onClick={()=>openNative({kind:'rename'})}>库位重命名</Button><Button variant="secondary" disabled={!native} onClick={()=>openNative({kind:'transfer'})}>库存转移 / 拆分</Button><Button variant="secondary" disabled={!native} onClick={()=>openNative({kind:'batch-transfer'})}>批量移库</Button><Button variant="secondary" disabled={!native||native.mode==='production'} onClick={()=>openNative({kind:'merge'})}>合并库存条目</Button></div></div><div className="space-y-2"><h3 className="text-sm font-semibold text-muted">柜体布局</h3><div className="flex flex-wrap gap-2"><Button variant="secondary" disabled={!native} onClick={()=>openNative({kind:'new-cabinet'})}>新建柜体</Button><Button variant="secondary" disabled={!native} onClick={()=>openNative({kind:'layout'})}>柜体布局绑定</Button><Button variant="secondary" disabled={!native} onClick={()=>openNative({kind:'layout',cabinetIntent:'expand'})}>扩容柜体</Button><Button variant="secondary" disabled={!native} onClick={()=>openNative({kind:'layout',cabinetIntent:'edit'})}>编辑布局</Button><Button variant="secondary" disabled={!native} onClick={()=>openNative({kind:'layout',cabinetIntent:'number'})}>修改库位编号</Button><Button variant="secondary" disabled={!native} onClick={()=>openNative({kind:'layout',cabinetIntent:'settings'})}>柜体设置</Button></div></div></div></details></Panel>}<Panel variant="surface" className="space-y-2"><details className="space-y-2"><summary className="studio-summary cursor-pointer min-h-9 font-semibold">已读取库位树{provider?`（共 ${locations.length} 项）`:''}</summary>{!provider?<p className="text-sm text-muted">尚未连接</p>:locations.length?<div className="divide-y divide-line">{locations.map(l=><div key={l.id} className="py-2"><strong>{path(l.id)}</strong><small className="block text-muted">{l.structural?'结构位置':'储物位置'}</small></div>)}</div>:<p className="text-sm text-muted">未发现库位</p>}</details></Panel></>}
 {detailPart&&<LivePartDetail key={detailPart.id} nonModal={linkedDetail} locations={locations} loadStock={provider&&stockOpen.current?()=>readPartStocks(detailPart.id):undefined} canWrite={!!native} onBatchTransfer={(locationId,stockId)=>openNative({kind:'batch-transfer',part:detailPart,sourceLocationId:locationId,stockItemId:stockId})} canMerge={!!native?.stockMergeAllowed} onMerge={(locationId,stockId)=>openNative({kind:'merge',sourceLocationId:locationId,stockItemId:stockId})} onTransfer={(locationId,stockId)=>openNative({kind:'transfer',sourceLocationId:locationId,stockItemId:stockId})} part={detailPart} record={detail} busy={detailBusy} error={detailError} onClose={closeDetail} onRetry={()=>void openDetail(detailPart)} onEnrich={()=>startBatch([detailPart])} onReceive={native?()=>openNative({kind:'receipt',part:detailPart}):undefined}/>}
 </>
}
