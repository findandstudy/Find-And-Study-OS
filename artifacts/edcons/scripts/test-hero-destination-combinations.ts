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

test('flag slots stay inside the map and do not collide on narrow or wide screens', async () => {
 const { layoutHeroFlags, heroDestinationCountryCode } = await import('../src/lib/website/heroDestinations');
 assert.equal(heroDestinationCountryCode('/tr/countries/turkiye'),'TR');
 assert.equal(heroDestinationCountryCode('/tr/countries/translated','CA'),'CA');
 for(const width of [160,208,224,280,320,440,640,900]) for(let n=1;n<=19;n++){
  const input=fixtures.slice(0,n), before=structuredClone(input), layout=layoutHeroFlags(input,width);
  assert.equal(layout.destinations.length,n);assert.deepEqual(input,before);
  const rects=layout.destinations.map(d=>({x:d.mapPosition.labelX*width/100,y:d.mapPosition.labelY*layout.height/100}));
  for(let i=0;i<rects.length;i++){
   const a=rects[i];assert.ok(a.x>=22&&a.x<=width-22&&a.y>=20&&a.y<=layout.height-20);
   for(let j=i+1;j<rects.length;j++){const b=rects[j];assert.ok(Math.abs(a.x-b.x)>=48||Math.abs(a.y-b.y)>=44);}
  }
  const identities=(list:typeof input)=>Object.fromEntries(layoutHeroFlags(list,width).destinations.map(d=>[d.countryCode,d.mapPosition]));
  assert.deepEqual(identities(input),identities([...input].reverse()));
 }
 assert.equal(layoutHeroFlags(fixtures.map(d=>({...d,showInHomeHero:false})),224).destinations.length,0);
 assert.equal(layoutHeroFlags(fixtures,Number.NaN).destinations.length,19);
});
