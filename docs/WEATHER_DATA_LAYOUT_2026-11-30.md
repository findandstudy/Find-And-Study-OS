# Weather Data yerleşimi — 30 Kasım 2026

[Taslak PR75](https://github.com/findandstudy/Find-And-Study-OS/pull/75). Kapsam yalnız `artifacts/edcons/src/pages/admin/Catalog.tsx`. Özellik kodu `2844af03b22b37976ad838e808e9bb207f8605e0`; staging entegrasyon adayı `bbd79a04c6154f02670c64e4228cfb579c949c3e`.

## İnceleme ve değişiklik

Mevcut yönetim ekranı önce normal Super Admin oturumunda gezildi. Ekranda5 durum sayacı, saatlik kota, provider enable, maskeli key değiştirme,1–45 batch, otomatik zamanlama, son/gelecek run bilgileri, test/refresh/save, şehir arama,6 durum filtresi ve20 satırlık sayfalama vardır. Başlangıç1100px viewport ölçümü: sayfa1315px; şehir tablosunun minimum genişliği grid'in `1fr` kolonunu büyütüyordu.

Grid içerik kolonu `minmax(0,1fr)` ve `min-w-0` ile sınırlandı. Sayaçlar sıkıştırıldı. Bağlantı ve zamanlama ayarları standart açılır Settings bölümünde, bütün mevcut kontroller ve uyarılarla korunur. Mobil Weather Data görünümünde uzun kategori listesi yerine kategori seçici sunulur. Şehir tablosu klavyeyle odaklanabilen, yüksekliği sınırlı ve başlığı sabit ayrı scroll alanıdır. Yeni metin veya çeviri eklenmedi; mevcut tasarım bileşenleri kullanılır.

WeatherOptionsPanel'daki30 event handler/value/checked/disabled/min/max JSX niteliği önce/sonra TypeScript AST karşılaştırmasında aynı. API kaynakları, kota/izin kuralları, credentials ve mutation sözleşmeleri değiştirilmedi.

## Doğrulama durumu

Yerel frontend typecheck PASS;9 pure city-weather testi PASS; role inventory sıfır hata. DB gerektiren kota testi yerelde DATABASE_URL olmadan çalıştırılamadı; bu görünüm değişikliğinde backend değişmedi ve bu test için staging DB kullanılmadı. Build ve staging UI kabulü henüz sürmektedir; aşağıdaki kabul eki tamamlanmadan dağıtılmış/kabul edilmiş sayılmaz.

## Staging kabul eki — tamamlandı

Yukarıdaki bekleyen durum bu ekle supersede edilir. App-only deploy: `staging-20261130T203023Z-bbd79a04c615`, kaynak `bbd79a04c6154f02670c64e4228cfb579c949c3e`, build/deploy exit0. Son public health aynı release ve `dbConnected=true`. Önceki release'in API bundle ağacı SHA-256 `405cdca80f15db579342d9fdb348ad0c0afe84fda807aede63fb00f7ba82db0a` ile birebir aynı; yalnız frontend çıktı değişti. Staging DB container kimliği ve başlangıç zamanı korundu; mevcut non-root/read-only ve entegrasyon/email/jobs/Journey bayrakları aynı.

Frontend build içindeki237 test, i18n23 dil, typecheck, Vite ve bundle kontrolleri PASS.9 pure weather testi de PASS. Exact feature-code CI üç SUCCESS: [Convergence46506148527](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46506148527), [Institution46506148493](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46506148493), [Portal46506148457](https://github.com/findandstudy/Find-And-Study-OS/actions/runs/46506148457). Ayrı staging integration SHA'sının CI kanıtı olarak sunulmaz.

Gerçek Super Admin UI:1100px viewport'ta page width1100 ve ayarlar açıkken1085;390px viewport'ta375. Sayfa yatay taşması yok. Settings aç/kapat ve klavye Enter, tüm mevcut ayar alanları/3aksiyon, provider off→automatic disabled→geri on, batch99→45 clamp, Toronto araması, fresh boş sonucu, tüm6 durum seçeneği, Page2/6→Page1/6 ve Reload list PASS. Şehir scroll region tabIndex0; ArrowRight sonrası scrollLeft40, sticky header; mobile tablo820px iç genişliği yalnız240px bölgesinde kayar. Mobil kategori seçici görünür. API key password kalır;390px'te üç aksiyonun tümü sayfa sınırlarında. UI console error0. Viewport override reset edildi; admin Weather Data sekmesi açık bırakıldı.

Fonksiyon kaybını test etmek için gerçek sağlayıcı Test connection/Refresh due çağrısı veya Settings save yapılmadı; ayar değişiklikleri yalnız yerel formda geri alındı. Mevcut handler/disabled/value AST eşliği, aynı API bundle ve UI bağımlılıklarıyla kontrol edildi. Tam weather settings JSON, tüm şehir satırları, Catalog Options JSON ve7 mevcut öğrenci belgesi aynı; şehir endpoint'inin her yanıtta değişen yalnız `meta.generatedAt` alanı karşılaştırmada dışlandı. Vize38 rota/140 kaynak/katalog+workflow hash,12+2 rapor ve iki mevcut PDF SHA-256 aynı. Yeni belge/rapor/veri yazılmadı. Production, Next, migration, provider credential veya izin değişikliği yok. Host kanıtı `/tmp/staging-weather-layout-20261130`.
