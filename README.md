# TerraceResidence
SiteYonetimDenetim

Site sakinleri için aidat ve gelir‑gider **şeffaflık sayfası**. Google Sheets'teki
denetçi tablosundan 15 dakikada bir otomatik üretilir ve GitHub Pages'te yayınlanır.
Repoda hiçbir gerçek veri tutulmaz; veri yalnızca derleme sırasında okunur.

## Nasıl çalışır

1. Google Sheets'te yayınlanan sekmeler CSV olarak okunur:
   - **Sunum2027** (zorunlu): daire kodu + aylık güncel borç tablosu.
   - **Hareketler** (isteğe bağlı): banka hesabı hareketleri. Eklenince sayfada hesap
     bakiyeleri, aylık gelir‑gider, gider dağılımı ve tadilat fonu görünür.
2. `scripts/build.py` veriyi özetler, KVKK kontrolünden geçirir ve `dist/index.html` üretir.
3. `.github/workflows/site.yml` bunu 15 dakikada bir, `main`'e her değişiklikte ve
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
- Tadilat fonu kutusu yalnızca adında "tadilat" geçen ayrı bir hesap varsa gösterilir. Tadilat parası aidat hesabında tutuluyorsa (karışık "aidat ve tadilat" ödemeleri ayrıştırılamadığı için) kutu gizlenir; "Tadilat" kategorili kalemler gelir/gider dağılımında yine görünür.
- Hesap adında "USD"/"dolar" (ya da "EUR"/"euro") geçen hesaplar döviz hesabı sayılır: bakiyesi
  kendi para biriminde, yanında bir önceki iş gününün TCMB döviz alış kuruyla TL karşılığı ve kur
  tarihi gösterilir. Kur TCMB arşivinden (`kurlar/YYYYAA/GGAAYYYY.xml`) günde bir kez indirilir ve
  Actions önbelleğinde saklanır; günün diğer derlemeleri TCMB'ye gitmez. Her sabah 08:30'da ayrıca
  bir derleme çalışır. Döviz hareketleri TL aylık gelir‑gider ve kategori toplamlarına karışmaz.
  Kur alınamazsa saklanan son kur, o da yoksa TL karşılığı olmadan derlenir.
- Bu sekmeyi de CSV olarak yayınlayıp linki `HAREKETLER_CSV_URL` secret'ı olarak ekleyin.
- Açıklamaya kişi adı yazmayın; gerekirse daire kodu yazın.

## Banka bildirimleri (otomatik hareket kaydı)

Kuveyt Türk hesaba gelen her para ve her talimatlı fatura ödemesi için denetçinin Gmail'ine bildirim
e-postası gönderir (diğer çıkışlar ekstreden girilir).
`apps-script/BankaBildirim.gs` bu e-postaları 10 dakikada bir okuyup tabloya işler:

| Sekme | Görünürlük | İçerik |
|---|---|---|
| **Banka_Ham** | GİZLİ, yayınlanmaz | Her e-postadan bir satır: tarih, hesap, tür, tutar, gönderen/alıcı adı, banka açıklaması, daire, kategori, durum |
| **Eşleştirme** | GİZLİ, yayınlanmaz | Hesap no → hesap adı, gönderen adı → daire, anahtar kelime → kategori |
| **Hareketler** | Herkese açık (CSV) | Banka_Ham'dan formülle: Tarih, Hesap, Tür, Kategori, Açıklama ("Aidat ödemesi, B17"), Tutar. Ad içermez |

- Daire kodu önce banka açıklamasında aranır (B17, b-17, B 17), yoksa gönderen adından bulunur:
  önce Eşleştirme'de öğrenilmiş gönderenler, sonra **Malik irtibatları** sekmesindeki malik ve kiracı
  adları (yalnızca okunur, adlar hiçbir yere yazılmaz). Aynı ad birden çok dairede kiracı vb. olarak
  geçiyorsa satır Kontrol bekliyor olur ve uyarı e-postası olası daireleri listeler.
