import fs from 'node:fs';
const labels={en:'Evaluate documents',tr:'Belgeleri değerlendir',ar:'تقييم المستندات',bn:'নথি মূল্যায়ন করুন',es:'Evaluar documentos',fa:'ارزیابی مدارک',fr:'Évaluer les documents',hi:'दस्तावेज़ों का मूल्यांकन करें',id:'Evaluasi dokumen',it:'Valuta documenti',kk:'Құжаттарды бағалау',ko:'서류 평가',ky:'Документтерди баалоо',ne:'कागजात मूल्याङ्कन गर्नुहोस्',pt:'Avaliar documentos',ru:'Оценить документы',tg:'Арзёбии ҳуҷҷатҳо',tk:'Resminamalara baha ber',uk:'Оцінити документи',ur:'دستاویزات کا جائزہ لیں',uz:'Hujjatlarni baholash',vi:'Đánh giá hồ sơ',zh:'评估文件'};
const dir=new URL('../src/lib/i18n/translations/',import.meta.url);
const files=fs.readdirSync(dir).filter(f=>f.endsWith('.json'));
if(files.length!==Object.keys(labels).length)throw Error('Locale denominator changed');
for(const file of files){const lang=file.slice(0,-5);if(!labels[lang])throw Error('Unknown locale');const path=new URL(file,dir),data=JSON.parse(fs.readFileSync(path,'utf8'));data.visaPortal.reviewDocuments=labels[lang];fs.writeFileSync(path,JSON.stringify(data,null,2)+'\n');}
