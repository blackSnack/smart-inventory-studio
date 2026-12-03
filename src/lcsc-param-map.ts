import type {Catalog} from './catalog.js';
import {normalizeParameterValue} from './unit-conversion.js';

const LCSC_ZH_NODE: Record<string, string> = {
 passives: '被动元件',
 resistors: '电阻',
 'chip resistor - surface mount': '贴片电阻',
 'through hole resistors': '插件电阻',
 'resistor networks, arrays': '排阻 / 电阻网络',
 capacitors: '电容',
 'ceramic capacitors': '贴片电容(MLCC)',
 'multilayer ceramic capacitors mlcc - smd/smt': '贴片电容(MLCC)',
 'aluminum electrolytic capacitors': '铝电解电容',
 'tantalum capacitors': '钽电容',
 'film capacitors': '薄膜电容',
 'inductors, coils, chokes': '电感 / 线圈',
 'fixed inductors': '固定电感',
 'power inductors': '功率电感',
 'discrete semiconductors': '分立半导体',
 diodes: '二极管',
 rectifiers: '整流二极管',
 'single diodes': '肖特基/快恢复/开关二极管',
 'zener diodes': '稳压二极管',
 'schottky barrier diodes (sbd)': '肖特基二极管',
 'switching diodes': '开关二极管',
 thyristors: '晶闸管(可控硅)',
 triacs: '双向可控硅',
 'transistors (bjt)': '三极管(BJT)',
 'bipolar transistors - bjt': '三极管(BJT)',
 mosfets: '场效应管(MOSFET)',
 'power management (pmic)': '电源管理(PMIC)',
 'voltage regulators - linear, low drop out (ldo) regulators': '线性稳压器(LDO)',
 'embedded processors & controllers': '嵌入式处理器与控制器',
 'microcontrollers (mcu/mpu/soc)': '微控制器(MCU)',
 'operational amplifiers': '运算放大器',
 'circuit protection': '电路保护',
 fuses: '保险丝',
 'tvs diodes': 'TVS 瞬态抑制二极管',
 crystals: '晶振',
 connectors: '连接器',
 sensors: '传感器'
};

export function translateLcscCategoryNode(name: string | null | undefined): string | null {
 const s = (name ?? '').trim();
 if (!s) return null;
 return LCSC_ZH_NODE[s.toLowerCase()] ?? s;
}

export function translateLcscCatalogPath(parentNames: readonly string[], leafName: string | null | undefined): string | null {
 const parts = [...parentNames, leafName]
  .map(translateLcscCategoryNode)
  .filter((x): x is string => !!x);
 const unique: string[] = [];
 for (const p of parts) {
  if (!unique.includes(p)) unique.push(p);
 }
 return unique.length ? unique.join(' / ') : null;
}

const PARAM_KEY_RULES: Array<[RegExp, string]> = [
 [/^(?:阻值|resistance)$/i, 'resistance'],
 [/^(?:精度|容差|tolerance)$/i, 'tolerance'],
 [/(?:功率|power\s*\(?watts?\)?)/i, 'rated_power'],
 [/(?:最大工作电压|额定电压|voltage\s*rating)/i, 'rated_voltage'],
 [/^(?:电阻类型|type)$/i, 'resistor_type'],
 [/(?:温度系数|temperature\s*coefficient)/i, 'tcr'],
 [/(?:工作温度|工作结温|operating(?:\s+junction)?\s+temperature)/i, 'operating_temperature'],
 [/^(?:容值|capacitance)$/i, 'capacitance'],
 [/(?:电感|inductance)/i, 'inductance'],
 [/(?:介质|温度特性|dielectric|temperature\s*coefficient)/i, 'dielectric_class'],
 [/(?:纹波电流|ripple\s*current)/i, 'ripple_current'],
 [/(?:寿命|lifetime)/i, 'lifetime'],
 [/(?:等效串联电阻|\besr\b)/i, 'esr'],
 [/(?:饱和电流|saturation)/i, 'saturation_current'],
 [/(?:直流电阻|\bdcr\b)/i, 'dcr'],
 [/(?:自谐振频率|self\s*resonant)/i, 'srf'],
 [/(?:直流反向耐压|反向耐压|vrrm|reverse.*max)/i, 'vrrm'],
 [/(?:正向电流|整流电流|rectified|average.*current|continuous.*current)/i, 'if_max'],
 [/(?:正向压降|vf\b|forward.*voltage)/i, 'vf'],
 [/(?:反向漏电流|反向电流|reverse.*leakage|ir\b)/i, 'ir'],
 [/(?:击穿电压|zener\s*voltage|vz\b)/i, 'vz'],
 [/(?:漏源电压|vds)/i, 'vds_max'],
 [/(?:漏极电流|continuous\s*drain\s*current|\bid\b)/i, 'id_max'],
 [/(?:导通电阻|rds\(on\))/i, 'rds_on'],
 [/(?:封装|package)/i, 'package']
];

export interface ParamConversionRecord {
 rawValue: string;
 note: string;
}

