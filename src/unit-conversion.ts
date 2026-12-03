import {normalizeSI} from './domain.js';

export interface NormalizedUnitValue {
 value: string;
 rawValue: string;
 rawUnit: string | null;
 targetUnit: string | null;
 converted: boolean;
 note: string | null;
}

const SI_SCALE: Record<string, {exp: number; canonical: string; ratio: string}> = {
 p: {exp: -12, canonical: 'p', ratio: '10⁻¹²'},
 n: {exp: -9, canonical: 'n', ratio: '10⁻⁹'},
 µ: {exp: -6, canonical: 'µ', ratio: '10⁻⁶'},
 u: {exp: -6, canonical: 'µ', ratio: '10⁻⁶'},
 m: {exp: -3, canonical: 'm', ratio: '0.001'},
 '': {exp: 0, canonical: '', ratio: '1'},
 k: {exp: 3, canonical: 'k', ratio: '1000'},
 K: {exp: 3, canonical: 'k', ratio: '1000'},
 M: {exp: 6, canonical: 'M', ratio: '10⁶'},
 G: {exp: 9, canonical: 'G', ratio: '10⁹'}
};

function shiftDecimal(numStr: string, exp: number): string {
 const clean = numStr.replace(/^\+/, '');
 const [intPart, fracPart = ''] = clean.split('.');
 const digits = intPart + fracPart;
 const point = intPart.length + exp;
 const raw =
  point <= 0
   ? '0.' + '0'.repeat(-point) + digits
   : point >= digits.length
     ? digits + '0'.repeat(point - digits.length)
     : digits.slice(0, point) + '.' + digits.slice(point);
 const [x, y = ''] = raw.split('.');
 const trimmedFrac = y.replace(/0+$/, '');
 const trimmedInt = x.replace(/^0+(?=\d)/, '') || '0';
 if (trimmedInt === '0' && !trimmedFrac) return '0';
 return trimmedInt + (trimmedFrac ? '.' + trimmedFrac : '');
}

function unchanged(raw: string, unit: string | null): NormalizedUnitValue {
 return {value: raw, rawValue: raw, rawUnit: unit, targetUnit: unit, converted: false, note: null};
}

function parseResistance(raw: string): NormalizedUnitValue | null {
 const clean = raw.trim().replace(/μ/g, 'µ');
 // Shorthand radix notation: 4R7, 4K7, 1M5, 0R5, 0R
 const radix = clean.match(/^(\d+)([rRkKmM])(\d*)$/);
 if (radix) {
  const intDigits = radix[1];
  const sym = radix[2];
  const fracDigits = radix[3];
  const decimal = fracDigits ? `${intDigits}.${fracDigits}` : intDigits;
  const upper = sym.toUpperCase();
  const exp = upper === 'R' ? 0 : upper === 'K' ? 3 : 6;
  const baseValue = shiftDecimal(decimal, exp);
  const formatted = `${baseValue} Ω`;
  normalizeSI(formatted, 'Ω');
  const note =
   upper === 'R'
    ? fracDigits
      ? `原值：${raw.trim()}（R 作小数点 = ${baseValue}Ω）`
      : `原值：${raw.trim()}（1R = 1Ω）`
    : `原值：${raw.trim()}（${decimal}${upper === 'K' ? 'kΩ × 1000' : 'MΩ × 10⁶'} = ${baseValue}Ω）`;
  return {value: formatted, rawValue: raw.trim(), rawUnit: upper === 'R' ? 'R' : upper + 'Ω', targetUnit: 'Ω', converted: true, note};
 }
 // Suffix notation: 470R, 470ohm, 470欧, 4.7kΩ, 100mR, 1MΩ, 220Ω
 const m = clean.match(/^(\d+(?:\.\d*)?|\.\d+)\s*(m|k|K|M|G)?\s*(R|r|Ω|ohm|ohms|欧姆|欧)$/i);
 if (!m) return null;
 const prefix = m[2] ?? '';
 const unitTok = m[3];
 // Disambiguate lowercase/uppercase m vs M when prefix matched
 const scale = prefix ? SI_SCALE[prefix] : SI_SCALE[''];
 if (!scale) return null;
 const baseValue = shiftDecimal(m[1], scale.exp);
 const formatted = `${baseValue} Ω`;
 normalizeSI(formatted, 'Ω');
 const isSameUnit = scale.exp === 0 && unitTok === 'Ω';
 if (isSameUnit) return unchanged(formatted, 'Ω');
 const rawUnitStr = `${scale.canonical}${unitTok}`;
 const note =
  scale.exp === 0
   ? `原值：${raw.trim()}（1${unitTok} = 1Ω）`
   : `原值：${raw.trim()}（1${scale.canonical || ''}Ω = ${scale.ratio}Ω → ${baseValue}Ω）`;
 return {
  value: formatted,
  rawValue: raw.trim(),
  rawUnit: rawUnitStr,
  targetUnit: 'Ω',
  converted: true,
  note
 };
}

