# Öğrenci portalı — 29 Kasım 2026

## Teslim

- My Account ortak max-w-7xl/w-full kabuğuna alındı; mobil sekmeler kendi içinde yatay kayar ve RTL yönünü korur.
- Messages tam panel genişliğini kullanır. Yükseklik gerçek header/impersonation banner konumundan ölçülür; mobilde konuşma listesi üstte, yazma alanı görünür kalır.
- Course Finder sıralama, Select All, görünüm düğmeleri ve sonuç sayısı tek saran araç çubuğundadır.
- Student Apply doğrudan mevcut ortak belge → AI → inceleme akışını açar. Yeni öğrenci seçimi/kaydı göstermez. Kendi profilini /api/students/me ile çözer; özel belge yükleme ve /api/course-finder/apply API'lerini kullanır. Guest intake ve staff/agent yolları korunur.
- AI telefon ülke kodunun iki kez eklenmesi düzeltildi. Başvuru başarısızlığı sonrası aynı dosya yeniden kaydedilmez. Boş isteğe bağlı alanlar mevcut profili silmez.

## Doğrulama

- Frontend TypeScript, 23 dil anahtar/placeholder eşliği, production build ve bundle budget PASS.
- Mevcut staging tabanında 199 frontend, 4 vize admin ve 46 blog/vize/workflow/PDF testleri PASS; build.exit=0.
- Localhost sentetik UI: boş TEST PDF yükleme → mock AI 12 alan → inceleme → self application başarı. İstek kaydı telefonun yalnız +905550000010 olduğunu doğrular. Public intake çağrılmaz.
- Desktop ve 390px mobil Account/Messages; EN/TR/AR ve RTL kontrol edildi. Gerçek AI sağlayıcısı, öğrenci belgesi, e-posta/WhatsApp veya gerçek başvuru kullanılmadı.
- Staging öğrenci oturumuyla son UI kontrolü açık: mevcut tarayıcı oturumu Super Admin. Student rolünde oturum gerekli; yerel mock UI testi staging öğrenci kabulü olarak sunulmamalı.

## Staging

- PR: https://github.com/findandstudy/Find-And-Study-OS/pull/48 (draft).
- Kaynak kod commit: 8048b5ba; branch codex/staging-student-portal-fit-20261129.
- Önceki deployed source: 43027bb6bc4d31bea06520f2dd200887ae29dba0.
- Staging integration: da3c3479675a90852b77969058895c4ce3a1be27; image editorial-da3c3479.
- Release: staging-20261129T163221Z-da3c3479675a; deploy.exit=0, public health ok/dbConnected=true.
- CAS/rollback betiği yalnız staging app konteynerini yeniledi; DB container kimliği/start zamanı korundu. Migration/backfill yok. Non-root/read-only ve gerçek entegrasyon/gönderim kapıları deploy doğrulamasından geçti.
- Remote integration branch push'u Git credential isteminde durduruldu; GitHub'da code-bearing feature branch/PR mevcuttur, integration commit'in remote'da olduğu iddia edilmez.
- Compose mevcut network/volume ownership uyarıları ve mevcut persona-team-preview CJS import.meta build uyarısı bu değişiklikten bağımsızdır; build/deploy exit0.

## Vizeye dönüş

Vize worktree/branch 8121ee01 üzerinde korunur. Türkiye 28 taslak kapsam/130 kaynak/498 belge/162 adım; Students 0. Bağımsız onay/yayın yapılmadı. Dünya kapsamı tamamlandı sayılmaz. Sonraki tasarım ihtiyacı ortak mission/kaynak paketleri ve vatandaşlık/ikamet istisnaları; tür başına 200 kayıt sınırı ayrı ele alınmalı. Ayrıntı VISA_TURKEY_COVERAGE_EXPANSION_2026-11-29.md. Mevcut untracked output/pdf/visa-workflow korunur.

## Şifre değiştirme eki — kod hazır, staging dağıtımı bekliyor

7e29173a: AccountPasswordForm, Student Account/Güvenlik, Agent Account/Profil ve Staff/Admin Settings/Profil tarafından ortak kullanılır. Agent/sub_agent/agent_staff (alt acente personeli dahil mevcut agent_staff rolü) aynı Agent Account rotasını kullanır. Yeni rol/yetki veya API yok. Mevcut POST /api/users/me/change-password tüm doğrulanmış hesaplara açıktır; mevcut parola kontrolü, sunucu parola politikası, diğer oturumları iptal etme ve audit korunur. Öğrenci ekranındaki yanıltıcı Replit açıklaması kaldırılır. Form doğrulaması 8 karakter + büyük harf + rakamdır; doğrulama tekrarı ve erişilebilir etiket/autocomplete eklenir, parola saklanmaz/loglanmaz. Gerçek hesap parolası değiştirilmedi.

Yerel TypeScript, 202/202 frontend test, 23 dil parity, Vite production build ve bundle budget PASS. İlk tam test denemesi yanlış cwd nedeniyle TS alias çözümleyemedi; doğru frontend cwd ile 202/202 geçti. Localhost sentetik UI'da boş parola formu desktop ve 390px mobilde kontrol edildi (yatay taşma yok, inputlar 295px). Parola alanlarına değer girilmedi/gönderim yapılmadı. Mevcut API'nin korumaları testte kontrol edildi; gerçek DB'de parola değiştirildiği iddia edilmez.

Kalan: Hostinger terminal session expired; yeniden hPanel terminali açılmalı. Kullanıcının öğrenci oturumu benim erişebildiğim browser 2 tab listesinde görünmedi; /student/account isteği genel ana sayfaya yönlendi. Bu nedenle staging öğrenci UI kontrolü hâlâ tamamlandı sayılmaz. Çalışan staging release da3c3479675a'dır; yeni şifre formu henüz deploy edilmedi. Yeniden erişim sağlanınca mevcut clean staging head'e yalnız 7e29173a cherry-pick ile, önceki bounded build/deploy/CAS/rollback yöntemi kullanılmalı. Production, DB migration, gerçek gönderim ve vize taslakları değiştirilmez.
