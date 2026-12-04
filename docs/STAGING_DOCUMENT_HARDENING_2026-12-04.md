# Staging — belge audit / güvenli log / ZIP-PDF sınırları

Tarih: 4 Aralık 2026 (Europe/Istanbul). Kapsam: yalnız staging. Apply, gerçek veri eşitlemesi, GitHub CI ve foundation rollout kapsam dışıdır.

## Düzeltmeler

- Belge POST/PATCH business değişimi ve audit receipt aynı PostgreSQL transaction’ındadır. Yeni sürüm ekleme, önceki sürümü emekliye ayırma, profil kopyası, missing-request yanıtı ve finalized upload grant tüketimi audit hatasında geri alınır. Audit metadata yalnız alan adları ve ilişki ID’leri içerir; belge adı, notu ve URL’si kaydedilmez. Fiziksel object storage PostgreSQL transaction’ının parçası değildir; mevcut upload doğrulama/recompression politikası değişmedi.
- Commit sonrası bildirim/fotoğraf/education/fulfillment hataları business işlemi başarısızmış gibi 500 döndürmez; güvenli operasyon olayı üretir. Bu hook’lar durable outbox’a dönüştürülmedi.
- Production API ve yedi worker girişinde console.error/warn yalnız izinli olay/kategori/kod ve sunucunun UUID trace ID’sini yazar. Ham Error.message/stack/cause, SQL/parametreler, URL, nesne payload’u yazılmaz. HTTP global hata yanıtı sabit mesajdır; eksik dosya yanıtı storage key içermez. Slow-request ve request-performance telemetrisi istemci ID’si veya ham URL kullanmaz. Bu, tüm INFO/business audit verisinin genel redaksiyonu ya da geçmiş log temizliği değildir.
- ZIP: 50 dosya, toplam 50 MiB giriş / 55 MiB çıktı. PDF: 20 dosya, toplam 25 MiB giriş / 25 MiB çıktı, 500 sayfa. Tek dosya 25 MiB, okuma 10 saniye, işlem iptal eşiği 30 saniye. İki aktif iş, dört kuyruk ve 5 saniye kuyruk bekleme sınırı, 768 MiB muhasebeleştirilen rezerv vardır.
- PDF parse ve ZIP üretimi 128 MiB JS heap sınırı olan sonlandırılabilir worker’da yapılır; istemci kopması/deadline thread’i sonlandırır. Slot kaynak/worker/yanıt cleanup tamamlanmadan serbest bırakılmaz. JS heap sınırı tüm native/external RSS için OS garantisi değildir; staging container 2 GiB sınırı ek savunmadır. DB cleanup mevcut statement/connection timeout’larına bağlı olduğundan 30 saniye iptal eşiği mutlak uçtan uca kapanma süresi iddiası değildir.
- Metadata sorguları base64 gövdeyi topluca yüklemez; bounded içerik okuması kullanılır. Eksik/bozuk kaynak atlanarak kısmi ZIP/PDF başarılı döndürülmez. Yetki ve belge binding’i çıktıdan önce yeniden doğrulanır. URL-only belgeler uzak ağdan çekilmez; tekil indirme davranışı korunur.
- Kaynak sınırı hata mesajı mevcut UI düzeninde 23 dile çevrildi. Rol/tenant gates, migration SQL, ayarlar ve limitleri gevşeten env override eklenmedi.

## Yerel ve izole doğrulama

Yeni gerçek worker/HTTP/log/PG testleri, mevcut owned corridor/güvenlik/rol/belge komşuluk testleri, typecheck ve canonical build kanıtları tamamlanınca aşağıya işlenir. İzole DB yalnız fasos_apply_local, 127.0.0.1:5433 ve kapalı dış entegrasyonla çalışır; gerçek staging verisi fixture’a taşınmaz.

## Yayın ve veri koruma

Henüz yayın sonucu kaydedilmedi. Yayında fresh backup + izole restore proof, exact source/155-ledger gate, yalnız app container değişimi ve 31 tablo + private storage hash karşılaştırması zorunludur. Apply ve diğer container’lar değişmez. App replacement kısa geçici erişim kesintisi oluşturabilir; sıfır kesinti iddiası yoktur.

## Açık sınırlar

Bu çalışma bütün legacy route’ların tenant/RLS sertifikasyonu veya bağımsız penetrasyon testi değildir. Diğer legacy mutasyonların audit/outbox kapsamı, bağımsız güvenlik incelemesi, üretim yük/DR tatbikatı ve CI ödeme kapısı ayrı işlerdir. Mevcut public/legacy quarantine ve rollout kapıları korunur.
