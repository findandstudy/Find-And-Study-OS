export type GradeRule={schemaVersion:1;scale:number;min:number;max:number;step:number};
export type GradeOption={id:number;value:string;isActive:boolean;metadata:unknown};
export function gradeRule(raw:unknown):GradeRule|null {
  if(!raw||typeof raw!=="object")return null;
  const r=raw as GradeRule;
  if(r.schemaVersion!==1||!Number.isInteger(r.scale)||r.scale<1||r.scale>100||r.max!==r.scale||r.min<0||r.min>=r.max||![r.min,r.max,r.step].every(Number.isFinite)||r.step<0.01||r.step>r.max-r.min)return null;
  const count=(r.max-r.min)/r.step;
  return Math.abs(count-Math.round(count))<1e-7?r:null;
}
export function gradeScale(raw:unknown):number|null {
  if(typeof raw==="number")return Number.isFinite(raw)?raw:null;
  if(typeof raw!=="string"||!raw.trim())return null;
  const text=raw.trim().toLowerCase();
  if(["percentage","percent_100","percent"].includes(text))return 100;
  const numeric=text.replace(/^gpa_/,"");
  return /^\d+(?:\.0+)?$/.test(numeric)?Number(numeric):null;
}
export function splitGpa(raw:unknown,explicitScale?:unknown):{score:string;scale:number}|null {
  if(raw==null||raw==="")return null;
  const text=String(raw).trim(), match=text.match(/^(-?\d+(?:\.\d*)?)\s*\/\s*(\d+(?:\.0+)?)$/), pct=text.match(/^(-?\d+(?:\.\d*)?)\s*%$/);
  const supplied=gradeScale(explicitScale), scale=match?Number(match[2]):pct?100:supplied;
  if(scale==null||supplied!=null&&supplied!==scale)return null;
  return {score:match?match[1]:pct?pct[1]:text,scale};
}
export function validGpa(raw:unknown,options:GradeOption[],explicitScale?:unknown):boolean {
  if(raw==null||raw==="")return true;
  const parsed=splitGpa(raw,explicitScale);if(!parsed||!/^\d+(?:\.\d{1,2})?$/.test(parsed.score))return false;
  const option=options.find(o=>o.isActive&&gradeRule(o.metadata)?.scale===parsed.scale), rule=gradeRule(option?.metadata);
  if(!rule)return false;
  const n=Number(parsed.score),step=(n-rule.min)/rule.step;
  return n>=rule.min&&n<=rule.max&&Math.abs(step-Math.round(step))<1e-7;
}
export function invalidGpaPath(input:unknown,options:GradeOption[],previous?:unknown,path="",depth=0):string|null {
  if(depth>10)return "payload";
  if(!input||typeof input!=="object")return null;
  const row=input as Record<string,unknown>,old=previous&&typeof previous==="object"?previous as Record<string,unknown>:{};
  const scale=row.gpaScale??row.gradingSystem??row.gpaType, oldScale=old.gpaScale??old.gradingSystem??old.gpaType;
  for(const [scoreKey,scaleKey] of [["minGradeValue","gradeScale"],["defaultMinGradeValue","defaultGradeScale"]]){
    if(row[scoreKey]!=null&&!(row[scoreKey]===old[scoreKey]&&row[scaleKey]===old[scaleKey])&&!validGpa(row[scoreKey],options,row[scaleKey]))return path?path+"."+scoreKey:scoreKey;
  }
  if(row.gradeValue!=null||row.gradeScale!=null){
    if(!(row.gradeValue===old.gradeValue&&row.gradeScale===old.gradeScale)&&row.gradeValue!=null&&!validGpa(row.gradeValue,options,row.gradeScale))return path?path+".gradeValue":"gradeValue";
  }
  for(const [key,value] of Object.entries(row)){
    const here=path?path+"."+key:key;
    if(key==="gpa"||key==="eduGpa"){
      if(value===old[key]&&gradeScale(scale)===gradeScale(oldScale))continue;
      const before=splitGpa(old[key],oldScale),after=splitGpa(value,scale);
      if(before&&after&&before.scale===after.scale&&before.score===after.score)continue;
      if(!validGpa(value,options,scale))return here;
    }else if(value&&typeof value==="object"){
      let prior=old[key];
      if(Array.isArray(value)&&Array.isArray(prior)){const rows=prior;prior=value.map((r:any,i)=>r?.level?rows.find((o:any)=>o?.level===r.level):rows[i]);}
      const found=invalidGpaPath(value,options,prior,here,depth+1);if(found)return found;
    }
  }
  return null;
}
export const GRADE_DEFAULTS=[4,5,100].map(scale=>({value:`${scale}-point`,metadata:{schemaVersion:1 as const,scale,min:0,max:scale,step:0.01}}));
