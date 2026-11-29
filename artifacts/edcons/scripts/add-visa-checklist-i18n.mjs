import fs from 'node:fs';
const names={en:'Document checklist',tr:'Belge kontrol listesi',ar:'قائمة التحقق من المستندات',bn:'নথির যাচাইতালিকা',es:'Lista de documentos',fa:'فهرست بررسی مدارک',fr:'Liste de contrôle des documents',hi:'दस्तावेज़ जाँच सूची',id:'Daftar periksa dokumen',it:'Lista di controllo dei documenti',kk:'Құжаттарды тексеру тізімі',ko:'서류 확인 목록',ky:'Документтерди текшерүү тизмеси',ne:'कागजात जाँचसूची',pt:'Lista de verificação de documentos',ru:'Контрольный список документов',tg:'Рӯйхати санҷиши ҳуҷҷатҳо',tk:'Resminamalary barlamak sanawy',uk:'Контрольний список документів',ur:'دستاویزات کی جانچ کی فہرست',uz:'Hujjatlarni tekshirish roʻyxati',vi:'Danh sách kiểm tra hồ sơ',zh:'材料核对清单'};
const dir=new URL('../src/lib/i18n/translations/',import.meta.url);
const shared=new URL('../../../lib/api-zod/src/visaWorkflowLabels.ts',import.meta.url);
const old=fs.readFileSync(shared,'utf8');const labels=JSON.parse(old.slice(old.indexOf('={')+1).trim().replace(/;$/,''));
const locales=fs.readdirSync(dir).filter(f=>f.endsWith('.json'));
if(locales.length!==Object.keys(names).length)throw Error('Locale denominator changed');
for(const file of locales){const lang=file.replace('.json','');if(!names[lang]||!labels[lang])throw Error(lang);const path=new URL(file,dir),data=JSON.parse(fs.readFileSync(path,'utf8'));data.visaWorkflow.checklist=names[lang];labels[lang].checklist=names[lang];fs.writeFileSync(path,JSON.stringify(data,null,2)+'\n');}
fs.writeFileSync(shared,old.slice(0,old.indexOf('={')+1)+JSON.stringify(labels,null,2)+';\n');
