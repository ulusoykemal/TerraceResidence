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

// ---- Aidat dağıtımı
const g = B.gunNo;
function kalem(ad, anapara, vade, tabanTarih = null, tabanOdenen = 0) {
  return { ad, anapara, vade: g(vade), tabanTarih: tabanTarih ? g(tabanTarih) : null, tabanOdenen };
}
const B37 = () => [
  kalem('Eski bakiye', 4680, '31.07.2026'),
  kalem('Temmuz 2026', 1300, '31.07.2026', '01.07.2026', 1300),
  kalem('Ağustos 2026', 1300, '31.08.2026'),
  kalem('Eylül 2026', 1300, '30.09.2026'),
  kalem('Ekim 2026', 1300, '31.10.2026'),
  kalem('Kasım 2026', 1300, '30.11.2026'),
  kalem('Aralık 2026', 1300, '31.12.2026'),
];

test('B37: 5.000 TL en eski borca, kalan 850 anaparaya ayda 42,50 gecikme', () => {
  const od = [{ gun: g('13.12.2026'), tutar: 5000, ref: 'x' }];
  let r = B.aidatDagit(B37(), od, g('01.12.2026'), g('13.12.2026'));
  assert.deepStrictEqual(r.kalemler[0], { ad: 'Eski bakiye', dokunuldu: true, faizToplam: 1170, odenenToplam: 5000, kapanis: null, kalanBorc: 850 });
  assert.strictEqual(r.kalemler[1].dokunuldu, false);   // elle kapatılan Temmuz'a dokunulmaz
  assert.strictEqual(r.kalemler[2].dokunuldu, false);
  r = B.aidatDagit(B37(), od, g('01.12.2026'), g('13.01.2027'));
  assert.strictEqual(r.kalemler[0].kalanBorc, 892.5);
  assert.strictEqual(r.kalemler[0].faizToplam, 1212.5);
});

test('B37: 10.000 TL üç kalemi kapatır, Ekim kalan 335', () => {
  const r = B.aidatDagit(B37(), [{ gun: g('13.12.2026'), tutar: 10000, ref: 'x' }], g('01.12.2026'), g('13.12.2026'));
  const k = r.kalemler;
  assert.strictEqual(k[0].kapanis, g('13.12.2026'));
  assert.strictEqual(k[2].odenenToplam, 1560);
  assert.strictEqual(k[3].odenenToplam, 1495);
  assert.strictEqual(k[4].odenenToplam, 1095);
  assert.strictEqual(k[4].kalanBorc, 335);
  assert.strictEqual(k[4].kapanis, null);
});

test('gecikme takvim ayıyla sayılır: ayın son günü ödeyen fazladan gecikme ödemez', () => {
  assert.strictEqual(B.gecikmeAy(g('30.11.2026'), g('30.11.2026')), 0);
  assert.strictEqual(B.gecikmeAy(g('30.11.2026'), g('01.12.2026')), 1);
  assert.strictEqual(B.gecikmeAy(g('30.11.2026'), g('31.12.2026')), 1);  // 31 gün
  assert.strictEqual(B.gecikmeAy(g('30.11.2026'), g('01.01.2027')), 2);
  assert.strictEqual(B.gecikmeAy(g('31.07.2026'), g('31.12.2026')), 5);  // 153 gün
  assert.strictEqual(B.gecikmeAy(g('31.01.2027'), g('28.02.2027')), 1);
  // 22.12'de 1.300 (kalan 65), 31.12'de 1.365: Kasım ve Aralık tam kapanır
  const k = [kalem('Kasım 2026', 1300, '30.11.2026'), kalem('Aralık 2026', 1300, '31.12.2026'), kalem('Ocak 2027', 1300, '31.01.2027')];
  const r = B.aidatDagit(k, [{ gun: g('22.12.2026'), tutar: 1300 }, { gun: g('31.12.2026'), tutar: 1365 }], g('01.12.2026'), g('01.01.2027'));
  assert.deepStrictEqual(r.kalemler.map(x => x.kalanBorc), [0, 0, 1300]);
  assert.strictEqual(r.kalemler[1].kapanis, g('31.12.2026'));
  assert.deepStrictEqual(r.fazla, []);
});

