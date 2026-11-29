# Vize hazırlığı — tamamlanacak süreç zinciri

30 Kasım 2026. Kullanıcı yedi kalan işin tamamını sırayla, test ederek staging'de tamamlamayı yetkilendirdi. Production, gerçek öğrenci/evrak, gerçek dış gönderim ve canlı pilot kapalı kalır. Önceki checkout'ta yalnız test çıktıları untracked; korunur. Başlangıç kaynak HEAD `8182a599`, yeni branch `codex/staging-visa-lifecycle-20261130`; staging son bilinen entegrasyon `e523f942` / release `staging-20261129T205006Z-e523f94242d2`. Runtime ayrıca doğrulanacak.

| Sıra | İş | Kabul kapısı | Durum |
|---|---|---|---|
| 1 | Aşamadan otomatik, idempotent dosya açılışı | Aşama + kabul kanıtı; farklı pipeline, tekrar ve belge/aşama sırası; tek application dosyası | İnceleniyor |
| 2 | Öğrenci/acente portal yetkisi ve onayı | Normal giriş; sunucu sahiplik çözümü; agency/staff zinciri; rızasız işleme yok | Bekliyor |
| 3 | Mevcut belgeler ve eksik yükleme | Aynı öğrenci/application; fileData/fileKey; yeni sürüm; silinme/değişme; güvenli içerik okuma | Bekliyor |
| 4 | Koşullu gereklilikler | Koşul kaynağı + sürüm; doğrulanmış claim veya açık bilinmiyor; kendi beyanı doğrulama sayılmaz | Bekliyor |
| 5 | Değerlendirme yürütmesi | Consent/submission, sürüm bağlı iş, bilinen cevaplı sentetik extraction, deterministik scoring, stale sonuç reddi | Bekliyor |
| 6 | Kaynak kapsamı/güncelliği | Dinamik aktif destinasyon envanteri, tam rota eşleşmesi, resmî kaynak, kaynak açıklarında değerlendirme yok | Bekliyor |
| 7 | Bildirimler ve uçtan uca | Mevcut hesap/şablonlar; izin/suppression/dedup; mock taşıyıcı; kaynak/evidence/grant değişimi; ön/final PDF | Bekliyor |
| 8 | Bağımsız son kontrol | Yetki/tenant, 23 dil, desktop/mobile/RTL, negatif akışlar, Güncel ve PR/test kanıtı | Bekliyor |

## Korunan sınırlar

- Mevcut PDF ve tarihsel artefaktlar korunur; bu görev PDF tasarımını yeniden ele almaz.
- Kaynak toplama/onay ile değerlendirme ayrıdır; öğrenci değerlendirmesinde web araması yok.
- Yeni fonksiyonlar gerçek kişilere veya production'a otomatik açılmaz.
- Kaynak güncelliği gerçek kontrol yapılmadan tarihle ileri alınmaz. Bağımsız test onayı gerçek hukuk/uzman incelemesi sayılmaz.
- Sayısal ürün ağırlıkları veya gerçek sağlayıcı veri işleme kapıları onaylanmış varsayılmaz; sentetik eval kanıtı gerçek vize doğruluğu iddiası değildir.
- Her dilim kod/test/negatif test kapısından sonra sonraki dilime geçer. Eksik iş tamamlandı diye etiketlenmez.

## Yerel dilim 1 — hesap bağlama ve Application aşaması

