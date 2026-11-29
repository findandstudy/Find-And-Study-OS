# Başvurudan Vize Hazırlığı dosyası — 29 Kasım 2026

## Staging sonucu

- Kaynak branch: `codex/staging-visa-application-bridge-20261129`.
- Kod commitleri: `d608ba5d`, `c8f59307`, `cc507b70`; salt okunur PostgreSQL test eki `e262609a`.
- Dağıtılan birleşik kaynak: `8d1ec2f84926e90a30006648b16eab83464f606b`.
- Release: `staging-20261129T190506Z-8d1ec2f84926`; image `findandstudy-staging-app:editorial-8d1ec2f8`.
- Health HTTP 200, dbConnected=true. Deploy exit 0, önceki sürüme otomatik geri dönüş kapısı korundu. DB container kimliği/başlangıcı değişmedi; non-root10042/read-only rootfs ve dış gönderim kapıları doğrulandı. Migration yok.

## UI ile doğrulanan

1. Aynı sentetik öğrenci #11 / başvuru #6 korundu: https://staging.findandstudy.com/staff/applications/6
2. Pipeline'da eksik `final_acceptance` / Final Acceptance aşaması eklendi; Offer sonrasında. Admin-only belge yükleme; otomatik e-posta/WhatsApp, finance/kapanış/başka başvuruları iptal etme ve öğrenci statüsü eşleme açılmadı.
3. Final Acceptance Letter ayrı grubu göründü. Mevcut TEST ONLY / NO LEGAL EFFECT PDF bu gruba yeniden yüklendi: stage document #3, `TEST VISA EE STUDENT - Final Acceptance Letter.pdf`. Eski Offer kaydı silinmedi. Yeni dosyada keyfî geçerlilik tarihi zorunlu tutulmadı.
4. Başvuru aşaması UI'den Final Acceptance yapıldı. Bu aşamada vize etkin; hedef All, iki iletişim kanalı kapalı.
5. Başvuru içindeki TEST kartından final PDF açıkça teyit edilip PK/PK/PK→TR, Karachi kapsamı seçildi. `TEST-APPLICATION-6` dosyası açıldı; Students listesi 0→1. Aynı başvuru/öğrenci kimliği ve belge SHA-256 bağı korunuyor. Bir test fixture'ın kimliğiyle değiştirilmedi.
6. Students detayında isim, kurum, program, rıza/gönderim bekleme durumu ve rapor0 doğru. Rota onaysız olduğu için belge değerlendirme, rıza simülasyonu, submit, ön/final rapor düğmeleri kapalı. UI'de `Source review required` var. Kaynak onayı yokken skor üretilmedi.
7. Başvuruya ikinci TEST açıklama notu eklendi; eski not ve evraklar korundu. Sayfa yeniden açılınca aynı dosya geldi, kopya oluşmadı. Masaüstü kart görsel kontrol edildi; bu oturumda viewport override gerçek boyutu değiştirmediğinden mobil UAT tamamlandı iddiası yok.
8. Anonim yeni endpoint HTTP401. Gerçek mesaj/kuyruk/kurum başvurusu/production erişimi yok.

## Kapatılan ilave hata

Staging başvuru #6 updated_at değeri `2026-11-29 18:22:12.98148+00` idi; JSON/JS bunu `.981Z` yapıyordu. Exact Date eşitliği fresh ekranda bile sürekli APPLICATION_VERSION_CONFLICT üretiyordu.

PATCH artık ekrandaki milisaniye sürümünü yalnız server-read sürümle eşleşirse DB'nin tam timestamp'ine bağlar ve UPDATE sırasında tam timestamp ile atomik CAS kullanır. UPDATE koşulu yuvarlanmaz, stale komut yeni sürümle tekrar denenmez. UI'de aşama geçişi başarılı oldu. Son UI eki vize sorgularını da aşama geçişinde yeniler.

## Test kanıtı

- Yerel: 37 odaklı vize/katalog/workflow/render/bridge testi PASS; API ve frontend TypeScript PASS; 23 dil key/placeholder parity PASS.
- Son staging adayı tam build: frontend206 PASS, visa admin4 PASS, API57 PASS +1 SKIP,0FAIL. SKIP, ağsız build'de opt-in DB testidir.
- Ek gerçek PostgreSQL testi: e262609a test dosyasıyla fasos_staging/fas_app/5432, BEGIN READ ONLY; sentetik sabit timestamp SELECT'leri,2PASS,0SKIP. Geçerli tam sürüm eşit, stale sürüm eşit değil. Geçici tablo denemesi fas_app TEMP izni olmadığı için reddedildi; izin artırılmadı, test salt okunur yapıldı. Gerçek başvuruya SQL düzeltmesi yapılmadı.
- Saf bridge testleri: sentetik olmayan/acenteli kayıt reddi; yanlış/süresi geçmiş/PDF olmayan belge; tekrarlı aktivasyon; rızasız değerlendirme reddi; kritik eksikte final rapor reddi;95tavanı; onaysız rota; değişen/silinen final belge ve başvuru bağı.
- Mevcut dış ağsız PDF render testleri EN/TR/AR/ZH ve uzun çok sayfalı raporda PASS. Bu testler başvuru#6 için staging UI PDF indirildiği anlamına gelmez.

