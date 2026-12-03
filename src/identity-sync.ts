import type {PhotoDraft} from './ai-provider.js';
import type {Catalog} from './catalog.js';
import type {PartRecord} from './inventory-contract.js';

export interface SlotPartOption {
 record: PartRecord;
 quantityInSlot: number;
}

export type IdentitySyncChoice = 'incoming' | 'slot';

export interface IdentityComparisonRow {
 key: string;
 label: string;
 incomingValue: string;
 slotValue: string;
 different: boolean;
 kind: 'identity' | 'parameter';
}

const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase();
const displayVal = (v: string | null | undefined) => (v && v.trim() ? v.trim() : '—');

function isHttpsUrl(url: string | null | undefined): url is string {
 if (!url || !url.trim()) return false;
 try {
  const u = new URL(url.trim());
  return u.protocol === 'https:' && !u.username && !u.password;
 } catch {
  return false;
 }
}

function findCatalogFieldKey(name: string, allowedKeys: readonly string[] | null, catalog: Catalog): string | null {
 const n = norm(name);
 if (!n) return null;
 const pool = allowedKeys
  ? allowedKeys.map(k => catalog.fieldDefinitions[k]).filter((d): d is Catalog['fieldDefinitions'][string] => !!d)
  : Object.values(catalog.fieldDefinitions);
 for (const def of pool) {
  if (norm(def.key) === n || norm(def.labelZh) === n || norm(def.labelEn) === n) return def.key;
  if (def.aliases?.some(a => norm(a) === n)) return def.key;
 }
 return null;
}

function mapSlotParameters(slot: PartRecord, categoryKey: string | null, catalog: Catalog): Record<string, string | null> {
 const cat = categoryKey ? catalog.categories.find(c => c.key === categoryKey) : undefined;
 const allowed = cat ? cat.parameters : null;
 const out: Record<string, string | null> = {};
 for (const p of slot.parameters) {
  const rawName = p.template?.name?.trim();
  const val = p.value?.trim();
  if (!rawName || !val) continue;
  const key = findCatalogFieldKey(rawName, allowed, catalog);
  if (key && !Object.hasOwn(out, key)) {
   out[key] = val;
  }
 }
 return out;
}

function resolveSlotCategory(slot: PartRecord, currentCategory: string | null, catalog: Catalog): string | null {
 if (currentCategory) return currentCategory;
 const catName = (slot as PartRecord & {categoryName?: string | null}).categoryName?.trim();
 if (!catName) return null;
 const target = norm(catName);
 const found = catalog.categories.find(c => (c.labelZh && norm(c.labelZh) === target) || norm(c.key) === target);
 return found?.key ?? null;
}

export function syncDraftWithSlotPart(draft: PhotoDraft, slot: PartRecord, choice: IdentitySyncChoice, catalog: Catalog): PhotoDraft {
 const slotManufacturer = slot.manufacturerParts[0]?.manufacturer?.trim() || null;
 const slotMpn = slot.manufacturerParts[0]?.mpn?.trim() || slot.ipn?.trim() || null;
 const slotSupplier = slot.supplierParts[0]?.supplier?.trim() || null;
 const slotSku = slot.supplierParts[0]?.sku?.trim() || null;
 const slotDatasheet = slot.sources.find(s => s.kind === 'datasheet' && isHttpsUrl(s.url))?.url ?? null;
 const slotImage = slot.sources.find(s => s.kind === 'image' && isHttpsUrl(s.url))?.url ?? null;
 const slotSources = slot.sources.map(s => s.url).filter(isHttpsUrl);
 const mergedSources = [...new Set([...draft.sourceUrls.filter(isHttpsUrl), ...slotSources])].slice(0, 100);
 const resolvedCategory = resolveSlotCategory(slot, draft.category, catalog);
 const slotParams = mapSlotParameters(slot, resolvedCategory, catalog);

 if (choice === 'slot') {
  const slotDesc = slot.description?.trim() || null;
  return {
   ...draft,
   name: slot.name?.trim() || draft.name,
   description: slotDesc ?? draft.description ?? null,
   manufacturer: slotManufacturer ?? draft.manufacturer,
   mpn: slotMpn ?? draft.mpn,
   supplier: slotSupplier ?? draft.supplier,
   sku: slotSku ?? draft.sku,
   category: resolvedCategory,
   parameters: {...draft.parameters, ...slotParams},
   datasheetUrl: slotDatasheet ?? draft.datasheetUrl,
   imageUrl: slotImage ?? draft.imageUrl,
   sourceUrls: mergedSources
  };
 }

 return {
  ...draft,
  name: draft.name?.trim() || slot.name?.trim() || null,
  description: draft.description?.trim() || slot.description?.trim() || null,
  manufacturer: draft.manufacturer?.trim() || slotManufacturer,
  mpn: draft.mpn?.trim() || slotMpn,
  supplier: draft.supplier?.trim() || slotSupplier,
  sku: draft.sku?.trim() || slotSku,
  category: resolvedCategory,
  parameters: {...slotParams, ...draft.parameters},
  datasheetUrl: draft.datasheetUrl || slotDatasheet,
  imageUrl: draft.imageUrl || slotImage,
  sourceUrls: mergedSources
 };
}