- Normal sentetik öğrenci oturumu, DB'deki güncel `students.user_id` ve application/student bağıyla yetkilendirilir. Geçmiş snapshot'ın sentetik actor ID'si değiştirilmez; yeni rıza ve gönderim receipt'i gerçek oturum ID'sini tutar.
- TEST acente/sub-acente/staff kayıtları ayrı doğrulanır. İlişki, aktif hesap ve staff permission'ları aynı transaction içinde yeniden okunur; cache/grant varsayımı yoktur. Acente rıza/gönderim yapamaz. Branding tam bağlı acenteden alınır, üst acente logosu miras alınmaz.
- Adminin doğruladığı TEST kabul belgesi ve başvuru bağlamı kalıcı olarak kaydedilebilir. Etkin Application aşamasına ulaşıldığında normal writer ve stage-document hook'u dosyayı idempotent açar. Bekleme kaydı yeniden denemede kullanılabilir. Bu dilim Lead/Student/work writer bağlantılarını henüz tamamlamaz.
- Portal menüsü yalnız sunucunun erişim verdiği TEST hesabında görünür. Portal mevcut güvenli nesne-yükleme ve belge kayıt akışını kullanır. Kendi yüklemesi `unverified` kalır; öğrenci kendisini doğrulayamaz. fileData, local fileKey ve aynı origin canonical storage URL desteklenir; harici URL fetch edilmez. PDF/JPEG/PNG imza/MIME, 2MiB ve 5s okuma sınırları vardır.
- Değişmiş/silinmiş belge değerlendirmeyi durdurur fakat güvenli replacement yolunu kilitlemez. Yeni sürüm eskisini geçmişte korur, önceki gönderimi ve rapor güncelliğini geçersiz kılar.
- Yerel kanıt: odaklı unit/render 49/49; yeni reader 3/3; admin UI/i18n 4/4. Bağımsız disposable PostgreSQL `127.0.0.1:5437/fasos_visa_workflow_test` üzerinde katalog HTTP 7/7, mevcut workflow HTTP 10/10 ve yeni normal-session lifecycle HTTP 6/6 geçti. İlk workflow çalışmasında disposable branding fixture'ının eksik olduğu görüldü; gerekli izole fixture eklenince tekrar geçti. API/FE typecheck yeniden çalıştırılıyor; staging deploy ve tarayıcı kabulü henüz yapılmadı.
- PostgreSQL Windows'ta Unicode binary path ile initdb başarısız oldu; vendor binaries'e ASCII junction ve ayrı Temp data diziniyle başarıyla kuruldu. Eski yerel DB veya staging DB kullanılmadı. Test cluster iş sonunda durdurulacak.
- Sunucuda salt okunur kontrol: source hâlâ `e523f94242d2f3696ed61f7a7c1b5f449f66e328`; sunucu saati 29 Kasım 21:22 UTC idi. Kaynak tarihlerine otomatik güncelleme yapılmadı; UTC güncellik kapısı korunuyor.

### Henüz kapanmayanlar

Lead/Student/bağımsız pipeline olaylarının açık başvuru bağları; kaynakla sürümlü koşul değerlendirmesi; rıza bağlı değerlendirme yürütmesi; tam portal upload/negatif UI kabulü; pozitif tamamlanmış rapor için doğru türlerde TEST belgeler; normal-session agency HTTP testleri; mock kanal tekrar/izolasyon/restart kabulü; staging deploy ve son uçtan uca inceleme. Gerçek öğrenci/AI sağlayıcı açılışı ve ürün skoru onayı bu sentetik teslimle elde edilmiş sayılmaz.

## Yerel dilim 2 — kalıcı sentetik değerlendirme yürütmesi

- `TEST-KNOWN-ANSWER-1` yalnız test doğruluğu önceden bilinen, deterministik PDF fixture byte hash'lerini tanır. Yabancı/gerçek görünen belgeyi doğrulanmış saymaz; OCR veya gerçek AI belge doğruluğu iddiası yoktur. Dosya/model/web aktarımı yapılmaz. Aynı adapter sözleşmesi gerçek sağlayıcı için açılmış değildir.
- İş, öğrencinin onay/gönderim hash'ine ve doğru/onaylı/güncel kaynaklara bağlı olarak kalıcı pending/completed/cancelled durumları tutar. Aynı input aynı işi sürdürür; source/evidence/consent değişimi geç gelen çıktıyı reddeder. Ham belge receipt'i değiştirilmez; değerlendirme ayrı türev sonuçtur.
- Koşul true/false/unknown çıktısı aynı kaynak ve girdi sürümüne bağlıdır. Unknown koşul finali engeller. Bu, yetkili gerçek kural/fact doğrulaması yerine konacak bir serbest admin karar alanı değildir.
- Yeni çıktıda assessment hash'i rapor tekilleştirme ve güncellik kontrolüne dahil edildi; eski ön rapor, aynı ham input üzerinde yeni değerlendirme sonucu çıkınca güncel gösterilmez. Eski PDF bytes/snapshot korunur.
- Dört yeni evaluation testi ve mevcut workflow/render ile 26/26 PASS. Disposable HTTP lifecycle 7/7: normal oturum → rıza/gönderim → pending job → listener restart → aynı job → sentetik 95/100 tamamlanmış rapor → yetkili PDF; ikinci çağrıda aynı report ID. Gerçek kişiler, gerçek mesaj, production veya migration kullanılmadı.
- İlk dilim için staging birleşik aday `fd0cc2355afc3641cc459d0bb98a37f893bd7e46`; izole Linux build exit0, image `editorial-fd0cc235`. Dağıtım başlatıldı; health/runtime/UI kabulü ayrıca doğrulanacak. Bu ikinci yerel dilim henüz staging'e gönderilmedi.

## Dilim 3 — bütün aşamalar ve normal portal kabulü