test('B17: 300+200 kısmi, vadeden sonra kalan 800 üzerinden gecikme, 840 ile kapanış', () => {
  const k = () => [kalem('Kasım 2026', 1300, '30.11.2026', '11.11.2026', 1300), kalem('Aralık 2026', 1300, '31.12.2026'), kalem('Ocak 2027', 1300, '31.01.2027')];
  const od = [{ gun: g('12.12.2026'), tutar: 300 }, { gun: g('12.12.2026'), tutar: 200 }];
  let r = B.aidatDagit(k(), od, g('01.12.2026'), g('13.12.2026'));
  assert.strictEqual(r.kalemler[1].kalanBorc, 800);
  assert.strictEqual(r.kalemler[1].odenenToplam, 500);
  r = B.aidatDagit(k(), od, g('01.12.2026'), g('05.01.2027'));
  assert.strictEqual(r.kalemler[1].kalanBorc, 840);
  r = B.aidatDagit(k(), od.concat([{ gun: g('15.01.2027'), tutar: 800 }]), g('01.12.2026'), g('20.01.2027'));
  assert.strictEqual(r.kalemler[1].kalanBorc, 40);    // 40 gecikme önce kapanır, 40 anapara kalır
  r = B.aidatDagit(k(), od.concat([{ gun: g('15.01.2027'), tutar: 840 }]), g('01.12.2026'), g('20.02.2027'));
  assert.strictEqual(r.kalemler[1].kalanBorc, 0);
  assert.strictEqual(r.kalemler[1].kapanis, g('15.01.2027'));
  assert.strictEqual(r.kalemler[2].dokunuldu, false);
});

test('milattan önceki elle kısmi ödeme korunur, fazla ödeme ayrılır', () => {
  const k = [kalem('Aralık 2026', 1300, '31.12.2026', null, 1035)];
  const r = B.aidatDagit(k, [{ gun: g('10.12.2026'), tutar: 500, ref: 'y' }], g('01.12.2026'), g('10.12.2026'));
  assert.strictEqual(r.kalemler[0].odenenToplam, 1300);
  assert.strictEqual(r.kalemler[0].kapanis, g('10.12.2026'));
  assert.deepStrictEqual(r.fazla, [{ gun: g('10.12.2026'), tutar: 235, ref: 'y' }]);
});

test('aidat takip başlıklarından bloklar bulunur', () => {
  const h = ['', '19 Temmuz 2026 itibariyle geçmişten aidat bakiyesi', 'Ödenmesi gereken tarih', 'Ödeme yapılan tarih', 'Bugünün tarihi',
    'Gecikmeye esas tarih', 'Gecikme süresi', 'Gecikme süresi ay', 'Faiz', 'Faizli miktar', 'Ödenen miktar',
    '19 Temmuz 2026 öncesinden güncel aidat bakiyesi', 'Temmuz 2026 ana para', 'Temmuz 2026 ana para', 'Ödenmesi gereken tarih',
    'Ödeme yapılan tarih', 'Bugünün tarihi', 'Gecikmeye esas tarih', 'Gecikme süresi', 'Gecikme süresi ay', 'Faiz', 'Faizli miktar',
    'Ödenen miktar', 'Temmuz 2026 GÜNCEL BORÇ', 'Ağustos 2026 ana para', 'Ödenmesi gereken tarih', 'Ödeme yapılan tarih',
    'Bugünün tarihi', 'Gecikmeye esas tarih', 'Gecikme süresi', 'Gecikme süresi ay', 'Faiz', 'Faizli miktar', 'Ödenen miktar',
    'Ağustos 2026 GÜNCEL BORÇ', 'Bakiyeler', 'Fazladan yapılan ödeme tarihi', 'Fazladan yapılan ödeme tutarı'];
  const y = B.aidatBloklari_(h);
  assert.deepStrictEqual(y.bloklar.map(b => [b.ad, b.ana, b.vade, b.tarih, b.faiz, b.odenen, b.borc]), [
    ['Temmuz 2026 öncesi bakiye', 1, 2, 3, 8, 10, 11],
    ['Temmuz 2026', 13, 14, 15, 20, 22, 23],
    ['Ağustos 2026', 24, 25, 26, 31, 33, 34]]);
  assert.deepStrictEqual(y.fazla, { tarih: 36, tutar: 37 });
});

