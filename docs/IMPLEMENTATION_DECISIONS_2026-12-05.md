# 5 Aralık 2026 — modül tamamlama kararları ve bağımsız başlangıç

## Yetki ve kapsam

Kullanıcı önce ekli brifin detaylı okunmasını, karar gerektiren konuların sorulmasını ve bağımsız işlerin başlatılmasını istedi. Sonraki açık talimatla eski kuralları koruyan önizleme/alan eşleme geçişini ve kalan işlerin sırayla test edilerek staging'e yayınlanmasını onayladı. Apply değişmez. Gerçek kayıtlar, belgeler ve ayarlar korunur. GitHub CI bekler; dış mesaj/provider veya yayın güvenlik kapıları bu kapsamla kaldırılmaz.

## Kullanıcının netleştirdiği kararlar

1. Public programlar, portal Course Finder ve embed için uyruk zorunlu. Bilinen ve doğrulanmış kişi bağlamında tekrar sorulmaz; acentenin kendi uyruğu öğrenci yerine kullanılmaz. Kesin ret gizlenir ve sunucuda başvuru engellenir. Bilinmeyen/güncel olmayan kabul bilgisi gösterilir fakat uygun sayılmaz; incelemeye alınır.
2. Lead Auto Assignment: uyruk, ikamet ve hedef ülke/şehir ayrı filtreler olacak. Serbest notlar kaynak alanların yerine geçirilmeyecek.
3. Alternatif önerileri: aynı program/eğitim dili, önce aynı şehir sonra aynı ülkenin diğer şehirleri; şartları sağladığı kanıtlanabilen seçenekler. Ücret yakınlığı yalnız aynı para birimi ve ücret dönemiyle sıralanır; diğerleri ayrı gösterilir, sessiz kur/dönem dönüşümü yapılmaz.
4. GPA/dil vb. akademik şartı sağlayamayan öğrencinin başvuru niyeti alınır; uygunluk eksikliği saklanır. Kesin uyruk reddi bu kuralın istisnasıdır. Başvuru kaydı kurum kabulü veya kuruma otomatik gönderim anlamına gelmez.
5. Alternatif listesi ve teklif PDF'si hazır tutulur; ilk WhatsApp mesajı metin olur, cevap sonrası liste tek işlemle gönderilebilir. E-posta eki mevcut teklif düzeniyle hazırlanır. Kanal izinleri ve mevcut teslim kapıları korunur; bu karar staging'den gerçek kişilere mesaj gönderme izni değildir.
6. AI Personas + Team Designer/Workspace tek organizasyon olarak planlanır. İlk pilot içerik ve sosyal medya ekibidir; yayın insan onaylıdır. Mevcut yetki/bütçe güvenlik engelleri kaldırılarak değil, gerekli bağlantılar tamamlanarak ilerlenir.
7. AI fallback yalnız o belge akışı için açıkça onaylanmış yedek sağlayıcılara otomatik geçebilir. Genel bir API anahtarının varlığı belge aktarımı izni değildir. Rıza/yetki/doğrulama hatası başka sağlayıcıya geçilerek aşılmaz.

## Netleşen geçiş kararı

Kullanıcı: “Eski kuralları koru, önizleme ve alan eşlemesiyle dönüştür.” Eski kayıtlar NULL criteria ile eski davranışını korur. Yönetici ülke→uyruk/ikamet/hedef ve şehir→ikamet/hedef eşlemesini seçer; salt-okunur önizleme sonrasında açık onay verir. Önizlemeden sonra kural veya round-robin sırası değişmişse kayıt reddedilir ve yeni önizleme gerekir. Dönüşüm eski değerleri, personel listesini ve cursor'ı silmez/değiştirmez; kalıcı audit aynı transaction'dadır.

## Tamamlanan ilk yayın — atama ve alan eşleme

Staging kaynak commit'i `5e85da249e0c3a35165c0a88d36d14416615c14b`, release `staging-20261205T070959Z-5e85da249e0c`, taslak PR #101. Apply değişmedi. 0156 additive migration ile ledger 156→157 oldu; mevcut kuralların criteria değeri NULL kalır. Yönetici dönüşüm önizlemesini açıkça onaylamadan legacy eşleşmesi değişmez.