function parsePower(raw: string): NormalizedUnitValue | null {
 const clean = raw.trim().replace(/μ/g, 'µ');
 const frac = clean.match(/^(\d+)\s*\/\s*(\d+)\s*(m|k)?\s*(W|瓦)$/i);
 if (frac) {
  const num = Number(frac[1]);
  const den = Number(frac[2]);
  if (!Number.isSafeInteger(num) || !Number.isSafeInteger(den) || den <= 0) return null;
  // Exact terminating decimal up to 6 digits
  const scaled = (num / den) * (frac[3]?.toLowerCase() === 'm' ? 0.001 : frac[3]?.toLowerCase() === 'k' ? 1000 : 1);
  const rounded = Number(scaled.toFixed(6));
  const strVal = String(rounded);
  const formatted = `${strVal} W`;
  normalizeSI(formatted, 'W');
  return {
   value: formatted,
   rawValue: raw.trim(),
   rawUnit: `${frac[1]}/${frac[2]}W`,
   targetUnit: 'W',
   converted: true,
   note: `原值：${raw.trim()}（${frac[1]}÷${frac[2]} = ${strVal}W）`
  };
 }
 const m = clean.match(/^(\d+(?:\.\d*)?|\.\d+)\s*(m|k|K)?\s*(W|瓦)$/i);
 if (!m) return null;
 const scale = m[2] ? SI_SCALE[m[2]] : SI_SCALE[''];
 if (!scale) return null;
 const baseValue = shiftDecimal(m[1], scale.exp);
 const formatted = `${baseValue} W`;
 normalizeSI(formatted, 'W');
 if (scale.exp === 0 && m[3].toUpperCase() === 'W') return unchanged(formatted, 'W');
 return {
  value: formatted,
  rawValue: raw.trim(),
  rawUnit: `${scale.canonical}W`,
  targetUnit: 'W',
  converted: true,
  note: scale.exp !== 0 ? `原值：${raw.trim()}（1${scale.canonical}W = ${scale.ratio}W → ${baseValue}W）` : `原值：${raw.trim()} → ${formatted}`
 };
}

function parseBaseScalar(raw: string, unit: 'V' | 'A'): NormalizedUnitValue | null {
 const clean = raw.trim().replace(/μ/g, 'µ');
 const m = clean.match(new RegExp(`^(\\d+(?:\\.\\d*)?|\\.\\d+)\\s*(p|n|µ|u|m|k|K|M)?\\s*(${unit})$`));
 if (!m) return null;
 const scale = m[2] ? SI_SCALE[m[2]] : SI_SCALE[''];
 if (!scale) return null;
 const baseValue = shiftDecimal(m[1], scale.exp);
 const formatted = `${baseValue} ${unit}`;
 normalizeSI(formatted, unit);
 if (scale.exp === 0) return unchanged(formatted, unit);
 return {
  value: formatted,
  rawValue: raw.trim(),
  rawUnit: `${scale.canonical}${unit}`,
  targetUnit: unit,
  converted: true,
  note: `原值：${raw.trim()}（1${scale.canonical}${unit} = ${scale.ratio}${unit} → ${baseValue}${unit}）`
 };
}

function parseCompactCapOrInd(raw: string, unit: 'F' | 'H'): NormalizedUnitValue | null {
 const clean = raw.trim().replace(/μ/g, 'µ');
 // Shorthand like 4u7, 100n, 22p, 4u7H
 const radix = clean.match(new RegExp(`^(\\d+)([pnuµm])${unit === 'H' ? '(\\d*)H?' : '(\\d*)F?'}$`, 'i'));
 if (radix && (unit === 'F' || clean.toLowerCase().endsWith('h') || /[uµnp]/i.test(radix[2]))) {
  const dec = radix[3] ? `${radix[1]}.${radix[3]}` : radix[1];
  const scale = SI_SCALE[radix[2] === 'u' || radix[2] === 'U' ? 'µ' : radix[2].toLowerCase()];
  if (scale) {
   const formatted = `${dec} ${scale.canonical}${unit}`;
   normalizeSI(formatted, unit);
   const baseVal = shiftDecimal(dec, scale.exp);
   return {
    value: formatted,
    rawValue: raw.trim(),
    rawUnit: `${scale.canonical}${unit}`,
    targetUnit: `${scale.canonical}${unit}`,
    converted: clean !== formatted,
    note: `原值：${raw.trim()} → ${formatted}（基准：${baseVal} ${unit}，1${scale.canonical}${unit} = ${scale.ratio}${unit}）`
   };
  }
 }
 const m = clean.match(new RegExp(`^(\\d+(?:\\.\\d*)?|\\.\\d+)\\s*(p|n|µ|u|m)?\\s*(${unit})$`, 'i'));
 if (!m) return null;
 const prefix = m[2] === 'u' || m[2] === 'U' ? 'µ' : (m[2]?.toLowerCase() ?? '');
 const scale = SI_SCALE[prefix];
 if (!scale) return null;
 const numStr = shiftDecimal(m[1], 0);
 const formatted = `${numStr} ${scale.canonical}${unit}`;
 normalizeSI(formatted, unit);
 const baseVal = shiftDecimal(numStr, scale.exp);
 const note =
  scale.exp !== 0
   ? `原值：${raw.trim()}（基准：${baseVal} ${unit}，1${scale.canonical}${unit} = ${scale.ratio}${unit}）`
   : null;
 return {
  value: formatted,
  rawValue: raw.trim(),
  rawUnit: `${scale.canonical}${unit}`,
  targetUnit: `${scale.canonical}${unit}`,
  converted: clean !== formatted,
  note
 };
}

