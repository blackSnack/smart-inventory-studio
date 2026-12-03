import test from 'node:test';
import assert from 'node:assert/strict';
import {normalizeParameterValue,normalizeLcscParam} from '../dist/unit-conversion.js';
import {normalizeSI} from '../dist/domain.js';

test('unit conversion normalizes resistor shorthands with explicit conversion notes',()=>{
 for(const [raw,expected,shouldConvert] of [
  ['470R','470 Ω',true],
  ['4R7','4.7 Ω',true],
  ['4K7','4700 Ω',true],
  ['1M5','1500000 Ω',true],
  ['100mR','0.1 Ω',true],
  ['220Ω','220 Ω',false]
 ]){
  const res=normalizeParameterValue(raw,'Ω','resistance');
  assert.equal(res.value,expected);
  assert.equal(res.converted,shouldConvert);
  assert.equal(normalizeSI(res.value,'Ω').length>0,true);
  if(shouldConvert)assert.ok(res.note&&res.note.includes(raw));
 }
});

test('unit conversion normalizes power fractions, mW, currents, voltages, caps and tolerance',()=>{
 const p1=normalizeParameterValue('1/4W','W','rated_power');
 assert.equal(p1.value,'0.25 W');assert.equal(p1.converted,true);assert.ok(p1.note?.includes('1/4W'));
 assert.equal(normalizeSI(p1.value,'W'),'0.25');

 const p2=normalizeParameterValue('500mW','W','rated_power');
 assert.equal(p2.value,'0.5 W');assert.equal(p2.converted,true);

 const c1=normalizeLcscParam('保持电流(Ih)','12mA');
 assert.equal(c1.value,'0.012 A');assert.equal(c1.converted,true);assert.equal(normalizeSI(c1.value,'A'),'0.012');

 const v1=normalizeLcscParam('正向压降(Vf)','550mV@3A');
 assert.equal(v1.value,'0.55 V @ 3 A');assert.equal(v1.converted,true);

 const i1=normalizeLcscParam('反向电流(Ir)','500uA@40V');
 assert.equal(i1.value,'0.0005 A @ 40 V');assert.equal(i1.converted,true);

 const cap=normalizeParameterValue('10uF','F','capacitance');
 assert.equal(cap.value,'10 µF');assert.equal(cap.converted,true);assert.ok(cap.note?.includes('0.00001 F'));
 assert.equal(normalizeSI(cap.value,'F'),'0.00001');

 const tol=normalizeParameterValue('5%','%','tolerance');
 assert.equal(tol.value,'±5%');assert.equal(tol.converted,true);
});
