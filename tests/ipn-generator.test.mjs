import test from 'node:test';
import assert from 'node:assert/strict';
import {
 CATEGORY_IPN_PREFIX,
 buildIpnBase,
 formatCompactParamToken,
 generateUniqueIpn,
 sanitizeIpnToken
} from '../dist/ipn-generator.js';

test('sanitizeIpnToken normalizes whitespace, casing, and disallowed characters', () => {
 assert.equal(sanitizeIpnToken('  25121wj0221t4e  '), '25121WJ0221T4E');
 assert.equal(sanitizeIpnToken('RC 0603/FR-07 10K'), 'RC-0603-FR-07-10K');
 assert.equal(sanitizeIpnToken('---..A/B..---'), 'A-B');
 assert.equal(sanitizeIpnToken('贴片电阻'), '');
});

test('formatCompactParamToken formats resistance, capacitance, inductance, frequency, and voltage cleanly', () => {
 assert.equal(formatCompactParamToken('resistance', '47000 Ω'), '47K');
 assert.equal(formatCompactParamToken('resistance', '47kΩ'), '47K');
 assert.equal(formatCompactParamToken('resistance', '470'), '470R');
 assert.equal(formatCompactParamToken('resistance', '4.7Ω'), '4R7');
 assert.equal(formatCompactParamToken('resistance', '0.1 Ω'), '0R1');
 assert.equal(formatCompactParamToken('resistance', '1000000'), '1M');
 assert.equal(formatCompactParamToken('capacitance', '100nF'), '100N');
 assert.equal(formatCompactParamToken('capacitance', '0.1uF'), '0U1');
 assert.equal(formatCompactParamToken('capacitance', '10µF'), '10U');
 assert.equal(formatCompactParamToken('capacitance', '22pF'), '22P');
 assert.equal(formatCompactParamToken('inductance', '10µH'), '10UH');
 assert.equal(formatCompactParamToken('inductance', '4.7uH'), '4R7UH');
 assert.equal(formatCompactParamToken('inductance', '100nH'), '100NH');
 assert.equal(formatCompactParamToken('frequency', '16MHz'), '16MHZ');
 assert.equal(formatCompactParamToken('frequency', '32.768kHz'), '32K768');
 assert.equal(formatCompactParamToken('output_voltage_nominal', '3.3V'), '3V3');
 assert.equal(formatCompactParamToken('rated_voltage', '50V'), '50V');
 assert.equal(formatCompactParamToken('package', '0805 (2012公制)'), '0805');
});

test('buildIpnBase prioritizes MPN then SKU then category+spec then date fallback', () => {
 const fromMpn = buildIpnBase({
  category: 'resistor.smd',
  mpn: '25121WF4702T4E',
  supplier: 'LCSC',
  sku: 'C95455',
  parameters: {package: '2512', resistance: '47kΩ'}
 });
 assert.deepEqual(fromMpn, {base: '25121WF4702T4E', source: 'mpn', needsSequence: false});

 const fromLcscSku = buildIpnBase({
  category: 'resistor.smd',
  mpn: null,
  supplier: '立创商城',
  sku: 'C95455'
 });
 assert.deepEqual(fromLcscSku, {base: 'LCSC-C95455', source: 'sku', needsSequence: false});

 const fromMouserSku = buildIpnBase({
  mpn: '',
  supplier: 'Mouser',
  sku: 'Mouser-123-ABC'
 });
 assert.deepEqual(fromMouserSku, {base: 'MOUSER-123-ABC', source: 'sku', needsSequence: false});

 const fromSpecRes = buildIpnBase({
  category: 'resistor.smd',
  parameters: {package: '0805', resistance: '47kΩ'}
 });
 assert.deepEqual(fromSpecRes, {base: 'RES-0805-47K', source: 'spec', needsSequence: true});

 const fromSpecCap = buildIpnBase({
  category: 'capacitor.ceramic',
  parameters: {package: '0805', capacitance: '100nF'}
 });
 assert.deepEqual(fromSpecCap, {base: 'CAP-0805-100N', source: 'spec', needsSequence: true});

 const fromSpecInd = buildIpnBase({
  category: 'inductor.fixed',
  parameters: {package: '0603', inductance: '10µH'}
 });
 assert.deepEqual(fromSpecInd, {base: 'IND-0603-10UH', source: 'spec', needsSequence: true});

 const fromSpecReg = buildIpnBase({
  category: 'regulator.ldo',
  parameters: {package: 'SOT-223', output_voltage_nominal: '3.3V'}
 });
 assert.deepEqual(fromSpecReg, {base: 'LDO-SOT-223-3V3', source: 'spec', needsSequence: true});

 const fromCategoryOnly = buildIpnBase({
  category: 'ic.mcu',
  name: 'Generic 32bit MCU'
 });
 assert.deepEqual(fromCategoryOnly, {base: 'MCU-GENERIC-32BIT-MCU', source: 'spec', needsSequence: true});

 const fallback = buildIpnBase({}, new Date('2026-12-04T00:00:00Z'));
 assert.deepEqual(fallback, {base: 'PART-20261204', source: 'fallback', needsSequence: true});
});

test('CATEGORY_IPN_PREFIX covers all 19 catalog categories', () => {
 assert.equal(Object.keys(CATEGORY_IPN_PREFIX).length, 19);
});

test('generateUniqueIpn deduplicates MPN/SKU collisions and increments spec sequence', async () => {
 const existing = new Set(['25121WF4702T4E', '25121WF4702T4E-2', 'LCSC-C95455', 'RES-0805-47K-001']);

 const mpnRes = await generateUniqueIpn({mpn: '25121WF4702T4E'}, async k => existing.has(k));
 assert.deepEqual(mpnRes, {ipn: '25121WF4702T4E-3', source: 'mpn', deduplicated: true});

 const skuRes = await generateUniqueIpn({sku: 'C95455'}, async k => existing.has(k));
 assert.deepEqual(skuRes, {ipn: 'LCSC-C95455-2', source: 'sku', deduplicated: true});

 const specRes = await generateUniqueIpn(
  {category: 'resistor.smd', parameters: {package: '0805', resistance: '47kΩ'}},
  async k => existing.has(k)
 );
 assert.deepEqual(specRes, {ipn: 'RES-0805-47K-002', source: 'spec', deduplicated: true});

 const freshSpec = await generateUniqueIpn(
  {category: 'capacitor.ceramic', parameters: {package: '0805', capacitance: '100nF'}},
  async () => false
 );
 assert.deepEqual(freshSpec, {ipn: 'CAP-0805-100N-001', source: 'spec', deduplicated: false});
});

test('generateUniqueIpn guarantees <= 100 chars and uses random fallback if all attempts collide', async () => {
 const longMpn = 'A'.repeat(150);
 const res = await generateUniqueIpn(
  {mpn: longMpn},
  async () => true,
  {maxAttempts: 3, randomToken: () => 'XYZ999'}
 );
 assert.ok(res.ipn.length <= 100);
 assert.ok(res.ipn.endsWith('-XYZ999'));
 assert.equal(res.deduplicated, true);
});
