# Yayın kontrol listesi (atg06)

Bu liste, flakeproof'u herkese açık hale getirmek için sizin (atg06) yapmanız gereken adımları içerir. Bu belge yalnızca metindir; hiçbir şey otomatik yayınlanmaz.

## 1. GitHub deposu

- [ ] GitHub'da `atg06/flakeproof` adında **public** bir depo oluşturun. README veya lisans eklemeyin; bunlar yerelde zaten var.
- [ ] Yerel depoda ilk commit'i atın (`main` dalı şu an commit'siz).
- [ ] Push etmeden önce `npm test` ve `node bin/flakeproof.js --help` komutlarının temiz çalıştığını kontrol edin.
- [ ] Push: `git remote add origin https://github.com/atg06/flakeproof.git` ardından `git push -u origin main`.
- [ ] CI'ın yeşil olduğunu Actions sekmesinde doğrulayın (Ubuntu, Windows, macOS; Node 20 ve 22).

## 2. Depo ayarları

- [ ] **Settings > Security > Private vulnerability reporting** özelliğini açın. `docs/SECURITY.md` bu kanala yönlendiriyor.
- [ ] **Settings > General** altında açıklamayı ekleyin: "Find, prove and fence off flaky tests."
- [ ] Konu etiketlerini (topics) ekleyin: `flaky-tests`, `junit`, `ci`, `testing`, `github-actions`, `pytest`, `jest`, `vitest`, `developer-tools`.
- [ ] Varsayılan dalın `main` olduğunu doğrulayın.

## 3. Sürüm etiketi ve ilk release

- [ ] `package.json` sürümünün `0.1.0` olduğunu doğrulayın.
- [ ] Etiket oluşturun: `git tag v0.1.0 && git push origin v0.1.0`. README'deki `atg06/flakeproof@v0.1.0` kullanımı bu etikete bağlıdır.
- [ ] GitHub'da **Releases > Draft a new release** ile `v0.1.0` release'i açın. Başlık: `flakeproof 0.1.0`. Notu `docs/CHANGELOG.md` içindeki 0.1.0 bölümünden alın.

## 4. npm yayını

- [ ] npm hesabınızda iki faktörlü doğrulamanın (2FA) açık olduğunu kontrol edin.
- [ ] Paket adının boş olduğunu kontrol edin: `npm view flakeproof`. 404 dönmelidir.
- [ ] Yayından önce kuru çalıştırma yapın: `npm pack --dry-run` ve listelenen dosyaları kontrol edin (yalnızca `bin`, `src`, `action.yml`, `LICENSE`, `package.json`).
- [ ] `npm login` ile giriş yapın, ardından `npm publish --access public` komutunu çalıştırın. İstenen 2FA kodunu kendiniz girin.
- [ ] `npx flakeproof --version` komutunun `0.1.0` yazdığını doğrulayın.

## 5. Paylaşım taslakları

Bunları göndermeden önce README'nin güncel olduğundan emin olun. Taslaklar yalnızca öneridir.

**Show HN başlığı (İngilizce):**
> Show HN: flakeproof, a local-first CLI that finds, proves and quarantines flaky tests from any JUnit XML

**r/programming gönderi başlığı (İngilizce):**
> flakeproof: find, prove and quarantine flaky tests in any language that writes JUnit XML (no account, no upload)

**dev.to yazı başlığı (İngilizce):**
> Measuring flaky tests with repeated runs and a quarantine list

**Paylaşım notları:**
- Show HN için kısa bir kurulum ve bir ekran görüntüsü yeterlidir; abartılı iddialardan kaçının.
- Gönderiyi yaparken, sorulara kendiniz yanıt vermeye hazır olun.
- Demo testlerin bilerek başarısız olduğunu gönderide açıkça belirtin.

## 6. Yayın sonrası

- [ ] README'deki `npx` komutlarını yayından sonra bir kez gerçek bir projede deneyin.
- [ ] İlk issue'ları izleyin ve yanıtlayın.
