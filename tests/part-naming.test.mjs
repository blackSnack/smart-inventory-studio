import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateCatalog} from '../dist/catalog.js';
import {buildCleanNameAndDescription,isVerboseCommodityTitle} from '../dist/part-naming.js';
import {extractLabelSupplementParams,mapLcscParamsToCatalog,translateLcscCatalogPath} from '../dist/lcsc-param-map.js';

const catalog=validateCatalog(JSON.parse(readFileSync(new URL('../catalog/electronic-parts.json',import.meta.url),'utf8')));

test('part naming moves verbose Taobao commodity titles into description and synthesizes clean spec name',()=>{
 assert.equal(isVerboseCommodityTitle('2512加大功率2W厚膜贴片电阻器'),true);
 assert.equal(isVerboseCommodityTitle('25121WJ0221T4E'),false);
 const rawText='欧贝顿旗舰店\n2512加大功率2W厚膜贴片电阻器\n1R10R100R1K10K100K1M4.7R470K47K\nR26-5-26\n2512 470R 5% 2W加大功率\n20';
 const sup=extractLabelSupplementParams(rawText,'resistor.smd',{package:'2512'},catalog);
 assert.equal(sup.parameters.resistor_type,'厚膜电阻');
 assert.equal(sup.parameters.resistance,'470 Ω');
 assert.equal(sup.parameters.tolerance,'±5%');
 assert.equal(sup.parameters.rated_power,'2 W');
 assert.ok(sup.conversions.resistance?.note.includes('470R'));

 const named=buildCleanNameAndDescription({
  name:'2512加大功率2W厚膜贴片电阻器',
  manufacturer:null,mpn:null,supplier:null,sku:null,
  category:'resistor.smd',
  parameters:sup.parameters,sourceUrls:[],datasheetUrl:null,imageUrl:null
 },{catalog});
 assert.equal(named.description,'2512加大功率2W厚膜贴片电阻器');
 assert.equal(named.name,'470Ω ±5% 2W 2512 贴片电阻');
});

test('LCSC Chinese parameter mapping populates resistor_type, normalized specs, and Chinese category paths',()=>{
 const path=translateLcscCatalogPath(['Passives','Resistors'],'Chip Resistor - Surface Mount');
 assert.equal(path,'被动元件 / 电阻 / 贴片电阻');

 const mapped=mapLcscParamsToCatalog('resistor.smd',[
  {name:'阻值',nameEn:'Resistance',value:'220Ω'},
  {name:'功率',nameEn:'Power(Watts)',value:'500mW'},
  {name:'精度',nameEn:'Tolerance',value:'5%'},
  {name:'电阻类型',nameEn:'Type',value:'厚膜电阻'},
  {name:'最大工作电压',nameEn:'Voltage Rating',value:'200V'}
 ],catalog);
 assert.equal(mapped.parameters.resistor_type,'厚膜电阻');
 assert.equal(mapped.parameters.resistance,'220 Ω');
 assert.equal(mapped.parameters.rated_power,'0.5 W');
 assert.equal(mapped.parameters.tolerance,'±5%');
 assert.equal(mapped.parameters.rated_voltage,'200 V');
 assert.ok(mapped.conversions.rated_power?.note.includes('500mW'));
});

test('uncategorized fuse ignores resistor parameters and retains package only',()=>{
 const lcscFuse=mapLcscParamsToCatalog(null,[
  {name:'封装',nameEn:'Package',value:'2F'},
  {name:'类型',nameEn:'Type',value:'电阻式保险丝'},
  {name:'精度',nameEn:'Tolerance',value:'1%'}
 ],catalog);
 assert.equal(lcscFuse.parameters.package,'2F');
 assert.equal(lcscFuse.parameters.resistor_type,undefined);
 assert.equal(lcscFuse.parameters.tolerance,undefined);

 const supFuse=extractLabelSupplementParams('一次性保险丝 250V 2A 1% 0603',null,lcscFuse.parameters,catalog);
 assert.equal(supFuse.parameters.package,'2F');
 assert.equal(supFuse.parameters.resistor_type,undefined);
 assert.equal(supFuse.parameters.tolerance,undefined);
});

test('generic Chinese category names upgrade to MPN while synthetic English names stay intact',()=>{
 const upgraded=buildCleanNameAndDescription({
  name:'厚膜电阻',
  description:null,
  manufacturer:'UNI-ROYAL',
  mpn:'25121WJ0221T4E',
  supplier:'LCSC',
  sku:'C38808',
  category:'resistor.smd',
  parameters:{resistance:'220 Ω',package:'2512'},
  sourceUrls:[],
  datasheetUrl:null,
  imageUrl:null
 },{lcscMpn:'25121WJ0221T4E',lcscDescription:'220Ω 1W 2512 Thick Film Resistor',catalog});
 assert.equal(upgraded.name,'25121WJ0221T4E');
 assert.equal(upgraded.description,'220Ω 1W 2512 Thick Film Resistor');

 const untouched=buildCleanNameAndDescription({
  name:'SMD resistor',
  description:null,
  manufacturer:'Fixture Maker',
  mpn:'FIX-10K',
  supplier:null,
  sku:null,
  category:'resistor.smd',
  parameters:{},
  sourceUrls:[],
  datasheetUrl:null,
  imageUrl:null
 },{catalog});
 assert.equal(untouched.name,'SMD resistor');
});