test('eski usul kısmi ödeme: tarih yazılı ama borç kalmışsa kalem açık sayılır', () => {
  assert.strictEqual(B.kalemKapali_({ tarih: '01.11.2026', borc: '15' }), false);
  assert.strictEqual(B.kalemKapali_({ tarih: '01.11.2026', borc: 'ödendi' }), true);
  assert.strictEqual(B.kalemKapali_({ tarih: '15.11.2026', borc: '-50' }), true);
  assert.strictEqual(B.kalemKapali_({ tarih: '', borc: '1.300' }), false);
});

test('Malik irtibatları hücresinden adlar çıkarılır (uydurma adlar)', () => {
  assert.deepStrictEqual(B.adParcala('ZEYNEP KARA (HAKAN KARA), kiracı Murat Ak'), ['ZEYNEP KARA', 'HAKAN KARA', 'MURAT AK']);
  assert.deepStrictEqual(B.adParcala('SELMA TAN/ORHAN TAN'), ['SELMA TAN', 'ORHAN TAN']);
  assert.deepStrictEqual(B.adParcala('Deniz Er (temsilcisi Can Su ve Saffet Bey)'), ['DENIZ ER', 'CAN SU']);
  assert.deepStrictEqual(B.adParcala('ALİ VURAL (01.12.2023) (Kiracısı Ece Şen)'), ['ALI VURAL', 'ECE SEN']);
});

test('Gönderen adı malik/kiracı ile eşleşir; birden çok daire belirsiz kalır', () => {
  const M = [['ZEYNEP KARA', 'A3', true], ['MURAT AK', 'A3', false], ['ALI RIZA TEK', 'B2', true], ['ALI RIZA TEK', 'B11', true],
    ['IRINA PAVLOVA', 'B4', true], ['CAN SU', 'B5', false], ['CAN SU', 'B6', false]];
  assert.deepStrictEqual(B.malikDaireleri('MURAT AK', M), ['A3']);
  assert.deepStrictEqual(B.malikDaireleri('Zeynep Nur Kara', M), ['A3']);     // ikinci ad listede yok
  assert.deepStrictEqual(B.malikDaireleri('PAVLOVA IRINA', M), ['B4']);       // ad/soyad sırası farklı
  assert.deepStrictEqual(B.malikDaireleri('ALİ RIZA TEK', M), ['B2', 'B11']); // iki dairesi var
  assert.deepStrictEqual(B.malikDaireleri('MURAT AKIN', M), []);
  const es = Object.assign({}, ES, { gonderenler: {}, malikler: M });
  const h = { tur: 'Gelir', aciklama: 'ARALIK AYI AİDAT', karsi: 'MURAT AK', paraBirimi: 'TL' };
  const s = B.siniflandir(h, es);
  assert.strictEqual(s.daire, 'A3');
  assert.strictEqual(s.durum, 'Otomatik');
  // İki dairenin maliki: ilk daireye yazılır, açıklamada ikisi görünür, dağıtımda paylaştırılır
  const s2 = B.siniflandir(Object.assign({}, h, { karsi: 'ALI RIZA TEK' }), es);
  assert.strictEqual(s2.durum, 'Otomatik');
  assert.strictEqual(s2.daire, 'B2');
  assert.strictEqual(s2.siteAciklama, 'Aidat ödemesi, B2 ve B11');
  // İki dairede kiracı olarak geçen ad: belirsiz, kontrol bekler
  const s3 = B.siniflandir(Object.assign({}, h, { karsi: 'CAN SU' }), es);
  assert.strictEqual(s3.durum, 'Kontrol bekliyor');
  assert.deepStrictEqual(s3.olasi, ['B5', 'B6']);
});

