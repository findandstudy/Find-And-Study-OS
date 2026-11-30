# Public list SSR/React çeviri eşliği

Kullanıcının talebi: CI’daki Urduca metin uyumsuzluğunu düzelt, testleri ve staging kontrolünü yap; vize ekranları, belgeleri ve raporları koru.

Kök neden: publicCatalogRenderReadModel içindeki ilk HTML başlık/açıklama tablosu, React’in kullandığı mevcut çevirilerden gerideydi. Urduca yanında Türkmençe, Kırgızca, Kazakça, Özbekçe ve Tacikçede aynı fark vardı. Yalnız bu altı sunucu tablosu girdisi mevcut kanonik frontend çevirilerine eşitlendi. Yeni çeviri üretilmedi; İngilizce/diğer17 dil ve frontend JSON dosyaları değişmedi. Mevcut23 dil parity testi aynen korundu.

Kaynak commit928163c4, branch codex/staging-public-list-copy-parity-20261130, PR60/PR59 üzerine. Tek runtime dosyasında6 satır; vize frontend/backend, skor, PDF, belge/rıza/rapor state ve migration farkı yoktur.

Yerel test: public-catalog-render paketindeki72 test PASS;23 dil SSR/React eşliği dahil. Staging dağıtım öncesi ham HTML /ur/programs başlığı eski “تلاش پروگرام”, /ur/countries eski “مطالعے کی تحقیق سمت” idi. Koruma kontrolü STUDENT_UX_DATA_UNCHANGED 3 2 2 geçti.

## Son teslim ve doğrulama

- Runtime kaynak928163c4; test uyarlamaları7517a8d0/e57ccf5a/abfc609b; son code-bearing head abfc609b3ff62038b56d5c7c31857af54db81514.
- Staging entegrasyon source5fef702083729b67b780a9bfd1b94c1e95e99e6f; release staging-20261130T112937Z-5fef70208372; image findandstudy-staging-app:editorial-5fef7020; deploy exit0.
- Staging’e önceden eklenmiş güvenli HTML sanitizer ve content-network cache sarmalayıcısı korunur. İki eski kaynak-metni test beklentisi hem mevcut kanonik hem staging davranışını denetleyecek şekilde düzeltildi: script markup reddi, gerçek metin varlığı, cache bypass’ın cached read’den önce oluşması ve sarmalayıcının doğru yardımcısını çağırması zorunlu kalır. Runtime bu davranışlar değiştirilmedi. İlk dar ön kontrol, eski image ortak kütüphanesinde yeni export olmadığı için uygun değildi; api-zod yeniden derlenerek72/72 geçiş doğrulandı.
- Tam staging build220 frontend+7 admin+115 vize/API+72 public render =414 PASS,1 disposable DB SKIP;23 dil render/parity ve UI/API typecheck/build PASS.
- Dağıtım sonrası ham HTTP: ur/tk/ky/kk/uz/tg × programs/countries =12/12 HTTP200; her h1 mevcut frontend çeviri sözlüğüyle birebir aynı. Urduca eski SSR metni artık gönderilmiyor.
- UI: Urduca programlar ve ülkeler açıldı, RTL navigasyon/katalog göründü, error logu boş. Sayfa yönetimindeki mevcut hero başlıkları (پروگرام / ممالک) ve içerik override’ları korunmuştur; varsayılan SSR eşliği ile CMS başlık politikası birbirinin yerine geçirilmemiştir.
- Kullanıcının açık normal TEST öğrenci18 oturumu: dashboard2 kart/1 bekleyen; vize son rapor üstte, altışarlı sayfalama, ikinci sayfada iki Unknown ve final disabled durumu korundu. Yeni belge/rıza/değerlendirme/rapor oluşturulmadı.
- Salt okunur kanıt: STUDENT_UX_DATA_UNCHANGED 3 2 2; belge, vize belge/rapor, rıza/gönderim/evaluation hash’leri aynı. Aynı v2 PDF tekrar indirildi, SHA-25651ea1978c9249878d6d82245b707d120a22c88a3b8a4b80ab62b2a1d154daaf2 öncekiyle aynı.
- Health/dbConnected, clean source, nonroot/read-only/healthy ve aynı DB deploy kapısında geçti. Provider off/manifest0/live false/email disabled/jobs false. Migration, üretim veya gerçek gönderim yok.

## CI sonucu ve açık kapı

abfc609b exact-head: Institution Admissions run46409428103 bütün3 işi SUCCESS; Portal Automation run46409428196 bütün3 işi SUCCESS. Convergence run46409428008 Windows ve iki PostgreSQL işi SUCCESS; Linux işi çeviri/public render/typecheck/build/i18n aşamalarını geçti, Detect tenant-writer inventory drift aşamasında27 önceden sınıflandırılmamış writer dosyası nedeniyle durdu (job141816286540). Urduca hata çözülmüştür; bütün CI yeşil iddiası yoktur. Bu görev writer allowlist/classification veya güvenlik kapısı değiştirmez; PR60 taslak, merge/production-ready değildir.

Host kanıt dizini önceki staging görev dizinidir: public-copy-preflight-final.log, build-public-copy-accepted.log, deploy-public-copy.log ve student-ux-preserved.json. İlgisiz output/PDF dosyaları korunmuştur.

