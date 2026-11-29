# Kalıcı içerik kalitesi ve çapraz bağlantılar

Kapsam: yalnız staging. Mevcut sayfa tasarımları, yayın/onay, tenant ve dil sınırları korunur. Production, gerçek mesaj ve migration yok.

1. Blog AI üretiminde soru niyeti, özgün karşılaştırma/karar desteği, kısa giriş, iddia–kaynak eşleşmesi ve anlamlı sonraki adım kuralları. Gövde/FAQ/source tek kaynak kuralı korunur. Kaynak görseli otomatik kopyalanmaz; görsel yoksa özgün konu diyagramı kullanılır. Test kullanıcı adı kamuya yazar diye verilmez; editör gerçek yazar/kuruluş seçebilir.
2. Ortak typed içerik referansı: article/destination/city/university/program + sabit kayıt kimliği. Yalnız yapılandırılmış public scope, yayımlanmış ve geçerli aynı-dil hedefleri okunur. AI hedef URL uyduramaz. Katalog aile ilişkileri + açık içerik ilişkileri + konu uygunluğu; genel rehberlere rastgele kurum eklenmez. Sınırlı, tekil bağlantılar; boş sonuç gizlenir.
3. Blog editöründe ilişkileri seçme ve otomatik seçim desteği. Aynı ilişkiler ters yönde detay sayfalarının ilgili rehberlerini besler. Render anında güncel canonical hedef çözülür; kaldırılmış/taslak/eksik çeviri dışlanır.
4. Ortak SSR ve client bağlantı alanı beş türde; metin içinde yalnız açık, uygun hedefler. Tüm23dil için ortak etiketler. Güncel adaylar yayın değişimlerinde yeniden okunur; cache scope/dil sınırında.
5. Odaklı graph/yayın/dil/yetki/boş sonuç testleri, API/UI typecheck/build/i18n. Staging guarded deployment, UI'da yeni AI blog ve beş türün bağlantıları; kayıt ve gözlemlenen sınırlamalar bu dosyada güncellenir.

Bu çalışma otomatik inceleme iddiası, sahte uzman, kaynakları sorgulamayan yeni gerçekler veya Google görünürlüğü garantisi üretmez.

## Uygulanan ve staging'de doğrulanan sürüm

29 Kasım 2026. Feature commit zinciri: `77747c5a`, `faa843bc`, `ef8f31d1`, `d9717a9a`, `c7a42f3d`. Son staging integration: `673adf88e278fb21f8578f845a87ffd0998275ca`; release `staging-20261129T071944Z-673adf88e278`, image `findandstudy-staging-app:content-identity-673adf88`. Guarded deploy exit0; exact release health/dbConnected true, non-root/read-only rootfs ve bildirim/integration safety sınırları korundu. Migration veya production Apply değişikliği yok.

### Kalıcı davranış
- Ortak typed referanslar (`kind,id`), HTML URL bindings, güncel yayın/dil filtresi, manuel seçim/dışlama ve otomatik bağlantı seçeneği. Program rehberi, gerçek katalog ilişkileri üzerinden kendi üniversitesi/şehri/ülkesine de bağlanır; bu genişleme bütün kardeş programları eklemez. Her alanda en fazla6, hard8, tekil ve tür çeşitliliği gözetilen bağlantı.
- Blog AI yalnız yayımlanmış adayların kimlik/URL'lerini alır. Onaylı metin içi bağlantılar da ilişkiye çevrilir. Bilinmeyen iç URL'ler metin korunarak temizlenir. Yeni üretimde URL binding'leri kaydedilir; render sırasında slug değişimleri güncel kimliğe çözülür, yayından kaldırılmış veya dili bulunmayan hedefler düz metne döner.
- SSR ve React'te beş türde ortak bağlantı alanı. Yetki kararları uzun sayfa cache'inin dışında taze okunur. Ağ/DB hata durumunda öneriler gizlenir, makaledeki çözülemeyen detay bağlantıları kaldırılır. Ayrı çok-tenant publication registry yapılandırılırsa canonical hedefler mevcut tenant/organization scope'unda INDEX/PUBLISHED/quality/translation sınırından ayrıca geçer. Bu staging gerçek CMS legacy tek-site okuyucusunu kullanır; özel CRM/öğrenci tabloları okunmaz ve caller-supplied tenant kabul edilmez.
- Çeviriler yalnız sabit ilişki/yazar kimliklerini paylaşır; İngilizce FAQ, kısa cevap ve review iddiası kopyalanmaz. Hedefler aynı dilde olmak zorunda. Arayüz23dil destekler.
- Blog üretimi: doğrudan kısa cevap, farklı listing teaser, somut tablo/karar yöntemi, arama niyetine yakın FAQ, iddia yanında belirli kaynak, dönem/tarih bağlamı ve ilgili sonraki adım. İç katalog/prompt/kaynak hazırlama anlatımı yasak. Detay AI bölüm kuralları da karar desteği ve doğrulanmış katalog adlarını korur.
- Editörde kuruluş/kişi yazarı ve profil URL'si; varsayılan gerçek marka kuruluşudur. Test hesabı adı kamuya Person olarak verilmez. Gerçek reviewer/review tarihi uydurulmaz. Detayda excerpt, kısa cevabı tekrar etmez. Kaynak listesi URL yerine okunan sayfa başlığını gösterir.
- Yazı başlığı ve ilk bölüm başlıklarından özgün1200×630PNG özet diyagramı üretilir; görsel/alt metin/Article image/OG/Twitter desteklenir. Bu bir AI fotoğrafı veya okulun gerçek mekân görseli değildir. Üçüncü taraf OG fotoğrafı otomatik kopyalanmaz.

