import type {PhotoDraft} from './ai-provider.js';
import type {Catalog} from './catalog.js';

const MARKETING_PATTERN = /旗舰店|专营店|加大功率|包邮|现货|全系列|多阻值|贴片电阻器|厚膜贴片|精密贴片|大功率|高压贴片|元器件配套/;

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

 const cleanName = rawName ?? mpn ?? buildSpecName();
 const description = rawDesc ?? (opts.lcscDescription?.trim() || null);
 return {name: cleanName, description};
}
