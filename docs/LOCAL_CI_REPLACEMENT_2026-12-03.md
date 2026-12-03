# GitHub olmadan CI kapsamının yerel doğrulanması

Tarih: 3 Aralık 2026. İlgili taslak PR: https://github.com/findandstudy/Find-And-Study-OS/pull/94.

## Sonuç

| Kapsam | Çalıştırılan kontrol komutu | Son sonuç |
|---|---:|---|
| Windows taşınabilirliği | 28 | 28 PASS |
| Linux statik/güvenlik/derleme | 85 | 85 PASS |
| PostgreSQL migration ve yetki entegrasyonları | 42 | 42 PASS |
| Bildirim ve öğrenci–acente ilişkisi | 9 | 9 PASS |
| Toplam | 164 | 164 PASS |

Bunlar kontrol komutu sayılarıdır; tekil unit test sayısı değildir. Bazı komutlar birçok test paketini zincirleme çalıştırır. İlk koşu hataları gizlenmedi: JSON kanıtında ilk durumlar, düzeltme/yeniden koşu nedenleri ve log SHA-256 değerleri bulunur.

## Kapsam ve çalışma ortamı

- PR’da tetiklenen Live-first Convergence, Institution Admissions, Portal Automation ve Notification consistency workflow’ları kaynak alındı. Aynı platformdaki aynı komutlar uygun yerlerde tek çalıştırmayla karşılandı.
- Runtime kaynak kimliği: `6174fda795561bd965f37bf14afbd8696dcdcbbb`. Bu kimliğin son ürün kodu staging’deki önceki sürümle aynıdır. Yalnız test beklentilerini düzelten son commit: `54df5502a8854c948aa7823b342c4e80ab9d3de1`.
- Windows Node 24.22.3; Linux Node 24.22.2; iki tarafta exact pnpm 10.33.2. Windows frozen/offline install ve Linux temiz frozen-lockfile install PASS.
- PostgreSQL 16.15, CI workflow’undaki image digest ile çalıştırıldı. Test verileri yalnız yeni, tmpfs üzerinde geçici veritabanlarında üretildi.
- Linux statik testlerinin ağı kapalıydı. DB testleri yalnız dış erişimi olmayan Docker internal network ve kendi loopback adreslerini kullandı. Host portu yayımlanmadı; staging/Apply credential, storage veya DB mount edilmedi.
- Linux’taki tüm workspace typecheck, API ve arayüz üretim build’leri, çeviri eşitliği, public bundle bütçeleri, writer/rol envanterleri ve güvenlik regresyon zinciri geçti.
- 154 migration’ın temiz kurulumu, replay ve dondurulmuş 66 migration prefix’inden 154’e ilerleme geçti. Bu, gerçek Apply verisinin veya güncel canlı şemanın taşınma testi değildir.
- Control Plane, Student Journey G45, Institution RLS/intake/evidence-sharing, Reporting Center, sosyal yayın/reklam policy’leri, public web/catalogue, command adapter, durable audit, session lifecycle/repair testleri geçti.
- Portal kuyrukları, evidence, worker control, partner doğrulama, idempotency ve lifecycle senaryoları geçti. Gerçek kurum portalına submit yapılmadı.
- Bildirim tutarlılığı ve öğrenci–acente bağını kesme testleri geçti: yalnız açık başvuruların ayrılması, geçmiş rapor/finans/belgenin korunması, eşzamanlı yeniden bağlamanın reddi ve audit hatasında transaction rollback doğrulandı.

## Testlerde bulunan ve düzeltilen sapmalar

1. Migration authority testi eski 144 kayıt listesini pinliyordu. Mevcut 0144–0153 adları exact listeye eklendi; prefix/hash, sıra ve duplicate denetimleri korundu. SQL veya migration ledger değiştirilmedi.
2. Katalog testi export sırasında facet yüklememeyi ve application-period revision alanını tanımıyordu. Mevcut sözleşmeler doğrulanacak şekilde güncellendi; revision taşınması fixture’da açıkça kanıtlandı.
3. Optimistic concurrency testi eski millisecond-only predicate’i bekliyordu. Exact PostgreSQL timestamp eşitliği, mikro-saniye korunması, farklı görünen eski client sürümünün yeni gözlenen sürüme yükseltilmemesi ve transaction/audit/finance guard’ları doğrulandı.
4. PostgreSQL public catalogue testi, kısa makalede saklanan eski readTime=3 değerini bekliyordu. Görünür metinden hesaplanan 1 dakikalık sunumun kullanıldığı doğrulandı.

Yalnız bu dört test dosyası değiştirildi. Runtime uygulama kodu, yetkilendirme politikası, migration veya güvenlik eşiği değiştirilmedi. Bu nedenle yeni bir staging runtime yayını gerekmedi; mevcut staging ve Apply servisleri aynı kaldı.

## Ortam uyarlamaları ve ilk koşu kayıtları

- Windows test çalıştırıcısındaki fazladan BACKGROUND_JOBS_ENABLED=false, development varsayılanı testini etkiledi. Workflow’daki ortamla yeniden çalıştırıldı ve geçti; gerçek scheduler başlatılmadı.
- Windows git archive filtresi shell dosyalarına CRLF uygulamıştı. Final Linux yeniden koşuları kanonik Git checkout ile LF kullandı; shell dosyasına ürün değişikliği yapılmadı.
- Bildirim typecheck’leri ilk 1.5 GiB container’da V8 heap sınırına takıldı. API ve UI typecheck’leri ayrı 4 GiB container / 3 GiB V8 heap ile exit 0 tamamlandı.
- İlk PostgreSQL düzeninde sunucu portu 5433 idi. CI’daki gibi client loopback 5433 → gerçek PostgreSQL portu 5432 düzeni kuruldu. Test assertion’ları gevşetilmedi.

## Sınırlar ve temizlik

Bu sonuç GitHub Actions üzerinde yeşil run olduğu anlamına gelmez; hesap faturalama kilidi devam eder. GitHub runner kurulumu, token izinleri ve gerçek GitHub run kimliği burada taklit edilmedi. Sözleşme nesne erişimi, testin desteklediği yerel disposable hedef yoluyla doğrulandı. PR branch’i için geçerli olmayan frozen convergence manifest adımı ve yalnız workflow_dispatch ile açılan staging-adoption yayını çalıştırılmadı.

İlk koşular dahil loglar `C:/Yeni WEBSİTESİ/.runtime-tools/ci-parity-20261203` altında saklandı. 11 geçici test container’ı ve yalnız bu çalışma için oluşturulan internal network kaldırıldı; tmpfs veritabanları yok oldu. Başka container veya mevcut veritabanı değiştirilmedi. Gerçek veri, e-posta veya provider gönderimi kullanılmadı.

Makine okunabilir kanıt: `output/LOCAL_CI_REPLACEMENT_2026-12-03.json`.
