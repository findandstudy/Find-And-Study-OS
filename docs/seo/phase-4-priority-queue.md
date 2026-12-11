# Faz 4 · İlk 20 adresin staging durumu

11 Aralık 2026. Araştırma raporunun 14. bölümündeki sıralama ile Excel’deki sayfa ve soru eşleşmeleri esas alındı. Her önerilen adres staging’de açılıp ilk HTML’de sayfaya ait başlık olup olmadığı kontrol edildi.

| Sıra | Önerilen adres | Staging’de durum | İçerik için dayanak |
| ---: | --- | --- | --- |
| 1 | `/study-in-turkey/` | Mevcut ülke detayı. Ayrı genel rehber önizlemesi açık. | Mevcut ülke adresi ve dil eşleşmeleri korunarak örnek incelenecek. |
| 2 | `/cheapest-universities-in-turkey/` | Ücret karşılaştırması önizlemesi açık. | Üniversitelerin tarihli ücret tarifeleri ve mevcut CSV. |
| 3 | `/tuition-fees-in-turkey/` | Genel HTML kabuğu | Üniversite ve bölüm düzeyinde dönem, para birimi ve ücret birimi. |
| 4 | `/cost-of-studying-in-turkey/` | Genel HTML kabuğu | Şehir ve konaklama örnekleri. Öğrenim ve yaşam giderleri ayrı gösterilecek. |
| 5 | `/scholarships-in-turkey/` | Genel HTML kabuğu | Türkiye Bursları ve üniversitelerin yazılı burs koşulları. |
| 6 | `/turkiye-burslari-application-guide/` | Genel HTML kabuğu | Türkiye Bursları’nın yayımladığı dönem, kriterler ve resmî başvuru adımları. |
| 7 | `/study-medicine-in-turkey/` | Genel HTML kabuğu | Katalog ve üniversite müfredatı. Klinik dili ve tanınma karşılaştırması. |
| 8 | `/study-dentistry-in-turkey/` | Genel HTML kabuğu | Katalog ve üniversite müfredatı. Klinik eğitim ve kabul koşulları. |
| 9 | `/mbbs-in-turkey-fees/` | Genel HTML kabuğu | Tıp programlarının kurumdan doğrulanan, döneme ve dile bağlı ücretleri. |
| 10 | `/study-in-turkey-from-pakistan/` | Pakistan ülke rehberi önizlemesi açık. | IBCC, HEC, konsolosluk, üniversite ve SBP kaynakları. |
| 11 | `/study-in-turkey-from-nigeria/` | Genel HTML kabuğu | WAEC/NECO belgeleri, diplomaya ilişkin kabul koşulları, konsolosluk ve NGN karşılığı. |
| 12 | `/turkey-student-visa/` | Genel HTML kabuğu | [Mevcut vize rehberi](https://staging.findandstudy.com/en/student-visa-and-acceptance-letter/) ile amaç ve içerik çakışması değerlendirilecek. |
| 13 | `/universities-in-turkey-without-ielts/` | Genel HTML kabuğu | Güncel program bazında kabul edilen dil belgesi, muafiyet ve hazırlık koşulları. |
| 14 | `/masters-in-turkey/` | Genel HTML kabuğu | Enstitülerin başvuru duyuruları, tezli ve tezsiz programları, Katalog bağlantıları. |
| 15 | `/yos-exam/` | Genel HTML kabuğu | ÖSYM. Mevcut [Rusça TR-YÖS rehberi](https://staging.findandstudy.com/ru/yos/) bağlantısı korunacak. |
| 16 | `/how-to-apply-turkish-universities/` | Genel HTML kabuğu | YÖK çerçevesi ve üniversitelerin kendi süreçleri. |
| 17 | `/how-to-choose-education-consultant-turkey/` | Genel HTML kabuğu | Belge, ücret, iade, tavsiye ve gerçek değerlendirmeler için tarafsız kontrol listesi. |
| 18 | `/about/accreditations/` | Genel HTML kabuğu | Doğrulanabilir ICEF ve şirket kayıtları ile üniversite yetki belgeleri. |
| 19 | `/ar/study-in-turkey-ar/` | Mevcut 301, `/ar/study-in-turkey/` içerik sunuyor. | Arapça mevcut ülke adresi esas alınacak. |
| 20 | `/ru/study-in-turkey-ru/` | Mevcut 301, `/ru/study-in-turkey/` içerik sunuyor. | Rusça mevcut ülke adresi esas alınacak. |

Örneklerin editoryal onayından sonra üretim araştırmadaki sırayla ilerler. Fiyatı, tarihi veya yetki belgesi kaynaktan doğrulanmayı bekleyen sayfalar `needs_data` durumunda tutulur.
