import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { HeroDestinationMap } from '../src/pages/public/HeroDestinationMap';
import '../src/index.css';
import '../src/pages/public/cmsEditorial.css';
import '../src/pages/public/homeVistaraParity.css';
const names = ['Azerbaijan','Belarus','Canada','China','Czechia','Estonia','Germany','Hungary','Italy','Latvia','Lithuania','Malta','Poland','Spain','Türkiye','United States','United Kingdom','Australia','United Arab Emirates'];
const codes = ['AZ','BY','CA','CN','CZ','EE','DE','HU','IT','LV','LT','MT','PL','ES','TR','US','GB','AU','AE'];
const fixtures = codes.map((countryCode,i) => ({ countryCode, title:names[i], canonicalPath:'/en/countries/'+names[i].toLowerCase().replaceAll(' ','-'), showInHomeHero:true, universityCount:1, flagEmoji:'🌐' }));
function App(){
 const [data,setData]=useState(fixtures), [result,setResult]=useState('Ready');
 async function run(){
  let scenes=0;const failures:string[]=[];const sets:number[][]=[];
  for(let i=0;i<19;i++){sets.push([i]);for(let j=i+1;j<19;j++){sets.push([i,j]);for(let k=j+1;k<19;k++)sets.push([i,j,k]);}}
  sets.push(codes.map((_,i)=>i),[...codes.keys()].reverse());
  for(let n=4;n<=19;n++)sets.push([...codes.keys()].slice(0,n));
  for(const indices of sets){
   flushSync(()=>setData(indices.map(i=>fixtures[i])));
   const labels=[...document.querySelectorAll('.home-world-map-label')].map(e=>e.getBoundingClientRect());
   const strip=document.querySelector('.home-hero-service-strip')!.getBoundingClientRect();
   if(labels.some(r=>r.bottom>strip.top))failures.push('service-strip overlap '+indices);
   const box=document.querySelector('.has-destination-map')!.getBoundingClientRect();
   if(labels.length!==indices.length)failures.push('missing '+indices);
   for(let i=0;i<labels.length;i++){const a=labels[i];if(a.left<box.left-1||a.right>box.right+1)failures.push('overflow '+indices);for(let j=i+1;j<labels.length;j++){const b=labels[j];if(a.left<b.right-.5&&a.right>b.left+.5&&a.top<b.bottom-.5&&a.bottom>b.top+.5)failures.push('overlap '+indices);}}
   scenes++;if(scenes%50===0){setResult('Running '+scenes);await new Promise(requestAnimationFrame);}
  }
  flushSync(()=>setData(fixtures.map(d=>({...d,title:d.title+' — international study destination and university opportunities'}))));
  const els=[...document.querySelectorAll('.home-world-map-label')];for(let i=0;i<els.length;i++){const e=els[i],a=e.getBoundingClientRect();if(e.scrollWidth>e.clientWidth+1)failures.push('long-name overflow');for(let j=i+1;j<els.length;j++){const b=els[j].getBoundingClientRect();if(a.left<b.right-.5&&a.right>b.left+.5&&a.top<b.bottom-.5&&a.bottom>b.top+.5)failures.push('long-name overlap');}}
  setResult(JSON.stringify({width:innerWidth,scenes:scenes+1,failures:failures.slice(0,10),failureCount:failures.length,pageOverflow:document.documentElement.scrollWidth>innerWidth}));
 }
 return <><button onClick={run}>Run layout checks</button><button onClick={()=>setData(fixtures)}>Show all countries</button><pre role="status" style={{whiteSpace:'pre-wrap'}}>{result}</pre><main className="public-cms-page home-future-page"><section data-cms-block="hero" className="home-future-hero"><div className="home-future-hero-grid"><div className="home-future-hero-copy"><h1>Find your study destination</h1><p>Local synthetic layout fixtures; no student or catalog records changed.</p></div><aside className="home-hero-visual has-destination-map"><HeroDestinationMap destinations={data}/></aside></div><div className="home-hero-service-strip">{[1,2,3,4].map(n=><article key={n}><strong>Service {n}</strong></article>)}</div></section></main></>;
}
createRoot(document.getElementById('root')!).render(<App/>);