## Önceki teslimde kalan adım: bağımsız içerik onayı

Aşağıdakiler UI'de Draft ve `A reviewer who did not edit this draft must publish it.` durumunda:

- `TEST-TR-PK-PK-KHI-LIST`, `TEST-TR-PK-PK-KHI-MFA`, `TEST-TR-PK-PK-KHI-GOC`, `TEST-TR-PK-PK-KHI-AREA` kaynakları.
- `TEST-TR-PK-PK-KHI` rota.
- Ortak `TEST-INSTRUCTIONS` AI talimatı.

İlk teslimde taslağı düzenleyen mevcut hesaptan publish engeli atlanmadı. Aşağıdaki devam testi bu bekleyen test onayını ve ön rapor/PDF adımını tamamlar; eksikleri tamamlama ve tamamlanmış rapor ayrı kalır.

## 29 Kasım devam testi — aynı başvurudan ön rapor/PDF

- Kullanıcı gerekli staging test onaylarının tamamlanmasını açıkça istedi. Mevcut sentetik `audit-admin@audit.test` (#3) hesabıyla normal login kullanıldı. Var olan credential yalnız sunucuda bellekte okundu; loga, repoya veya tarayıcıya yazılmadı. Rol/grant/password/editor değiştirilmedi, impersonation ve DB onayı kullanılmadı. Bu test otomasyonu gerçek bağımsız insan içerik onayı yerine geçmez.
- Dört yukarıdaki kaynak, ardından rota, ardından TEST-INSTRUCTIONS yayın API'siyle onaylandı; editör #1 / yayıncı #3, katalog revizyonları 17–22. Kaynak metinleri, aynı gün idari kontrol tarihleri ve kapsam değiştirilmedi. Genel Türkiye kaynaklarının tamamı onaylanmış değildir.
- UI: aynı TEST öğrenci #11 / application #6 / TEST-APPLICATION-6; açık TEST consent simulation; own final PDF yalnız TEST-TR-ADMISSION gerekliliğine bağlandı; gönderim ön değerlendirmeyi oluşturdu.
- Rapor ID `9843f2a2-cf48-45a0-bae3-7f9b728ad4b3`; ref `TEST-VISA-TEST-APPLICATION-6-1`; v1 / 2026-11-29 / 6/100 / provisional TEST-SCORE-2-CAP95. Dört alanın her biri 6/100; bu gerçek OCR veya vize sonucu tahmini değildir.
- UI Download PDF ile 3 sayfalı dosya indirildi. Metin çıkarımı ve üç sayfanın raster görsel kontrolü yapıldı: tarih/sürüm/ref, alan skorları, 16 kontrol, süreç ve dört kaynak sürümü/URL mevcut; kesilme veya kırık görsel görülmedi. Ham evrak, banka hesabı veya pasaport numarası raporda yok.
- Ön rapor tekrar istendi; rapor sayısı 1 kaldı. Tamamlanmış rapor UI'de denendi, ayrıca normal test admin API isteği HTTP422 `critical_incomplete` doğruladı. 1 doğrulanmış kabul belgesi, 13 eksik belge ve 2 çözümlenmemiş koşul bulunuyor; bunlar başka PDF ile sahte tamamlanmadı.
- Admin Students yeniden yüklemede Submitted / 15 açık kontrol / 1 rapor; detayda TEST consent Done ve Submitted Done görüldü. Aynı başvuruya sonuç notu eklendi.
- Canlı gönderim kapalı; TEST bildirim kontrolünde gönderilecek kanal yok. Yeni kod, migration, production işlemi veya yeni deploy yok; `staging-20261129T190506Z-8d1ec2f84926` korunur.
- Kalan: tamamlanmış rapor pozitif akışı için doğru türlerde sentetik eksik belgeler ve koşul kararlarının desteklenmesi; gerçek portal/acente/AI açılışı bu testin parçası değildir. UI'deki iki koşullu satırın admin detay rozetinde Required görünmesi ayrıca iyileştirilmelidir; değerlendirme motoru bunları doğru biçimde unresolved tutar.

## Bilinen sınırlar

- Yeni köprü yalnız environment-gated, doğrudan kaynaklı TEST adlı/example.invalid e-postalı ve TEST notlu staging kayıtlarında çalışır; prod veya gerçek/acente öğrencilerine açılmaz.
- Açma kullanıcı tarafından tetiklenen yetkili manuel aktivasyondur; tüm gerçek application writer'larına otomatik üretim entegrasyonu değildir.
- Bağlı dosya için admin TEST simülasyonu kullanılır; gerçek öğrenci rızası yerine geçmez. Skor TEST politikasıdır; OCR/AI ile gerçek evrak doğrulaması değildir.
- Mevcut belge tekrar kullanımı bu dilimde TEST adı ve fileData içeren kendi öğrenci/başvuru kayıtlarıyla sınırlıdır. FileKey-only/harici URL-only kayıtlar desteklenmiş sayılmaz. Eski evraklara dokunulmadı.
- Gerçek portal, acente branding, gerçek model ve tüm Türkiye vatandaşlık/ikamet kapsamlarının onaylı tamamlığı ayrı açık işlerdir.
