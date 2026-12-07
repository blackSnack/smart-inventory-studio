/**
 * Pure domain helpers for generating unique internal part numbers (IPN)
 * using Scheme A: MPN first, then Supplier+SKU, then category+spec semantic code,
 * falling back to date prefix, all deduplicated against existing catalog IPNs.
 */

export type IpnSource = 'mpn' | 'sku' | 'spec' | 'fallback';

export interface IpnDraftInput {
 category?: string | null;
 name?: string | null;
 mpn?: string | null;
 supplier?: string | null;
 sku?: string | null;
 parameters?: Record<string, string | number | boolean | null | undefined> | null;
}

export interface IpnBaseSuggestion {
 base: string;
 source: IpnSource;
 needsSequence: boolean;
}

export interface GeneratedIpnResult {
 ipn: string;
 source: IpnSource;
 deduplicated: boolean;
}

export const CATEGORY_IPN_PREFIX: Record<string, string> = {
 'resistor.smd': 'RES',
 'resistor.through_hole': 'RES',
 'capacitor.ceramic': 'CAP',
 'capacitor.aluminum_electrolytic': 'CAP',
 'capacitor.tantalum': 'CAP',
 'capacitor.film': 'CAP',
 'inductor.fixed': 'IND',
 'transistor.fet.single': 'FET',
 'transistor.bjt.single': 'BJT',
 'diode.single': 'DIO',
 'diode.zener': 'ZNR',
 'regulator.ldo': 'LDO',
 'ic.mcu': 'MCU',
 'ic.op_amp': 'AMP',
 'connector.header.male': 'CON',
 'connector.header.female': 'CON',
 'connector.terminal_block': 'TBK',
 'sensor.environment.combined': 'SNS',
 'crystal.quartz': 'XTL'
};

const VOLTAGE_KEYS = new Set([
 'output_voltage_nominal',
 'output_voltage',
 'zener_voltage',
 'rated_voltage',
 'reverse_voltage',
 'vds',
 'vceo'
]);

const PRIMARY_VALUE_KEYS = [
 'resistance',
 'capacitance',
 'inductance',
 'frequency',
 'output_voltage_nominal',
 'output_voltage',
 'zener_voltage',
 'rated_voltage',
 'reverse_voltage',
 'vds',
 'vceo',
 'connector_contact_count',
 'cpu_max_frequency',
 'rated_power'
] as const;

const UNIT_SCALE: Record<string, number> = {
 p: 1e-12,
 n: 1e-9,
 u: 1e-6,
 µ: 1e-6,
 μ: 1e-6,
 m: 1e-3,
 '': 1,
 k: 1e3,
 K: 1e3,
 M: 1e6,
 G: 1e9
};

export function sanitizeIpnToken(raw: string, maxLen = 64): string {
 if (typeof raw !== 'string' || maxLen <= 0) return '';
 const normalized = raw
  .normalize('NFKC')
  .trim()
  .toUpperCase()
  .replace(/[^A-Z0-9._-]+/g, '-')
  .replace(/-+/g, '-')
  .replace(/^[-.]+|[-.]+$/g, '');
 if (normalized.length <= maxLen) return normalized;
 return normalized.slice(0, maxLen).replace(/[-.]+$/g, '');
}

function formatNumberTrim(num: number, maxDecimals = 3): string {
 const rounded = Number(num.toFixed(maxDecimals));
 return Number.isFinite(rounded) ? String(rounded) : '';
}

function formatRadixUnit(num: number, unitChar: string, suffix = ''): string {
 const str = formatNumberTrim(num);
 if (!str) return '';
 const dot = str.indexOf('.');
 if (dot === -1) return `${str}${unitChar}${suffix}`;
 return `${str.slice(0, dot)}${unitChar}${str.slice(dot + 1)}${suffix}`;
}

