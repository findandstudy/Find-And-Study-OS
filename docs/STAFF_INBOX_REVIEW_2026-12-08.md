# Staff Inbox incelemesi

8 Aralık 2026 · Find & Study OS

## Güncel kodun gösterdiği durum

| Konu | Mevcut dayanak | Karar |
| --- | --- | --- |
| AI yanıt taslağı | Otomatik botun bilgi kaynağı, program araması ve mesaj biçimlendirme kuralları mevcut. Bot ayrıca kayıt ve gönderim işlemlerini yönetiyor. | Personelin başlattığı ayrı taslak işlemi ortak kuralları kullanır. Yanıt İngilizce gelir. Doğrulanması gereken bilgiler personelin ekranında kalır. Yazılmış bir yanıtın üzerine yazmak için personel taslağı seçer. |
| Cevapsız soru ve yazım | Normal metin gönderimi, dosya yükleme, alıntı ve şablon gönderme ayrı akışlara sahip. | İki kontrol tek istekte çalışır. Tarayıcı en fazla 1,8 saniye bekler. Öneriyi uygulama veya yazıldığı gibi gönderme kararı personelde kalır. Dosyalar ayrı akışta kalır. |
| Eksik belge | Başvuru aşamasındaki talepler açık, yanıtlandı ve tamamlandı durumlarını taşıyor. Talep bazen kaynak aşamada açılıp başka bir aşamada bekliyor. | Yalnız mevcut aşamaya ait veya o aşamada bekleyen, personelin açtığı taleplerden taslak oluşturulur. Yanıtlanmış ve tamamlanmış talepler çıkarılır. Birden çok başvuru varsa personel başvuruyu seçer. |
| WhatsApp | Konuşmanın son gelen mesajına göre pencere ve mevcut onaylı şablon seçici zaten var. | Pencere kapalıyken mevcut şablon seçici kullanılır. Şablonun gönderici hat için onayı mevcut gönderim akışında doğrulanır. [WhatsApp işletme politikası](https://whatsappbusiness.com/policy/) |
| Bekleme ve erteleme | Kalite puanı ilk cevapsız mesajdan ortalama yanıt süresi ölçüyor. Inbox göstergesi ise son mesaj yönüne bakıyor. | Bu ekran son gelen mesajdan itibaren takvim saatini gösterir. Başarılı personel yanıtı süreyi durdurur. Bot, not ve başarısız gönderim süreyi durdurmaz. Erteleme kullanıcıya özeldir. Yeni gelen mesaj veya süre bitişi konuşmayı listeye döndürür. |
| Lead kaynağı | Lead ve embed teslimleri kaynak URL’si ile UTM bilgilerini zaten saklıyor. Embed adı saklanabiliyor. Formun sayfadaki konumu her kayıtta bulunmuyor. | Sağ panel doğrulanabilen kayıtları gösterir. URL sorgusu ve fragment çıkarılır. Dış sitelerden otomatik favicon yüklemesi ve yeni form konumu verisi ayrı ele alınır. |
| CRM tutarlılığı | Lead durumu satış hunisini, öğrenci durumu öğrenci yaşam döngüsünü temsil ediyor. Yönetimde kayıt birleştirme önizlemesi var. | Farklı durumlar yan yana gösterilir. Ad uyuşmazlığı doğrulama için işaretlenir. Durum eşitleme ve birleştirme yürütme ayrı veri işlemleridir. |
| Personel çalışma saatleri | Personel kartında gün, başlangıç ve bitiş saatleri, kullanıcıda saat dilimi alanı var. | Günlük özet için mevcut veriler kullanılabilir. Birden çok vardiya, gece yarısını geçen mesai ve hafta sonu varsayılanı teslimat başlamadan tanımlanır. |

Yeni AI çağrıları yalnız özellik, konuşma kimliği, model, sonuç, süre ve token sayısı kaydeder. Sağlayıcı kapalıyken staging’deki sentetik konuşma dış çağrı yapmadan aynı arayüzü kullanır. Sonnet ve Haiku modelleri ayar üzerinden değiştirilebilir. [Anthropic model kimlikleri](https://platform.claude.com/docs/en/models/overview)

## Sonraki değişikliklerin kabul koşulları

**Aciliyet** için gelen mesaj önce kaydedilir. Arka plandaki sınıflandırma mesaj kimliğine göre tek kez çalışır. Model başarısız olduğunda konuşma görünür kalır ve hata ayrı ölçülür. Personel bir işareti kaldırdığında aynı mesaj işareti geri getirmez. Önce sentetik ödeme, vize, şikâyet ve iptal örnekleriyle yanlış işaretleme oranı ölçülür.

**Birleştirme** için telefon, e-posta ve pasaport eşleşmeleri inceleme adayı üretir. Ortak numara veya tek bir benzer ad karar verdirmez. Mevcut önizleme başlangıç noktasıdır. Uygulamadan önce başvuru, belge, görev, konuşma ve not bağlantıları için aktarım kapsamı, eşzamanlı değişiklik kontrolü, bağımsız onay, kayıtların korunması ve gerçek geri alma provası gerekir.

**Günlük özet** için ilk aşama panelde önizlemedir. Personel kendi konuşmalarını, yönetici yalnız yetkili olduğu ekibi görür. Yeni e-posta kuralı için aynı alıcıya aynı yerel gün içinde bir gönderim, saat dilimi ve vardiya gününün doğrulanması, sentetik teslimat testi ve açık etkinleştirme gerekir. Var olan başvuru bildirimleri kendi kurallarıyla çalışır.

**Kaynak ikonu** için siteye ait küçük görsel önce mevcut onaylı varlıklarla eşleştirilir. Logo eksikse yerel site ikonu kullanılır. Formun konumu için sitenin veya widget’ın kontrollü bir tanım vermesi gerekir. Eski kayıtlar eldeki URL ve UTM verisiyle gösterilir.

## Staging kabul senaryoları

- Her kapı kapalıyken mevcut metin, dosya, şablon ve otomatik durum bildirimi yolları eski giriş noktalarını kullanır.
- Taslak düğmesi bir gönderim kaydı oluşturmaz. Boş metin kutusu dolar, yazılmış yanıt yeni taslakla kendiliğinden değişmez.
- Düzeltme ve cevapsız soru aynı bildirimde görülebilir. Süre aşımı özgün metnin normal gönderim yoluna dönmesini sağlar.
- Farklı başvuru, kapanmış talep ve kimlik doğrulaması bekleyen belge birbirine karışmaz.
- On iki saati geçen konuşma aynı satırda işaretlenir. Erteleme başka personelin listesine uygulanmaz.
- Yeni gelen mesaj, erteleme bitmeden konuşmayı listeye döndürür. Eski bekleme sayacı yalnız başarılı personel yanıtıyla kapanır.
- Kaynak ve CRM karşılaştırması yalnız erişim yetkisi olan konuşmada görünür. Birleştirme önizlemesi kayıtları değiştirmez.

## İkinci staging paketi

- **Aciliyet.** Kaydedilmiş gelen mesaj kendi kimliğiyle bir kez sınıflandırılır. Ödeme, vize ve son tarih, şikâyet ve iptal işaretleri ayrı gösterilir. Bir hata mesajın alınmasını etkilemez. Personelin kaldırdığı işaret aynı mesaj için geri gelmez. Cevap bekleyen listelerinde öncelik, mevcut sıralamayla birlikte uygulanır.
- **Mesai sonu özeti.** Kişisel özet, atanmış konuşmaları ve takip işlerini kullanır. Yönetici özeti yetkili ekip için kişi bazında sayıları gösterir. Son vardiya, saat dilimi, mesaisiz gün ve geceyi aşan vardiya hesaplanır. Aynı alıcı için bir yerel günde tek kayıt oluşur. Staging çalıştırması sentetik alıcıya ait bir deneme kaydı yazar.
- **Öğrenci birleştirme.** Data Quality ekranındaki önizleme taşınacak bağlantıları gösterir. Başka bir yetkili yönetici işlemi onaylar. Başvurular, belgeler, konuşma bağlantıları, takipler ve notlar kendi kimliklerini korur. Kaynak profil arşivlenir. Onaydan önce değişen kapsam ve geri almadan önce değişen kayıtlar işlemi durdurur. Yürütme staging’de tanımlı sentetik çiftlerle sınırlıdır.
- **Kaynak ikonu.** Sitenin mevcut favicon’u Find & Study alan adları için gösterilir. Diğer kaynaklarda aynı arayüzde yerel site ikonu ile kaynak alan adı ve varsa form adı görünür.
