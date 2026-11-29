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
