import type {PhotoDraft} from './ai-provider.js';
import type {Catalog} from './catalog.js';

const MARKETING_PATTERN = /旗舰店|专营店|加大功率|包邮|现货|全系列|多阻值|贴片电阻器|厚膜贴片|精密贴片|大功率|高压贴片|元器件配套/;
const GENERIC_ZH_CATEGORY_PATTERN = /^(?:厚膜电阻|薄膜电阻|金属膜电阻|碳膜电阻|绕线电阻|合金电阻|水泥电阻|贴片电阻|插件电阻|电阻|贴片电容|陶瓷电容|铝电解电容|电解电容|钽电容|薄膜电容|电容|固定电感|功率电感|贴片电感|电感|整流二极管|肖特基二极管|开关二极管|稳压二极管|二极管|双向可控硅|可控硅|晶闸管|一次性保险丝|自恢复保险丝|保险丝|贴片保险丝|场效应管|三极管|线性稳压器|微控制器|运算放大器)$/;

export function isGenericCategoryName(text: string | null | undefined, catalog: Catalog): boolean {
 const s = (text ?? '').trim();
 if (!s) return false;
 if (GENERIC_ZH_CATEGORY_PATTERN.test(s)) return true;
 return catalog.categories.some(c => (c as {labelZh?: string}).labelZh?.trim() === s);
}

export function isVerboseCommodityTitle(text: string | null | undefined): boolean {
 const s = (text ?? '').trim();
 if (!s) return false;
 if (MARKETING_PATTERN.test(s)) return true;
 if (s.length >= 12 && /[\u4e00-\u9fff]{4,}/.test(s) && /\d/.test(s)) return true;
 return false;
}

function compactValueForName(v: string | null | undefined): string | null {
 const s = (v ?? '').trim();
 if (!s) return null;
 return s.replace(/\s+(Ω|W|V|A|Hz|mm)$/u, '$1');
}

export function buildCleanNameAndDescription(
 draft: PhotoDraft,
 opts: {lcscMpn?: string | null; lcscDescription?: string | null; catalog: Catalog}
): {name: string | null; description: string | null} {
 const rawName = draft.name?.trim() || null;
 const rawDesc = draft.description?.trim() || null;
 const mpn = draft.mpn?.trim() || opts.lcscMpn?.trim() || null;
 const cat = opts.catalog.categories.find(c => c.key === draft.category) as ({key: string; labelZh?: string} | undefined);
 const catLabel = cat?.labelZh ?? null;

 const buildSpecName = (): string | null => {
  const parts: string[] = [];
  const p = draft.parameters;
  if (draft.category?.startsWith('resistor.')) {
   for (const v of [compactValueForName(p.resistance), p.tolerance?.trim(), compactValueForName(p.rated_power), p.package?.trim(), catLabel]) {
    if (v) parts.push(v);
   }
  } else if (draft.category?.startsWith('capacitor.')) {
   for (const v of [compactValueForName(p.capacitance), compactValueForName(p.rated_voltage), p.tolerance?.trim(), p.package?.trim(), catLabel]) {
    if (v) parts.push(v);
   }
  } else if (draft.category?.startsWith('inductor.')) {
   for (const v of [compactValueForName(p.inductance), compactValueForName(p.rated_current), p.package?.trim(), catLabel]) {
    if (v) parts.push(v);
   }
  } else {
   for (const v of [mpn, p.package?.trim(), catLabel]) {
    if (v && !parts.includes(v)) parts.push(v);
   }
  }
  return parts.length >= 2 ? parts.join(' ') : null;
 };

 if (isVerboseCommodityTitle(rawName)) {
  const description = rawDesc ?? rawName;
  const cleanName = mpn ?? buildSpecName() ?? rawName;
  return {name: cleanName, description};
 }

 if (isGenericCategoryName(rawName, opts.catalog)) {
  const cleanName = mpn ?? buildSpecName() ?? rawName;
  const description = rawDesc ?? (opts.lcscDescription?.trim() || rawName);
  return {name: cleanName, description};
 }

 const cleanName = rawName ?? mpn ?? buildSpecName();
 const description = rawDesc ?? (opts.lcscDescription?.trim() || null);
 return {name: cleanName, description};
}
