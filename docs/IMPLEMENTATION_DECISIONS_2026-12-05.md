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

1. Atama/alan eşleme, ortak belge incelemesi, doğrudan öğrenci rızası ve ayrı legacy eğitim yazıcısı düzeltmeleri staging'de doğrulandı.
2. Akışa özel onaylı provider adapter/fallback uygulaması ve testi sürüyor; yetki/consent hatalarında fallback yok.
3. Tek uyruk/uygunluk değerlendirmesi, akademik başvuru niyetini incelemeye alma, karşılaştırılabilir alternatif sıralama ve dondurulmuş teklif.
4. Kalıcı bildirim kuyruk operatör UI'ı ve policy/receipt bağlı alternatif mesajları.
5. AI Personas + Team Designer/Workspace ortak içerik/sosyal medya pilotu; gerçek scope/bütçe ve insan yayın onayı.
6. Güvenli merge önizleme/komut, Reports export ve gerçek belge/provider kabul paketleri.

Bu dosya bütün modüller tamamlandı iddiası değildir. Institution/Journey/Portal/Social gerçek kullanım kapıları ve gerçek provider kabulü kanıt olmadan açılmaz. GitHub CI kullanıcı talimatıyla bekler; yerel/izole test kanıtı CI sonucu diye sunulmaz.

## İkinci dilimin staging kanıtı

Kaynak `57457a6b1ab51b4dcd4b88bd799b75d6ebab517a`, release `staging-20261205T075426Z-57457a6b1ab5`, taslak PR #102. Ledger 158/158; fresh/prefix/replay PASS. 41 gerçek PostgreSQL kontrolü ve son altı EN/TR/AR browser vakası PASS. Workspace typecheck, API/UI build, güvenlik zinciri, owned-corridor ve iki envanter PASS. 25 iş tablosunun artık yeni nullable alanları da dahil tüm mevcut değerleri, 374 özel dosya, konfigürasyon ve diğer container kimlikleri aynı. 22.988.317 bayt yedek network-none restore ile 10 tabloya karşı doğrulandı.

Aynı TEST Visa Agency Student hesabında 7 mevcut belge korunmuş; diploma yeniden yüklenmeden açılmış, manuel alan önizlemesi ve katalog GPA/exam seçenekleri görülmüş, kaydetmeden iptal edilmiştir. Adminin öğrenci olarak görüntülediği oturum gerçek öğrenci rızası diye sayılmaz. Bu incelemede eksik doğrudan öğrenci oturumu kapısı ayrıca fark edilmiştir: izleyen güvenlik yaması AI okuma ve tüm profil onaylarını impersonation/API-token/eksik-yanlış oturum için reddeder. Manuel önizleme salt-okunur kalır. Staging'de vekil oturumla rıza/onay verilmemiştir.

## Doğrudan öğrenci rızası oturum sınırı

`studentConsentSession` yalnız aynı öğrenciye ait aktif, normal cookie oturumunu kabul eder. `originalSid` bulunan/malformed vekil oturumu, Bearer/API-token, eksik veya başka kullanıcıya bağlı oturum AI okumayı ve bütün onayları reddeder. Doğrulama hatası 503 ve kapalı sonuçtur; hata yanıtları private/no-store'dur. Manuel önizleme başvuru/belge sahipliğiyle salt-okunur kalır. UI bu durumu 23 dilde açıklar ve iki rıza denetimini kapatır. Var olan dosya yükleme yetkileri farklı bir komuttur; öğrenci rızası diye kaydedilmez.

51 PostgreSQL kontrolü gerçek kalıcı session kaydıyla normal onay ve vekil/eksik/yanlış/token retlerini doğrular. Son yayın ve UI kanıtı ayrıca kaydedilecek; mevcut provider kapıları açılmaz. Yapılandırılmış eğitim kayıtlarının daha geniş alan eşlemesi ve gerçek provider/OCR doğruluk kabulü bu profil alanı paketinin tamamlanma iddiasına dahil değildir.

## Üçüncü dilimin staging kanıtı