### Kaynak okuma düzeltmesi
İlk iki örnekte okul sayfası `outbound_response_too_large` verdi; ID5/6 taslak bırakıldı. Resmî How to Apply sayfası sınırlı ölçümde HTTP200/643.847byte idi. Blog kaynağı için hard sınır384KB→1MiB yapıldı; en fazla4URL,8s timeout,2redirect,32.000karakter/source, SSRF/DNS/TLS sınırları korunur. JSDOM ile main/article önceliği ve nav/header/footer/aside temizliği eklendi. Son testte başvuru ana içeriği1513karakter olarak başarıyla okundu. Başarısız URL'ler doğrulanmış atıf gibi kaydedilmez.

### UI kabulü — yeni AI ID7
URL: https://staging.findandstudy.com/en/guides/acibadem-application-documents-associate-anesthesia-turkish-7

- UI Create with AI, English, Helpful, Standard; alt kategori `Application Guides / Planning and Documents`. Gerçek resmî How to Apply URL'si ve katalog kimlik notları. İlave editorial direction boş. Tablo11satır, konuya uygun5FAQ, kaynak URL/başlığı, meta/social/keyword/summary ve PNG otomatik doldu. Manuel gövde/FAQ düzeltmesi veya elle bağlantı seçimi yapılmadı.
- Kalıcı kayıtta `published|sourceCount=1|relatedEntities=4|linkBindings=2` salt-okunur doğrulandı. UI Publish→Published. Önceki ID3/4 yayınları korundu; test ID1/2/5/6 taslak kaldı.
- Türkiye, İstanbul, Acıbadem ve Anesthesia programı UI'da ID7'ye bağlantı gösterdi. ID7'de bunlara ve önceki rehberlere bağlantılar var. Blog→program→blog bağlantısı tıklanarak gerçek gezinme doğrulandı. Dört detayda horizontal overflow yok.
- UI Unpublish ID7→Türkiye'de bağlantı kayboldu ve makale sayfası unavailable oldu. UI Publish→bağlantı ve makale geri geldi; final durum Published.
- Türkçe Türkiye: Türkçe başlık,6hedefin tamamı `/tr/`, henüz çevrilmemiş İngilizce ID7 yok. ID7 liste/detay8min;1H1,5FAQ disclosure, açılan yanıt, adlandırılmış kaynak, doğru kaynak citation ve Organization author JSON-LD, yüklenen özgünPNG doğrulandı. Gövdeye3bağlamsal resmî atıf + tek kaynak listesi, tekrar hata sayılmaz.
- Kategori adları ve açıklamaları UI'den anlamlı yayın adlarına dönüştürüldü; parent/child ID ilişkisi korunur. Yeni breadcrumb ve kategori sayfaları güncel slug kullanır.

### Testler ve sınırlar
-15odaklı blog/date/network/identity/source/render testi PASS. İlk UI taşımasında190standart frontend build testi, API/UI TypeScript/build,23dil key/placeholder parity, public bundle budget PASS. Son backend değişiklikleri API typecheck/build ve15test ile tekrar geçti; aynı doğrulanmış frontend asset'leri korundu.
- Yetkisiz candidate endpoint401; geçersiz locale ve admin path400; public diagram200 image/png. Staging salt-okunur sorgu başlangıçta beş türde27yayın gösterdi. Gerçek öğrenci/mesaj/imza/production verisi kullanılmadı.
- Bu teslim eski bütün makalelerin gövde ve FAQ'larını topluca yeniden yazmaz. Ortak gösterim ve bağlantılar mevcut yayınlara uygulanır; editoryal üretim kuralları yeniden/yeni AI üretiminde devrededir. ID7 yeni üretimin kabul örneğidir.
- Metadata taraması bu sürümde2000detail+2000blog hard bütçelidir; aşımda kısmi/yanıltıcı liste yerine görünür operator hatası ve boş öneri döner. Bu bütçeye yaklaşmadan ayrı indeks/pagination çalışması gerekir. Mevcut27–28yayın ile doğrulandı; büyük hacim performans sertifikası değildir.
- Google indeksleme/rich-result veya başka AI sağlayıcılarda gerçek görünürlük testi yapılmadı; staging noindex politikası değiştirilmedi. Sıralama/AI alıntılanma garantisi yok.