export function buildIdentityComparison(draft: PhotoDraft, slot: PartRecord, catalog: Catalog): IdentityComparisonRow[] {
 const slotManufacturer = slot.manufacturerParts[0]?.manufacturer?.trim() || null;
 const slotMpn = slot.manufacturerParts[0]?.mpn?.trim() || slot.ipn?.trim() || null;
 const slotSupplier = slot.supplierParts[0]?.supplier?.trim() || null;
 const slotSku = slot.supplierParts[0]?.sku?.trim() || null;

 const identityFields: Array<[string, string, string | null | undefined, string | null | undefined]> = [
  ['name', '元件名称', draft.name, slot.name],
  ['mpn', 'MPN / 型号', draft.mpn, slotMpn],
  ['manufacturer', '制造商', draft.manufacturer, slotManufacturer],
  ['supplier', '供应商', draft.supplier, slotSupplier],
  ['sku', 'SKU / 编号', draft.sku, slotSku],
  ['description', '规格描述', draft.description, slot.description]
 ];

 const rows: IdentityComparisonRow[] = identityFields.map(([key, label, inc, sl]) => {
  const incomingValue = displayVal(inc);
  const slotValue = displayVal(sl);
  return {
   key,
   label,
   incomingValue,
   slotValue,
   different: norm(incomingValue) !== norm(slotValue),
   kind: 'identity'
  };
 });

 const paramEntries = new Map<string, {label: string; incoming: string | null; slot: string | null}>();
 for (const [k, rawVal] of Object.entries(draft.parameters)) {
  const val = rawVal?.trim() || null;
  if (!val) continue;
  const label = catalog.fieldDefinitions[k]?.labelZh ?? k;
  paramEntries.set(k, {label, incoming: val, slot: null});
 }
 for (const p of slot.parameters) {
  const rawName = p.template?.name?.trim();
  const rawVal = p.value?.trim();
  if (!rawName || !rawVal) continue;
  const matchedKey = findCatalogFieldKey(rawName, null, catalog);
  const mapKey = matchedKey ?? `tpl:${norm(rawName)}`;
  const unit = p.template?.unit?.trim();
  const formatted = unit && !norm(rawVal).includes(norm(unit)) ? `${rawVal} ${unit}` : rawVal;
  const existing = paramEntries.get(mapKey);
  if (existing) {
   existing.slot = formatted;
  } else {
   const label = (matchedKey && catalog.fieldDefinitions[matchedKey]?.labelZh) || rawName;
   paramEntries.set(mapKey, {label, incoming: null, slot: formatted});
  }
 }

 for (const [key, entry] of paramEntries) {
  const incomingValue = displayVal(entry.incoming);
  const slotValue = displayVal(entry.slot);
  rows.push({
   key: `param:${key}`,
   label: entry.label,
   incomingValue,
   slotValue,
   different: norm(incomingValue) !== norm(slotValue),
   kind: 'parameter'
  });
 }

 return rows;
}
