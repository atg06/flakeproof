# flakeproof: Türkçe kısa rehber

flakeproof, flaky (kararsız) testleri bulan, kanıtlayan ve karantinaya alan bir komut satırı aracıdır. Test çalıştırıcınızın zaten ürettiği JUnit XML raporlarını okur. Hesap, sunucu veya veri yükleme gerektirmez. Ayrıntılı İngilizce belge için [README.md](README.md) dosyasına bakın.

## Kurulum

Node.js 20 veya üzeri gerekir. İlk npm sürümü yayınlanana kadar, depo klonunuzdan `node bin/flakeproof.js` komutunu kullanın; yayından sonra `npx flakeproof` yeterlidir.

## Hızlı başlangıç

1. Testinizin JUnit XML yazdığından emin olun. Örneğin pytest için `--junitxml=reports/junit-{run}.xml` kullanın (önce `reports/` klasörünü oluşturun).
2. Testleri 10 kez çalıştırıp her koşuyu kaydedin:

```bash
npx flakeproof hunt --runs 10 --junit 'reports/junit-{run}.xml' -- pytest -q --junitxml=reports/junit-{run}.xml
```

3. Sonucu görün:

```bash
npx flakeproof report
```

## Komutlar

- `hunt`: Test komutunu N kez çalıştırır (varsayılan 10) ve her koşuyu kaydeder. Komutta ve `--junit` deseninde `{run}` koşu numarasıyla değişir. Test komutunun başarısız olması hata sayılmaz.
- `guard`: Testi bir kez çalıştırır. Yalnızca karantinada olmayan hatalarda başarısız olur. Test komutu 0 ile çıkmış olsa bile raporda karantinada olmayan hata varsa 1 ile çıkar ve `(command exited 0 but report contains failures)` yazar. Örnek: `npx flakeproof guard -- pytest -q --junitxml=reports/junit.xml`
- `report`: Geçmişi analiz eder. `--format html` ile HTML raporu üretebilirsiniz.
- `quarantine`: Karantina listesini yönetir: `list`, `add <id>`, `remove <id>`, `suggest [--apply]`.
- `ingest`: Mevcut JUnit dosyalarını tek bir koşu olarak geçmişe ekler. `--each` her dosyayı ayrı bir koşu olarak kaydeder (ör. önceki `hunt` çalışmalarından kalan `junit-1.xml` ... `junit-N.xml`).
- `init`: Varsayılan `flakeproof.config.json` dosyasını yazar. Var olan dosyanın üzerine yazmaz.

Tüm seçenekler için `flakeproof <komut> --help` çalıştırın.

## Test kimlikleri

Test kimliği `sınıf::ad` biçimindedir; `report` ve karantina dosyası da bu biçimi gösterir. JUnit `sınıf` adı genel ise (`test`, node:test her testte bunu yazar) veya boşsa, flakeproof bunun yerine kapsayan suite yolunu kullanır. Örneğin demo testi `checkout demo::cart shows all items` olur. İç içe `describe` blokları ` > ` ile birleşir (`A > B::ad`). Suite'i olmayan üst düzey bir testin kimliği yalnızca adıdır. `sınıf` ile `ad` aynıysa (jest-junit varsayılanı), kimlik yalnızca addır, asla `x::x` olmaz.

## Karantina

`flakeproof.quarantine.json` dosyası, `guard`'ın hata saymayacağı testleri listeler. Her girdi varsayılan olarak 30 gün sonra sona erer. Sona eren girdiler koruma sağlamaz. Sonunda `*` prefix joker karakteri olarak çalışır, örneğin `checkout demo::cart*`.

## CI (GitHub Actions)

```yaml
- uses: actions/checkout@v4
- run: pip install pytest
- uses: atg06/flakeproof@v0.1.0
  with:
    mode: guard
    command: pytest -q --junitxml=reports/junit.xml
    junit: reports/junit.xml
```

Geçmiş dosyası (`.flakeproof/history.ndjson`) her CI koşusunda sıfırdan başlar. Zaman içindeki eğilimi görmek için bu dosyayı `actions/cache` ile saklayın veya artefakt olarak yükleyin.

## Çıkış kodları

| Kod | Anlamı |
|---|---|
| 0 | Başarılı |
| 1 | Karantinada olmayan hata veya kararsız test bulundu |
| 2 | Kullanım veya yapılandırma hatası |
| 3 | Gerekli JUnit raporu bulunamadı |

## Gizlilik

flakeproof ağ çağrısı yapmaz, telemetri göndermez ve hiçbir veriyi yüklemez.
