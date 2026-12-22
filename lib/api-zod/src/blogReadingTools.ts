export const BLOG_NON_CHAPTER = [
  "aside", "blockquote", "cite", "details", "figure", "footer", "li", "nav", "table",
  "[hidden]", "[aria-hidden='true']", "[data-reading-card]", "[data-reading-cards]",
  ".blog-html-card", ".blog-html-grid", ".blog-html-timeline", ".blog-html-faq", ".blog-html-cta",
  ".priority-article-faq", ".priority-article-faq-item",
].join(", ");

const outlineLabel = (title: string) => title.trim().replace(/\s+/g, " ");
const outlineKey = (title: string) => outlineLabel(title).normalize("NFKC").toLowerCase();

export function blogChapterLinks(topics: ReadonlyArray<{ id: string; title: string }>, excludeTitles: readonly string[] = []) {
  const ids = new Set<string>();
  const titles = new Set(excludeTitles.map(outlineKey));
  const links: Array<{ id: string; title: string }> = [];
  for (const { id, title } of topics) {
    const key = outlineKey(title);
    if (!/^[\p{L}\p{N}_:.-]{1,120}$/u.test(id) || !key || ids.has(id) || titles.has(key)) continue;
    ids.add(id);
    titles.add(key);
    links.push({ id, title: outlineLabel(title) });
    if (links.length === 6) break;
  }
  return links.length >= 2 ? links : [];
}

/** Pure, bounded projection shared by server HTML, React and public downloads.
 * Operates on sanitized HTML; it never treats extracted text as markup. */
