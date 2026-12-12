# TerraceResidence
SiteYonetimDenetim

Site sakinleri için aidat ve gelir‑gider **şeffaflık sayfası**. Google Sheets'teki
denetçi tablosundan her gece otomatik üretilir ve GitHub Pages'te yayınlanır.
Repoda hiçbir gerçek veri tutulmaz; veri yalnızca derleme sırasında okunur.

## Nasıl çalışır

1. Google Sheets'te yayınlanan sekmeler CSV olarak okunur:
   - **Sunum2027** (zorunlu): daire kodu + aylık güncel borç tablosu.
   - **Hareketler** (isteğe bağlı): banka hesabı hareketleri. Eklenince sayfada hesap
     bakiyeleri, aylık gelir‑gider, gider dağılımı ve tadilat fonu görünür.
2. `scripts/build.py` veriyi özetler, KVKK kontrolünden geçirir ve `dist/index.html` üretir.
3. `.github/workflows/site.yml` bunu her gece 03:00'te, `main`'e her değişiklikte ve
   Actions sekmesinden elle tetiklendiğinde çalıştırıp GitHub Pages'e yayınlar.

## KVKK önlemleri

- Malik adı, telefon, e‑posta içeren sekmeler (Malik irtibatları, Tadilat bedelleri) **hiç okunmaz**.
- Daireler yalnızca blok/daire koduyla gösterilir. `site.config.json` içinde
  `"show_per_flat": false` yapılırsa daire bazlı tablo tamamen kalkar, yalnızca toplamlar kalır.
- Hareket açıklamasında BÜYÜK HARFLİ ad‑soyad gibi görünen metinler silinir; çıktıda yine de
  böyle bir metin kalırsa derleme durur ve sayfa yayınlanmaz.
- Sayfa arama motorlarına kapalıdır (`noindex`, `robots.txt`).

## Kurulum (bir kez)

1. **Sunum2027'yi CSV olarak yayınla:** Sheets → Dosya → Paylaş → Web'de yayınla →
   *Sunum2027* sekmesi, biçim *Virgülle ayrılmış değerler (.csv)* → Yayınla. Çıkan linki kopyala.
2. **Secret ekle:** GitHub repo → Settings → Secrets and variables → Actions → New repository secret →
   ad `SUNUM_CSV_URL`, değer yukarıdaki link.
3. **Pages'i aç:** Settings → Pages → Source: *GitHub Actions*.
4. Actions sekmesi → *Şeffaflık sitesini derle ve yayınla* → *Run workflow*.

Secret tanımlı değilse site **örnek veriyle** ve sarı "ÖRNEK VERİ" uyarısıyla derlenir.

### Hareketler sekmesi (gelir‑gider için)

Aynı dosyaya `Hareketler` adlı bir sekme açın, ilk satır başlık olsun:

| Tarih | Hesap | Tür | Kategori | Açıklama | Tutar |
|---|---|---|---|---|---|
| 19.07.2026 | Aidat hesabı | Açılış | Devir | Önceki dönemden devir | 142.500 |
| 05.08.2026 | Aidat hesabı | Gelir | Aidat | Ağustos tahsilatı | 74.100 |
| 10.08.2026 | Aidat hesabı | Gider | Elektrik | Ortak alan elektriği | 8.200 |
| 03.09.2026 | Tadilat hesabı | Gelir | Tadilat | Tadilat bedeli tahsilatı | 20.000 |

- **Tür**: `Gelir`, `Gider` veya `Açılış` (dönem başı bakiye).
- Hesap ya da kategori adında "tadilat" geçen satırlar tadilat fonuna sayılır.
- Bu sekmeyi de CSV olarak yayınlayıp linki `HAREKETLER_CSV_URL` secret'ı olarak ekleyin.
- Açıklamaya kişi adı yazmayın; gerekirse daire kodu yazın.

## Yerelde deneme

```bash
python3 scripts/make_sample.py          # sample/ altına sahte veri üretir
python3 scripts/build.py --sunum sample/sunum.csv --hareketler sample/hareketler.csv --sample
python3 -m unittest discover -s tests   # testler
# dist/index.html dosyasını tarayıcıda açın
```

Ödeme bilgileri (IBAN, iyzico linkleri), site adı ve notlar `site.config.json` dosyasından değiştirilir.