Kaynak `990f045d2fe92cc2b2c7545f3354e59f47108604`, release `staging-20261205T081216Z-990f045d2fe9`, taslak PR #103. Ledger 158; migration eklenmedi. 51 PostgreSQL kontrolü, saf izin matrisi, workspace typecheck, API/UI build, yedi browser vakası ve güvenlik zinciri PASS. Aynı öğrenci admin vekil oturumuyla görüntülendiğinde AI okuma/onay düğmeleri kapalı, manuel önizleme salt-okunur; iptal ve asıl admin oturumuna dönüş doğrulandı. 25 iş tablosu, 374 dosya, ayarlar ve diğer container kimlikleri değişmedi. 22.993.397 bayt yedek network-none restore ile 10 çekirdek tabloya karşı doğrulandı.

## Dördüncü dilim — personel belge okuma yolundaki ayrı otomatik yazıcı

Kaynak taraması `/ai/extract-document` yolunda öğrenci ID'si verilince ayrı bir otomatik eğitim kaydı yazıcısı buldu. Bu yol kaldırıldı. Mevcut öğrenci için önce erişim doğrulanır, parent bağlantıları transaction içinde kilitlenip tekrar karşılaştırılır; yalnız kayıtlı eğitim belgelerine kalıcı inceleme isteği ve aynı transaction'da audit eklenir. Bu çağrı model/provider çalıştırmaz, mevcut profil/eğitim kaydını veya belgeyi değiştirmez. Kayıtlı belge yoksa 422, stale bağlamda 409, audit hatasında rollback/503 üretir. Yeni öğrenci belge okuması yalnız taslaktır ve mevcut live-integrations kapısına tabidir; kapı açılmadı.

31 gerçek PostgreSQL kontrolü; yetkisiz/eksik öğrenci, geçersiz ID, belge yokluğu, dedup, değişmez profil/eğitim/belge, audit fault rollback, parent drift ve provider kapalı durumunu kapsar. Ortak onay için önceki 51 kontrol tekrar PASS; 54 saf test, API typecheck/build, tam güvenlik zinciri ve 62 owned-corridor testi PASS. Dolaylı kalıcı inceleme çağrıları da writer tarayıcısına eklendi: 252 sınıflandırılmış dosya, 3.174 surface, 12 inceleme niyeti; dış izin listesi sıfır ve quarantine korunur. Rol envanteri de güncellendi, bypass eklenmedi. Staging yayın kanıtı izleyen kayıtta tutulacaktır.

## Dördüncü dilimin staging kanıtı

Kaynak `b9e8e65360f0f0e8e109257cd756f19060d4866d`, release `staging-20261205T084226Z-b9e8e65360f0`, taslak PR #104. Ledger 158; migration yok. 25 iş tablosu/tüm mevcut alanlar, 374 dosya içeriği, release/image dışındaki ayarlar ve diğer container kimlikleri aynı. 22.993.617 bayt yedek network-none restore ile 10 tabloya karşı doğrulandı. Runtime non-root/read-only/healthy ve public health exact release PASS. Aynı test öğrencisinin profili, 7 belgesi ve 1 başvuru bağlantısı UI'da görüldü; kaydetme/onay/silme veya provider çağrısı yapılmadı. Apply değişmedi.

## Beşinci dilim — belge sağlayıcıları ve akışa özel onay (yayın öncesi)

Anthropic/OpenAI/Gemini için ortak, sabit HTTPS hostlu ve yönlendirme takip etmeyen taşıyıcı eklendi. En fazla 5 belge, belge başına 5 MiB/toplam 10 MiB; kanonik base64 ve MIME imzası, sınırlı prompt/yanıt, 40 saniye attempt/120 saniye toplam bütçe, iptalde durma ve araç çağrısı/refusal/truncated/bozuk yanıtta kapalı sonuç vardır. Provider payload veya secret hata yanıtına/loga kopyalanmaz. Büyük base64 için başlangıçtaki iç içe regex'in stack-overflow ürettiği adversarial testte görüldü; doğrusal karakter doğrulaması + decode/re-encode ile düzeltildi. Bu bir gerçek provider/OCR doğruluk testi değildir.

