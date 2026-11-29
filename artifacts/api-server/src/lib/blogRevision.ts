import {createHash} from 'node:crypto';

type RevisionPost={title?:unknown;excerpt?:unknown;metaTitle?:unknown;metaDescription?:unknown;content?:unknown;translationsJson?:unknown};
const record=(value:unknown):Record<string,unknown>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{};
function stable(value:unknown):unknown {
  if(Array.isArray(value))return value.map(stable);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(record(value)).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>[k,stable(v)]));
  return value??null;
}
function textRevision(post:RevisionPost){
  const content=record(post.content),seo=record(content.seo);
  return stable({title:post.title,excerpt:post.excerpt,metaTitle:post.metaTitle,metaDescription:post.metaDescription,body:content.body,
    focusKeyword:seo.focusKeyword,relatedKeywords:seo.relatedKeywords,shortAnswer:seo.shortAnswer,faq:seo.faq,sourceUrls:seo.sourceUrls});
}
export function blogSourceRevision(post:RevisionPost):string{
  return createHash('sha256').update(JSON.stringify(textRevision(post))).digest('hex');
}
function translationCopy(raw:unknown){const value=record(raw);const editorial={...record(value.editorial)};delete editorial.translationSourceHash;return stable({...value,editorial});}
/** Only edited translations acquire a source revision. Unchanged/legacy text is
 * never silently labelled current when English changes. No review claim is made. */
export function stampBlogTranslations(previous:RevisionPost,next:RevisionPost,translations:unknown):Record<string,unknown>{
  const old=record(previous.translationsJson),hash=blogSourceRevision(next);
  return Object.fromEntries(Object.entries(record(translations)).map(([locale,raw])=>{
    const value=record(raw),prior=record(old[locale]);
    const changed=JSON.stringify(translationCopy(raw))!==JSON.stringify(translationCopy(prior));
    const editorial={...record(value.editorial)};
    delete editorial.translationSourceHash;
    const oldHash=record(prior.editorial).translationSourceHash;
    if(changed && typeof value.body==='string' && value.body.trim())editorial.translationSourceHash=hash;
    else if(typeof oldHash==='string'&&/^[a-f0-9]{64}$/.test(oldHash))editorial.translationSourceHash=oldHash;
    return [locale,{...value,editorial}];
  }));
}
export function blogTranslationFreshness(post:RevisionPost){
  const hash=blogSourceRevision(post);
  return Object.fromEntries(Object.entries(record(post.translationsJson)).map(([locale,raw])=>{
    const value=record(raw),sourceHash=record(value.editorial).translationSourceHash;
    return [locale,typeof value.body!=='string'||!value.body.trim()?'missing':typeof sourceHash!=='string'?'unknown':sourceHash===hash?'current':'stale'];
  }));
}