test('İki daireli malik: bir aidattan fazlası diğer dairenin borcuna gider', () => {
  const g = B.gunNo;
  const k = () => [
    { daire: 'B2', ad: 'Aralık', anapara: 1300, vade: g('01.12.2026'), tabanTarih: null, tabanOdenen: 0 },
    { daire: 'B2', ad: 'Ocak', anapara: 1300, vade: g('01.01.2027'), tabanTarih: null, tabanOdenen: 0 },
    { daire: 'B11', ad: 'Aralık', anapara: 1300, vade: g('01.12.2026'), tabanTarih: null, tabanOdenen: 0 },
    { daire: 'B11', ad: 'Ocak', anapara: 1300, vade: g('01.01.2027'), tabanTarih: null, tabanOdenen: 0 }];
  const ac = (r, d, ad) => r.kalemler.find(x => x.daire === d && x.ad === ad);
  // "B2" yazıp 2.600 öder: önce B2 Aralık, fazlası B11 Aralık (B2 Ocak'ı peşin ödemek yerine)
  let r = B.aidatDagit(k(), [{ daire: 'B2', havuz: true, gun: g('01.12.2026'), tutar: 2600, ref: 'p' }], g('01.12.2026'), g('10.12.2026'));
  assert.strictEqual(ac(r, 'B2', 'Aralık').kalanBorc, 0);
  assert.strictEqual(ac(r, 'B11', 'Aralık').kalanBorc, 0);
  assert.strictEqual(ac(r, 'B2', 'Ocak').dokunuldu, false);
  assert.deepStrictEqual(r.log.map(l => l.daire), ['B2', 'B11']);
  // "B11" yazıp 1.300 öder: yalnızca B11'e gider
  r = B.aidatDagit(k(), [{ daire: 'B11', havuz: true, gun: g('01.12.2026'), tutar: 1300, ref: 'q' }], g('01.12.2026'), g('10.12.2026'));
  assert.strictEqual(ac(r, 'B11', 'Aralık').kalanBorc, 0);
  assert.strictEqual(ac(r, 'B2', 'Aralık').dokunuldu, false);
  // 5.400 öder: iki Aralık, sonra iki Ocak peşin, 200 fazla ödeme yazan daireye
  r = B.aidatDagit(k(), [{ daire: 'B2', havuz: true, gun: g('01.12.2026'), tutar: 5400, ref: 'z' }], g('01.12.2026'), g('10.12.2026'));
  assert.ok(r.kalemler.every(x => x.kalanBorc === 0));
  assert.deepStrictEqual(r.fazla, [{ daire: 'B2', gun: g('01.12.2026'), tutar: 200, ref: 'z' }]);
  // Havuz olmayan ödeme (ör. kiracı "B2" yazıp fazla öder): diğer daireye geçmez
  r = B.aidatDagit(k(), [{ daire: 'B2', gun: g('01.12.2026'), tutar: 2600, ref: 't' }], g('01.12.2026'), g('10.12.2026'));
  assert.strictEqual(ac(r, 'B2', 'Ocak').kalanBorc, 0);
  assert.strictEqual(ac(r, 'B11', 'Aralık').dokunuldu, false);
});