- Açık activationBinding: Application, öğrencinin kendi Student/converted Lead kaydı veya yöneticinin seçtiği tek TEST work kartı. Aynı adlı stage farklı pipeline'da eşleşmez; isim/telefon/e-posta benzerliğiyle kayıt birleştirilmez. Tekil ve bulk stage writer hook'ları commit sonrasında çalışır; legacy işlem başarısını geri almaz.
- İlk etkin aşamadan sonra erişim latched kalır. Sonraki stage'e geçiş dosyayı kapatmaz; canlı ownership, kabul kanıtı, kaynak ve öğrenci rızası kontrolleri sürer. Bekleme kaydında yönetici Retry, olası commit/hook kesintisini idempotent telafi eder.
- Gerçek normal TEST öğrenci hesabı #15, kendi öğrenci #11 / application #6 bağından portalı açtı; normal OTP doğrulaması, kendi actor ID'siyle rıza, canonical storage üzerinden TEST pasaport yükleme, gönderim ve v7 ön PDF indirme staging UI'de geçti. Admin simülasyonu öğrenci rızası sayılmadı. İlk dilim staging release `staging-20261129T213852Z-fd0cc2355afc`.
- Kaynak eskimiş olsa bile öğrenci rızasını geri çekebilir. Tekrarlanan rıza/gönderim eski işleri bozmaz. Withdraw pending değerlendirmeyi iptal eder; eski PDF snapshot'ı korunur. UI'de koşullu gereklilik, belge değerlendirme bekliyor ve kritik eksik ayrıldı; 6 yeni metin 23 dilde tamamlandı. Portal workflow cache'i hesap/role bağlıdır.
- Windows: API/UI TypeScript PASS; 57 unit/render PASS (EN/TR/AR/ZH gerçek ağsız Chromium dahil), 5 admin/i18n PASS, 23 dil key/placeholder parity PASS. Disposable normal-session HTTP 10/10 PASS: parent/sub-agent/staff izin iptali, rıza geri çekme, stale kaynak, bütün stage türleri, listener restart ve idempotent tamamlanmış TEST raporu dahil. Bu sayı sentetik doğruluk testidir; gerçek AI/OCR accuracy kanıtı değildir.
- Eksik ürün kapıları: gerçek belge extraction/model sağlayıcısı ve ürün skor ağırlıkları onayı, tüm vatandaşlık/ikamet kombinasyonlarında bağımsız kaynak doğrulaması, gerçek kişilerle izinli pilot. Hiçbiri bu TEST kabulüyle otomatik açılmaz. Normal record-bound case iletişim izni varsayılmaz; gerçek kuyruk ve sağlayıcılar kapalıdır.
- Bu dilimin staging build/deploy, güncel UI ve final sentetik fixture değerlendirmesi sonraki kanıt kaydında belirtilecek; henüz dağıtılmış sayılmaz.

## Son durum — staging release ve kapanış ayrımı

Son kabul ve açık kapılar `VISA_PREPARATION_GUNCEL.md` başında kanonik olarak tutulur. Taslak PR #51; source feature `7228cc11`, staging integration `36031c3ff020a78f37ebeb84a99d45f1f9c195ec`, release `staging-20261129T222825Z-36031c3ff020`.

| İş | Son doğrulanmış durum |
|---|---|
| 1 Aşama bağlantısı | Önceden doğrulanmış TEST registration için Application/Student/converted Lead/explicit work-card tekil+bulk hook ve idempotent Retry uygulandı; isolated HTTP PASS. |
| 2 Portal/onay | Normal öğrenci staging UI PASS; parent/subagent/staff/stranger ve revocation HTTP PASS. Normal acente browser pilotu açık. |
| 3 Belgeler | Canonical object upload staging normal öğrenciyle 16 TEST belge; ayrı koşul fixture sürümü; değiştirme/silme/hash/MIME/URL/red testleri PASS. Tarihsel dosyalar korunur. |
| 4 Koşullu gereklilik | Sürüm bağlı true/false/unknown; unknown kritik engel. Staging kontrollü 1 not applicable/15 verified türev sonuç. Gerçek koşul evidence doğruluğu onayı açık. |
| 5 Değerlendirme | Kalıcı known-answer fixture adapter, consent/submission/input/source/hash kontrolleri, restart/retry PASS. Gerçek AI/OCR sağlayıcı değerlendirmesi tamamlanmadı. |
| 6 Kaynaklar | 38 rota/140 kaynak korundu; güncel/onaylı/tam eşleşme zorunlu. Tüm kombinasyonların kaynak onayı tamamlanmış değildir. |
| 7 Bildirim/E2E | Mock ve deny/dedup/suppression/quiet-hour testleri PASS. Normal TEST öğrenci v9 completed95 PDF UI PASS; gerçek gönderim yok. |
| 8 Son kontrol | Birleşik Linux build 206+5+77 PASS; 23 dil; EN/AR UI + 4'er PDF sayfası. V7 ve V9 hashes aynı; production/migration yok. Güncel mobil viewport görsel kabulü açık; mevcut araç 390 isteğine rağmen1280 ölçüldü. |

Disposable PostgreSQL5437 test cluster durduruldu. Eski output/pdf dosyaları korunur; git'e alınmaz. Kapsam dışı canlı kapılar tamamlandı diye etiketlenmez.
