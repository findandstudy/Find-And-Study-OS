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

## Zorunlu kalan adım: bağımsız içerik onayı

Aşağıdakiler UI'de Draft ve `A reviewer who did not edit this draft must publish it.` durumunda:

- `TEST-TR-PK-PK-KHI-LIST`, `TEST-TR-PK-PK-KHI-MFA`, `TEST-TR-PK-PK-KHI-GOC`, `TEST-TR-PK-PK-KHI-AREA` kaynakları.
- `TEST-TR-PK-PK-KHI` rota.
- Ortak `TEST-INSTRUCTIONS` AI talimatı.

Taslağı düzenleyen mevcut hesaptan publish engeli atlanmadı; alternatif aktör taklidi veya DB üzerinden onay yapılmadı. Bağımsız yetkili inceleme/yayın ve güncel kaynak kontrolünden sonra aynı dosyada açık TEST rıza simülasyonu→mevcut TEST belge eşleme→gönderim→ön rapor→eksikleri tamamlama→final rapor→PDF indirme UI testi yapılmalı. Bu nedenle kullanıcı isteğinin değerlendirme/PDF bölümü henüz kapanmadı.

## Bilinen sınırlar

- Yeni köprü yalnız environment-gated, doğrudan kaynaklı TEST adlı/example.invalid e-postalı ve TEST notlu staging kayıtlarında çalışır; prod veya gerçek/acente öğrencilerine açılmaz.
- Açma kullanıcı tarafından tetiklenen yetkili manuel aktivasyondur; tüm gerçek application writer'larına otomatik üretim entegrasyonu değildir.
- Bağlı dosya için admin TEST simülasyonu kullanılır; gerçek öğrenci rızası yerine geçmez. Skor TEST politikasıdır; OCR/AI ile gerçek evrak doğrulaması değildir.
- Mevcut belge tekrar kullanımı bu dilimde TEST adı ve fileData içeren kendi öğrenci/başvuru kayıtlarıyla sınırlıdır. FileKey-only/harici URL-only kayıtlar desteklenmiş sayılmaz. Eski evraklara dokunulmadı.
- Gerçek portal, acente branding, gerçek model ve tüm Türkiye vatandaşlık/ikamet kapsamlarının onaylı tamamlığı ayrı açık işlerdir.
