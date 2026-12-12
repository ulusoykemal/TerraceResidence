// node --test tests/  (Apps Script ayrıştırıcısının testleri; örnekteki ad uydurmadır)
const test = require('node:test');
const assert = require('node:assert');
const B = require('../apps-script/BankaBildirim.gs');

const GELEN = `| |
| Kuveyt Türk Bilgilendirme: Hesabınıza Para Geldi |
| Değerli Müşterimiz, 95780879 - 2 numaralı hesabınıza FAST ile para geldi. Tutar: 200.00 TL Gönderen: AYŞE YILMAZ Gönderen Bankası: Türkiye Vakıflar Bankası T.A.O. Açıklama: B17 Ayşe Yılmaz, 2026 Aralık aidatı için ikinci ödeme 200TL. Kalan 800TL. İşlem Zamanı: 12.12.2026 18:32:09 Kuveyt Türk Sağlam Bankacılık |
| Kişisel ve finansal verilerinizi içeren gönderileri ...`;

const ES = {
  hesaplar: { '95780879-2': 'Aidat hesabı' },
  gonderenler: { 'MEHMET DEMİR': 'A4' },
  kelimeler: [['tadilat', 'Tadilat'], ['aidat', 'Aidat'], ['ck akdeniz', 'Elektrik']],
  daireler: { A1: true, A4: true, B17: true, B2: true },
};

test('tutar biçimleri', () => {
  assert.strictEqual(B.parseTutar('200.00'), 200);
  assert.strictEqual(B.parseTutar('1.250,50'), 1250.5);
  assert.strictEqual(B.parseTutar('1,250.50'), 1250.5);
  assert.strictEqual(B.parseTutar('1.250'), 1250);
  assert.strictEqual(B.parseTutar('12.345.678,9'), 12345678.9);
});

test('gelen FAST e-postası', () => {
  const h = B.parseBildirim('Kuveyt Türk Bilgilendirme: Hesabınıza Para Geldi', GELEN);
  assert.deepStrictEqual(h.eksik, []);
  assert.strictEqual(h.tur, 'Gelir');
  assert.strictEqual(h.hesapNo, '95780879-2');
  assert.strictEqual(h.kanal, 'FAST');
  assert.strictEqual(h.tutar, 200);
  assert.strictEqual(h.karsi, 'AYŞE YILMAZ');
  assert.strictEqual(h.karsiBanka, 'Türkiye Vakıflar Bankası T.A.O.');
  assert.match(h.aciklama, /^B17 Ayşe Yılmaz, 2026 Aralık aidatı .* Kalan 800TL\.$/);
  assert.strictEqual(h.tarih, '12.12.2026');
  assert.strictEqual(h.saat, '18:32:09');
  const s = B.siniflandir(h, ES);
  assert.strictEqual(s.daire, 'B17');
  assert.strictEqual(s.kategori, 'Aidat');
  assert.strictEqual(s.siteAciklama, 'Aidat ödemesi, B17');
  assert.strictEqual(s.durum, 'Otomatik');
  assert.strictEqual(s.ogren, true);
});

test('doğrulama e-postası hareket sayılmaz', () => {
  assert.strictEqual(B.parseBildirim('E-posta Adresi Doğrulama', 'Sayın X, 123456 doğrulama kodu ile ...'), null);
});

test('daire kodu yoksa gönderen eşleşmesi kullanılır, o da yoksa kontrol', () => {
  const body = GELEN.replace('AYŞE YILMAZ', 'MEHMET DEMİR').replace(/Açıklama: .*? İşlem/, 'Açıklama: aralık İşlem');
  const s = B.siniflandir(B.parseBildirim('Hesabınıza Para Geldi', body), ES);
  assert.strictEqual(s.daire, 'A4');
  assert.strictEqual(s.durum, 'Otomatik');
  const body2 = GELEN.replace('AYŞE YILMAZ', 'ALİ VELİ').replace(/Açıklama: .*? İşlem/, 'Açıklama: ödeme İşlem');
  const s2 = B.siniflandir(B.parseBildirim('Hesabınıza Para Geldi', body2), ES);
  assert.strictEqual(s2.daire, '');
  assert.strictEqual(s2.durum, 'Kontrol bekliyor');
});

