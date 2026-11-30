import fs from 'node:fs';
const labels={
en:['Report history','Latest report','Documents provided','Documents to add','Showing the latest report’s checklist. Sources must be reviewed before a new assessment.','Consent recorded'],
tr:['Rapor geçmişi','En son rapor','Yüklenmiş belgeler','Eklenecek belgeler','Son raporun kontrol listesi gösteriliyor. Yeni değerlendirme öncesi kaynaklar gözden geçirilmelidir.','Rıza kaydedildi'],
ar:['سجل التقارير','أحدث تقرير','المستندات المقدمة','مستندات للإضافة','تظهر قائمة أحدث تقرير. يجب مراجعة المصادر قبل تقييم جديد.','تم تسجيل الموافقة'],
bn:['প্রতিবেদনের ইতিহাস','সর্বশেষ প্রতিবেদন','জমা দেওয়া নথি','যোগ করার নথি','সর্বশেষ প্রতিবেদনের তালিকা দেখানো হচ্ছে। নতুন মূল্যায়নের আগে উৎস পর্যালোচনা প্রয়োজন।','সম্মতি নথিভুক্ত'],
es:['Historial de informes','Informe más reciente','Documentos aportados','Documentos por añadir','Se muestra la lista del último informe. Revise las fuentes antes de una nueva evaluación.','Consentimiento registrado'],
fa:['تاریخچه گزارش‌ها','آخرین گزارش','مدارک ارائه‌شده','مدارک موردنیاز برای افزودن','فهرست آخرین گزارش نمایش داده می‌شود. پیش از ارزیابی جدید منابع باید بازبینی شوند.','رضایت ثبت شد'],
fr:['Historique des rapports','Dernier rapport','Documents fournis','Documents à ajouter','La liste du dernier rapport est affichée. Les sources doivent être revues avant une nouvelle évaluation.','Consentement enregistré'],
hi:['रिपोर्ट इतिहास','नवीनतम रिपोर्ट','जमा किए गए दस्तावेज़','जोड़ने के लिए दस्तावेज़','नवीनतम रिपोर्ट की सूची दिखाई गई है। नए मूल्यांकन से पहले स्रोतों की समीक्षा आवश्यक है।','सहमति दर्ज'],
id:['Riwayat laporan','Laporan terbaru','Dokumen tersedia','Dokumen untuk ditambahkan','Daftar laporan terbaru ditampilkan. Sumber harus ditinjau sebelum penilaian baru.','Persetujuan dicatat'],
it:['Cronologia dei rapporti','Ultimo rapporto','Documenti forniti','Documenti da aggiungere','È mostrata la lista dell’ultimo rapporto. Le fonti vanno riviste prima di una nuova valutazione.','Consenso registrato'],
kk:['Есептер тарихы','Соңғы есеп','Ұсынылған құжаттар','Қосылатын құжаттар','Соңғы есептің тізімі көрсетілген. Жаңа бағалау алдында дереккөздер тексерілуі тиіс.','Келісім тіркелді'],
ko:['보고서 기록','최신 보고서','제출된 서류','추가할 서류','최신 보고서의 목록입니다. 새 평가 전에 출처를 검토해야 합니다.','동의 기록됨'],
ky:['Отчёттор тарыхы','Акыркы отчёт','Берилген документтер','Кошулуучу документтер','Акыркы отчёттун тизмеси көрсөтүлүүдө. Жаңы баалоодон мурун булактар текшерилиши керек.','Макулдук катталды'],
ne:['प्रतिवेदन इतिहास','पछिल्लो प्रतिवेदन','पेश गरिएका कागजात','थप्नुपर्ने कागजात','पछिल्लो प्रतिवेदनको सूची देखाइएको छ। नयाँ मूल्याङ्कनअघि स्रोत समीक्षा आवश्यक छ।','सहमति दर्ता भयो'],
pt:['Histórico de relatórios','Relatório mais recente','Documentos fornecidos','Documentos a adicionar','É apresentada a lista do último relatório. As fontes devem ser revistas antes de uma nova avaliação.','Consentimento registado'],
ru:['История отчётов','Последний отчёт','Предоставленные документы','Документы для добавления','Показан список последнего отчёта. Перед новой оценкой необходимо проверить источники.','Согласие зарегистрировано'],
tg:['Таърихи ҳисоботҳо','Ҳисоботи охирин','Ҳуҷҷатҳои пешниҳодшуда','Ҳуҷҷатҳои иловагӣ','Рӯйхати ҳисоботи охирин нишон дода шудааст. Пеш аз арзёбии нав манбаъҳо бояд санҷида шаванд.','Розигӣ сабт шуд'],
tk:['Hasabatlaryň taryhy','Iň soňky hasabat','Berlen resminamalar','Goşulmaly resminamalar','Soňky hasabatyň sanawy görkezilýär. Täze baha bermezden öň çeşmeler barlanmalydyr.','Razylyk hasaba alyndy'],
uk:['Історія звітів','Останній звіт','Надані документи','Документи для додавання','Показано перелік останнього звіту. Перед новим оцінюванням слід перевірити джерела.','Згоду зареєстровано'],
ur:['رپورٹس کی تاریخ','تازہ ترین رپورٹ','جمع شدہ دستاویزات','شامل کی جانے والی دستاویزات','تازہ رپورٹ کی فہرست دکھائی گئی ہے۔ نئے جائزے سے پہلے ذرائع کی جانچ ضروری ہے۔','رضامندی درج'],
uz:['Hisobotlar tarixi','Eng soʻnggi hisobot','Taqdim etilgan hujjatlar','Qoʻshiladigan hujjatlar','Oxirgi hisobot roʻyxati koʻrsatilmoqda. Yangi baholashdan oldin manbalar tekshirilishi kerak.','Rozilik qayd etildi'],
vi:['Lịch sử báo cáo','Báo cáo mới nhất','Tài liệu đã cung cấp','Tài liệu cần bổ sung','Đang hiển thị danh sách của báo cáo mới nhất. Cần rà soát nguồn trước khi đánh giá mới.','Đã ghi nhận đồng ý'],
zh:['报告历史','最新报告','已提供材料','待补充材料','当前显示最新报告的清单。重新评估前必须审核来源。','同意已记录']};
const keys=['reports','latest','provided','missing','historicalChecklist','consentRecorded'];
const dir=new URL('../src/lib/i18n/translations/',import.meta.url);
const files=fs.readdirSync(dir).filter(f=>f.endsWith('.json'));
if(files.length!==Object.keys(labels).length||files.some(f=>!labels[f.slice(0,-5)]))throw Error('Locale denominator changed');
for(const file of files){const path=new URL(file,dir),data=JSON.parse(fs.readFileSync(path,'utf8'));data.visaPortal=Object.fromEntries(keys.map((k,i)=>[k,labels[file.slice(0,-5)][i]]));fs.writeFileSync(path,JSON.stringify(data,null,2)+'\n');}
