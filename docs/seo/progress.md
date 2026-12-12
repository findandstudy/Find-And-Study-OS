# Find And Study SEO, AEO ve GEO ilerlemesi

## 11 Aralık 2026 · Faz 1

Staging sürümü `staging-20261211T112415Z-b9f1a3c24ac7-technical-seo`. Örnek rehber yayımlanmış 1. sürümüyle doğrulandı. [Vize rehberi](https://staging.findandstudy.com/en/staging-demo-student-visa-b7c7e12c)

### İlk HTML ve yayımlama kontrolü

- Kaynaktan hazırlanan CMS sayfası ana içeriğini, kaynakları ve yapılandırılmış veriyi ilk HTML yanıtında sunuyor. Aynı yayımlanmış sayfa verisi, React açılırken ek sayfa isteğine gerek kalmadan kullanılabiliyor. Sayfa stili ilk yanıta bağlandı, bu sırada sunucunun hazırladığı içerik görünür.
- Yönetilen sayfalar ortak `WebPage`, `EducationalOrganization`, `WebSite` ve `BreadcrumbList` üretimini kullanıyor. Görünür ve ilgili içerik varsa `Article`, `FAQPage` ve `ItemList` ekleniyor. Katalogdaki program ve kurum şemaları mevcut veri kaynaklarını kullanıyor. Örnek rehberde ilk HTML ile tarayıcıdaki canonical adresi aynı staging adresini kullandı.
- `{{VERIFY}}` içeren meta alanları, içerik ve çeviriler ön kontrolde `needs_data` üretiyor. Sentetik taslak 419 için incelemeye gönderme isteği 422, herkese açık okuma isteği 404 döndü.
- API’de 38, ön yüzde 65 hedefli test ve arşivde beş regresyon testi geçti. Staging imajının API ve ön yüz derlemeleri de geçti.

### URL ve indeksleme doğrulaması

- Yayın paketinde 1.987 HTML belgesinin URL’leri, gövdeleri ve canonical adresleri ile 1.787 adet 301 kaydının hedefleri önceki paketle karşılaştırıldı. Tüm HTML belgelerinde tek H1, dil içinde benzersiz meta başlık ve açıklama, karşılıklı hreflang, `x-default`, Open Graph ve BreadcrumbList kontrol edildi.
- Staging HTTP testinde 14 sayfanın ilk HTML’i, dört tek adımlı 301 ve iki karşılıklı dil eşleşmesi doğrulandı. Rehberin SSS bölümü tarayıcıda açıldı.
- `robots.txt`, sitemap uçları ve `llms.txt` önceki HTTP davranışını korudu. 404 dönen sitemap ile HTML kabuğu dönen `/sitemap_index.xml` için mevcut durum doğrulandı. Staging’in `noindex` yanıt başlığı korundu. Dağıtım staging uygulamasıyla sınırlıydı.
- Arşivde 57 sayfanın H1 metni aynı dilde başka bir sayfayla ortak. Her belgenin kendi H1’i ve benzersiz meta başlığı var. İçerik gövdeleri korunduğu için bu eşleşmeler raporlandı.

### Mobil ölçüm

390 × 844 piksel, Fast 4G, 4× CPU yavaşlatma ve her adres için üç açılış. Tablodaki değerler medyan laboratuvar ölçümleri.

| Örnek sayfa | Önceki LCP | Son LCP | Son TTFB | Son CLS |
| --- | ---: | ---: | ---: | ---: |
| Ana sayfa | 7,78 sn | 6,68 sn | 1,13 sn | 0 |
| CMS vize rehberi | 5,70 sn | 3,22 sn | 1,10 sn | 0 |
| Taşınan vize rehberi | 5,40 sn | 6,97 sn | 1,08 sn | 0,022 |

CMS rehberinde en büyük içerik öğesi üç denemede de ilk HTML’deki metindi. Üç örnek CLS hedefini karşıladı. LCP ve TTFB ölçümleri sırasıyla 2,5 ve 0,8 saniye hedefinin üzerinde. Taşınan vize rehberinin son ölçümü başlangıç medyanından daha yavaş.

CMS rehberinin mobil Lighthouse 13.8.0 ölçümünde erişilebilirlik 94’ten 100’e çıktı. Performans 85’ten 80’e indi ve 90 hedefinin altında kaldı. SEO puanı 69. Puanı düşüren taranabilirlik denetimi, staging’in mevcut `noindex` ve robots kurallarını gösterdi. Bunlar laboratuvar sonuçları, saha verisi ayrı ölçüm gerektirir.

Yapılandırılmış veri kapsamındaki `HowTo`, `Dataset` ve `Event` için sırasıyla ayrı ayrı doğrulanmış işlem adımları, yayımlanabilir veri seti ve etkinlik kaydı bekleniyor. Resmî unvan, kuruluş tarihi ve akreditasyon gibi alanlar doğrulanmış kaynak gerektiriyor.

## 11 Aralık 2026 · Faz 1 mobil performans düzeltmesi

Staging sürümü `staging-20261211T115741Z-21d677ff521b-mobile-perf`. Değişiklik, öncelikli 17 arşiv rehberi ve yazısında uygulanıyor. [Taşınan vize rehberi](https://staging.findandstudy.com/en/student-visa-and-acceptance-letter/)

### LCP ve yerleşim

İlk HTML’de çizilen kapak ve yazı, React açılırken yeniden oluşturuluyordu. Tarayıcı ikinci kapağı LCP olarak ölçüyordu. Artık kapak ve yazı ilk HTML’deki öğeler olarak kalıyor. Ortak gezinme ve altbilgi bunların çevresine ekleniyor. Mobil kapak 139.531 baytlık PNG’den 31.482 baytlık WebP’ye geçti. Gezinme yolu tek satırda kalıyor ve yükleme sırasında içeriği aşağı itmiyor.

Ölçümler 390 × 844 piksel, Fast 4G, 4× CPU yavaşlatma ve her profil için üç yeni tarayıcı oturumuyla yapıldı. Değerler medyan laboratuvar ölçümleri.

| Sayfa ve bağlantı | Önceki LCP | Son LCP | Önceki TTFB | Son TTFB | Son CLS |
| --- | ---: | ---: | ---: | ---: | ---: |
| Taşınan vize rehberi, varsayılan bağlantı | 5,90 sn | 2,88 sn | 1,14 sn | 1,11 sn | 0,020 |
| Taşınan vize rehberi, doğrudan bağlantı | 5,98 sn | 2,06 sn | 286 ms | 263 ms | — |
| CMS vize rehberi, varsayılan bağlantı | 3,12 sn | 3,08 sn | 1,15 sn | 1,04 sn | 0 |
| Ana sayfa, varsayılan bağlantı | 5,53 sn | 5,43 sn | 1,15 sn | 1,16 sn | 0 |

Eski rehber doğrudan bağlantıda 2,5 saniyelik LCP hedefini karşıladı. Varsayılan bağlantıda üç örnek de LCP hedefinin üzerinde kaldı. Eski rehberin CLS değeri 0,10 hedefinin altında. Doğrudan tarayıcı denemelerinde başlık ve yazı öğeleri gezinme eklendikten sonra da aynı DOM öğeleri olarak kaldı.

### TTFB

Varsayılan bağlantıda eski rehberin son üç denemesinde yaklaşık 0,74–0,87 saniye DNS sorgusundan önce geçti. Tarayıcı sistem proxy ayarını devre dışı bıraktığında bu süre yaklaşık 1 ms oldu. Staging’in `archive-render` ölçümü son doğrudan denemelerde 0,4–1,5 ms gösterdi. Bu değer arşiv HTML’inin sunucu tarafında hazırlanma süresini ölçüyor.

### URL, 301 ve SEO denetimi

Yayın paketinde 1.987 sayfa adresi ve 1.787 yönlendirme önceki paketle eşleşti. Son staging sürümünde 14 ilk HTML yanıtı, dört 301 ve iki karşılıklı dil eşleşmesi HTTP üzerinden doğrulandı. Kapak, bölüm bağlantıları, dil seçici ve CSV indirme bağlantısı tarayıcıda kontrol edildi. Canonical, hreflang, Open Graph, JSON-LD ve robots meta değerleri paket karşılaştırmasında eşleşti. Sitemap, `robots.txt`, `llms.txt` ve staging’in `noindex` yanıtı önceki davranışı korudu.

## 11 Aralık 2026 · Faz 2 ve Faz 3 staging yayını

Staging sürümü `staging-20261211T123647Z-21d677ff521b-seo-priorities`. Mevcut uygulama imajı, tema, JavaScript ve CSS varlıkları kullanıldı. Yayın, arşiv içerik paketindeki üç önizleme ile 11 öncelikli sayfanın metin ve SEO alanlarını kapsıyor.

### Faz 2 · Üç örnek sayfa

| Örnek | İngilizce hedef sorgu | Staging durumu |
| --- | --- | --- |
| [Study in Turkey](https://staging.findandstudy.com/en/study-in-turkey-2027-preview/) | study in turkey | Önizleme açık. Mevcut `/study-in-turkey/` adresi ülke detayını sunmaya devam ediyor. |
| [Study in Turkey for Pakistani Students](https://staging.findandstudy.com/study-in-turkey-from-pakistan/) | study in turkey for pakistani students | Önizleme açık. IBCC, HEC, vize ve tarihli PKR tablosu var. |
| [Cheapest Universities in Turkey](https://staging.findandstudy.com/cheapest-universities-in-turkey/) | cheapest universities in turkey for international students | Önizleme açık. Altı ücret örneği, dönem ve para birimi gösteriliyor. CSV indirildi ve tablo satırlarıyla karşılaştırıldı. |

Üç sayfada 40–60 kelimelik giriş, kaynaklar, güncelleme tarihi, tablodaki toplam 10 SSS ve ilgili rehber bağlantıları yer alıyor. İlk HTML’de Article, FAQPage ve BreadcrumbList doğrulandı. Süreç içeren örneklerde HowTo, ücret örneğinde ItemList ve Dataset var. Üç önizleme 390 px genişlikte ekranı taşırmadan açıldı. Tablo kendi alanında yatay kaydırılabiliyor. Örnekler mevcut arşiv rehber şablonuyla sunuluyor. Uzman adıyla imzalanacak sürüm gerçek editoryal inceleme gerektiriyor. [İçerik kaynağı](./phase-2-samples.json)

### Faz 3 · Öncelikli mevcut sayfalar

Sekiz üniversite dil sayfasının ve üç sınav rehberinin içerik ve SEO alanları güncellendi. İlk HTML, canonical, tek H1 ve eski adresten doğru hedefe tek adımlı 301 her sayfada doğrulandı. Gazi’nin Türkçe ve İngilizce eşleşmesi, Hacı Bayram Veli’nin Beşevler bilgisi ve Sabancı’nın mevcut logo ve program bölümü tarayıcıda kontrol edildi. [Güncellenen sayfalar ve resmî kaynakları](./phase-3-priority-edits.json)

Etkin Katalog taramasında yedi üniversiteden Sabancı eşleşti. Dicle, Galatasaray, Ankara Hacı Bayram Veli, Alanya Alaaddin Keykubat, Gazi ve Yıldız Teknik arşiv kayıtları olarak sunuluyor. Bu kurumlar için dinamik program ve ücret bölümü, doğrulanmış Katalog kaydıyla eşleştirme gerektiriyor. 2027–28 ücret ve takvimleri kurumların dönem duyurusuna bağlı.

### Faz 4 · İlk 20 adresin hazırlığı

Excel’de 132 benzersiz URL önerisi var. Bunların 50’si P1, 56’sı P2, 26’sı P3. İlk kontrolde araştırmanın ilk 20 adresinin beşi gerçek içerik, 15’i genel sayfa kabuğu döndürdü. Adresler ve o günkü sonuçlar [öncelik listesinde](./phase-4-priority-queue.md).

### URL ve indeksleme kontrolü

Yayın paketindeki 1.987 mevcut sayfa ve 1.787 adet 301 adresi korundu. Eklenen üç örnekle paket 1.990 HTML sayfası sunuyor. Staging’de 14 sayfanın ilk HTML’i ve 11 gerçek 301 doğrulandı. Ülke rehberinin önceki ve sonraki HTML’i, her yanıta özel güvenlik değeri çıkarıldıktan sonra aynı çıktı. Ana sayfa, ülke, üniversite ve program listelerinin mevcut rotaları kontrol edildi. `X-Robots-Tag: noindex, nofollow`, `robots.txt` ve sitemap uçları önceki davranışı korudu.

## 12 Aralık 2026 · Faz 4 içerik paketi

[14 rehberin kaynak metinleri](./phase-4-source-guides.json) resmî kurum ve üniversite sayfalarıyla doğrulandı. Ayrı staging paketi mevcut rehber şablonuyla üretildi. Aday pakette 2.004 HTML sayfası var. Önceki 1.990 sayfa, 1.787 yönlendirme ve 3.647 varlık kaydı rota bazında birebir eşleşti.

Her yeni sayfanın ilk HTML’inde tek H1, staging canonical adresi, kısa cevap, kaynaklı tablo, Article, FAQPage ve BreadcrumbList doğrulandı. Dört uygulama rehberinde sıralı adımlar ve HowTo da doğrulandı. `/about/accreditations/` doğrulanabilir şirket ve yetki belgelerini bekliyor.

Aday paket VPS üzerinde `staging-20261212T180017Z-7a00a7f72ed2-seo-phase4` adıyla hazır. Hostinger web konsolu bir VPS işlemi sırasında kapandı ve SSH anahtarı kabul edilmedi. Etkin staging sürümü `staging-20261212T175257Z-7a00a7f72ed2-staff-storage`. Etkin sürümde 14 hedef adres hâlâ genel HTML kabuğu döndürüyor. İki dil yönlendirmesi 301, sitemap 404 ve robots.txt tüm taramayı kapalı tutuyor. Yayın komutu çalıştırılmadı. Konsol erişimi döndüğünde komut ve geri dönüş yolu doğrulanarak aday paket etkinleştirilecek.
