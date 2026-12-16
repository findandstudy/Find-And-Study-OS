import type { jsPDF } from "jspdf";

type Segment = { op: "m" | "l" | "c" | "h"; c: number[] };
type Layer = { rgb: [number, number, number]; segments: Segment[]; evenOdd: boolean };
export type VectorLogo = { layers: Layer[] };
const number = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g;
function numbers(src: string) {
  if (src.replace(number, "").replace(/[\s,]/g, "")) throw Error("Not a list of numbers");
  return (src.match(number) ?? []).map(Number);
}

// Intentionally narrow. No inserted markup, references, fonts, external resources
// or arbitrary PDF operators. Unsupported artwork uses the image decoder.
export function readVectorLogo(source: string): VectorLogo | null {
  if (!source || source.length > 180000 || /<!|<\?xml-stylesheet/i.test(source)) return null;
  try {
    const root = new DOMParser().parseFromString(source, "image/svg+xml").documentElement;
    if (root.localName !== "svg" || root.namespaceURI !== "http://www.w3.org/2000/svg") return null;
    const box = numbers(root.getAttribute("viewBox") ?? "");
    if (box.length !== 4 || !box.every(Number.isFinite) || box[2]<=0 || box[3]<=0) return null;
    const [left,top,width,height] = box;
    const scale=880 / Math.max(width,height);
    const ox=500-(left+width/2)*scale, oy=500-(top+height/2)*scale;
    const clips=new Set<string>(), layers:Layer[]=[];
    const elements=Array.from(root.querySelectorAll("*"));
    if(elements.length>500)return null;
    for(const el of [root,...elements]){
      if(!["svg","g","path","clipPath","defs"].includes(el.localName))return null;
      if(el!==root && el.localName==="svg")return null;
      if(!Array.from(el.attributes).every(a=>a.name.startsWith("xmlns") || a.name.startsWith("inkscape:") ||
        ["id","version"].includes(a.name) || (el===root && ["viewBox","height","width"].includes(a.name)) ||
        (el.localName==="path" && ["transform","fill","fill-rule","d","clip-rule"].includes(a.name)) ||
        (el.localName==="g" && a.name==="clip-path")))return null;
      const clip=el.getAttribute("clip-path");
      if(clip&&!clips.has(clip))return null;
      if(el.localName!=="path")continue;
      const transform=el.getAttribute("transform");
      const matrix=transform?numbers(transform.match(/^matrix\(([^()]*)\)$/)?.[1]??""):[1,0,0,1,0,0];
      if(matrix.length!==6||!matrix.every(Number.isFinite))return null;
      const [a,b,c,d,e,f]=matrix;
      const path=el.getAttribute("d")??"";
      if(path.replace(number,"").replace(/[MLCHVZ,\s]/g,""))return null;
      const tokens=path.match(new RegExp("[MLCHVZ]|"+number.source,"g"))??[];
      if(tokens[0]!=="M" || tokens.length>30000)return null;
      const segments:Segment[]=[];
      let i=0,x=0,y=0,sx=0,sy=0,op="";
      const take=()=>Number(tokens[i++]);
      const point=(px:number,py:number)=>{
        const u=ox+(a*px+c*py+e)*scale, v=oy+(b*px+d*py+f)*scale;
        if(!Number.isFinite(u+v)||Math.abs(u)>10000||Math.abs(v)>10000)throw Error("Invalid geometry");
        return [u,v];
      };
      while(i<tokens.length){
        if(/^[MLCHVZ]$/.test(tokens[i]))op=tokens[i++];
        if(op==="Z"){segments.push({op:"h",c:[]});x=sx;y=sy;op="";continue}
        if(!op)return null;
        const controls=op==="C"?[...point(take(),take()),...point(take(),take())]:[];
        if(op!=="V")x=take();
        if(op!=="H")y=take();
        segments.push({op:op==="M"?"m":op==="C"?"c":"l",c:[...controls,...point(x,y)]});
        if(op==="M"){sx=x;sy=y;op="L"}
      }
      if(el.parentElement?.localName==="clipPath"){
        // Only ignore exporter crop boxes which fully contain the viewport.
        const p=segments.slice(0,4).map(s=>s.c);
        if(segments.map(s=>s.op).join("")!=="mlllh"||el.parentElement.children.length!==1||
          p.some((pt,j)=>pt[j%2===0?1:0]!==p[(j+1)%4][j%2===0?1:0]))return null;
        for(let j=0;j<2;j++){
          const extent=(j?height:width)*scale/2;
          if(Math.min(...p.map(t=>t[j]))>500-extent+.01 || Math.max(...p.map(t=>t[j]))<500+extent-.01)return null;
        }
        clips.add("url(#"+el.parentElement.id+")");continue;
      }
      if(el.closest("defs,clipPath"))return null;
      const color=el.getAttribute("fill")??"#000000";
      if(!/^#[a-fA-F0-9]{6}$/.test(color))return null;
      layers.push({rgb:[parseInt(color.slice(1,3),16),parseInt(color.slice(3,5),16),parseInt(color.slice(5),16)],segments,evenOdd:el.getAttribute("fill-rule")==="evenodd"});
    }
    return layers.length ? {layers}:null;
  }catch{return null}
}

export function drawVectorLogo(doc:jsPDF,logo:VectorLogo,alias:string,used:Set<string>,x:number,y:number,size:number){
  // jsPDF exposes setPrecision at runtime but omits it from its published types.
  const precise = doc as jsPDF & { setPrecision(digits: number): void };
  precise.setPrecision(6);
  try{
    doc.advancedAPI(pdf=>{
      if(!used.has(alias)){
        pdf.beginFormObject(0,0,1000,1000,pdf.unitMatrix);
        for(const {segments,evenOdd,rgb} of logo.layers){
          pdf.setFillColor(...rgb);
          pdf.path(segments);
          if(evenOdd)pdf.fillEvenOdd();else pdf.fill();
        }
        pdf.endFormObject(alias);
        used.add(alias);
      }
      pdf.doFormObject(alias,pdf.Matrix(size/1000,0,0,size/1000,x,y));
    });
  }finally{ precise.setPrecision(2) }
}