Beş kriter AND, alan içindeki seçimler OR ile eşleşir; notlardan uyruk/hedef/ikamet türetilmez. Önizleme kuralın güncel değerlerine ve round-robin cursor'ına bağlıdır; drift halinde dönüşüm reddedilir. Aktif/yetkili personel, branch erişimi, assignment/audit/cascade atomikliği ve yarış durumları testlidir.

Son kanıt: 57 gerçek PostgreSQL kontrolü, 60 mevcut owned-corridor testi, güvenlik zinciri, workspace typecheck, API/UI build ve 23 dil kontrolü PASS. EN masaüstü/TR mobil/AR RTL mobil tarayıcı matrisi PASS. Staging admin UI'da eski kural önizlemesi iptal edilerek ve yeni form doğrulaması kaydetmeden kontrol edildi.

Yayın öncesi checksum'lı 22.987.488 bayt yedek ayrı network-none PostgreSQL'de restore edildi; 10 çekirdek tablo karşılaştırması PASS. Yayın öncesi/sonrası 25 iş tablosu, 374 özel dosya içeriği, release/image dışındaki konfigürasyon ve diğer container kimlikleri aynıydı. İlk collector Python tuple/JSON list tür farkı nedeniyle false mismatch üretti; normalize edilmiş JSON eşitliği ve düzeltilmiş collector PASS. Runtime UID/GID 10042:10042, read-only root ve healthy doğrulandı.

## İkinci dilim — ortak belge incelemesi (yerel uygulama)

Legacy Extract ve otomatik eğitim çıkarımı doğrudan profil/eğitim kaydı yazmak yerine belgeye bağlı kalıcı inceleme işi oluşturur. Birincil upload/lead dönüşüm/adoption işlemlerinde istek ve audit aynı transaction'dadır; kullanıcı belgeyi My Documents'tan yeniden yüklemeden açar. Mevcut eğitim kayıtlarına backfill/silme yoktur. Öğrenci okuma izni, öneri önizlemesi, alan seçimi ve ayrı kayıt onayı verir; hiçbir alanı değiştirmeden incelemeyi tamamlayabilir. Bu işlem belgeyi doğrulanmış yapmaz.

0157 migration yalnız yeni inceleme tablosu/index ekler; mevcut belge, profil ve ayarlara UPDATE/DELETE yapmaz. İstek metadata'sının CASCADE davranışı mevcut yetkili hard-purge akışlarının önünü kesmez; audit ayrı korunur. Yinelenen otomatik tetikler tek istek/tek audit üretir. Eski tamamlanmış inceleme yeniden otomatik açılmaz; öğrenci mevcut belge inceleme düğmesinden yeni önizleme yapabilir.

Manuel önizleme belge baytlarını okumaz. AI yolu sahiplik/okuma onayı/provider kapılarından sonra sınırlı byte okuyabilir. GPA ve dil puanı yalnız katalog tanımlarıyla doğrulanır; onay transaction'ında tanımlar kilitlenip tekrar kontrol edilir. Eski sessiz eğitim yazıcısı kaldırıldığı için writer envanterinden çıkarıldı; yeni yazıcı aynı quarantine altında, external allowlist 0 kalır. Güvenlik kapıları gevşetilmez.

Gerçek provider/OCR doğruluk kabulü bu yerel matris değildir. UI fixture'ları gerçek model sonucu olarak sunulmaz; staging'de kapalı AI entegrasyonu açılmaz.

## Açık işlerin sırası

1. İkinci dilimin son regression/fresh-prefix testleri, staging yayını ve UI kontrolü.
2. Akışa özel onaylı provider adapter/fallback; yetki/consent hatalarında fallback yok.
3. Tek uyruk/uygunluk değerlendirmesi, akademik başvuru niyetini incelemeye alma, karşılaştırılabilir alternatif sıralama ve dondurulmuş teklif.
4. Kalıcı bildirim kuyruk operatör UI'ı ve policy/receipt bağlı alternatif mesajları.
5. AI Personas + Team Designer/Workspace ortak içerik/sosyal medya pilotu; gerçek scope/bütçe ve insan yayın onayı.
6. Güvenli merge önizleme/komut, Reports export ve gerçek belge/provider kabul paketleri.

Bu dosya bütün modüller tamamlandı iddiası değildir. Institution/Journey/Portal/Social gerçek kullanım kapıları ve gerçek provider kabulü kanıt olmadan açılmaz. GitHub CI kullanıcı talimatıyla bekler; yerel/izole test kanıtı CI sonucu diye sunulmaz.
