import type { StudentMatchingProfile } from "./StudentMatchingOnboarding";

export type Tuition = { amount:number; currency:string; frequency:string|null; verified:boolean; isFrom:boolean };
export type ProgramMatch = {
  id:number; name:string; universityName:string; universityId:number; country:string; countryCode?:string|null;
  city?:string|null; degree?:string|null; language?:string|null; field?:string|null;
  universityType?:string|null; logo?:string|null; intakes?:string|null; duration?:string|null;
  fee?:number|null; currency?:string|null; feeType?:string|null; tuition?:Tuition|null;
  requiredEducationLevel?:string|null; minGradeValue?:number|null; gradeScale?:string|null;
  languageRequirements?:Array<{test:string;overall:number}>|null;
  status:"compatible"|"review_required"; academicStatus?:"met"|"not_met"|"review_required";
};
export type ProgramDetails = {
  id:number; description?:string|null; requirements?:string|null; duration?:string|null; intakes?:string|null;
  tuition?:Tuition|null; logo?:string|null; universityType?:string|null; scholarship?:number|null;
  applicationFee?:number|null; enrollmentFee?:number|null; depositFee?:number|null; languageFee?:number|null;
  serviceFees?:Pick<Tuition,"amount"|"currency"|"frequency">[];
};
export type Preview = {
  selected:ProgramMatch;
  assessment:{academicStatus:string; decision:string; reasons:{code:string;outcome:string}[]};
  alternatives:{program:ProgramMatch;location:"same_city"|"same_country";priceComparison:"comparable"|"separate"}[];
};
type Institution = {id:number;name:string;country:string;code:string|null};
type FacetRow = {universityId:number;language:string|null;field:string|null;count:number};
export type MatchResponse = {
  programs:ProgramMatch[];
  facets?:{rows:FacetRow[];universities:Institution[];currencies:string[];partial:boolean};
  preview?:{body:Preview}|null;details?:ProgramDetails;
  meta:{truncated:boolean;nextOffset?:number;alternativeSearchLimited?:boolean};
};
export type Filters = {
  query:string; language:string; field:string; countries:string[]; university:string;
  min:string; max:string; currency:string; sort:"university"|"program";
};
export const emptyFilters:Filters = {
  query:"", language:"", field:"", countries:[], university:"", min:"", max:"", currency:"", sort:"university",
};
export function term(value?:string|null) {
  return (value ?? "").trim().replace(/\s+/g," ");
}
const key = (value?:string|null)=>term(value).toLowerCase();
const languages = (value?:string|null)=>term(value).split(/[,;/+&|]/).map(term).filter(Boolean);
const compare = (a:string,b:string)=>a.localeCompare(b);
export function hasPrice(f:Filters) {return !!(f.min || f.max || f.currency);}
export function invalidPrice(f:Filters) {
  return hasPrice(f) && (!f.currency || [f.min,f.max].some(v=>v && (!Number.isFinite(+v)||+v<0||+v>100_000_000))
    || !!(f.min && f.max && +f.min>+f.max));
}
export function filterCount(f:Filters) {
  return f.countries.length+[term(f.query),f.language,f.field,f.university,hasPrice(f)].filter(Boolean).length;
}

export function browseParams(profile:StudentMatchingProfile,f:Filters,offset=0) {
  return {...profile, preferredCountryCodes:f.countries, preferredFields:[], selectedProgramId:undefined,
    browseLanguage:f.language||undefined, browseSearch:term(f.query)||undefined,
    cards:{offset, sort:f.sort, universityId:Number(f.university)||undefined, field:f.field||undefined,
      tuition:hasPrice(f)?{currency:f.currency,min:f.min?Number(f.min):undefined,max:f.max?Number(f.max):undefined}:undefined}};
}

export async function requestPrograms(body:unknown,signal:AbortSignal) {
  const base = import.meta.env.BASE_URL?.replace(/\/$/, "") || "";
  const response=await fetch(base+"/api/public/student-registration/matches",{
    method:"POST",signal,headers:{"Content-Type":"application/json"},body:JSON.stringify(body),
  });
  if(!response.ok) throw new Error("MATCH_UNAVAILABLE");
  const data:MatchResponse=await response.json();
  if(!Array.isArray(data.programs)||!data.meta) throw new Error("INVALID_MATCHES");
  return data;
}

