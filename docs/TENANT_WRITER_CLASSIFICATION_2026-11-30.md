# 27 writer dosyasının güvenli sınıflandırılması — 30 Kasım 2026

[Taslak PR61](https://github.com/findandstudy/Find-And-Study-OS/pull/61), PR60 üzerine kuruludur. Kod başı `3de3f421ae7525f84b841797d7aa3c47201455c8`.

## Kapsam ve güvenlik sınırı

`security/tenant-writer-registry.json` içine 27 eksik dosya için sahiplik, sorumlu alan, risk ve işlem açıklaması eklendi. Her yeni kayıt `quarantine_required` ve `externalPilot=quarantine` durumundadır: 10 critical, 14 high, 3 medium. Gerçek DB/rol değişiklikleri, ihracat, dış sağlayıcı, bildirim/worker işlemleri; yalnız okuma yapan veya yardımcı adı nedeniyle muhafazakâr taramaya takılan dosyalardan notlarla ayrılmıştır. Yanlış pozitifler taramadan çıkarılmadı ve canlı kullanım izni almadı.

Önceki 212 kayıt, politika ve precedence alanları deep-equality ile korundu. Tarayıcı, CI workflow ve uygulama kaynak dosyalarının Git blob kimlikleri başlangıçla aynıdır. İlk commit'teki test-step eki sonraki commit'te geri alındı; son farkta workflow değişikliği yoktur. Yeni yedi test yerel disposable fixture üzerinde çalışır; mevcut CI komutu aynen korunur.

## Doğrulama

- Normal envanter: **239/239 dosya**, **3.076 işlem noktası**, **0 hata**.
- Pilot allowlist: **0**; karantinada **239** dosya.
- Strict envanter: beklenen exit 1; **185 yüksek/kritik karantina reddi** sürer. Bu bir deploy/pilot GO sonucu değildir.
- Yeni scanner testleri **7/7 PASS**: eksik/tekrarlı kayıt, geçersiz sahiplik, boş sorumlu, karantinadayken pilot izni ve strict reddi dahil.
- Linux güvenlik test yürütücüsü testleri **11/11 PASS**; toplam **18/18 PASS**.
- Ayrı eski rol envanteri **77 drift hatası** verir. Hash/sayaçlar körlemesine yenilenmedi; güvenlik kapısı korunur.
- Eylül frozen convergence manifestinin doğrudan yerel testleri bu staging hattında **9 PASS / 2 FAIL**. Eski dondurulmuş kaynak kapsamı ve altyapı blob pinleri bu hat için yenilenmemiştir. Manifest veya mevcut CI branch koşulu değiştirilmedi; bu çalışma bağımsız review yerine geçmez.

## Mevcut vize verilerinin korunması

Uygulama, frontend, PDF, kaynak, belge, skor, rıza ve rapor kodunda fark yoktur. DB bağlantısı/yazımı, migration, değerlendirme, rapor üretimi, gönderim veya deploy çalıştırılmadı. Staging release `staging-20261130T112937Z-5fef70208372` korunur. Önceki görevde doğrulanan test öğrenci kayıtları değiştirilmedi; bu görev yeni UI veya PDF testi iddiası taşımaz. Mevcut untracked output/PDF klasörleri aynen bırakıldı.

## CI

Exact kod başı için [Convergence run46411363311](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46411363311) tamamlandı. Windows portability/typecheck ve iki PostgreSQL işi **SUCCESS**. Linux job141822919499 typecheck, uygulama derlemeleri/bundle bütçeleri, i18n ve **tenant-writer inventory drift** adımlarını geçti; sonraki **legacy role-gate inventory drift** adımında **FAIL** oldu. Bu nedenle daha sonraki live security regressions adımı çalışmadı. 27 dosyalık engel kapalı, genel CI hâlâ kırmızıdır. PR taslaktır; merge veya production deploy yapılmadı.
