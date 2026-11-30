# AI belge yükleme — GPA ve sınav puanı staging kabulü

30 Kasım 2026. [Taslak PR74](https://github.com/findandstudy/Find-And-Study-OS/pull/74). Kod: `edcd0047961e973899dadc3a3215be5d26f361a5`, belge koruma düzeltmesi: `faa7b2ff2ce53c2086070f09fd27c15b419a0988`. Birleşik staging kaynak: `763afd5bc0aa4a23aa78472281ca7dbd61917cf7`; release: `staging-20261130T201547Z-763afd5bc0aa`. Sağlık ve DB bağlantısı başarılıdır.

## Değişiklik

Intake, yapılandırılmış etkin AI sağlayıcısını kullanır. GPA özgün ölçeğiyle, sınav adı katalog koduyla normalize edilir. Güncel Catalog Options tanımları AI önerisine ve sunucu doğrulamasına bağlanır. Öneri, öğrenci alanları seçip ayrıca profil güncellemesini onaylamadan yazılmaz. Öğrenci yüklemeleri artık önceki aynı tür belgeyi otomatik arşivlemez; staff/agent sürümleme davranışı ve yetki kontrolleri korunur.

Global entegrasyonları açmadan yalnız sentetik test için default-off, en fazla bir saatlik, staging origin/actor/student/gerçek dosya SHA-256 bağı olan dar test politikası eklendi. Kimlik veya byte uyuşmazlığı sağlayıcı erişiminden önce reddedilir. İşlem başına en fazla iki sentetik AI önizleme, mevcut rate limit, timeout ve cevap boyutu sınırları uygulanır. Bu gerçek öğrenciler için AI aktivasyonu değildir.

## Gerçek UI ve AI testi

Normal öğrenci user18/student12 ile My Documents ortak intake akışı kullanıldı. İki sayfalık açıkça sentetik PDF, gerçek yapılandırılmış OpenAI sağlayıcısınca okundu. SHA-256: `42410f210f2d563db822faa5a38343b3134be58c0a159213fdd58353a1ca46d4`.

- AI sonucu: `3.75 / 4` ve `IELTS_ACADEMIC 6.5`; UI: 4-point / 3.75 ve IELTS Academic / 6.5.
- Başlangıçta alan seçimleri ve profil onayı boştu. İki alan seçiliyken de onaysız Save Changes kapalıydı.
- Sunucuda okuma rızası yokken 400, kayıt onayı yokken 400, `4.01 / 4` için 422, izinli hash dışı eski belge için 422; profil aynı kaldı.
- UI'da iki puan açık onayla kaydedildi; başarı mesajı görüldü. My Profile ve tam sayfa yenileme aynı puanları gösterdi.
- Test sonunda başlangıçtaki boş puanlar geri kaydedildi. 20 input/select/textarea değeri test öncesiyle birebir eşleşti; son servis restart'ı sonrası da aynıydı. UI console error: 0.

## Belge ve rapor koruması

İlk test yüklemesi eski `other` belge49'u otomatik arşivledi. Kalıcı byte silinmedi. Belge49 exact id/student/type/scope/fileKey/name koşullarıyla yalnız staging DB'de transaction ve audit kaydıyla geri getirildi. Yalnız recovery `updatedAt` zamanı değişti; diğer bütün alanlar korundu. Bu kusur kodda düzeltildi ve aynı UI yüklemesi yeni release üzerinde tekrarlandı: eski belgeler aktif kaldı.

Test öncesindeki beş belgenin tüm içerik referansları ve metadata'sı korunur (belge49 recovery timestamp istisnası yukarıda). İki yeni sentetik PDF kaydı51/52 kaldı; toplam7 aktif belge. Katalog seçeneklerinin tam grouped JSON'u aynı. Vize katalog/workflow hash'leri aynı;38 rota/140 kaynak, app6:12 ve app8:2 rapor, iki önceki PDF SHA-256 değeri aynı.

Geçici test izni kaldırıldı; app.env başlangıç baseline'ına döndü. Global live integrations=false, email disabled=true, background jobs=false, Journey=off değişmedi. Son app-only restart sağlıklı; staging DB container kimliği ve başlangıç zamanı korundu. Production, Next, migration, rol grant, gerçek başvuru veya mesaj işlemi yapılmadı.

## Kontroller

API tip kontrolü ve build PASS. Host test grupları37+32+22+115 =206 PASS,1 disposable-DB SKIP,0 FAIL. Yerel intake8 PASS. Role inventory mevcut quarantine/authorization sınıflarını korur.

Exact son kod CI'ları SUCCESS: [Convergence46503698885](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46503698885), [Institution46503698812](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46503698812), [Portal46503699436](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46503699436). Bu kod SHA'sının kanıtıdır; birleşik staging SHA'sına ait CI iddiası değildir. Host kanıt paketi: `/tmp/staging-ai-intake-score-20261130`.
