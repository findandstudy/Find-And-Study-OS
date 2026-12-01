import assert from 'node:assert/strict';
import test from 'node:test';
import { selectHeroDestinations, layoutHeroDestinations } from '../src/lib/website/heroDestinations';
const codes=['AZ','BY','CA','CN','CZ','EE','DE','HU','IT','LV','LT','MT','PL','ES','TR','US','GB','AU','AE'];
const fixtures=codes.map(countryCode=>({countryCode,canonicalPath:'/en/countries/'+countryCode,title:countryCode,showInHomeHero:true,universityCount:1}));
test('every nonempty subset of all 19 supported countries retains exactly its eligible countries',()=>{
 for(let mask=1;mask<2**codes.length;mask++){
  const subset=fixtures.filter((_,i)=>mask&(1<<i));
  const selected=selectHeroDestinations(subset);
  assert.equal(selected.length,subset.length,'mask '+mask);
  assert.deepEqual(selected.map(d=>d.countryCode),subset.map(d=>d.countryCode));
 }
});
test('all combinations respect visibility and university eligibility without mutating input',()=>{
 const before=structuredClone(fixtures);
 for(const d of fixtures){assert.equal(selectHeroDestinations([{...d,showInHomeHero:false}]).length,0);assert.equal(selectHeroDestinations([{...d,universityCount:0}]).length,0);}
 assert.equal(layoutHeroDestinations(fixtures).destinations.length,19);assert.deepEqual(fixtures,before);
});