export function blogReadingTools(html: string, preserveHeadingIds = false) {
  const text = (value: string) => value.replace(/<[^>]*>/g, ' ').replace(/&(?:nbsp|amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, entity => {
    const named: Record<string,string> = {'&nbsp;':' ','&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'"};
    if (named[entity.toLowerCase()]) return named[entity.toLowerCase()]!;
    const code = entity.toLowerCase().startsWith('&#x') ? parseInt(entity.slice(3,-1),16) : parseInt(entity.slice(2,-1),10);
    return Number.isFinite(code) && code>0 && code<=0x10ffff && !(code>=0xd800 && code<=0xdfff) ? String.fromCodePoint(code) : ' ';
  }).replace(/\s+/g,' ').trim().slice(0,2000);
  const outline: Array<{id:string;title:string;level:number}> = [];
  const idAttribute = /\s+id\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
  const reservedIds = preserveHeadingIds
    ? new Set(Array.from(html.matchAll(new RegExp(idAttribute.source, "gi")), match => match[1] ?? match[2] ?? match[3]))
    : new Set<string>();
  const usedIds = new Set<string>();
  const body = html.slice(0,200000).replace(/<h([23])\b([^>]*)>([\s\S]*?)<\/h\1>/gi, (whole,level:string,attrs:string,content:string) => {
    const title=text(content);
    if(!title || outline.length>=40) return whole;
    const match = preserveHeadingIds ? attrs.match(idAttribute) : null;
    const previousId = match?.[1] ?? match?.[2] ?? match?.[3];
    let id = previousId && /^[\p{L}\p{N}_:.-]{1,120}$/u.test(previousId) && !usedIds.has(previousId) ? previousId : "";
    if (!id) {
      id = `guide-section-${outline.length + 1}`;
      while (reservedIds.has(id) || usedIds.has(id)) id += "-section";
    }
    usedIds.add(id);
    outline.push({id,title,level:Number(level)});
    return `<h${level}${attrs.replace(idAttribute, "")} id="${id}">${content}</h${level}>`;
  });
  // Export exactly the first useful comparison table, otherwise a concrete list.
  // No invented requirements/status columns or embedded personal data.
  let rows:string[][]=[];
  for(const table of body.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const tableRows=[...table[1]!.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].slice(0,100)
      .map(row=>[...row[1]!.matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].slice(0,12).map(cell=>text(cell[1]!))).filter(row=>row.some(Boolean));
    if(tableRows.length>=2 && tableRows[0]!.length>=2){rows=tableRows;break;}
  }
  if(!rows.length) for(const list of body.matchAll(/<(?:ol|ul)\b[^>]*>([\s\S]*?)<\/(?:ol|ul)>/gi)) {
    const items=[...list[1]!.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].slice(0,100).map(item=>[text(item[1]!)]).filter(row=>row[0]);
    if(items.length>=3){rows=items;break;}
  }
  // Excel/Sheets formula injection, including whitespace/control-character prefixes.
  const cell=(value:string)=>'"'+(/^[\s\u0000-\u001f]*[=+@-]/.test(value)?"'"+value:value).replace(/"/g,'""')+'"';
  const scrollableBody = body.replace(/<\/?table\b(?:"[^"]*"|'[^']*'|[^"'<>])*>/gi, tag =>
    tag.startsWith("</") ? `${tag}</div>` : `<div class="guide-table-scroll" tabindex="0">${tag}`,
  );
  return {body:scrollableBody,outline,rows,csv:rows.length?'\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n':null};
}

// Same supported languages as the public content network. No English fallback flash.
export const blogReadingLabels:Record<string,{contents:string;download:string;sourceSnapshot:string;translationStale:string}> = Object.fromEntries(Object.entries({
  en:['On this page','Download worksheet (CSV)','Source retrieved','Source content changed; update this translation.'],
  tr:['Bu sayfada','Çalışma tablosunu indir (CSV)','Kaynak okuma tarihi','Kaynak içerik değişti; bu çeviriyi güncelleyin.'],
  ar:['في هذه الصفحة','تنزيل ورقة العمل (CSV)','تاريخ جلب المصدر','تغير المحتوى الأصلي؛ حدّث هذه الترجمة.'],
  fr:['Sur cette page','Télécharger la fiche (CSV)','Source consultée','Le contenu source a changé ; actualisez cette traduction.'],
  ru:['На этой странице','Скачать рабочую таблицу (CSV)','Источник получен','Исходный текст изменён; обновите перевод.'],
  fa:['در این صفحه','دریافت کاربرگ (CSV)','تاریخ دریافت منبع','محتوای اصلی تغییر کرده است؛ ترجمه را به‌روز کنید.'],
  zh:['本页内容','下载工作表 (CSV)','来源获取日期','原文已更改，请更新此翻译。'],
  hi:['इस पृष्ठ पर','कार्यपत्रक डाउनलोड करें (CSV)','स्रोत प्राप्ति तिथि','मूल सामग्री बदल गई है; इस अनुवाद को अपडेट करें।'],
  es:['En esta página','Descargar hoja de trabajo (CSV)','Fuente consultada','El contenido original cambió; actualiza esta traducción.'],
  id:['Di halaman ini','Unduh lembar kerja (CSV)','Sumber diambil','Konten sumber berubah; perbarui terjemahan ini.'],
  ur:['اس صفحے پر','ورک شیٹ ڈاؤن لوڈ کریں (CSV)','ماخذ حاصل کرنے کی تاریخ','اصل مواد بدل گیا ہے؛ اس ترجمے کو اپ ڈیٹ کریں۔'],
  tk:['Bu sahypada','Iş tablisasyny ýükle (CSV)','Çeşmäniň alnan senesi','Asyl mazmun üýtgedi; terjimäni täzeläň.'],
  ky:['Бул баракта','Иш барагын жүктөө (CSV)','Булак алынган күн','Баштапкы мазмун өзгөрдү; котормону жаңыртыңыз.'],
  kk:['Осы бетте','Жұмыс кестесін жүктеу (CSV)','Дереккөз алынған күн','Бастапқы мәтін өзгерді; аударманы жаңартыңыз.'],
  uz:['Ushbu sahifada','Ish jadvalini yuklab olish (CSV)','Manba olingan sana','Asl mazmun oʻzgardi; tarjimani yangilang.'],
  tg:['Дар ин саҳифа','Боргирии ҷадвали корӣ (CSV)','Санаи гирифтани манбаъ','Матни аслӣ тағйир ёфт; тарҷумаро нав кунед.'],
  bn:['এই পৃষ্ঠায়','ওয়ার্কশিট ডাউনলোড করুন (CSV)','উৎস সংগ্রহের তারিখ','মূল বিষয়বস্তু বদলেছে; অনুবাদটি হালনাগাদ করুন।'],
  pt:['Nesta página','Baixar planilha (CSV)','Fonte consultada','O conteúdo original mudou; atualize esta tradução.'],
  ne:['यस पृष्ठमा','कार्यपत्र डाउनलोड गर्नुहोस् (CSV)','स्रोत प्राप्त मिति','मूल सामग्री परिवर्तन भयो; यो अनुवाद अद्यावधिक गर्नुहोस्।'],
  vi:['Trên trang này','Tải bảng làm việc (CSV)','Ngày truy xuất nguồn','Nội dung gốc đã thay đổi; hãy cập nhật bản dịch.'],
  ko:['페이지 목차','워크시트 다운로드 (CSV)','출처 조회 날짜','원문이 변경되었습니다. 번역을 업데이트하세요.'],
  uk:['На цій сторінці','Завантажити робочу таблицю (CSV)','Джерело отримано','Оригінальний текст змінено; оновіть переклад.'],
  it:['In questa pagina','Scarica il foglio di lavoro (CSV)','Fonte consultata','Il contenuto originale è cambiato; aggiorna la traduzione.'],
}).map(([locale,[contents,download,sourceSnapshot,translationStale]])=>[locale,{contents:contents!,download:download!,sourceSnapshot:sourceSnapshot!,translationStale:translationStale!}]));