function parseValueWithPrefix(
 raw: string,
 unitPattern: string
): {value: number; prefix: string} | null {
 const clean = raw.normalize('NFKC').trim().replace(/μ/g, 'µ');
 const re = new RegExp(
  `^(\\d+(?:\\.\\d+)?)\\s*(p|n|u|µ|m|k|K|M|G)?\\s*(?:${unitPattern})?$`,
  'i'
 );
 const m = clean.match(re);
 if (!m) return null;
 const num = Number(m[1]);
 if (!Number.isFinite(num) || num < 0) return null;
 const rawPrefix = m[2] ?? '';
 const prefix = rawPrefix === 'K' ? 'k' : rawPrefix === 'U' ? 'u' : rawPrefix;
 return {value: num, prefix};
}

function formatResistanceToken(raw: string): string {
 const clean = raw.normalize('NFKC').trim();
 const radix = clean.match(/^(\d+)([rRkKmM])(\d*)$/);
 let ohms: number | null = null;
 if (radix) {
  const num = Number(radix[3] ? `${radix[1]}.${radix[3]}` : radix[1]);
  const mult = radix[2].toUpperCase() === 'K' ? 1e3 : radix[2].toUpperCase() === 'M' ? 1e6 : 1;
  ohms = num * mult;
 } else {
  const parsed = parseValueWithPrefix(clean, 'R|Ω|ohm|ohms|欧姆|欧');
  if (parsed) {
   const scale = parsed.prefix === 'M' ? 1e6 : parsed.prefix === 'k' ? 1e3 : parsed.prefix === 'm' ? 1e-3 : 1;
   ohms = parsed.value * scale;
  }
 }
 if (ohms === null || !Number.isFinite(ohms)) return sanitizeIpnToken(raw, 20);
 if (ohms === 0) return '0R';
 if (ohms >= 1e6) return formatRadixUnit(ohms / 1e6, 'M');
 if (ohms >= 1e3) return formatRadixUnit(ohms / 1e3, 'K');
 return formatRadixUnit(ohms, 'R');
}

function formatCapacitanceToken(raw: string): string {
 const clean = raw.normalize('NFKC').trim().replace(/μ/g, 'µ');
 const radix = clean.match(/^(\d+)([pnuµm])(\d*)F?$/i);
 if (radix && (/[uµnp]/i.test(radix[2]) || /F$/i.test(clean))) {
  const dec = Number(radix[3] ? `${radix[1]}.${radix[3]}` : radix[1]);
  const unitChar = radix[2].toLowerCase() === 'µ' ? 'U' : radix[2].toUpperCase();
  return formatRadixUnit(dec, unitChar);
 }
 const parsed = parseValueWithPrefix(clean, 'F|法|法拉');
 if (!parsed) return sanitizeIpnToken(raw, 20);
 if (parsed.prefix) {
  const unitChar = parsed.prefix === 'µ' || parsed.prefix === 'u' ? 'U' : parsed.prefix.toUpperCase();
  return formatRadixUnit(parsed.value, unitChar);
 }
 const farads = parsed.value;
 if (farads === 0) return '0F';
 if (farads >= 1e-3) return formatRadixUnit(farads * 1e3, 'M');
 if (farads >= 1e-6) return formatRadixUnit(farads * 1e6, 'U');
 if (farads >= 1e-9) return formatRadixUnit(farads * 1e9, 'N');
 return formatRadixUnit(farads * 1e12, 'P');
}

function formatInductanceToken(raw: string): string {
 const clean = raw.normalize('NFKC').trim().replace(/μ/g, 'µ');
 const radix = clean.match(/^(\d+)([pnuµm])(\d+)H$/i);
 if (radix) {
  const dec = Number(`${radix[1]}.${radix[3]}`);
  const unitChar = radix[2].toLowerCase() === 'µ' ? 'U' : radix[2].toUpperCase();
  return formatRadixUnit(dec, 'R', `${unitChar}H`);
 }
 const parsed = parseValueWithPrefix(clean, 'H|亨|亨利');
 if (!parsed) return sanitizeIpnToken(raw, 20);
 const prefixChar = parsed.prefix
  ? parsed.prefix === 'µ' || parsed.prefix === 'u'
    ? 'U'
    : parsed.prefix.toUpperCase()
  : '';
 if (prefixChar) {
  const str = formatNumberTrim(parsed.value);
  return str.includes('.')
   ? formatRadixUnit(parsed.value, 'R', `${prefixChar}H`)
   : `${str}${prefixChar}H`;
 }
 const henries = parsed.value;
 if (henries >= 1) return formatRadixUnit(henries, 'R', 'H');
 if (henries >= 1e-3) return `${formatNumberTrim(henries * 1e3)}MH`.replace('.', 'R');
 if (henries >= 1e-6) return `${formatNumberTrim(henries * 1e6)}UH`.replace('.', 'R');
 return `${formatNumberTrim(henries * 1e9)}NH`.replace('.', 'R');
}