test('A blok: belediye numarası (dükkanlar AA/AB, daireler 1-12) malik bilgisiyle tapuya çevrilir', () => {
  const daireler = {}; for (let i = 1; i <= 14; i++) daireler['A' + i] = true; daireler.B17 = true;
  assert.deepStrictEqual(B.daireKodlari('AB dükkan kirası', daireler), ['A2']);
  assert.deepStrictEqual(B.daireKodlari('a blok b dükkanı aidat', daireler), ['A2']);
  assert.deepStrictEqual(B.daireKodlari('A/B blok ortak', daireler).includes('A2'), false);
  assert.strictEqual(B.belediyeNoTapu('A3', daireler), 'A5');
  assert.strictEqual(B.belediyeNoTapu('A13', daireler), '');
  assert.strictEqual(B.belediyeNoTapu('B3', daireler), '');
  const M = [['ZEYNEP KARA', 'A5', true], ['MURAT AK', 'A3', false], ['DENIZ ER', 'B17', true]];
  const es = { hesaplar: {}, gonderenler: {}, kelimeler: [], daireler, malikler: M };
  const h = (karsi, aciklama) => ({ tur: 'Gelir', karsi, aciklama, paraBirimi: 'TL' });
  // A5 maliki "A3" yazdı: belediye numarası, A5'e kaydedilir ve not düşülür
  let s = B.siniflandir(h('ZEYNEP KARA', 'A3 aralık aidat'), es);
  assert.strictEqual(s.daire, 'A5'); assert.strictEqual(s.durum, 'Otomatik'); assert.ok(s.not);
  // A3 kiracısı "A3" yazdı: doğru, olduğu gibi
  s = B.siniflandir(h('MURAT AK', 'A3 aralık aidat'), es);
  assert.strictEqual(s.daire, 'A3'); assert.strictEqual(s.not, undefined);
  // Tanınmayan biri "A3" yazdı: A3 mü A5 mi belli değil
  s = B.siniflandir(h('YABANCI KISI', 'A3 aralık aidat'), es);
  assert.strictEqual(s.durum, 'Kontrol bekliyor'); assert.deepStrictEqual(s.olasi, ['A3', 'A5']);
  // Tanınmayan biri ama açıklamada malik adı var
  s = B.siniflandir(h('YABANCI KISI', 'A3 Zeynep Kara aralık'), es);
  assert.strictEqual(s.daire, 'A5');
  // A13/A14 belediye numarasında yok: tapu kabul edilir
  s = B.siniflandir(h('YABANCI KISI', 'A13 aidat'), es);
  assert.strictEqual(s.daire, 'A13');
  // B17 maliki A3 yazdı (başkasının dairesi olabilir): kontrol
  s = B.siniflandir(h('DENIZ ER', 'A13 aidat'), es);
  assert.strictEqual(s.durum, 'Kontrol bekliyor'); assert.deepStrictEqual(s.olasi, ['A13', 'B17']);
});

test('İkinci e-posta biçimi (Tutar: etiketi yok) okunur (uydurma ad)', () => {
  const body = `| Kuveyt Türk Bilgilendirme: Hesabınıza Para Geldi | | Sayın TERRACE RESİDENCE YÖNETİMİ, 95780879-2 numaralı hesabınıza 10.075,00 TL geldi. Gönderen: AYLA DEMİR İşlem Zamanı: 14/12/2026 09:16 Açıklama: TEMMUZ AGUSTOS DAHIL AIDAT VE TADILAT ODEMESI Kuveyt Türk Sağlam Bankacılık | | Kişisel ve finansal verilerinizi ...`;
  const h = B.parseBildirim('Kuveyt Türk Bilgilendirme: Hesabınıza Para Geldi', body);
  assert.deepStrictEqual(h.eksik, []);
  assert.strictEqual(h.tutar, 10075);
  assert.strictEqual(h.paraBirimi, 'TL');
  assert.strictEqual(h.hesapNo, '95780879-2');
  assert.strictEqual(h.tur, 'Gelir');
  assert.strictEqual(h.karsi, 'AYLA DEMİR');
  assert.strictEqual(h.tarih, '14.12.2026');
  assert.strictEqual(h.saat, '09:16');
  assert.strictEqual(h.aciklama, 'TEMMUZ AGUSTOS DAHIL AIDAT VE TADILAT ODEMESI');
  // Hesap hareketi gibi görünüp tutarı okunamayan e-posta sessizce atlanmaz, uyarıya düşer
  const bozuk = B.parseBildirim('Hesabınıza Para Geldi', '95780879-2 numaralı hesabınıza para geldi.');
  assert.ok(bozuk.eksik.includes('tutar'));
  // Doğrulama e-postası hareket sayılmaz
  assert.strictEqual(B.parseBildirim('E-posta Adresi Doğrulama', 'Sayın D**** , e-posta adresinizi doğrulamanız gerekmektedir.'), null);
});