Yedek listesi varsayılan boş, en fazla iki ve flow/model/connection kapsamlıdır. Ayrı normal admin cookie oturumu, içerik bağlı güncel önizleme sürümü ve açık onay gerekir. Actor/tarih sunucuda damgalanır; API token/vekil oturum veya sıradan extractor PUT bu onayı oluşturamaz. Policy/audit aynı transaction'dadır. İzin ve katalog/connection durumu her denemede tekrar okunur. Kimlik/rıza/policy/credential/refusal/output hatası fallback sebebi değildir; yalnız sınırlı geçici transport/408/429/5xx hatası onaylı yedeği deneyebilir. Cache'li eski bağlantı bu yeni taşıyıcıda kullanılmaz.

Öğrenci ortak inceleme ekranı gerçek önizleme hash'ine bağlı sağlayıcı sırasını gösterir ve okuma rızasını bu hash'e bağlar. Eski istemciler hash göstermeden yalnız birincil sağlayıcıyla devam eder; public/staff/agent/eski embed istemcilerine sessiz yedek izni verilmez. Bu istemciler için sağlayıcı önizleme/rıza UI köprüsü ayrı takip işidir. Bütün ana belge endpoint'lerinde üç primary adaptörü bağlıdır; admin extractor testinde kayıt aktive edilmeden model denenebilir fakat mevcut live-integrations kapısı kaldırılmaz. Staging anahtarları, aktiflikler ve onay listeleri değiştirilmez.

Widget'in mevcut Claude bağlantısı chatbot tarafından da kullanıldığından non-Claude belge extractor'ı kendi tanımlı bağlantısını kullanır; chatbot ayarı yeniden yazılmaz. Aynı sağlayıcı için geçersiz widget bağlantısı sessiz default bağlantıya düşmez. Bu ayrım, gerçek widget session token'ı ve yerel sahte provider yanıtlarıyla testlidir. Son yerel kanıt: 54 PostgreSQL kontrolü (concurrency, rollback, revocation, üç admin adapter, public/staff/embed, erken dizi sınırları), 51 ortak review kontrolü, 36 saf test, workspace typecheck/API/UI build, 23 dil, 7 eski belge + 3 yeni policy browser vakası PASS. Güvenlik zinciri, 63 owned-corridor testi ve final envanterler PASS. Yeni provider execution wrapper'ları da writer envanterine alındı; 254 dosya sınıflandırılmış, external allowlist sıfır ve quarantine korunur. Yayın öncesi yedek/restore, veri değişmezliği ve staging UI kanıtı ayrıca tutulacaktır.

Son savunma incelemesinde büyük dizilerin dönüştürülmeden önce sınırlandırılması da eklendi. 100.000 öğeli adversarial dizi hiçbir öğesi okunmadan reddedilir; personel/admin test uçları en fazla beş belge kabul eder. Yeniden çalıştırılan HTTP testlerinin önceki fixture'ın IP kotasına takıldığı görüldü; üretim limitleri değiştirilmedi veya testten kaçırılmadı. Yerel fixture her koşuda ayrı sentetik istemci IP/session kullanır; 54 PostgreSQL ve 63 owned-corridor kontrolü yeniden PASS. Yayın koruma ölçümü de AI ayarları ile `visa_preparation.catalogs/workflow_states/workflow_receipts` tablolarını açıkça kapsayacak şekilde genişletildi. Sorgular BEGIN READ ONLY, statement timeout ve RLS nedeniyle eksik satır görünürse hata verme sınırında, yalnız SHA-256 aggregate döndürür.


## Beşinci dilimin staging kanıtı

Kaynak `d28142e0d96fad6a6354a245d8687f2dfdbf724e`, release `staging-20261205T094255Z-d28142e0d96f`, taslak PR #105. Migration yok, ledger 158. 36 mevcut tablo (AI yapılandırmaları ve ayrı `visa_preparation` şemasındaki rapor/case JSON dahil), 374 özel dosya, release/image dışındaki ayarlar ve diğer container kimlikleri SHA-256 aggregate ile aynı; UI kontrolünden sonra tekrar PASS. 22.993.831 bayt yedek SHA-256 `f27a412fb28977d34c6976f4571d7868369fc34d925322b6e2d8c512a26a141a`; network-none restore 10 çekirdek tabloya karşı PASS. Normal admin UI'da mevcut inactive extractor/model değişmedi; yedek taslağı eklenip kaldırıldı, onay işaretlenmedi/kaydedilmedi; yeniden okuma “No backup approved” gösterdi. Runtime non-root/read-only/capDrop ALL, exact health release PASS. Gerçek provider çağrısı yapılmadı; Apply değişmedi.

