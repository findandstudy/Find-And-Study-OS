import fs from "node:fs";
const copy={
 en:["Delivery history","Popup alerts","Recorded","Sending","Sent","Queued","Blocked","Failed","Unknown outcome","Simulation"],
 tr:["Teslimat geçmişi","Anlık uyarılar","Kaydedildi","Gönderiliyor","Gönderildi","Kuyrukta","Engellendi","Başarısız","Sonuç belirsiz","Simülasyon"],
 ar:["سجل التسليم","تنبيهات منبثقة","تم التسجيل","جارٍ الإرسال","تم الإرسال","في قائمة الانتظار","محظور","فشل","النتيجة غير معروفة","محاكاة"],
 fa:["تاریخچه تحویل","هشدارهای بازشو","ثبت شد","در حال ارسال","ارسال شد","در صف","مسدود شد","ناموفق","نتیجه نامشخص","شبیه‌سازی"],
 ur:["ترسیل کی تاریخ","پاپ اپ اطلاعات","محفوظ ہوگیا","بھیجا جا رہا ہے","بھیج دیا گیا","قطار میں","روک دیا گیا","ناکام","نتیجہ نامعلوم","نقلی آزمائش"],
 fr:["Historique de livraison","Alertes contextuelles","Enregistré","Envoi en cours","Envoyé","En attente","Bloqué","Échec","Résultat inconnu","Simulation"],
 es:["Historial de entrega","Avisos emergentes","Registrado","Enviando","Enviado","En cola","Bloqueado","Fallido","Resultado desconocido","Simulación"],
 pt:["Histórico de entrega","Alertas pop-up","Registado","A enviar","Enviado","Em fila","Bloqueado","Falhou","Resultado desconhecido","Simulação"],
 it:["Cronologia delle consegne","Avvisi a comparsa","Registrato","Invio in corso","Inviato","In coda","Bloccato","Non riuscito","Esito sconosciuto","Simulazione"],
 ru:["История доставки","Всплывающие уведомления","Записано","Отправляется","Отправлено","В очереди","Заблокировано","Ошибка","Результат неизвестен","Симуляция"],
 zh:["发送记录","弹出提醒","已记录","正在发送","已发送","排队中","已阻止","失败","结果未知","模拟"],
 hi:["वितरण इतिहास","पॉपअप सूचनाएँ","दर्ज किया गया","भेजा जा रहा है","भेज दिया गया","कतार में","अवरुद्ध","विफल","परिणाम अज्ञात","अनुकरण"],
 bn:["বিতরণের ইতিহাস","পপআপ সতর্কতা","নথিভুক্ত","পাঠানো হচ্ছে","পাঠানো হয়েছে","সারিতে","বাধাপ্রাপ্ত","ব্যর্থ","ফলাফল অজানা","সিমুলেশন"],
 id:["Riwayat pengiriman","Peringatan pop-up","Tercatat","Sedang dikirim","Terkirim","Dalam antrean","Diblokir","Gagal","Hasil tidak diketahui","Simulasi"],
 vi:["Lịch sử gửi","Thông báo bật lên","Đã ghi nhận","Đang gửi","Đã gửi","Đang xếp hàng","Bị chặn","Thất bại","Chưa rõ kết quả","Mô phỏng"],
 ko:["전송 기록","팝업 알림","기록됨","전송 중","전송됨","대기 중","차단됨","실패","결과 알 수 없음","시뮬레이션"],
 uk:["Історія доставки","Спливні сповіщення","Записано","Надсилається","Надіслано","У черзі","Заблоковано","Помилка","Результат невідомий","Симуляція"],
 ne:["वितरण इतिहास","पपअप सूचनाहरू","रेकर्ड गरियो","पठाइँदै छ","पठाइयो","लाममा","अवरुद्ध","असफल","नतिजा अज्ञात","अनुकरण"],
 tk:["Iberiş taryhy","Açylýan duýduryşlar","Ýazyldy","Iberilýär","Iberildi","Nobatda","Bloklandy","Şowsuz","Netije näbelli","Simulýasiýa"],
 ky:["Жеткирүү тарыхы","Калкыма эскертмелер","Катталды","Жөнөтүлүүдө","Жөнөтүлдү","Кезекте","Бөгөттөлдү","Ийгиликсиз","Натыйжа белгисиз","Симуляция"],
 kk:["Жеткізу тарихы","Қалқымалы ескертулер","Тіркелді","Жіберілуде","Жіберілді","Кезекте","Бұғатталды","Сәтсіз","Нәтиже белгісіз","Симуляция"],
 uz:["Yetkazish tarixi","Qalqib chiquvchi bildirishnomalar","Qayd etildi","Yuborilmoqda","Yuborildi","Navbatda","Bloklandi","Muvaffaqiyatsiz","Natija noma’lum","Simulyatsiya"],
 tg:["Таърихи ирсол","Огоҳиҳои пайдошаванда","Сабт шуд","Ирсол мешавад","Ирсол шуд","Дар навбат","Масдуд шуд","Ноком","Натиҷа номаълум","Симулятсия"],
};
const keys=["history","popup","recorded","attempting","sent","queued","blocked","failed","unknown","simulated"];
for(const [locale,values] of Object.entries(copy)){
 const p=new URL(`../src/lib/i18n/translations/${locale}.json`,import.meta.url);
 const doc=JSON.parse(fs.readFileSync(p,"utf8"));doc.notificationDelivery=Object.fromEntries(keys.map((key,i)=>[key,values[i]]));fs.writeFileSync(p,JSON.stringify(doc,null,2)+"\n");
}
