# Türkiye — resmî vize kaynakları ve UI kayıt kontrolü

**Güncel ek:** Aşağıdaki ilk dört kapsamlı kayıt tarihsel teslimdir. Aynı gün yapılan [kapsam genişletmesi](VISA_TURKEY_COVERAGE_EXPANSION_2026-11-29.md) toplamı 28 rotaya çıkardı; Yeni Delhi'nin resmî yetki/kanal bağlantısı çözüldü. Güncel rakam ve sınırlar ek belgede yer alır.

29 Kasım 2026 · Yalnız staging admini · Tüm yeni kayıtlar yayımlanmamış taslak

## Kaydedilen kapsam

| Vatandaşlık | İkamet / başvuru ülkesi | Konsolosluk kapsamı | Kod | Belge maddesi | Süreç adımı |
|---|---|---|---|---:|---:|
| Pakistan | Pakistan | Karaçi: Sindh ve Belucistan | TEST-TR-PK-PK-KHI | 16 | 5 |
| Hindistan | Hindistan | Yeni Delhi; güncel yetki bölgesi/kanal teyidi açık | TEST-TR-IN-IN-DEL | 14 | 5 |
| ABD | ABD | New York: NY, NJ, DE, PA | TEST-TR-US-US-NYC | 12 | 5 |
| Pakistan | ABD | New York: NY, NJ, DE, PA; yasal ikamet/statü kontrolü | TEST-TR-PK-US-NYC | 14 | 6 |

Toplam **4 yeni rota, 7 ayrı resmî URL’ye bağlı 15 kaynak kaydı, 56 belge maddesi ve 21 süreç adımı**. Ortak kaynaklar mevcut sistemde rotaya bağlı olduğu için aynı resmî URL farklı rotalara bağlı kayıt olarak bulunur; 15 farklı resmî kurum/sayfa iddiası yoktur. Veriler uygulama koduna hardcode edilmedi, mevcut admin Excel önizleme/commit ekranıyla kaydedildi.

Bu, bütün vatandaşlık/ikamet kombinasyonlarının Türkiye için tamamlandığı anlamına gelmez. Diğer ülkeler, Pakistan'ın diğer konsolosluk bölgeleri, ABD'nin diğer eyaletleri, diplomatik/özel pasaportlar, bağımsız dil kursu, staj/değişim ve koruma statüsü rotaları otomatik kapsamda kabul edilmedi. Uygun tam rota yoksa mevcut sistem değerlendirme üretmez.

## Resmî kaynaklar