- Açıklamadaki daire kodu malik/kiracı/öğrenilmiş gönderen bilgisiyle çapraz kontrol edilir; çelişirse satır
  Kontrol bekliyor olur. **A blok:** tapu numarası esastır (dükkanlar A1–A2, daireler A3–A14). Belediye kaydı
  dükkanları AA/AB, daireleri 1–12 diye numaralar; açıklamada A1–A12 yazan ödeme, ödeyen iki fazla numaralı
  dairenin malik/kiracısıysa o daireye kaydedilir (uyarı e-postasında bilgi olarak geçer). Ödeyen
  tanınmıyorsa A1–A12 kodları Kontrol bekliyor olur. AA/AB ve "a/b dükkanı" A1/A2 olarak okunur.
- **Daire el değiştirdiyse** Eşleştirme'ye bir satır ekleyin: `Devir | B38 | 15.12.2026 | eski malikin adı`.
  Bu tarihten sonraki ödemeler devirden önce vadesi gelmiş borçlara (eski malikin borcu) gitmez; yeni dönemin
  aylarına, sonra peşin aylara gider. Eski malikin adıyla gelen ödeme ise önce eski borca gider.
- **Birden çok dairesi olan malik** (Malik irtibatları'nın malik sütununda adı birden çok dairede geçen)
  ödeme yaptığında ödeme bu dairelerin ortak havuzuna gider: önce açıklamada yazan dairenin vadesi gelmiş
  borçları, kalanı diğer dairelerin vadesi gelmiş borçları (en eski önce), en son gelecek aylar peşin.
  Kiracıların ödemesi yalnızca kendi dairesine gider.
  Açıklamada kod bulunduğunda gönderen adı Eşleştirme'ye kendiliğinden eklenir.
- Bulunamayan hareketler **Kontrol bekliyor** (sarı) olur ve e-postayla bildirilir. Banka_Ham'da
  Daire sütunundan daireyi seçmeniz yeterli; script satırı onaylar ve göndereni öğrenir.
- Siteye yansımasın istediğiniz satırın Durum'unu **Hariç** yapın. Dönem başı bakiye için
  Mesaj ID'si boş, Tür'ü *Açılış* olan bir satırı elle ekleyin.
- Aynı e-posta iki kez işlenmez (Mesaj ID). Okunamayan e-posta olursa uyarı e-postası gelir.
- **Talimatlı fatura ödemeleri** ("Talimatlı Faturanız Ödendi" e-postası) gider olarak yazılır. E-postada hesap
  yazmadığı için fatura numarası, ekstreden daha önce girilmiş sitenin fatura satırlarındaki *Tesisat No* ile
  eşleştirilir; hesap ve kategori (Elektrik, Su) o satırdan alınır. Tanınmayan tesisat (ör. kişisel fatura)
  işlenmez ve e-postası gelen kutusunda kalır. Yeni bir sitenin aboneliği ilk ekstreden sonra tanınır.
  Ekstre karşılaştırması (`scripts/ekstre.py`) e-postadan girilmiş faturayı aynı tesisat ve tutarla
  (tarih ±3 gün) bulur, ikinci kez eklemez.

### Aidat takibinin otomatik doldurulması

Milat **01.12.2026**: bu tarihten önceki ödemeler "2026-2027 aidat takip" sayfasına elle girilmiştir ve
korunur; sonraki aidat ödemeleri (Banka_Ham'da Tür *Gelir*, Kategori *Aidat* veya *Gecikme bedeli*,
Daire dolu, Durum *Hariç* / *Kontrol bekliyor* değil) script tarafından dağıtılır:

- Para dairenin **en eski açık kalemine** gider (Temmuz 2026 öncesi bakiye dahil), artan sonraki kaleme geçer.
  Temmuz 2027'yi de aşan tutar "Fazladan yapılan ödeme" sütunlarına yazılır.
- Kısmi ödeme önce o kalemin gecikmesine, sonra anaparasına sayılır. Gecikme, vadenin
  ayından sonra başlayan her takvim ayı için **o anki kalan anaparanın** %5'idir: ayın 1'inde işler, ay
  içinde (son günü dahil) değişmez. Tablodaki *Gecikme süresi ay* sütunu da aynı kuralı kullanır.
- Kalem tamamen ödenince "Ödeme yapılan tarih" yazılır; kısmi ödemede boş kalır ve gecikme işlemeye devam eder.
- Script yalnızca ödeme düşen kalemlerin *Faiz*, *Ödenen miktar* ve *Ödeme yapılan tarih* hücrelerine
  yazar (Faiz formülü yerine hesapladığı tutarı). Diğer hücrelere ve Sunum2027'ye dokunmaz.
- Her çalışmada baştan hesaplanır: Banka_Ham'da bir satırın dairesini düzeltmek ya da satırı *Hariç*
  yapmak tabloyu kendiliğinden düzeltir. Milattan sonra bu üç hücreyi **elle değiştirmeyin**; düzeltmeyi
  Banka_Ham'da yapın (gerekirse Mesaj ID'si boş elle satır ekleyin).