## Altıncı dilim — eski belge istemcilerine sağlayıcı önizleme/onay köprüsü

Personel/acente yeni öğrenci taslakları, public başvuru ve embed modal/inline belge ekranları önceden metadata okur; sağlayıcı/model sırasını gösterir, ayrı onay kutusu sunar. Checkbox kendiliğinden seçilmez; dosya/hesap/oturum veya plan değişince önceki onay geçmez. Manuel giriş/Skip mevcut kurallarıyla çalışır. Personel bu işlemle mevcut öğrencinin profilini onaylayamaz; ortak doğrudan öğrenci onay yolu değişmez. Eski istemciler hâlâ primary-only; eksik hash hiçbir zaman yedek izni değildir.

Önizleme hash'i plan yanında actor+role veya public/widget application session bağlamına bağlıdır. Endpoint'ler arbitrary extractor/connection seçimi kabul etmez. Embed için aktif widget ve geçerli imzalı belge oturumu tekrar doğrulanır; anonim legacy embed onaylı fallback'e açılamaz. Gönderimden önce açık boolean onay ve aynı hash gerekir; eski hash/başka bağlam 409, eksik/geçersiz onay 400 ve sıfır provider çağrısı. Metadata private/no-store'dur, connection ID/prompt/secret/onaylayan kişi sızdırmaz. Önizleme için ayrı rate bucket; mevcut beş analiz hakkı ve provider kapıları değişmez.

Yerel testlerde gerçek dış servis yerine sentetik yanıtlar kullanılır. Staging anahtarları, active/scope ayarları ve fallback listeleri açılmaz veya dönüştürülmez. Mevcut stored-document review/profil onayı akışları korunur. Bu dilimin son QA ve yayın kanıtı ayrıca kaydedilecektir.


Altıncı dilim son yerel QA: 85 gerçek disposable PostgreSQL kontrolü (provider çağrıları tamamen intercept), 18 provider/disclosure saf testi, 51 ortak inceleme/oturum kontrolü ve 63 owned-corridor testi PASS. API ve UI typecheck, UI 23 dil/i18n/üretim build, API build, güvenlik zinciri ve envanterler PASS. 6 personel/acente EN/TR/AR + 2 public masaüstü/mobil + 4 gerçek server-generated embed modal/inline browser vakası PASS; ayrıca 7 mevcut belge/onay browser vakası PASS. Son 409 UI testi insan dilindeki hata mesajını ve yeniden onay gereğini doğrular; ilk selector tam metin aradığı için birleşik hata paragrafını bulamamış, fixture substring eşleşmesiyle düzeltilmiştir. Bu çalışma gerçek OCR/provider kabulü değildir. İstemcilerde onay paneli kaydırılan içeriktedir; mobil sabit aksiyon alanını büyütmez. Quarantine ve external allowlist 0 korunmuştur; migration yoktur.

## Altıncı dilimin staging kanıtı

Kaynak `ff9ded48bbd08373d9bfb873e3b381a663a6ca08`, release `staging-20261205T102535Z-ff9ded48bbd0`, taslak PR #106. 57 test edilmiş kaynak dosyası canonical LF hash ile commit'e eşlendi. Migration yok; ledger 158. UI kontrolünden önce ve sonra 36 tablo (AI ayarları ve visa rapor/case JSON dahil), 374 özel dosya içeriği, release/image dışındaki ayarlar ve diğer container kimlikleri aynı. 22.993.910 bayt yedek SHA-256 `55a1961dba04d18377b2a6c79975e3d5b2cf4c4d0543cde88fa0371c3d2e1c88`; network-none restore 10 çekirdek tablo için PASS. İmajın named USER'i `findandstudy`; ağsız `id` kontrolü ve runtime sayısal UID/GID 10042:10042, read-only root/capDrop ALL/healthy, exact public health release doğrulandı. Adminin yeni öğrenci modalında yalnız mevcut primary provider/model görüldü; boş taslakta checkbox işaretlenip Retry ile tekrar sıfırlandığı doğrulandı. Dosya/Analyze/save/send çalıştırılmadı; aynı test öğrencisinin 7 belgesi, mevcut profili ve başvuru bağlantısı korundu. Apply değişmedi, gerçek provider çağrısı ve yeni fallback onayı yok.

