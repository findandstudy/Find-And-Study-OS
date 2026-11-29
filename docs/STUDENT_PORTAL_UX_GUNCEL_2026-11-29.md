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

## Son durum — önceki erişim/deploy bekliyor notlarını supersede eder

hPanel mevcut oturumundan yeni web terminali açıldı; kullanıcıdan yeni credential alınmadı. Şifre formu ve yeni UI bulguları staging'e uygulandı:

- Kod 7e29173a + a54b2c04 + 6a630ae6 + a47bd29b. Başarılı impersonation/return sonrasında eski role sahip memory/localStorage cache'i temizlenir. Storage erişimi engelliyken de bellek temizlenir.
- Agent Staff profil menüsündeki yanlış /staff/settings hedefi düzeltildi. Kurum kullanıcısına kendi hesabı için /institution/account eklendi; yalnız ortak self-password formu, kurum başvuru/veri yetkisi değişikliği yok. Mevcut hesap aileleri için ortak accountRoute testi var.
- Staging UI'da Grade 10 başvurusunda doğrulanmış boş belge politikası nedeniyle 0/0 ve hiç yükleme alanı bulunmadığı saptandı. Student portalda bu durumda isteğe bağlı Other Certificates / Documents kutusu gösterilir. Mandatory liste hâlâ boştur; failed/loading policy'de fallback yok, yeni zorunlu şart uydurulmaz.
- Son integration 63fe2c4d8c69810b9ec8748063aae6d792f3352a; release staging-20261129T172015Z-63fe2c4d8c69; image editorial-63fe2c4d. Build/deploy exit0, public health ok/dbConnected=true; source clean; 10042:10042, readonly=true, healthy. Önceki b844f577 parola/rol sürümü de exit0 ile yayımlandı. İki deploy'da DB kimliği/start zamanı ve integration/send-off kapıları korundu; migration/backfill yok.
- Son exact-candidate staging build: frontend 206/206 + visa admin 4/4 + blog/visa/workflow/PDF 46/46 = 256 PASS; API/frontend TypeScript, production build/budget, 23 dil key/placeholder parity PASS.
- Staging UI: Audit Student Account/Security ortak form; Account genişlik, Messages 1046px genişlik/bottom695.25px (720px viewport); Course Finder 162 sonuç, sort/select/view/count aynı araç çubuğu; Apply doğrudan belge ekranı ve Register New Student yok. Boş policy Grade10 isteğe bağlı belge kutusuna sentetik TEST PDF seçilince 1/1 ve Analyze with AI & Continue görünür. Analiz/başvuru gönderilmedi; dosya seçimi kapanırken atıldı.
- Audit AgentStaff mevcut Login as UI ile açıldı; Profile & Settings → /agent/account ve ortak parola formu doğrulandı. Admin→Student→Admin ve Admin→AgentStaff→Admin→Student geçişleri son sürümde çalıştı. Son ekran Audit Student /student/account Security olarak açık bırakıldı.
- Mobil form 390px localhost sentetik UI ile doğrulandı. Staging tabında viewport override uygulanmadı (1280 kaldı); staging mobil doğrulandı iddiası yok. Kurum/diğer rol varyasyonları ortak route/policy testleriyle kontrol edildi, her biri için ayrı staging login yapıldı denmez. Gerçek parola değişimi, gerçek AI analizi veya gerçek gönderim yapılmadı.

Vize taslakları ve önceki dönüş noktası korunur. Bu çalışma yalnız staging'dir; Apply production'a dokunulmadı.

## Course Finder — Enrolment Fee yanındaki araç çubuğu

29 Kasım 2026: sıralama, Select All, grid/list ve sonuç sayısı masaüstünde Enrolment Fee ile aynı grid satırına alındı. Küçük ekranlarda tam satır ve flex-wrap korunur. Yeni metin/çeviri, API veya veri değişikliği yok.

Kod commit `5a5dcd6c`; staging integration `55367e3342ab358001cabe742ff4ef6f80491284`, release `staging-20261129T174308Z-55367e3342ab`, image `editorial-55367e33`. İzole offline build/typecheck/regresyon ve deploy exit0; health ok/dbConnected=true. CAS/rollback, non-root/read-only, DB kimliği/start zamanı ve send-off kontrolleri geçti; production/migration yok.

Sentetik Audit Student UI: Enrolment Fee x228.5/w243.44, toolbar x481.69/w749.81; alt kenarlar aynı (y396.69). Görsel kontrol PASS. 390px viewportta toolbar width/scrollWidth 309/309, document width375; yatay taşma yok. Geçici viewport override kaldırıldı. Vize taslakları korunur.
