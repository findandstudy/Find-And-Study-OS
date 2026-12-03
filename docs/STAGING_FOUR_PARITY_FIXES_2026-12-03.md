# Staging — dört yetenek farkının kapatılması

3 Aralık 2026. Yalnız staging güncellendi. Apply üzerinde kod, veri, ayar veya servis değişikliği yapılmadı.

## Düzeltilen davranışlar

1. **Başvuru listesi belge durumu:** Staff ve Agent listesinin ortak rozeti, açık belge talebini yüklenmiş/inceleme bekleyen yanıttan ayırır. Belge yok / inceleme gerekli durumları ayrı görünür. Eksik veya bozuk eski sayaçlarda mevcut aşama etiketi korunur. Belge sayısı hiçbir zaman onay veya otomatik aşama geçişi üretmez. Yanıtlanmış talepler hover içeriğinde de inceleme bekliyor olarak gösterilir. 23 dilde iki yeni etiket eklendi.
2. **Profil eksiği / dosya eksiği:** Otomatik ve manuel portal preflight, yalnız gerçek dosya eksiği varsa mevcut Missing Documents park fonksiyonunu çağırır. Bu fonksiyon yalnız silinmemiş `inquiry` başvurularını taşır. Profil/kimlik hataları kuyruğa girişi engellemeye devam eder; eksik belge diye yeniden adlandırılmaz. Partner doğrulaması, kimlik kanıtı, dedup, lease, worker ve izin kapıları korundu.
3. **Altınbaş vize yanıtı:** Ortak API/worker preflight açık `Yes`/`No` yanıtını erken aşamada zorunlu tutar. Bilinmeyen yanıt tahmin edilmez; geçersiz değer reddedilir. Geç aşamadaki mevcut form doğrulaması kaldırılmadı.
4. **Global ayarlar:** API yazma yetkisi Super Admin olarak kaldı. Admin/Manager için global altı bölüm salt okunur gösterilir; tarih biçimi kapalıdır. Handler da rolü tekrar kontrol eder. Kişisel dil/profil ve kendi yetki sözleşmesi olan ayrı modüller topluca kapatılmadı.

## Doğrulama

- Windows: API ve arayüz tip denetimi başarılı.
- Dış ağa kapalı yerel Linux + PostgreSQL 16: **49 ayrı test, 0 son hata**. Bunlar 18 yeni davranış testi, 29 preflight/lifecycle/portal yönetim testi ve 2 gerçek HTTP/veritabanı testidir.
- Gerçek liste sorgusu açık/yanıtlanmış talepleri ayırdı; kapatılmış ve farklı aşamadaki talepleri, silinmiş belgeleri hariç tuttu; aşama sabit kaldı.
- Gerçek HTTP PATCH testinde Admin/Manager/Staff/Agent/Student `403`, oturumsuz istek `401` aldı; global ayar yazılmadı.
- İzole Linux API/UI tip denetimleri, güvenlik runtime kontrolü, rol ve writer envanteri başarılı. Rol sayıları 91 dosya / 1.033 rota; writer sayıları 249 dosya / 3.119 surface olarak korundu, external pilot allowlist 0.
- Staging sunucusunda ağsız ve gerçek DB/storage/env bağlanmayan non-root derleme: lib typecheck, güvenlik kapıları, hedef testler, API/UI typecheck ve iki üretim build'i başarılı. 23 dilde anahtar ve placeholder eşliği başarılı.
- İlk geniş izole çalıştırmada DB isteyen yönetim testi kapalı fixture portuna bağlanamadı. Ayrı geçici PostgreSQL hazırlanarak yeniden çalıştırıldı. Ek sorgu testinin örnek kayıtları da mevcut `uploaded_by_role` ve kaynak/actor constraint'lerine uygun tamamlandı; kontroller kaldırılmadı. Son çalıştırmaların tamamı geçti.

## Yayın ve UI

- Runtime commit: `ec011bb79549d9981e476d140da139c242302290`.
- Release: `staging-20261203T121109Z-ec011bb79549`.
- İmaj: `sha256:96233f49af4260833970286738f620b137ef2b1cb9ea2a58019e732925a15a87`.
- Health başarılı, `dbConnected=true`, container healthy; UID/GID `10042:10042`, root filesystem salt okunur.
- Mevcut 6 başvuru yeni sürümde açıldı ve aşamaları korundu; console error gözlenmedi.
- Super Admin UI: şirket ayarları düzenlenebilir, dil/tarih ve entegrasyon ekranları açılıyor. Hiçbir ayar kaydedilmedi.
- Mevcut test Admin oturumunda UI: salt okunur uyarı, disabled fieldset ve kapalı şirket kaydet düğmesi doğrulandı. Kişisel dil seçimi açık; global tarih seçimi kapalı. Ardından ana Audit SuperAdmin oturumu geri getirildi ve doğrulandı.

## Veri koruma

Yayın öncesi yeni custom-format PostgreSQL yedeği alındı ve `pg_restore --list` ile okunabilirliği doğrulandı. Restore tatbikatı yapıldığı iddia edilmez. Settings, integrations, students, applications, documents, commissions, agents, users, application_stage_documents ve tüm vize workflow/report içeriğinin tablo digest'leri yayın öncesi, sonrası ve UI kontrolü sonrasında birebir eşit. **372 storage dosyasının tüm yol/içerik özeti aynı.** Ortam dosyalarında yalnız release/imaj kimlikleri değişti. Migration uygulanmadı; ledger **154** olarak kaldı. Apply dahil diğer çalışan container ID/imajları değişmedi. Yedekler ve ayrıntılı özel digest'ler yalnız sunucudaki kısıtlı dizinde tutulur.

## Testin sınırları

Gerçek kuruma başvuru gönderilmedi; dış entegrasyon ve e-posta güvenlik kapıları açılmadı. Mevcut altı staging başvurusunda `missing_docs` satırı olmadığı için dört rozet varyantının tamamı sentetik davranış testleri ve gerçek izole PostgreSQL/API sorgusuyla doğrulandı; mevcut kayıtlar UI testi için değiştirilmedi. Manager ve diğer roller handler/HTTP matrisinde sınandı; canlı UI oturum geçişi Admin ve Super Admin ile sınırlıdır. Bu rapor GitHub Actions başarı kanıtı değildir; yerel/izole kontrollerin ve staging yayınının kanıtıdır.

Makine özeti: [STAGING_FOUR_PARITY_FIXES_2026-12-03.json](../output/STAGING_FOUR_PARITY_FIXES_2026-12-03.json).