function formatFrequencyToken(raw: string): string {
 const clean = raw.normalize('NFKC').trim();
 const parsed = parseValueWithPrefix(clean, 'Hz|赫兹');
 if (!parsed) return sanitizeIpnToken(raw, 20);
 const hz = parsed.value * (UNIT_SCALE[parsed.prefix] ?? 1);
 if (hz >= 1e6) {
  const mhz = hz / 1e6;
  const s = formatNumberTrim(mhz);
  return s.includes('.') ? formatRadixUnit(mhz, 'M') : `${s}MHZ`;
 }
 if (hz >= 1e3) {
  const khz = hz / 1e3;
  const s = formatNumberTrim(khz);
  return s.includes('.') ? formatRadixUnit(khz, 'K') : `${s}KHZ`;
 }
 return `${formatNumberTrim(hz)}HZ`.replace('.', 'R');
}

function formatVoltageToken(raw: string): string {
 const parsed = parseValueWithPrefix(raw, 'V|伏|VDC');
 if (!parsed) return sanitizeIpnToken(raw, 20);
 const volts = parsed.value * (UNIT_SCALE[parsed.prefix] ?? 1);
 return formatRadixUnit(volts, 'V');
}

export function formatCompactParamToken(
 key: string,
 value: string | number | boolean | null | undefined
): string {
 if (value === null || value === undefined || typeof value === 'boolean') return '';
 const raw = String(value).trim();
 if (!raw) return '';
 if (key === 'resistance') return formatResistanceToken(raw);
 if (key === 'capacitance') return formatCapacitanceToken(raw);
 if (key === 'inductance') return formatInductanceToken(raw);
 if (key === 'frequency') return formatFrequencyToken(raw);
 if (VOLTAGE_KEYS.has(key)) return formatVoltageToken(raw);
 if (key === 'package') return sanitizeIpnToken(raw.split(/[（(]/)[0] ?? raw, 20);
 return sanitizeIpnToken(raw, 20);
}

function resolveCategoryPrefix(category?: string | null): string {
 if (!category?.trim()) return '';
 const trimmed = category.trim();
 if (Object.hasOwn(CATEGORY_IPN_PREFIX, trimmed)) return CATEGORY_IPN_PREFIX[trimmed];
 const lower = trimmed.toLowerCase();
 if (/resistor|电阻/.test(lower)) return 'RES';
 if (/capacitor|电容/.test(lower)) return 'CAP';
 if (/inductor|电感/.test(lower)) return 'IND';
 if (/zener|稳压二极管|稳压管/.test(lower)) return 'ZNR';
 if (/diode|二极管/.test(lower)) return 'DIO';
 if (/fet|mos|场效应/.test(lower)) return 'FET';
 if (/bjt|三极管/.test(lower)) return 'BJT';
 if (/ldo|线性.*稳压|regulator/.test(lower)) return 'LDO';
 if (/mcu|微控制|单片机/.test(lower)) return 'MCU';
 if (/op.?amp|运放|运算放大/.test(lower)) return 'AMP';
 if (/crystal|quartz|晶振|晶体/.test(lower)) return 'XTL';
 if (/sensor|传感器/.test(lower)) return 'SNS';
 if (/terminal|端子/.test(lower)) return 'TBK';
 if (/connector|header|连接器|排针|排母/.test(lower)) return 'CON';
 return sanitizeIpnToken(trimmed, 8);
}

function resolveSupplierPrefix(supplier: string | null | undefined, skuToken: string): string {
 const clean = supplier?.normalize('NFKC').trim() ?? '';
 if (clean) {
  if (/lcsc|szlcsc|立创/i.test(clean)) return 'LCSC';
  const tok = sanitizeIpnToken(clean, 16);
  if (tok) return tok;
 }
 if (/^C\d+$/i.test(skuToken)) return 'LCSC';
 return 'SKU';
}

function utcDateTag(now: Date): string {
 const y = now.getUTCFullYear();
 const m = String(now.getUTCMonth() + 1).padStart(2, '0');
 const d = String(now.getUTCDate()).padStart(2, '0');
 return `${y}${m}${d}`;
}

export function buildIpnBase(input: IpnDraftInput, now = new Date()): IpnBaseSuggestion {
 const mpnToken = input.mpn ? sanitizeIpnToken(input.mpn, 80) : '';
 if (mpnToken) {
  return {base: mpnToken, source: 'mpn', needsSequence: false};
 }

 const skuToken = input.sku ? sanitizeIpnToken(input.sku, 72) : '';
 if (skuToken) {
  const prefix = resolveSupplierPrefix(input.supplier, skuToken);
  const combined = skuToken.startsWith(`${prefix}-`) ? skuToken : `${prefix}-${skuToken}`;
  return {base: combined.slice(0, 80).replace(/[-.]+$/g, ''), source: 'sku', needsSequence: false};
 }

 const categoryPrefix = resolveCategoryPrefix(input.category);
 const params = input.parameters ?? {};
 const pkgToken = formatCompactParamToken('package', params.package);
 let primaryToken = '';
 for (const key of PRIMARY_VALUE_KEYS) {
  if (Object.hasOwn(params, key) && params[key] !== null && params[key] !== undefined) {
   primaryToken = formatCompactParamToken(key, params[key]);
   if (primaryToken) break;
  }
 }

 const parts = [categoryPrefix, pkgToken, primaryToken].filter(Boolean);
 if (!pkgToken && !primaryToken && input.name) {
  const nameToken = sanitizeIpnToken(input.name, 24);
  if (nameToken && nameToken !== categoryPrefix) parts.push(nameToken);
 }
 if (parts.length > 0) {
  return {base: parts.join('-').slice(0, 76).replace(/[-.]+$/g, ''), source: 'spec', needsSequence: true};
 }

 return {base: `PART-${utcDateTag(now)}`, source: 'fallback', needsSequence: true};
}

export async function generateUniqueIpn(
 input: IpnDraftInput,
 ipnExists: (ipn: string) => Promise<boolean>,
 options?: {now?: Date; maxAttempts?: number; randomToken?: () => string}
): Promise<GeneratedIpnResult> {
 const {base, source, needsSequence} = buildIpnBase(input, options?.now);
 const maxAttempts = Math.max(1, options?.maxAttempts ?? 50);

 if (!needsSequence) {
  if (!(await ipnExists(base))) {
   return {ipn: base, source, deduplicated: false};
  }
  const stem = base.slice(0, 92).replace(/[-.]+$/g, '');
  for (let n = 2; n <= maxAttempts + 1; n++) {
   const candidate = `${stem}-${n}`;
   if (!(await ipnExists(candidate))) {
    return {ipn: candidate, source, deduplicated: true};
   }
  }
 } else {
  const stem = base.slice(0, 90).replace(/[-.]+$/g, '');
  for (let n = 1; n <= maxAttempts; n++) {
   const candidate = `${stem}-${String(n).padStart(3, '0')}`;
   if (!(await ipnExists(candidate))) {
    return {ipn: candidate, source, deduplicated: n > 1};
   }
  }
 }

 const rawRand = options?.randomToken?.() ?? crypto.randomUUID().replace(/-/g, '').slice(0, 6);
 const rand = sanitizeIpnToken(rawRand, 10) || 'UNIQ';
 const stem = base.slice(0, 88).replace(/[-.]+$/g, '');
 return {ipn: `${stem}-${rand}`, source, deduplicated: true};
}
