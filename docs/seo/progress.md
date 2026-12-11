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