test('daire kodu varyasyonları ve geçersiz kodlar', () => {
  assert.deepStrictEqual(B.daireKodlari('b-17 nolu daire', ES.daireler), ['B17']);
  assert.deepStrictEqual(B.daireKodlari('B 17 aidat', ES.daireler), ['B17']);
  assert.deepStrictEqual(B.daireKodlari('Z9 ve AB17X', ES.daireler), []);
  assert.deepStrictEqual(B.daireKodlari('A1 ve B2 aidatları', ES.daireler).sort(), ['A1', 'B2']);
});

test('tadilat kelimesi kategoriyi belirler', () => {
  const body = GELEN.replace(/Açıklama: .*? İşlem/, 'Açıklama: B17 tadilat bedeli 1. taksit İşlem');
  const s = B.siniflandir(B.parseBildirim('Hesabınıza Para Geldi', body), ES);
  assert.strictEqual(s.kategori, 'Tadilat');
  assert.strictEqual(s.siteAciklama, 'Tadilat ödemesi, B17');
});

test('giden para (tahmini format) Gider olarak okunur', () => {
  const body = 'Değerli Müşterimiz, 95780879 - 2 numaralı hesabınızdan EFT ile para gönderildi. Tutar: 1.040,00 TL Alıcı: CK AKDENİZ ELEKTRİK PERAKENDE SATIŞ A.Ş. Alıcı Bankası: X Bankası Açıklama: Kasım faturası İşlem Zamanı: 20.12.2026 10:01:00 Kuveyt Türk Sağlam Bankacılık';
  const h = B.parseBildirim('Hesabınızdan Para Gönderildi', body);
  assert.deepStrictEqual(h.eksik, []);
  assert.strictEqual(h.tur, 'Gider');
  assert.strictEqual(h.tutar, 1040);
  assert.strictEqual(h.karsi, 'CK AKDENİZ ELEKTRİK PERAKENDE SATIŞ A.Ş.');
  const s = B.siniflandir(h, ES);
  assert.strictEqual(s.kategori, 'Elektrik');
  assert.strictEqual(s.durum, 'Otomatik');
  assert.strictEqual(s.siteAciklama, '');
});

test('ekstrelerdeki gerçek yazım biçimleri (adlar değiştirildi)', () => {
  const g = {}; for (let i = 1; i <= 14; i++) g['A' + i] = true; for (let i = 1; i <= 48; i++) g['B' + i] = true;
  const ornekler = [
    ['2026 kasım ayı aidat - b blok 31 nolu daire', 'B31'],
    ['2026 aralık ayı aydatı B/blok daire 10 Ad Soyad', 'B10'],
    ['ekim aidat bedeli 27 daire', 'B27'],
    ['26 dairesi,aralık aidatı', 'B26'],
    ['Ad SoyadB/ blok,Daire:1 Aidatı', 'B1'],
    ['A9 aralık 2026 aidat ad soyad', 'A9'],
    ['SOYAD B15 OCAK 2027', 'B15'],
    ['B32 Ad Soyad Kasım Aidatı ve gecikme', 'B32'],
    ['ARALIK AYI AİDAT', ''],
    ['AD SOYAD A-5 ARALIK AYI', 'A5'],
    ['aidat aralık ve kasım ayı ad soyad daire 13a blok', 'A13'],
    ['B17 Ad Soyad, 2026 Aralık aidatının ilk 300 lirası. Kalan 1000TL.', 'B17'],
    ['5 nolu daire aidat', ''],  // 5 iki blokta da var: belirsiz
  ];
  for (const [metin, beklenen] of ornekler) {
    assert.strictEqual(B.daireKodlari(metin, g).join(','), beklenen, metin);
  }
});

test('ekstre satırı ile e-posta aynı anahtarı üretir', () => {
  assert.strictEqual(B.hareketAnahtari('12.12.2026', 200, 'Gelir', 'Ayşe  Yılmaz'),
                     B.hareketAnahtari('12.12.2026 ', '200', 'Gelir', 'AYŞE YILMAZ'));
});