1. [Dışişleri — genel vize bilgisi](https://www.mfa.gov.tr/general-information-about-turkish-visas.en.mfa): öğrenim/turizm ayrımı, genel pasaport ve sigorta koşulları, reşit olmayanlar ve sonuç garantisi olmaması. Web tam metni okundu.
2. [Göç İdaresi — ikamet türleri](https://en.goc.gov.tr/residence-permit-types): tarayıcıda Student Residence Permit bölümü açılıp tamamı okundu. Vize öncesi dosyaya mevcut Türk öğrenci ikamet kartı şartı eklenmedi; ikamet ayrı, giriş sonrası süreçtir.
3. [Karaçi — vize listesi](https://karachi-cg.mfa.gov.tr/Mission/ShowInfoNote/415169): resmî Info Notes menüsünden halen bağlı 20 Ekim 2025 listesi açıldı; yalnız Student Visa / Turkish Language Course başlığı ve genel başvuru duyurusu kullanıldı. Turizm/iş/KKTC belgeleri karıştırılmadı. Eski PDF'deki fotoğraf/banka süreleri yeni listeye taşınmadı.
4. [Karaçi — iletişim/yetki bölgesi](https://karachi-cg.mfa.gov.tr/Mission/Contact): Sindh ve Balochistan canlı sayfadan doğrulandı.
5. [Yeni Delhi — öğrenim listesi](https://newdelhi-emb.mfa.gov.tr/Mission/ShowInfoNote/361849): canlı tam metin açıldı; yayın tarihi **22 Ocak 2020**. Genel liste, veliden finansman, reşit olmayan ve vekâlet koşulları ayrı kaydedildi. Güncel uygulanabilirlik, yetkili başvuru kanalı ve yetki bölgesi teyidi açık olduğu için bu kaynakta Conflict/inceleme engeli bırakıldı. Liste eski diye yanlış olduğu iddia edilmedi; güncel olduğuna da varsayımla karar verilmedi.
6. [New York — vize prosedürleri](https://newyork-bk.mfa.gov.tr/Mission/ShowInfoNote/418264): **2 Haziran 2026**, NY/NJ/DE/PA. Education Visa ekine resmî menüden gidildi.
7. [New York — güncel iki sayfalı 2026 Education Visa PDF](https://newyork-bk.mfa.gov.tr/Content/assets/consulate/images/localCache/1/61300e70-e5d9-4d9e-afd6-e210f146d790.pdf): indirildi, iki sayfa metin ve Poppler görsel kontrolü yapıldı. Dosya iki New York kaynak kaydına admin PDF alanından yüklendi; yetkili indirme test edildi.

Arama dizinindeki 9d21faf5… PDF yerine resmî menünün bağladığı **61300e70…** PDF kullanıldı. İlk araştırmada karşılaşılan timeout/404/redirect hataları gerçek tarayıcıyla ve resmî menülerle giderildi. Nihai kaynak metinleri bu son kanıta göre güncellendi; geçici erişim hataları çözülmüş kaynaklarda güncel bir engel olarak bırakılmadı.

## Korunan ayrımlar ve düzeltmeler

- Karaçi'deki altı aylık banka kaydı ile güncel New York PDF'sindeki **üç aylık** kayıt aynı yapılmadı. New York'ta kişisel banka hesabı yoksa noterli sponsor mektubu ve sponsorun üç aylık dökümü alternatif koşul olarak girildi.
- Güncel New York listesinde bulunmayan şirket kaydı, genel gelir ve gayrimenkul durumunu zorunlu sayan ilk araştırma maddeleri, iki yeni taslak rotadan UI Remove ile kaldırıldı. Eski indekslenmiş dosyadan gelen kurallar bırakılmadı.
- New York sigortası: en az altı ay, en az 30.000 EUR/eşdeğer USD ve belirtilen transfer/vefat kapsamı. Kaynak bağlantısı genel MFA yerine güncel görevli konsolosluk PDF'sidir.
- ABD vatandaşı ve ABD'de ikamet eden Pakistan vatandaşı ayrıdır. Green Card/geçerli ABD vizesi ve gerektiğinde I-20/okul yazısı yalnız yabancı vatandaş rotasında vardır. B1/B2 ziyaret statüsü ikamet gibi ele alınmadı.
- PDF'deki ABD vatandaşı harçları yalnız ABD vatandaşı rotasının süreç açıklamasına yazıldı. Pakistan vatandaşı için tutar uydurulmadı; görevli konsolosluktan öğrenilmesi gerektiği kaydedildi. Bu sistemde ödeme veya başvuru işlemi yapılmadı.
- Noter/veli, sponsor, mezuniyet-transkript ve vekâlet maddeleri koşulludur. New York posta iade zarfı isteğe bağlıdır. Ücretler belge gibi zorunlu dosya yüklemesi yapılmadı; süreç/kaynak açıklamasında tutuldu.
- Kaynakta resmî son geçerlilik tarihi bulunmadığından ileri tarihli geçerlilik uydurulmadı. CheckedOn/ReviewOn/ValidThrough alanlarında 2026-11-29, muhafazakâr idari yeniden kontrol tarihi olarak kullanıldı ve kaynak metnine açıklandı. Bunlar mevzuatın son geçerlilik tarihleri değildir.

## UI ve veri doğrulaması

- Önizleme ilk pakette 96 yeni satır, sıfır hata/çakışma gösterdi; Save draft kullanıldı. Güncel PDF düzeltmesi önizlemesinde 6 yeni +28 güncellenen +62 değişmeyen satır vardı, sıfır hata/çakışma.
- Dört rota editörü açılarak vatandaşlık/ikamet/başvuru/destinasyon/yetki bölgesi, 56 belge adı/kodu/türü/koşulu/kaynağı ve 21 sıralı süreç alanı son haliyle okundu. On beş kaynak editörü de tek tek açılarak URL, metin, kurum tipi ve teyit engeli kontrol edildi.
- Son durumda 14 kaynakta ek Conflict engeli yok, **yalnız TEST-TR-IN-IN-DEL-LIST** teyit engelli. Bu, onaylı/yayımlanmış oldukları anlamına gelmez: 15 yeni kaydın tamamı taslaktır ve bağımsız onay gerekir.
- Dört rota önizlemesi **Approval required** ile engellendi. Kendi oluşturduğum taslakları başka kullanıcıya geçerek onaylamadım; gerçek öğrenci/AI değerlendirme açılmadı.
- Son dosya aynı UI'de yeniden önizlendi: **96/96 Değişmedi**, sıfır hata; kopya üretilmedi. Yeniden import commit edilmedi. PDF ekleri korunur.
- Sistemden UI ile dışa aktarılan son XLSX, kanonik parser ile giriş paketine karşı karşılaştırıldı: dört yeni rotanın tüm alanları ve 15 kaynak birebir aynı. Önceden var olan TEST-EDUCATION / TEST-SOURCE kayıtları korundu.
- Sistemden indirilen New York kaynak PDF'si özgün resmî PDF ile SHA-256 aynı: **a3309b0e1fa10fbdcd76c6c9cdbed57d1f996e403b475bc0996ae4d2156c0022**.
- Yenileme sonrası kaynaklarda iki PDF bağlantısı ve doğru güncel URL vardır. Türkiye kapsam notu güncellendi, eski not korundu. Students dosya sayısı 0; gerçek öğrenci/mesaj/gönderim yok.

Makine kontrol özeti: [Doğrulama kaydı](evidence/VISA_TURKEY_SOURCE_VERIFICATION_2026-11-29.json).

## Açık kalanlar

Yeni Delhi'nin güncel kapsam/kanal/uygulanabilirlik teyidi ve tüm yeni kayıtların bağımsız admin onayı. Diğer vatandaşlık/ikamet/konsolosluk kombinasyonları henüz bu setin kapsamında değildir. Bu kaynakların tarihleri ileriye dönük otomatik güncellik garantisi vermez. Runtime kod/deploy, migration, production, portal aktivasyonu veya gerçek e-posta/WhatsApp değişikliği yoktur.
