import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {validateCatalog} from '../dist/catalog.js';
import {buildIdentityComparison, syncDraftWithSlotPart} from '../dist/identity-sync.js';

const catalog = validateCatalog(JSON.parse(fs.readFileSync(new URL('../catalog/electronic-parts.json', import.meta.url), 'utf8')));

const baseDraft = {
 name: '100K 贴片电阻 0805',
 description: '贴片电阻 0805 ±1%',
 manufacturer: 'YAGEO',
 mpn: 'RC0805FR-07100KL',
 supplier: 'LCSC',
 sku: 'C17408',
 category: 'resistor.smd',
 parameters: {resistance: '100 kΩ', tolerance: '±1%', package: '0805'},
 sourceUrls: ['https://item.szlcsc.com/17408.html'],
 datasheetUrl: 'https://datasheet.example.com/rc0805.pdf',
 imageUrl: 'https://img.example.com/rc0805.jpg'
};

const slotPart = {
 id: '42',
 name: '100KR-1%',
 ipn: 'RES-0805-100K',
 description: '现有库位电阻描述',
 parameters: [
  {templateId: '1', value: '100 kΩ', template: {name: '阻值', unit: 'Ω'}},
  {templateId: '2', value: '0.125 W', template: {name: '额定功率', unit: 'W'}}
 ],
 sources: [{kind: 'datasheet', url: 'https://slot.example.com/spec.pdf', label: 'Spec'}],
 manufacturerParts: [{manufacturer: 'UNI-ROYAL', mpn: '0805W8F1003T5E'}],
 supplierParts: [{supplier: 'LCSC', sku: 'C999999'}]
};

test('syncDraftWithSlotPart adopts slot identity and merges parameters when choice is slot', () => {
 const synced = syncDraftWithSlotPart(baseDraft, slotPart, 'slot', catalog);
 assert.equal(synced.name, '100KR-1%');
 assert.equal(synced.description, '现有库位电阻描述');
 assert.equal(synced.manufacturer, 'UNI-ROYAL');
 assert.equal(synced.mpn, '0805W8F1003T5E');
 assert.equal(synced.sku, 'C999999');
 assert.equal(synced.parameters.resistance, '100 kΩ');
 assert.equal(synced.parameters.rated_power, '0.125 W');
 assert.equal(synced.parameters.tolerance, '±1%');
 assert.equal(synced.datasheetUrl, 'https://slot.example.com/spec.pdf');
 assert.ok(synced.sourceUrls.includes('https://slot.example.com/spec.pdf'));
});

test('syncDraftWithSlotPart preserves incoming identity and fills only missing parameters when choice is incoming', () => {
 const synced = syncDraftWithSlotPart(baseDraft, slotPart, 'incoming', catalog);
 assert.equal(synced.name, '100K 贴片电阻 0805');
 assert.equal(synced.manufacturer, 'YAGEO');
 assert.equal(synced.mpn, 'RC0805FR-07100KL');
 assert.equal(synced.sku, 'C17408');
 assert.equal(synced.parameters.resistance, '100 kΩ');
 assert.equal(synced.parameters.rated_power, '0.125 W');
 assert.equal(synced.datasheetUrl, 'https://datasheet.example.com/rc0805.pdf');
});

test('buildIdentityComparison aligns parameters across incoming and slot records and flags diffs', () => {
 const rows = buildIdentityComparison(baseDraft, slotPart, catalog);
 const resRow = rows.find(r => r.key === 'param:resistance');
 assert.ok(resRow);
 assert.equal(resRow.incomingValue, '100 kΩ');
 assert.equal(resRow.slotValue, '100 kΩ');
 assert.equal(resRow.different, false);

 const powerRow = rows.find(r => r.key === 'param:rated_power');
 assert.ok(powerRow);
 assert.equal(powerRow.incomingValue, '—');
 assert.equal(powerRow.slotValue, '0.125 W');
 assert.equal(powerRow.different, true);

 const mpnRow = rows.find(r => r.key === 'mpn');
 assert.ok(mpnRow);
 assert.equal(mpnRow.different, true);
});
