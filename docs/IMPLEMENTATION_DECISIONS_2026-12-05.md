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

## Açıklamalar ve önerilen çalışma sınırları

### Eğitim çıkarımı

Ortak öğrenci belge akışı öneri → öğrenci onayı → kayıt kullanır. Ayrı otomatik eğitim çıkarımı personel/acente yüklemesinde boş eğitim alanlarını doğrudan doldurabilir ve process içi setImmediate/inFlight kullanır. Hedef, aynı öneri/onay sözleşmesi ve kalıcı iş niyetidir; mevcut dolu bilgiler ezilmez. Öğrenci onayı ile danışmanın hazırlaması ayrı aktör eylemleridir.

### Mükerrer birleştirme önerisi — henüz uygulanmadı

Önce salt-okunur merge önizlemesi: aynı kişi kanıtları, çelişkiler, ana kayıt seçimi ve taşınacak tüm ilişkiler gösterilir. Sonra ayrı insan onaylı atomik komut gerekir. Aynı e-posta/telefon tek başına otomatik merge yetkisi değildir. Finans/rapor/belge geçmişi silinmez; eski kimlik ve ilişki izi korunur. Geri alma/alias tasarımı yapılmadan veri birleştirilmez.

### Visa kabulü

Anonimleştirilmiş gerçek taramalar ve kontrollü bozulmuş/çelişkili varyantlar için ground truth, alan bazlı doğruluk ve unknown davranışı gerekir. Yerel test altyapısı sentetik dosyalarla geliştirilebilir; bu gerçek belge doğruluk kabulü değildir. Gerçek kişisel belge veya yeni sağlayıcı çağrısı bu başlangıçta yapılmaz.

## Bağımsız başlayan iş: Lead Auto Assignment

İzole PostgreSQL 16, kapalı dış entegrasyon/e-posta/background kapıları. Başlangıç matrisi 21 kontrol: 13 geçti, 6 hata, 2 şehir semantiği gözlemi. Eşzamanlı 30 farklı lead 10/10/10 dağıldı; fakat üniversitenin özel alanı eşleşmedi, aynı lead yarışı cursor'ı gereksiz ilerletti, pasif/yanlış rol/yabancı şubeli personel seçilebildi, audit fault atamayı geri almadı.

Yerel ilk düzeltme yalnız bu bağımsız hatalara yöneliktir: lead satırı ve seçilen kural kilidi, güncel aktif rol/şube kontrolü, atama + audit + null-fill cascade aynı transaction, üniversitenin kendi alanının eşleştirilmesi. Yeni kriter şeması/arayüzü henüz uygulanmadı. Şehir için mevcut serbest metin davranışı başarılı yeni ürün kriteri olarak kabul edilmez.

## Sonraki uygulama sırası

1. Bağımsız atama düzeltmesinin negatif/race/API görünürlük regresyonunu bitir.
2. Ayrı kriter alanları ve güvenli eski kural geçişi; rule preview ile hangi kriterin eşleştiğini göster.
3. Genel Extract yolunu ortak öneri/onay servisine bağla; otomatik eğitim yolunu aynı modele geçir. Sağlayıcı adapter'ı ile onaylı fallback ayrı tutulur.
4. Uyruk bağlamı + tek uygunluk değerlendirmesi + alternatif sıralama ve dondurulmuş teklif üretimi.
5. Bildirim kuyruk yönetimi ve alternatif mesajları için mevcut kanal policy/receipt bağlantıları.
6. İçerik/sosyal medya AI ekibi: organizasyon → yetki/bütçe → taslak işler → insan onayı → izinli yürütme/receipt. Mock sınırı kanıtsız kaldırılmaz.
7. Güvenli merge tasarımı, Reports export ve gerçek belge/provider kabulü ayrı inceleme paketleri.

Bu belge tamamlama iddiası değildir; onaylı kararlar ile uygulanmış ilk dilimi ayırır.

## İlk yayın dilimi — alan eşleme ve atama

Additive migration 0156 yalnız nullable yapılandırılmış criteria ve lead residence_city/target_city alanlarını ekler; UPDATE/DELETE/backfill içermez. Mevcut country ikamet, interestedCountry hedef ülke olarak ayrı kullanılır. Yeni alanlar lead oluşturma/düzenlemede yazılabilir; notlardan değer türetilmez. Beş yapılandırılmış alan AND ile birlikte, her alanın seçimleri OR ile eşleşir. Eksik veri eşleşme değildir. Yeni kuralın üniversite filtresi yalnız ilgili üniversite alanından tam isimle eşleşir; legacy davranış ayrı korunur.

23 dilde alanlar ve dönüşüm metinleri eklendi. Dönüşüm modalı ortak Dialog ile odak/Escape davranışını kullanır. Eski kuralları toptan dönüştüren, durduran veya kullanıcı yerine alan anlamını seçen bir migration yoktur.

Güncel gerçek PostgreSQL matrisi 52/52 PASS, ertelenen kriter kontrolü 0; API/workspace typecheck, güvenlik zinciri ve 60/60 owned-corridor testi PASS. Yeni yayın tamamlanana kadar runtime/staging doğrulaması yapılmış sayılmaz. Diğer modül işleri ayrı sırada açık kalır.

## Yerel doğrulama sonucu

Son gerçek PostgreSQL matrisi: 28 kontrol, 26 PASS, 0 FAIL, 2 ertelenmiş kriter kontrolü. İki ertelenen kontrol eski şehir/serbest metin semantiğidir; yeni yapılandırılmış filtre kabulü olarak sayılmaz. Aynı lead'e eşzamanlı çağrılar tek dağıtım sırası tüketir; 30 ayrı eşzamanlı lead 10/10/10 dağılır. Audit veya downstream öğrenci yazma hatasında atama ve cursor geri alınır; manuel atama korunur. Gerçek Express liste/detay handler'larında atanan personelin erişimi ve diğer personelin reddi doğrulandı; bu tarayıcı veya tam oturum açma testi değildir.

API typecheck, güvenlik regresyon zinciri, 60/60 gerçek PostgreSQL owned-corridor testi, writer ve legacy role envanter kapıları PASS. Güvenlik kontrolleri/allowlist'ler gevşetilmedi. Kaynak commit 784a1beda üzerinden yerel çalışma dalı: codex/staging-lead-assignment-validation-20261205. Staging/Apply yayını, gerçek provider çağrısı veya mesaj gönderimi yapılmadı.

Kalan sınırlar: ayrı uyruk/ikamet/hedef kriterleri ve eski kural geçişi; ortak Extract/onay akışı ve provider fallback; AI organizasyonu; diğer modül işleri henüz uygulanmadı. Tüm legacy atama/backfill ailesinin atomik/outbox dönüşümü veya aynı öğrenciye bağlı farklı lead'lerin bütün yarış durumları için kabul iddiası yoktur. Hata enjeksiyonu, mevcut cascade hata logunun ham sorgu parametresi yazabildiğini de gösterdi; kapsamlı log redaksiyonu için takip maddesidir.