function parseTolerance(raw: string): NormalizedUnitValue | null {
 const clean = raw.trim().replaceAll('−', '-');
 const sym = clean.match(/^(±|\+\/-)?\s*(\d+(?:\.\d+)?)\s*%$/);
 if (!sym) return null;
 const num = shiftDecimal(sym[2], 0);
 const formatted = `±${num}%`;
 if (clean === formatted) return unchanged(formatted, '%');
 return {
  value: formatted,
  rawValue: clean,
  rawUnit: '%',
  targetUnit: '%',
  converted: true,
  note: `原值：${clean} → 规范容差 ${formatted}`
 };
}

export function normalizeParameterValue(raw: string, expectedUnit: string | null, fieldKey?: string): NormalizedUnitValue {
 const trimmed = raw.trim();
 if (!trimmed || trimmed === '-') return unchanged(trimmed, expectedUnit);

 if (fieldKey === 'tolerance' || expectedUnit === '%') {
  return parseTolerance(trimmed) ?? unchanged(trimmed, expectedUnit);
 }

 // Handle @condition suffix such as 550mV@3A or 500uA@40V
 if ((expectedUnit === 'V' || expectedUnit === 'A') && trimmed.includes('@')) {
  const [lhsRaw, rhsRaw] = trimmed.split('@', 2).map(s => s.trim());
  const lhs = parseBaseScalar(lhsRaw, expectedUnit);
  const rhsUnit = rhsRaw.endsWith('A') ? 'A' : rhsRaw.endsWith('V') ? 'V' : null;
  const rhs = rhsUnit ? parseBaseScalar(rhsRaw, rhsUnit) : null;
  if (lhs && (lhs.converted || rhs?.converted)) {
   const combined = rhs ? `${lhs.value} @ ${rhs.value}` : `${lhs.value}@${rhsRaw}`;
   return {
    value: combined,
    rawValue: trimmed,
    rawUnit: lhs.rawUnit,
    targetUnit: expectedUnit,
    converted: true,
    note: `原值：${trimmed}（主值按 ${expectedUnit} 换算为 ${lhs.value}）`
   };
  }
  return unchanged(trimmed, expectedUnit);
 }

 if (expectedUnit === 'Ω') return parseResistance(trimmed) ?? unchanged(trimmed, 'Ω');
 if (expectedUnit === 'W') return parsePower(trimmed) ?? unchanged(trimmed, 'W');
 if (expectedUnit === 'V') return parseBaseScalar(trimmed, 'V') ?? unchanged(trimmed, 'V');
 if (expectedUnit === 'A') return parseBaseScalar(trimmed, 'A') ?? unchanged(trimmed, 'A');
 if (expectedUnit === 'F') return parseCompactCapOrInd(trimmed, 'F') ?? unchanged(trimmed, 'F');
 if (expectedUnit === 'H') return parseCompactCapOrInd(trimmed, 'H') ?? unchanged(trimmed, 'H');

 return unchanged(trimmed, expectedUnit);
}

export function inferUnitFromParamName(paramName: string): {unit: string | null; fieldKey?: string} {
 const n = paramName.trim();
 if (/高精度|精度|容差|tolerance/i.test(n)) return {unit: '%', fieldKey: 'tolerance'};
 if (/阻值|等效串联电阻|直流电阻|resistance|\besr\b|\bdcr\b/i.test(n)) return {unit: 'Ω'};
 if (/功率|功耗|power/i.test(n)) return {unit: 'W'};
 if (/电压|耐压|压降|voltage|\bvr\b|\bvf\b|\bvgs\b|\bvds\b|\bvdrm\b|\bvgt\b|\bvtm\b/i.test(n)) return {unit: 'V'};
 if (/电流|current|\bih\b|\bit\b|\bigt\b|\bifsm\b|\bir\b|\bisf\b/i.test(n)) return {unit: 'A'};
 if (/容值|电容量|capacitance/i.test(n)) return {unit: 'F'};
 if (/电感|inductance/i.test(n)) return {unit: 'H'};
 return {unit: null};
}

export function normalizeLcscParam(paramName: string, rawValue: string): NormalizedUnitValue {
 const inferred = inferUnitFromParamName(paramName);
 return normalizeParameterValue(rawValue, inferred.unit, inferred.fieldKey);
}
