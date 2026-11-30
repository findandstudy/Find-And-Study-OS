# Vize hazırlığı — seçim ve toplu işlemler

[Taslak PR64](https://github.com/findandstudy/Find-And-Study-OS/pull/64) · kaynak commit `2d5ab98475239b6810d7795f991d7adcb3e7e1b8`

**Son kabul — dağıtıldı:** WishlistPR65 ile birleşik staging source `5a137a93110d2007a05f9193b6ad45a201fbb6cc`, release `staging-20261130T151418Z-5a137a93110d`. Aşağıdaki önceki auth/deploy bekleme kaydı tarihsel hazırlık kanıtıdır. Sunucu366PASS+1DBSKIP/buildexit0; app-only, aynıDB, UID10042/read-only/healthy ve kapalı entegrasyonlar doğrulandı. Katalog/workflow/ikiPDFhash birebir aynı,38rota/140kaynak ve12+2rapor korunur.

Staging admin UI: Overview/Destinations/Routes/Source/Students seçimleri ve kısmi checkbox görünür. Türkiye pause önizlemesi eligible1/skipped0 ile açılıp Cancel edildi; gerçek katalog durumu değiştirilmedi. Kendi TEST-EDUCATION taslağı yayın önizlemesi eligible0/skipped1, bağımsız reviewer açıklaması ve disabledConfirm ile doğru engellendi. Sekme/öğrenci arama değişiminde seçim temizlenir; tek TEST-SOURCE seçili CSV normal UI'dan indirildi. Rota/kaynak yayını/arşivi yapılmadı; öğrenci Students readonly kaldı. Wishlist ve öğrenci vize/PDF kabul ayrıntısı `STUDENT_WISHLIST_MANAGEMENT_2026-11-30.md` içinde. Admin dar ekranın son kabulü bu turda ayrıca yapılmadı; önceki yerel minimum tablo genişliği kontrolüyle karıştırılmaz.

## İşlevler

- Destinasyon, rota, kaynak ve yetkili öğrenci listelerinde satır seçimi, görünenlerin tamamını seçme, kısmi seçim göstergesi, seçili satır vurgusu ve seçimi temizleme.
- Filtre, sekme, kapsam, kayıt listesi veya revision değişiminde seçim sıfırlanır. Gizli/kaldırılmış kayıtlar işleme dahil edilmez.
- Destinasyonlarda toplu duraklatma/yeniden açma. Mevcut ülke notu/ismi korunur; katalog kullanılabilirliği sunucuda yeniden kontrol edilir.
- Rota ve kaynaklarda toplu yayın/arşiv. Her kaydın revision, rol, bağımsız reviewer ve kaynak geçerliliği mevcut endpointlerde yeniden kontrol edilir. Öğrenci dosyası veya kaynakların içeriğini keyfî güncelleyen bir bulk endpoint yoktur.
- İşlem öncesi uygun/atlanacak kayıtlar ve nedenleri gösterilir. İşlem sıralıdır; ilk hatada durur. Tamamlanan, atlanan, hatalı ve işlenmemiş kayıtlar ayrı gösterilir. Belirsiz cevap otomatik yeniden denenmez; çift tıklama kilidi vardır. Mutating batch en fazla 500 kayıttır.
- Seçilen kayıtların CSV özeti indirilebilir. Formül başlangıçları etkisizleştirilir; tırnak/çok satırlı değer ve Türkçe/diğer diller korunur. CSV bir özet çıktısıdır; mevcut tam XLSX şablon/içe aktarma/roundtrip akışı ayrıdır.
- Students salt-okunur kalır: seçili dosya özetleri ve her dosyanın en son raporuna toplu erişim. Yeni rıza, değerlendirme, belge, gönderim veya rapor oluşturmaz. PDF endpointi indirme sırasında yetkiyi yine doğrular.
- 23 dil; araç çubuğu dar alanda sarılır, tablolar minimum sütun genişliğiyle kendi alanında yatay kayar.

## Test kanıtı

- Yerel: 6 yeni bulk +7 admin workspace +9 portal projection = **22 frontend**, mevcut hazırlık14 +workflow15 = **29 API**, toplam **51/51 PASS**.
- TypeScript ve production frontend build PASS. 23 dilde key/placeholder parity PASS. Writer ve legacy-role envanterleri sıfır hata; güvenlik/karantina/allowlist değişikliği yok.
- Yerel sentetik UI: tekli/kısmi/tüm seçim, işlem önizlemesi, ilk kayıtta başarı/ikinci kayıtta stale hatası/üçüncü kaydı işlememe, bağımsız reviewer nedeniyle 0 uygun/2 atlandı ve disabled Confirm, filtre değişiminde seçim temizliği, kaynak CSV indirme, iki öğrencinin son rapor bağlantıları ve Türkçe/Arapça metinler doğrulandı. İlk dar ekran kontrolünde sıkışan sütunlar için minimum genişlik eklendi. Son mobil ekran kontrolü ve gerçek staging UI kabulü hâlâ açık; yerel test staging testi diye sunulmaz.
- Sunucu adayı yalnız staging `5fef7020` üzerine feature cherry-pick'i: `ac1251652a3509ec6a3aeb58ed2cb9b6b74007a8`. 29 frontend/test dosyası; `artifacts/api-server`, `lib`, `deploy` delta yok. Build exit0; image `findandstudy-staging-app:editorial-ac125165`. İzole container UID/GID10042, network none ile derlendi. Sunucunun mevcut build scriptindeki test grupları **220+22+115=357 PASS, 1 DB SKIP, 0 FAIL**.
- API dist yeniden derlenmedi; eski ve aday image API ağaç SHA-256 eşliği: `de80b926534930d15c40a1998bfe83e598733feffb5e9845a1554d5b465f107f`.

## Kayıt koruması ve dağıtım durumu

**Dağıtım yapılmadı.** Aktif staging hâlâ kaynak `5fef702083729b67b780a9bfd1b94c1e95e99e6f`, release `staging-20261130T112937Z-5fef70208372`.

Sunucunun daha önce oluşturduğu staging zinciri GitHub'da bulunmuyor; adaydan GitHub push işlemi kimlik doğrulama istiyor. Eksik base SHA yerelden de GitHub'dan getirilemedi. Feature branch'i doğrudan staging checkout'una geçirmek 138 dosyada ilgisiz fark yaratacağından yapılmadı. Aynı nedenle mevcut kaynak/rol envanterleri geriye alınmadı. Hazırlanan deploy scripti exact remote branch head'ini doğrulamadan ilerlemez. Yetki/remote kontrolü gevşetilmedi, kimlik bilgisi kopyalanmadı veya yeni token üretilmedi.

Hazırlık öncesi/sonrası salt-okunur aggregate karşılaştırması:

- Katalog: 38 rota, 140 kaynak; hash `40e1ef705eabf2fed2adbdb6c0ba297018b78fdc45b2c70c0c7feab34528f033` aynı.
- İş akışı hash `c107a1d461e102b0900d1508b138132120cc20a69a2cdb060497d5cf413578ae` aynı; TEST-APPLICATION-6 12 rapor, TEST-APPLICATION-8 2 rapor.
- Öğrenci6 son PDF SHA-256 `cc1a21e44933277b51d52d09712700f11d08f94e7cb3353a0516707938cd7a44` aynı.
- Öğrenci8 son PDF SHA-256 `51ea1978c9249878d6d82245b707d120a22c88a3b8a4b80ab62b2a1d154daaf2` aynı.

Sunucu paketi `/tmp/staging-visa-bulk-actions-20261130/` altında: clean candidate `source`, `build.sh`, `build.log`, `build.exit=0`, `deploy.sh`, mevcut rollback helper kopyası ve yalnız hash içeren preservation snapshot. Deploy scripti henüz çalıştırılmadı. Source checkout Git işlemlerinde mevcut hosting operatörünü kullanır; image build/runtime10042:10042 korunur. Production, migration, gerçek mesaj, öğrenci belgesi ve model çağrısı yoktur.

Gerekli sonraki adım: sunucudaki mevcut GitHub push kimlik doğrulamasını kullanıcı tamamlar; exact aday remote'a aktarılır. Sonra mevcut staging-only deploy/rollback kontrolleri, aynı snapshot karşılaştırması, masaüstü/dar ekran admin UI ve iki mevcut rapor indirmesi tamamlanır. Mevcut bağımsız kaynak yayın onayı bu görevle yapılmaz.

CI: exact kod head'i `2d5ab984` için üç workflow da SUCCESS: Institution [46434665938](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46434665938), Convergence [46434665995](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46434665995), Portal [46434665876](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46434665876). Sonraki yalnız dokümantasyon head'leri bu kod kanıtıyla karıştırılmaz.