// A complete result can be explored locally without another round trip. On a
// partial result, the same filters are sent together and applied before paging.
export function filterPrograms(programs:ProgramMatch[],f:Filters) {
  const searchKey=(s:string)=>key(s).normalize("NFKD").replace(/\p{M}/gu,"").replace(/ı/g,"i");
  const words=searchKey(f.query).split(" ").filter(Boolean);
  return programs.filter(p=>
    (!f.countries.length || f.countries.includes(p.countryCode??"")) &&
    (!f.language || languages(p.language).some(l=>key(l)===key(f.language))) &&
    (!f.field || key(p.field)===key(f.field)) &&
    (!f.university || +f.university===p.universityId) &&
    (!hasPrice(f) || !!p.tuition && p.tuition.currency===f.currency &&
      (!f.min||p.tuition.amount>=+f.min) && (!f.max||p.tuition.amount<=+f.max)) &&
    words.every(w=>searchKey(p.name+" "+p.universityName).includes(w))
  ).sort((a,b)=>(f.sort==="university" ? compare(a.universityName,b.universityName):0) || compare(a.name,b.name) || a.id-b.id);
}

// Facets belong to the original eligibility scope, not to the current page.
// Each control ignores its own value, so the user can switch it in one step.
export function filterOptions(base:MatchResponse,f:Filters) {
  const schools=new Map<number,Institution>((base.facets?.universities ?? []).map(u=>[u.id,u]));
  const rows=base.facets?.rows.slice()??[];
  const currencies=new Set(base.facets?.currencies??[]);
  for(const p of base.programs) {
    if(p.tuition) currencies.add(p.tuition.currency);
    if(base.facets && !base.facets.partial) continue;
    const id=p.universityId??-p.id;
    schools.set(id,{id,name:p.universityName,country:p.country,code:p.countryCode??null});
    if(!base.facets || !rows.some(row=>row.universityId===id && row.language===p.language && row.field===p.field))
      rows.push({universityId:id,language:p.language??null,field:p.field??null,count:1});
  }
  const languageNames=new Map<string,string>(), fields=new Map<string,string>();
  const countries=new Map<string,{code:string;name:string;count:number}>();
  const available=new Set<number>();
  let count=0;
  for(const row of rows){
    const u=schools.get(row.universityId);
    if(!u) continue;
    const choices=languages(row.language);
    const langOk=!f.language || choices.some(l=>key(l)===key(f.language));
    const fieldOk=!f.field || key(row.field)===key(f.field);
    const countryOk=!f.countries.length || f.countries.includes(u.code??"");
    const schoolOk=!f.university || +f.university===u.id;
    if(countryOk && schoolOk && fieldOk) for(const value of choices) languageNames.set(key(value),value);
    if(countryOk && schoolOk && langOk && term(row.field)) fields.set(key(row.field),term(row.field));
    if(!langOk || !fieldOk) continue;
    if(countryOk) available.add(u.id);
    if(!schoolOk) continue;
    if(u.code) {
      const country=countries.get(u.code)??{code:u.code,name:u.country,count:0};
      country.count+=row.count;
      countries.set(u.code,country);
    }
    if(countryOk) count+=row.count;
  }
  if(f.field) fields.set(key(f.field),f.field);
  if(f.language) languageNames.set(key(f.language),f.language);
  const ordered=(a:{name:string},b:{name:string})=>compare(a.name,b.name);
  return {languages:[...languageNames.values()].sort(compare), fields:[...fields.values()].sort(compare),
    countries:[...countries.values()].sort(ordered),
    schools:[...schools.values()].filter(u=>u.id>0 && (available.has(u.id)||u.id===+f.university)).sort(ordered),
    currencies:[...currencies].sort(), count:base.facets && !base.facets.partial && !term(f.query) && !hasPrice(f)?count:null};
}
