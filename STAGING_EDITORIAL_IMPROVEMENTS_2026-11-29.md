# Sürdürülebilir editoryal geliştirme

Kapsam yalnız staging; mevcut açık işler korunur. Gerçek uzman/başarı/arama görünürlüğü uydurulmaz. Yeni migration, production Apply, gerçek mesaj yok.

1. Beş içerik türünde farklı öğrenci soruları ve karar desteği; iddia ile kaynak kapsamının, tarihli bilgi ile mevcut dönemin ayrılması. Katalog akademik envanterin otoritesi olmaya devam eder.
2. Bloglarda semantik bölüm menüsü ve yayındaki içerikten indirilebilir CSV çalışma tablosu. Mevcut tablo/listelerden türet; yeni kabul koşulu icat etme. Formül enjeksiyonu ve yayın/dil sınırları korunur.
3. SSR gövdesindeki mevcut düz-metin indirgemesini güvenli semantik HTML ile değiştir; başlık/tablo/bağlantılar JS öncesi de erişilebilir olsun. React ile aynı bölüm kimlikleri ve dil etiketleri.
4. Başarılı kaynak okumalarının gerçek zaman/hash metadatası; bu bir doğrulayan uzman veya resmî güncellik teyidi değildir. İngilizce kaynak metin değişimini çeviri sürümlerinden ayırt et; eski kayıtları doğrulanmış gibi damgalama.
5. Ortak grafikte her aday için yeniden doğrusal kimlik araması yerine Map kullanma; fail-closed kapasite/yayın/dil sınırlarını koruma. Yeni bağlantı yığma veya alakasız kurum ekleme yok. DB indeks/pagination geçişi bu değişikliğin parçası değildir; 2000+2000 hard bütçesi korunur.
6. Odaklı güvenlik/render/CSV/çeviri testleri, API/UI typecheck, i18n ve build. Guarded staging deploy; gerçek UI ve HTTP kabulü. Sonuç ve kalanlar bu dosyaya yazılır.

## Yerel sonuç

Kod `236065ff`. 19 odaklı test PASS; API ve frontend TypeScript PASS. Yeni UI metinleri ortak23dil sözlüğünde. Yeni sourceEvidence yalnız gerçekten başarılı okumanın UTC zamanı ve okunan metnin SHA-256 değeridir; uzman doğrulaması veya kaynağın yürürlük garantisi değildir. Eski kaynaklar geri dönük teyit edilmiş gibi damgalanmaz.

Çeviri sürümü, kaynak title/body/excerpt/meta ve editoryal soru/özet/kaynak alanlarının hash'ine bağlanır. İngilizce değişirken dokunulmamış çeviri eski hash'i korur. İlk kez düzenlenen çeviri o anki kaynak sürümüne bağlanır; eski kayıtlarda durum unknown'dır. Kaydetmek uzman incelemesi sayılmaz. Admin stale uyarısı verir; kullanıcı çevirileri otomatik gizlenmez veya silinmez.

Çalışma tablosu yeni zorunlu belge/başvuru koşulu icat etmez; ilk yararlı yayın tablosunu, tablo yoksa3+öğeli listesini indirir. CSV Unicode BOM, quote escaping ve formül enjeksiyonu koruması içerir. Bölüm kimlikleri SSR/React ortak ve tekildir. İndirme yayımdaki doğru-dil makale üzerinden çözülür; boş/draft/withdrawn hedefte dosya verilmez. Dosya no-store/noindex'tir.

Staging integration/health/UI kabulü aşağıya eklenecek. Mevcut bloglar ortak okuma/HTML araçlarını otomatik alır; yeni AI kuralları eski bütün gövdeleri yeniden yazmaz. Sıralama, uzman onayı ve gerçek AI alıntılanma ölçümü iddia edilmez.

## Staging kabulü

29 Kasım: integration `b874219b7b28ab100445f9b76c739c1dfec9069a` ardından staging Vistara düzenini koruyan frontend düzeltmesi `d96fe6ad3ad4f147d271f58b72c7089cd077aece` yayımlandı. Son release `staging-20261129T081013Z-d96fe6ad3ad4`, image `findandstudy-staging-app:editorial-d96fe6ad`. Guarded deploy exit0; exact public health/dbConnected true. Nonroot/read-only, kapalı gerçek gönderimler ve değişmeyen DB-container kontrolü deploy kapısında PASS. Migration yok.

İlk birleştirmede GuideDetail tasarım çatışmasının çözümü frontend araçlarını taşımamıştı; gerçek UI kontrolü bunu yakaladı. Ayrı adayda düzeltildi; yeniden API/UI typecheck, frontend190test+i18n/build/bundle ve19odaklı test geçti. Son gerçek UI:7başlık kimliği, bölüm menüsü, tekH1, overflowyok; menü tıklaması #guide-section-3 hedefine112px üst marjla ulaştı. İndirme bağlantısından `C:/Users/Find And Study/Downloads/study-worksheet-7-en.csv` gerçekten indirildi.11satır/3sütun, başlık ve ilk kayıtlar dosyadan okundu.

HTTP: ilk HTML'de bölüm menüsü, tablo başlıkları ve çalışma tablosu bağlantısı mevcut. CSV200; taslak404, geçersiz dil400, anonymous editorial-health401. Bu alanlar mevcut yayımlanmış ID7'de otomatik çalışır.

UI Create with AI ile ID8 alt kategori seçilerek üretildi: `Build an Application Document Checklist Without Mixing Requirements`. Kaynak URL'si gerçek okul How to Apply sayfası; özel ek editorial direction kullanılmadı. Kaynak kapsamını ayıran tablo,3konuya özelFAQ,SEO/social ve1gerçek sourceEvidence (UTC timestamp+64karakter SHA-256) oluştu. Admin UI `Source retrieved: 11/29/2026` gösterdi. ID8 taslak kaldı; mevcut ID3/4/7 yayını korundu.

Feature kodu236065ff origin'e push edildi. Son staging-layout uyarlamasıd96fe6ad sunucudaki Git'te kayıtlıdır; integration branch push'u terminal giriş yüzeyi0genişliğe düştüğü için doğrulanamadı. Production Apply, gerçek kişi/mesaj/imza veya migration etkisi yok.

Kalan gerçek sınırlar: grafik DB okuyucusunun2000+2000hard bütçesi devam eder; Map iyileştirmesi DB indeksleme sertifikası değildir. Kaynaklar periyodik otomatik yeniden taranmaz; okuma kaydı yalnız üretim anını ispatlar. Eski tüm içerikler/çeviriler yeniden üretilmedi. Search Console/gerçek Google veya diğer AI görünürlüğü ölçülmedi. Bağımsız uzman incelemesi uydurulmadı.