test('Hem aidat hem tadilat geçen ödeme kontrole düşer, daire öneri olarak kalır', () => {
  const es = { hesaplar: {}, gonderenler: { 'AYLA DEMİR': 'A1' }, kelimeler: [['tadilat', 'Tadilat'], ['aidat', 'Aidat']], daireler: { A1: true }, malikler: [] };
  const s = B.siniflandir({ tur: 'Gelir', karsi: 'AYLA DEMİR', aciklama: 'OCAK DAHIL AIDAT VE TADILAT ODEMESI', paraBirimi: 'TL' }, es);
  assert.strictEqual(s.durum, 'Kontrol bekliyor');
  assert.strictEqual(s.daire, '');
  assert.deepStrictEqual(s.olasi, ['A1']);
  assert.ok(s.not);
});

test('Milattan önce tarihli kısmi ödeme: gecikme ödeme gününe kadar, sonrası kalan anaparadan (B27 Ekim)', () => {
  const g = B.gunNo;
  const k = () => [
    { ad: 'Ağustos 2026', anapara: 1300, vade: g('31.08.2026'), tabanTarih: null, tabanOdenen: 0 },
    { ad: 'Eylül 2026', anapara: 1300, vade: g('30.09.2026'), tabanTarih: g('01.10.2026'), tabanOdenen: 1365 },
    // 01.11'de 1.350 ödenmiş (1 ay gecikme 65 + anaparanın 1.285'i), 15 kalmış
    { ad: 'Ekim 2026', anapara: 1300, vade: g('31.10.2026'), tabanTarih: null, tabanOdenen: 1350, tabanOdemeGun: g('01.11.2026') },
    { ad: 'Kasım 2026', anapara: 1300, vade: g('30.11.2026'), tabanTarih: null, tabanOdenen: 0 }];
  // Ekim borcu milatta tablodaki gibi 15 (80 değil); milattan sonra başlayan 3. ayda 15'in %5'i eklenir
  let r = B.aidatDagit(k(), [], g('01.12.2026'), g('14.12.2026'));
  assert.strictEqual(r.kalemler[2].kalanBorc, 15);
  r = B.aidatDagit(k(), [{ gun: g('02.01.2027'), tutar: 1, ref: 'x' }], g('01.12.2026'), g('02.01.2027'));
  assert.strictEqual(r.kalemler[0].kalanBorc > 1500, true);
  r = B.aidatDagit(k().slice(2, 3), [{ gun: g('02.01.2027'), tutar: 0.75, ref: 'x' }], g('01.12.2026'), g('02.01.2027'));
  assert.strictEqual(r.kalemler[0].kalanBorc, 15);
  // Gerçek akış: 02.12'de 1.350 (Ağustos'a), 14.12'de 235 -> Ağustos 210, Ekim 15, Kasım'dan 10 düşer
  r = B.aidatDagit(k(), [{ gun: g('02.12.2026'), tutar: 1350, ref: 'a' }, { gun: g('14.12.2026'), tutar: 235, ref: 'b' }], g('01.12.2026'), g('14.12.2026'));
  assert.strictEqual(r.kalemler[0].kalanBorc, 0);
  assert.strictEqual(r.kalemler[2].kalanBorc, 0);
  assert.strictEqual(r.kalemler[3].kalanBorc, 1355);
});

