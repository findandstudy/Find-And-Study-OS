# Vize Hazırlığı — sentetik başvuru ve kapsam kontrolü

Tarih: 29 Kasım 2026. Yalnız staging; production, gerçek kişi, kurum başvurusu ve gerçek gönderim yok.

## Gerçekte tamamlanan

- UI ile öğrenci #11, TEST VISA EE STUDENT, test-visa-e2e-20261129@example.invalid oluşturuldu. Kayıt akışı için ayrı TEST Visa E2E 20261129 belge politikası eklendi; gerçek derece politikaları değiştirilmedi.
- Katalog United States boş telefon kodu +1 olarak düzeltildi. Sentetik telefon +12025550148 kullanıldı.
- Başvuru #6: Türkiye, Acıbadem, Bachelor of Computer Engineering (English); Inquiry. https://staging.findandstudy.com/staff/applications/6
- TEST ONLY / NO LEGAL EFFECT final kabul PDF fixture yüklendi. UI yalnız Offer Letter grubunu sağladığından burada TEST VISA EE STUDENT - Offer.pdf olarak tutuluyor; doğrulanmış final kabul veya depozito değildir. Açıklayıcı uygulama notu eklendi.
- Myanmar vatandaşı / Myanmar ikamet ve başvuru / Türkiye / Yangon kapsamı taslağa aktarıldı: TEST-TR-MM-MM-RGN. 16 belge, 3 adım, 1 kaynak. Kaynak: https://www.konsolosluk.gov.tr/home/showannouncement/414572 (28.08.2025). Resmi indeks içeriği okunabildi; doğrudan sayfa timeout verdi. Güncellik ve ücret teyitsiz, conflict=true, geçerlilik uzatılmadı; tarihsel ücret girilmedi. Yabancı ikamet sahiplerine genellenmedi.
- UI önizleme 21 yeni satır, Save draft, rota Draft ve bağımsız onay uyarısı, belgeler ve kaynak inceleme uyarısı doğrulandı. Yerel tekrar import 21 değişmedi.
- UI export (14) ile önceki export (13) karşılaştırıldı: 37 rota ve 139 kaynak birebir korundu. Yeni toplam 38 rota, 140 kaynak, 626 belge gerekliliği, 206 adım; 1018 workbook satırı. Önceki PDF kayıtları değiştirilmedi.

## Uçtan uca test başarısız / açık

- Students vize ekranı normal başvuru #6 sonrası hâlâ 0. Normal öğrenci/başvuru vize dosyasına bağlı değil. workflow/activate-test yalnız hardcoded TEST-APP fixture üretir; bu başvuruyu değerlendirdiği iddia edilemez.
- Güncel pipeline: Inquiry, Documents, Submitted, Offer, Visa Applied, Visa OK, Enrolled, Rejected. Ayrı Final Acceptance doğrulama/yükleme modeli yok. Offer yüklemesi otomatik final admission kanıtı sayılamaz.
- 0 onaylı güncel rota. Bağımsız onay atlanmadı, aynı hesap farklı kimlik taklidiyle onaylamadı. Öğrenci rızası taklit edilmedi. Skor/rapor üretilmedi.
- Sonraki uygulama: normal application kimliğine bağlı, sentetik kayıt sınırında case köprüsü; stage eligibility/final acceptance kanıtı, consent ve belge kullanım akışı. Ardından aynı app6 üzerinde değerlendirme ve PDF testi.

## Resmi kaynaklarda kalan teyitler

- Yeni Delhi: https://www.konsolosluk.gov.tr/Home/ShowAnnouncement/339693 yabancıların 90 günlük yerel izin, FRRO ve konsolosluk mektubu koşullarını yayımlıyor. Güncel çalışma listesi/başvuru merkezi teyidi tamamlandı sayılmadı; doğrudan mission sayfalarında erişim sorunları var.
- Ulanbator: https://ulanbator-be.mfa.gov.tr/Mission/ShowInfoNote/412255 17.11.2026 tarihli indekste eğitim PDF bağlantısı var. Doğrudan HTML 404/redirect; PDF tarihsiz ve fotoğraf 5x6 birimi belirsiz. Teyit engeli korunuyor.
- Çin içi / Houston ve diğer dünya kapsamları eksiksiz tamamlandı değildir. Vatandaşlık×ikamet çapraz çarpımı kaynak olmadan kopyalanmadı.
- https://www.mfa.gov.tr/vize-genel-bilgileri.tr.mfa ile öğrenci ikamet istisnaları, ülke dışındaki eğitim vizesi kontrolünden ayrı yorumlanmalı.

Kod deployu veya migration yapılmadı; yalnız yetkilendirilmiş staging UI verisi ve bu teslim notu değişti.