## Yedinci dilim — kayıt öncesi uygunluk ve alternatif önizlemesi (devam ediyor)

Kayıt öncesi eşleştirme ve seçilen program beyanında ortak katalog bağlı değerlendirici kullanılır. Doğrulanmış/güncel kurum uyruk reddi seçimden çıkarılır; eksik uyruk istenir, bilinmeyen/eski politika incelemede kalır. Akademik koşulu sağlamayan öğrencinin ilgisi yalnız `declared` kayıt profili olarak kabul edilir; bu yol application veya portal submission üretmez. Gerçek application oluşturma/gönderme yollarının ortak değerlendirmeye taşınması ayrı takip dilimidir; bu önizleme o geçişin tamamlanma iddiası değildir. Eski yönlendirme/exclusive-region kuralları değiştirilmez.

GPA ve sınavlar aktif Catalog Options ile, ölçek dönüşümü olmadan doğrulanır. Çift/bozuk tanım, belgesiz kriter, komponent ölçeği eksikliği veya sınav tarihi belirsizliği uygun diye işaretlenmez. Boş verification tarihi 1970 kabul edilemez. Alternatifler aynı program adı/eğitim dili/derece/ülke içinde, önce aynı şehir sonra aynı ülke sırasındadır; yalnız aktif katalogdaki aynı para birimi ve aynı ücret döneminin cent kesinlikli fiyatı karşılaştırılır. Diğerleri ayrı gruptadır; kur dönüşümü yapılmaz. Katalog sorgusu 1000, sonuç 100, alternatif 30 ile sınırlıdır ve daralma UI/API'da açıklanır. Önizleme detached JSON/hash'tir; `authorizationEffect=NONE`, verilmiş teklif veya kalıcı offer receipt değildir. Kalıcı teklif issuance/receipt işi ayrı tamamlanmalıdır. Mevcut kayıtlar backfill veya profil güncellemesine tabi değildir. UI onay/önizleme hatasında kayda devamı kapatır, ham API hatası göstermez, istekler iptal/zaman sınırına tabidir.

Yedinci dilim yerel QA: 26 saf uygunluk/eski eşleştirme testi; 24 gerçek disposable PostgreSQL/HTTP kontrolü; 63 owned-corridor ve tam güvenlik zinciri PASS. Workspace/API typecheck ve son UI iş mantığı typecheck PASS; API ve UI production build, 246 UI build kontrolü, 23 dil/SSR ve paket bütçesi PASS. Son EN/TR 1440/390 browser akışlarının dördü PASS: zorunlu uyruk, akademik inceleme uyarısı, gerekçe, aynı şehir/karşılaştırılabilir ücret ve ayrı ücretler, başarısız yenilemede önceki önizlemenin korunması/ham hata saklanması, alternatif seçimi ve yalnız hesap formuna devam. Mobil Türkçe footer taşması testte bulunup tek sütun responsive yerleşimle düzeltildi; taşma assertion'ı gevşetilmedi. Test düzeneğinde ülke fixture eksikliği, normalize email araması, statik sunucu son slash'ı ve Selected/Choose selector farkı düzeltilmiş, üretim kontrolleri değiştirilmemiştir. Gerçek mail/provider çağrısı yok. Envanter: 1040 route/822 auth/533 role/85 permission, 254 sınıflandırılmış writer/3185 surface, external allowlist 0; karantina korunur. Normalizasyonla `usd`/` USD ` aynı aktif katalog USD'si olarak karşılaştırılabilir; geçersiz/bilinmeyen currency yine ayrı kalır. PHONE_CODES mevcut dizisi canonical LF ile byte-equivalent doğrulandı. Runner'da Git metadata olmadığı için exact-source kanıtı dosya bazlı canonical LF SHA-256 ile tutulur; runner Git HEAD kanıtı iddia edilmez. Yayın/yedek/koruma ve staging UI kanıtı ayrıca kaydedilecektir.