test('Daire el değiştirdi: yeni dönemdeki ödeme eski malikin borcuna gitmez', () => {
  const g = B.gunNo;
  const k = () => [
    { ad: 'Temmuz 2026 öncesi bakiye', anapara: 4215, vade: g('31.07.2026'), tabanTarih: null, tabanOdenen: 0 },
    { ad: 'Kasım 2026', anapara: 1300, vade: g('30.11.2026'), tabanTarih: null, tabanOdenen: 0 },
    { ad: 'Aralık 2026', anapara: 1300, vade: g('31.12.2026'), tabanTarih: null, tabanOdenen: 0 },
    { ad: 'Ocak 2027', anapara: 1300, vade: g('31.01.2027'), tabanTarih: null, tabanOdenen: 0 }];
  // Sınırsız: en eski borca (eski malikin bakiyesine) gider
  let r = B.aidatDagit(k(), [{ gun: g('15.12.2026'), tutar: 1300, ref: 'x' }], g('01.12.2026'), g('15.12.2026'));
  assert.strictEqual(r.kalemler[0].dokunuldu, true);
  // Devir 15.12: yeni malikin ödemesi Aralık'a gider; eski bakiye ve Kasım olduğu gibi kalır
  r = B.aidatDagit(k(), [{ gun: g('15.12.2026'), tutar: 1300, ref: 'x', sinir: g('15.12.2026') }], g('01.12.2026'), g('15.12.2026'));
  assert.strictEqual(r.kalemler[0].dokunuldu, false);
  assert.strictEqual(r.kalemler[1].dokunuldu, false);
  assert.strictEqual(r.kalemler[2].kalanBorc, 0);
  assert.strictEqual(r.kalemler[3].dokunuldu, false);
  // Fazlası gelecek aylara, sonra fazla ödemeye; eski borca hiç gitmez
  r = B.aidatDagit(k(), [{ gun: g('15.12.2026'), tutar: 3000, ref: 'y', sinir: g('15.12.2026') }], g('01.12.2026'), g('15.12.2026'));
  assert.strictEqual(r.kalemler[0].dokunuldu, false);
  assert.strictEqual(r.kalemler[3].kalanBorc, 0);
  assert.strictEqual(r.fazla[0].tutar, 400);
});

test('Üçüncü e-posta biçimi ("adlı kişiden ... nolu hesabınıza ... tutarında") okunur (uydurma ad)', () => {
  const body = `| Kuveyt Türk Bilgilendirme: Hesabınıza Para Geldi | | Sayın TERRACE RESİDENCE YÖNETİMİ , 17/12/2026 09:54 saatinde AYLA DEMİR adlı kişiden 95780879 nolu hesabınıza 2,700.00 TL tutarında para gönderilmiştir. Açıklama: Terrace A 14 ve B 44 dairelerin aralık ayının aidat ödemesi Bilgilerinize. Kuveyt Türk Sağlam Bankacılık | | Kişisel ve finansal ...`;
  const h = B.parseBildirim('Kuveyt Türk Bilgilendirme: Hesabınıza Para Geldi', body);
  assert.deepStrictEqual(h.eksik, []);
  assert.strictEqual(h.tutar, 2700);
  assert.strictEqual(h.tur, 'Gelir');
  assert.strictEqual(h.karsi, 'AYLA DEMİR');
  assert.strictEqual(h.tarih, '17.12.2026');
  assert.strictEqual(h.saat, '09:54');
  assert.strictEqual(h.hesapNo, '95780879');
  assert.strictEqual(h.aciklama, 'Terrace A 14 ve B 44 dairelerin aralık ayının aidat ödemesi');
  const hesaplar = { '95780879-2': 'Aidat hesabı', '95780879-101': 'Döviz hesabı (USD)' };
  assert.strictEqual(B.hesapCoz('95780879', 'TL', hesaplar), '95780879-2');
  assert.strictEqual(B.hesapCoz('95780879', 'USD', hesaplar), '95780879-101');
  assert.strictEqual(B.hesapCoz('11111111', 'TL', hesaplar), '11111111');
  // Konusu hareket olan ama hiçbir biçime uymayan e-posta sessizce atlanmaz
  const bilinmeyen = B.parseBildirim('Hesabınıza Para Geldi', 'Sayın X, yeni bir biçim.');
  assert.ok(bilinmeyen && bilinmeyen.eksik.length > 0);
  // Ödeyen iki dairenin de maliki: "A14 ve B44" -> paylaştırma
  const daireler = { A14: true, B44: true, B17: true };
  const es = { hesaplar, gonderenler: {}, kelimeler: [], daireler,
    malikler: [['AYLA DEMIR', 'B44', true], ['AYLA DEMIR', 'A14', true]] };
  const s = B.siniflandir(h, es);
  assert.strictEqual(s.durum, 'Otomatik');
  assert.deepStrictEqual(s.daireler, ['A14', 'B44']);
  assert.strictEqual(s.siteAciklama, 'Aidat ödemesi, A14 ve B44');
});

