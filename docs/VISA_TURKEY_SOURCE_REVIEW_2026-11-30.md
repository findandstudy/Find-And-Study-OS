# Türkiye kaynak gözden geçirmesi — 30 Kasım 2026

Normal admin Excel önizlemesi ve **Save draft** ile düzeltmeler staging'e kaydedildi. Runtime deploy/migration/yayın yapılmadı; kaynak `5fef702083729b67b780a9bfd1b94c1e95e99e6f`, release `staging-20261130T112937Z-5fef70208372` aynıdır.

## Uygulanan içerik

- Güncel staging export'u temel alındı: **38 rota, 140 kaynak, 626 gereklilik**. Eski 37/139 export'un sonradan eklenen Myanmar kaydını silmesine izin verilmedi.
- 135 kaynak taslağı gözden geçirildi, 36 rota taslağının kontrol tarihi güncellendi. Dokuz New Delhi/Nepal yetki alanı bağlantısı genel iletişim sayfasından gerçek resmî yetki alanı tablosuna taşındı.
- Sekiz Moğolistan kaynağı ve üçüncü süreç adımı güncel duyurunun aynı PDF'ye bağlantısını açıklar. Fotoğraf ölçüsü belirsizliği korunur.
- Myanmar kaynağı resmî 1 Ocak 2026 misyon duyurusuyla düzeltildi; erişim/tarih belirsizliği kapandı ve conflict=false oldu. Üç adım güncellendi, iki yeni adım eklendi. Myanmar vatandaşlık/ikamet kapsamı genişletilmedi.
- Tüm rota vatandaşlık/ikamet/başvuru ülkesi kimlikleri, 626 belge gerekliliği, ortak kaynak bağları ve yayımlı TEST sürümleri korundu. Pakistan yayımlı TEST rotası ve dört kaynağı değiştirilmedi.

## Resmî kaynaklar ve yorum sınırları

23 URL sorgusu ve hashleri [kanıt dosyasında](evidence/VISA_TURKEY_REVIEW_2026-11-30.json). HTTP 200 tek başına doğrulama sayılmadı: alternatif `ShowAnnouncement/339693` ana sayfaya yönlendi, kaynak yerine kullanılmadı. Tarayıcıda bazı sayfalar 404/yönlendirme döngüsü gösterirken doğrudan resmî içerik alınabildi. Geçerli InfoNote bağlantıları topluca Announcement'a çevrilmedi.

- [New Delhi yetki alanı tablosu](https://newdelhi-emb.mfa.gov.tr/Mission/ShowInfoNote/361513): 20 Nisan 2022. Öğrenim listesi 22 Ocak 2020 tarihini korur; 3 Mayıs 2024 genel duyurusunun atfı yeni liste tarihi değildir. Yabancı ikamet/izin/FRRO ayrımları korunur.
- [Myanmar öğrenim listesi](https://nepido-be.mfa.gov.tr/Mission/ShowAnnouncement/414572): 1 Ocak 2026. Fotoğraf 2×2,5 inç; Myanmar kimlik/aile kaydı, çeviri/onay, altı aylık banka hareketleri ve en az EUR30.000 sigorta koşulları korunur. MMK241000 tarihli yayımlı tutardır; güncel ödeme garantisi değildir.
- [Ulanbator 17 Kasım 2026 duyurusu](https://ulanbator-be.mfa.gov.tr/Mission/ShowInfoNote/412255) mevcut öğrenim PDF'sine bağlanır. PDF görsel olarak kontrol edildi: **5×6 ölçüsünde birim yoktur**, cm varsayılmadı. Sekiz kaynak conflict=true kalır.
- New York mevcut 2026 PDF'si/prosedürü birlikte kontrol edildi; eski indekslenmiş PDF kullanılmadı. NY/NJ/DE/PA yetki alanı, ABD ikameti ve B1/B2 kısıtları korunur.
- Dhaka 2019 öğrenim listesi ve 2 Şubat 2026 Mosaic yetki duyurusu; Nijerya 1 Haziran 2026 Abuja/Lagos yetki duyurusu ve Sefa listesi tarihli içerik olarak korunur.
- [MFA genel bilgi](https://www.mfa.gov.tr/general-information-about-turkish-visas.en.mfa) ve [Göç İdaresi ikamet türleri](https://en.goc.gov.tr/residence-permit-types): öğrenim vizesi, turistik e-vize ve sonraki öğrenci ikameti ayrıdır.

`checkedOn`, `validThrough`, `reviewOn=2026-11-30` muhafazakâr idari yeniden kontrol tarihidir; hukukî geçerlilik veya yeni resmî yayımlanma tarihi değildir. Gelecek süre uydurulmadı. Dünya çapında eksiksiz kapsam iddiası yoktur. UK Voya HTML/PDF tutarsızlığı ayrı açık konudur.

## Kabul kanıtı

1. UI önizleme **1.020 satır: 836 Değişmedi + 182 Güncelle + 2 Yeni**, sıfır hata/çakışma. Yalnız taslağa kaydedildi.
2. Aynı dosya tekrar yüklenip 11 sayfa gezildi: **1.020/1.020 Değişmedi**; ikinci kayıt yapılmadı.
3. Kaydetme sonrası export kanonik parser ile beklenen kaynak/rota içeriğine birebir eşleşti. 38/140/626 ve her rota kimliği/gerekliliği korundu.
4. **140 kaynak editörü tek tek açıldı**, sıfır kod sapması. Myanmar URL/conflict=false ve sekiz Moğolistan conflict=true doğrulandı. Myanmar editöründe 16 belge ve beş süreç adımı görüldü.
5. Onaysız Myanmar sentetik Preview **Approval required** verdi; sonuç oluşmadı, haricî model çağrılmadı.
6. Admin Students: TEST-APPLICATION-6 için 12 rapor/son v12/95; TEST-APPLICATION-8 için 2 rapor/son v2/1,5 ve 16 eksik aynı kaldı. Son iki PDF UI'dan indirildi, SHA-256 önceki kanıtla birebir eşleşti. Yeni belge/rıza/submission/değerlendirme oluşturulmadı.
7. `test-visa-preparation.ts` **14/14**, `test-visa-workflow.ts` **15/15 PASS**. 1.000+ satır, ortak kaynak/PDF, roundtrip, bağımsız onay, yetki/rıza ve davet izolasyonu korunur.

## Açık kapılar

**36 düzenlenmiş rota ve 135 kaynak taslağı yayımlanmadı.** Mevcut bağımsız onay sözleşmesi, taslağı düzenlememiş yetkili reviewer gerektirir. Başka hesaba geçip kendi çalışmasını onaylama yapılmadı. Sekiz Moğolistan kaynağı ayrıca resmî fotoğraf birimi teyidi olmadan hazır sayılamaz. Onaylı rota sayısı hâlâ bir TEST rotasıdır; 136 onaysız kaynak hazır ilan edilmez.

Yalnız staging TEST kataloğu: production, gerçek öğrenci, gerçek mesaj, canlı pilot, migration ve runtime deploy yok.

PR62 son dokümantasyon head'i `5c9a17fe` için Convergence [46415817199](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46415817199), Institution [46415817273](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46415817273), Portal [46415817174](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46415817174) SUCCESS doğrulandı. Bu, yeni kaynak teslim branch'inin exact-head CI kanıtı değildir.
