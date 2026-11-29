import sharp from 'sharp';
const escape=(value:string)=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[char]!));
function lines(value:string,size:number,max:number){
  const result:string[]=[];let line='';
  for(const word of value.replace(/<[^>]*>/g,' ').replace(/\s+/g,' ').trim().split(' ')){
    if((line+' '+word).length>size&&line){result.push(line);line=word;}else line+=(line?' ':'')+word;
  }if(line)result.push(line);return result.slice(0,max);
}
/** Original schematic of the visible article, without third-party stock images. */
export async function blogGuideVisual(title:string,body:string):Promise<Buffer>{
  const headings=[...body.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)].slice(0,3).map(match=>match[1]!.replace(/^\d+[.)]\s*/,''));
  const titleText=lines(title,47,3).map((line,i)=>`<tspan x="64" y="${140+i*54}">${escape(line)}</tspan>`).join('');
  const cards=headings.map((heading,i)=>`<g transform="translate(${64+i*366},350)"><rect width="340" height="204" rx="22" fill="#fff"/><circle cx="38" cy="40" r="18" fill="#e9efff"/><text x="38" y="46" text-anchor="middle" font-size="18" fill="#245ee9">${i+1}</text><text fill="#17243d" font-size="22" font-weight="600">${lines(heading,23,4).map((line,j)=>`<tspan x="24" y="${89+j*28}">${escape(line)}</tspan>`).join('')}</text></g>`).join('');
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630"><rect width="1200" height="630" fill="#11203b"/><circle cx="1160" cy="35" r="260" fill="#1d3f78"/><rect x="64" y="48" width="62" height="6" rx="3" fill="#73a7ff"/><g font-family="DejaVu Sans, sans-serif"><text x="145" y="58" fill="#d6e4ff" font-size="20">Find And Study</text><text fill="#fff" font-weight="700" font-size="44">${titleText}</text>${cards}</g></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