const FATURA = `| |
| Talimatlı Faturanız Ödendi |
| Değerli Müşterimiz, Talimatlı CK Akdeniz Elektrik faturanız ödendi. Fatura No: 9817900735 Fatura Tutarı: 1,005.00 TL Son Ödeme Tarihi: 28.12.2026 Kuveyt Türk Sağlam Bankacılık |
| Kişisel ve finansal verilerinizi içeren gönderileri ...`;

test('talimatlı fatura e-postası', () => {
  const f = B.parseFatura('Talimatlı Faturanız Ödendi', FATURA);
  assert.deepStrictEqual(f.eksik, []);
  assert.strictEqual(f.kurum, 'CK Akdeniz Elektrik');
  assert.strictEqual(f.tesisat, '9817900735');
  assert.strictEqual(f.tutar, 1005);
  assert.strictEqual(f.paraBirimi, 'TL');
  assert.strictEqual(B.parseFatura('Kuveyt Türk Bilgilendirme: Hesabınıza Para Geldi', GELEN), null);
  // gelen para ayrıştırıcısı fatura e-postasını hareket saymaz
  assert.strictEqual(B.parseBildirim('Talimatlı Faturanız Ödendi', FATURA), null);
});

test('sitenin tesisatları ekstre satırlarından öğrenilir, kişisel fatura tanınmaz', () => {
  const satir = (no, hesap, kat) => ['EKSTRE-X', '26.11.2026', '', hesap, 'Aidat hesabı', 'Gider', 'Fatura talimatı', '1.040,00', '', '',
    'Tesisat No:' + no + ',Kurum Adı:CK Akdeniz Elektrik, Elektrik, Fatura Ödeme Talimatı,Ödeme Tipi:Hesap,Ödeme Kanalı:EOD', '', kat, '', 'Otomatik', ''];
  const t = B.faturaTesisatlari([satir('9817900735', '95780879-2', 'Elektrik'), satir('5555', '11111111-1', 'Elektrik')],
    { '95780879-2': 'Aidat hesabı' });
  assert.deepStrictEqual(Object.keys(t), ['9817900735']);
  assert.strictEqual(t['9817900735'].kategori, 'Elektrik');
  const f = B.parseFatura('Talimatlı Faturanız Ödendi', FATURA);
  const r = B.faturaSatiri('m1', f, t['9817900735'], '28.12.2026', '08:01:48', 'Talimatlı Faturanız Ödendi');
  assert.strictEqual(r.length, 16);
  assert.strictEqual(r[5], 'Gider');
  assert.strictEqual(r[7], 1005);
  assert.strictEqual(r[12], 'Elektrik');
  assert.strictEqual(r[13], '');  // gider satırlarında site açıklaması boş, yalnızca kategori
  assert.strictEqual(B.tesisatNo(r[10]), '9817900735');
});