export function mapLcscParamsToCatalog(
 categoryKey: string | null,
 lcscParams: ReadonlyArray<{name: string; nameEn?: string | null; value: string; valueEn?: string | null}>,
 catalog: Catalog
): {parameters: Record<string, string>; conversions: Record<string, ParamConversionRecord>} {
 const category = catalog.categories.find(c => c.key === categoryKey);
 const allowed = new Set(category?.parameters ?? Object.keys(catalog.fieldDefinitions));
 const parameters: Record<string, string> = {};
 const conversions: Record<string, ParamConversionRecord> = {};

 for (const item of lcscParams) {
  const candidates = [item.name, item.nameEn ?? ''].filter(Boolean);
  let targetKey: string | null = null;
  for (const label of candidates) {
   for (const [re, key] of PARAM_KEY_RULES) {
    if (re.test(label.trim()) && allowed.has(key)) {
     targetKey = key;
     break;
    }
   }
   if (targetKey) break;
  }
  if (!targetKey || Object.hasOwn(parameters, targetKey)) continue;
  const rawVal = item.value.trim();
  if (!rawVal || rawVal === '-') continue;
  const def = catalog.fieldDefinitions[targetKey];
  if (!def) continue;
  // Number-typed catalog fields (e.g. vrrm/if_max) cannot contain "@condition" text.
  const valueForNorm = def.type === 'number' && rawVal.includes('@') ? rawVal.split('@', 1)[0].trim() : rawVal;
  const norm = normalizeParameterValue(valueForNorm, def.unit, targetKey);
  parameters[targetKey] = norm.value;
  if (norm.converted && norm.note) {
   conversions[targetKey] = {rawValue: rawVal, note: norm.note};
  } else if (valueForNorm !== rawVal) {
   conversions[targetKey] = {rawValue: rawVal, note: `原值：${rawVal}（已提取额定主值 ${norm.value}）`};
  }
 }
 return {parameters, conversions};
}

export function extractLabelSupplementParams(
 rawText: string,
 categoryKey: string | null,
 existing: Record<string, string | null>,
 catalog: Catalog
): {parameters: Record<string, string | null>; conversions: Record<string, ParamConversionRecord>} {
 const category = catalog.categories.find(c => c.key === categoryKey);
 const allowed = new Set(category?.parameters ?? Object.keys(catalog.fieldDefinitions));
 const next: Record<string, string | null> = {...existing};
 const conversions: Record<string, ParamConversionRecord> = {};

 // First normalize any existing populated values
 for (const [k, v] of Object.entries(next)) {
  if (!v || !v.trim()) continue;
  const def = catalog.fieldDefinitions[k];
  if (!def) continue;
  const norm = normalizeParameterValue(v, def.unit, k);
  next[k] = norm.value;
  if (norm.converted && norm.note) conversions[k] = {rawValue: v, note: norm.note};
 }

 if (!rawText.trim()) return {parameters: next, conversions};

 // Filter out e-commerce assortment banner lines containing 4+ concatenated values
 // (e.g., "1R10R100R1K10K100K1M4.7R470K47K")
 const cleanLines = rawText
  .split(/\r?\n/)
  .filter(line => (line.match(/\d+(?:\.\d+)?\s*[rRkKmMΩ欧]/g) ?? []).length <= 2)
  .join('\n');

 if (allowed.has('package') && !next.package?.trim()) {
  const pkgMatch = cleanLines.match(/\b(0201|0402|0603|0805|1206|1210|1812|2010|2512|SMA|SMB|SMC|SOD-123|SOD-323|SOT-23|TO-252|TO-220)\b/i);
  if (pkgMatch) next.package = pkgMatch[1].toUpperCase();
 }

 if (allowed.has('resistor_type') && !next.resistor_type?.trim()) {
  const types: Array<[RegExp, string]> = [
   [/厚膜|thick\s*film/i, '厚膜电阻'],
   [/薄膜|thin\s*film/i, '薄膜电阻'],
   [/金属膜|metal\s*film/i, '金属膜电阻'],
   [/碳膜|carbon\s*film/i, '碳膜电阻'],
   [/绕线|wirewound/i, '绕线电阻'],
   [/合金|电流检测|alloy|current\s*sense/i, '合金电阻'],
   [/水泥|cement/i, '水泥电阻']
  ];
  for (const [re, label] of types) {
   if (re.test(cleanLines)) {
    next.resistor_type = label;
    break;
   }
  }
 }

 if (allowed.has('resistance') && !next.resistance?.trim()) {
  const resMatches = [...cleanLines.matchAll(/(?:^|[^\dA-Za-z.])(\d+(?:\.\d+)?[rRkKmM]\d*|\d+(?:\.\d+)?\s*(?:k|K|M|m)?(?:Ω|ohm|欧))(?=$|[^\dA-Za-z])/g)];
  const candidate = resMatches.map(m => m[1].trim()).find(tok => !/^(?:0?[1-9]|1[0-2])R$/i.test(tok));
  if (candidate) {
   const norm = normalizeParameterValue(candidate, 'Ω', 'resistance');
   next.resistance = norm.value;
   if (norm.converted && norm.note) conversions.resistance = {rawValue: candidate, note: norm.note};
  }
 }

 if (allowed.has('tolerance') && !next.tolerance?.trim()) {
  const tolMatch = cleanLines.match(/(?:±|\+\/-)?\s*(\d+(?:\.\d+)?)\s*%/);
  if (tolMatch) {
   const rawTol = tolMatch[0].trim();
   const norm = normalizeParameterValue(rawTol, '%', 'tolerance');
   next.tolerance = norm.value;
   if (norm.converted && norm.note) conversions.tolerance = {rawValue: rawTol, note: norm.note};
  }
 }

 if (allowed.has('rated_power') && !next.rated_power?.trim()) {
  const pwrMatch = cleanLines.match(/(?:^|[^\dA-Za-z.])((?:\d+\/\d+|\d+(?:\.\d+)?)\s*(?:m|k)?\s*W)(?=$|[^A-Za-z])/i);
  if (pwrMatch) {
   const rawPwr = pwrMatch[1].trim();
   const norm = normalizeParameterValue(rawPwr, 'W', 'rated_power');
   next.rated_power = norm.value;
   if (norm.converted && norm.note) conversions.rated_power = {rawValue: rawPwr, note: norm.note};
  }
 }

 return {parameters: next, conversions};
}
