import { z } from "zod/v4";

export const contentReferenceSchema = z.object({ kind: z.enum(["article", "destination", "city", "university", "program"]), id: z.number().int().positive().max(2147483647) });
export type ContentReference = z.infer<typeof contentReferenceSchema>;
export type ContentLink = ContentReference & { title: string; canonicalPath: string };
export type ContentNode = ContentLink & { locale: string; keywords?: string; country?: string; city?: string; universityId?: number; references?: ContentReference[]; excluded?: ContentReference[]; automatic?: boolean };
export const contentKey = (ref: ContentReference) => `${ref.kind}:${ref.id}`;
const normalize = (v: string) => v.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase().replace(/ı/g, "i");
const stop = new Set("the a an and or of to in for with how what when where your our this that without important details university universities program programmes programme programs study studying international student students guide requirements entry admission application applications compare comparison en de la le les des et un une pour ve bir ile icin bu ilgili universite programi ogrenci".split(" "));
export function contentTerms(text: string): string[] {
  return [...new Set(normalize(text).match(/[\p{L}\p{N}]{3,}/gu) ?? [])].filter(t => !stop.has(t)).slice(0, 40);
}
export function safeContentPath(path: string, locale: string): boolean {
  return /^\/[a-z]{2,3}\/(?:guides|countries|destinations|cities|universities|programs)\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(path) && path.startsWith(`/${locale}/`);
}
/** Pure selection: never manufacture targets, names or translations. */
export function selectContentLinks(source: ContentNode, candidates: readonly ContentNode[], limit = 6): ContentLink[] {
  if (source.automatic === false && !source.references?.length) return [];
  const refs = new Set((source.references ?? []).map(contentKey));
  const excluded = new Set((source.excluded ?? []).map(contentKey));
  const terms = new Set(contentTerms(source.title + " " + (source.keywords ?? "")));
  const byKey=new Map(candidates.map(node=>[contentKey(node),node]));
  const scored = candidates.flatMap(target => {
    const key = contentKey(target);
    if (key === contentKey(source) || excluded.has(key) || target.excluded?.some(ref=>contentKey(ref)===contentKey(source)) || target.locale !== source.locale || !safeContentPath(target.canonicalPath, source.locale) || !target.title.trim()) return [];
    let score = refs.has(key) ? 120 : 0;
    if (!score && source.automatic !== false) {
      if (target.references?.some(r => contentKey(r) === contentKey(source))) score = 110;
      const parentOf=(parent:ContentNode,child:ContentNode)=>{
        if(parent.kind==='university')return child.kind==='program'&&child.universityId===parent.id;
        const country=!!parent.country&&!!child.country&&normalize(parent.country)===normalize(child.country);
        if(parent.kind==='city')return country&&!!parent.city&&!!child.city&&normalize(parent.city)===normalize(child.city)&&['program','university'].includes(child.kind);
        return parent.kind==='destination'&&country&&['city','university','program'].includes(child.kind);
      };
      // A guide about a real programme also belongs to its actual institution,
      // city and country. This never expands an institution into all its programmes.
      if(!score&&source.kind==='article'&&source.references?.some(ref=>{const child=byKey.get(contentKey(ref));return child&&parentOf(target,child);}))score=85;
      if(!score&&target.kind==='article'&&target.references?.some(ref=>{const child=byKey.get(contentKey(ref));return child&&parentOf(source,child);}))score=85;
      // Catalogue relationships, not generic keyword matches, connect catalogue pages.
      const sameCountry = !!source.country && !!target.country && normalize(source.country) === normalize(target.country);
      const sameCity = sameCountry && !!source.city && !!target.city && normalize(source.city) === normalize(target.city);
      if (source.kind !== "article" && target.kind !== "article") {
        if (source.kind === "program" && target.kind === "university" && source.universityId === target.id) score = 100;
        else if (source.kind === "university" && target.kind === "program" && target.universityId === source.id) score = 95;
        else if (sameCity && (source.kind === "city" || target.kind === "city")) score = 90;
        else if (sameCountry && (source.kind === "destination" || target.kind === "destination")) score = 80;
      } else if (!score) {
        // A named place/institution must be explicitly present, or two meaningful topic terms match.
        const article = source.kind === "article" ? source : target;
        const entity = source.kind === "article" ? target : source;
        const articleText = normalize(article.title + " " + (article.keywords ?? ""));
        if (entity.kind !== "article" && normalize(entity.title).length >= 5 && articleText.includes(normalize(entity.title))) score = 75;
        else if (entity.kind === "article") {
          const overlap = contentTerms(target.title + " " + (target.keywords ?? "")).filter(t => terms.has(t)).length;
          if (overlap >= 2) score = 40 + overlap;
        }
      }
    }
    return score ? [{ target, score }] : [];
  }).sort((a,b) => b.score - a.score || contentKey(a.target).localeCompare(contentKey(b.target)));
  const seenKinds=new Set<string>();
  const first=scored.filter(({target})=>{if(seenKinds.has(target.kind))return false;seenKinds.add(target.kind);return true;});
  const ordered=[...scored.filter(item=>item.score>=110),...first,...scored];
  const seen = new Set<string>(); const perKind = new Map<string,number>();
  return ordered.flatMap(({target,score}) => {
    if (seen.has(target.canonicalPath) || ((perKind.get(target.kind) ?? 0) >= 3 && score < 110)) return [];
    seen.add(target.canonicalPath); perKind.set(target.kind,(perKind.get(target.kind) ?? 0)+1);
    return [{kind:target.kind,id:target.id,title:target.title,canonicalPath:target.canonicalPath}];
  }).slice(0,Math.max(0,Math.min(8,limit)));
}

export const contentNetworkTitles: Record<string,string> = {
  en:"Explore related content",tr:"İlgili içerikleri keşfedin",ar:"استكشف المحتوى ذي الصلة",fr:"Explorer les contenus associés",ru:"Изучите связанные материалы",fa:"مطالب مرتبط را بررسی کنید",zh:"探索相关内容",hi:"संबंधित सामग्री देखें",es:"Explora contenido relacionado",id:"Jelajahi konten terkait",ur:"متعلقہ مواد دیکھیں",tk:"Baglanyşykly mazmuny öwreniň",ky:"Тиешелүү материалдарды караңыз",kk:"Қатысты материалдарды қараңыз",uz:"Tegishli materiallarni ko‘ring",tg:"Маводи алоқамандро омӯзед",bn:"সম্পর্কিত বিষয়বস্তু দেখুন",pt:"Explore conteúdos relacionados",ne:"सम्बन्धित सामग्री हेर्नुहोस्",vi:"Khám phá nội dung liên quan",ko:"관련 콘텐츠 살펴보기",uk:"Перегляньте пов’язані матеріали",it:"Esplora i contenuti correlati"
};