- **Aidat dağıtımı** sekmesi (gizli) her ödemenin hangi kaleme ne kadar gittiğini gösterir.
- **Aidat_Başlangıç** sekmesi (gizli) milattaki durumu saklar. *Banka > Aidat dağıtımını geri al*
  script'in yazdığı her hücreyi bu haline döndürür ve dağıtımı durdurur.

### Kurulum (bir kez)

1. Denetçi Takip Dosyası → **Uzantılar → Apps Script**. `Kod.gs` içeriğini silip
   `apps-script/BankaBildirim.gs` dosyasının tamamını yapıştırın, kaydedin.
2. Dosyayı yenileyin; menüde **Banka** belirir. **Banka → Kurulum (bir kez)** tıklayın, izin
   ekranında hesabınızı seçin → *Gelişmiş* → *(proje adı)'na git (güvenli değil)* → *İzin ver*.
   (Uyarı, script'i Google'a doğrulatmadığımız için çıkar; script yalnızca sizin hesabınızda çalışır.)
   Kurulum son 60 günün e-postalarını işler ve 10 dakikalık tetikleyiciyi kurar.
3. **Hareketler** sekmesini CSV olarak web'de yayınlayın ve linki `site.config.json` içindeki
   `hareketler_csv_url` alanına yazın (ya da `HAREKETLER_CSV_URL` secret'ı yapın; secret önceliklidir). **Banka_Ham ve Eşleştirme'yi asla yayınlamayın.**
4. *(İsteğe bağlı, siteye ~10 dk içinde yansıması için)* GitHub → Settings → Developer settings →
   Fine-grained tokens → yalnızca bu repo, izin **Actions: Read and write**. Apps Script →
   Proje ayarları → Komut dosyası özellikleri → `GITHUB_TOKEN` = token. Token yoksa site 15 dakikada bir güncellenir.

## Denetim raporları

Her denetim raporu `raporlar/` klasöründe bir JSON dosyasıdır (örnek: `raporlar/2026-temmuz-ekim.json`).
Site derlenirken her rapor için `raporlar/<dosya-adı>.html` sayfası üretilir ve ana sayfadaki
"Denetim raporları" bölümünde listelenir. Rapor sayfasındaki **Yazdır / PDF indir** düğmesi temiz bir PDF verir.

Derleme sırasında otomatik kontroller:
- Gelir toplamı = aylık banka girişleri, gider dökümü = aylık banka çıkışları,
  dönem başı bakiye + gelir − gider = dönem sonu bakiye. Tutmazsa site yayınlanmaz.
- KVKK: raporda daire kodu (ör. B37) ya da BÜYÜK HARFLİ ad-soyad bulunursa site yayınlanmaz.
  Daire borçları rapora yalnızca toplam olarak girer (`debt_summary`); daire bazlı güncel durum
  ana sayfadaki "Daire durumları" bölümündedir.

Yeni rapor eklemek: önceki JSON dosyasını kopyalayıp rakamları güncelleyin ya da raporun PDF'ini
proje sohbetinde paylaşın; dönüştürülüp PR olarak açılır.

## Yerelde deneme

```bash
python3 scripts/make_sample.py          # sample/ altına sahte veri üretir
python3 scripts/build.py --sunum sample/sunum.csv --hareketler sample/hareketler.csv --sample
python3 -m unittest discover -s tests   # testler
node --test tests/banka_bildirim.test.js # banka e-postası ayrıştırıcı testleri
# dist/index.html dosyasını tarayıcıda açın
```

Ödeme bilgileri (IBAN, iyzico linkleri), site adı ve notlar `site.config.json` dosyasından değiştirilir.
