/**
 * Terrace Residence: Kuveyt Türk bildirim e-postalarından banka hareketlerini işler.
 *
 * "Denetçi Takip Dosyası"na bağlı (Uzantılar > Apps Script) çalışır.
 *  1. Gmail'de bilgilendirme@kuveytturk.com.tr'den gelen hareket e-postalarını okur.
 *  2. Her hareketi GİZLİ "Banka_Ham" sekmesine bir kez yazar (Mesaj ID ile tekrar engellenir).
 *  3. Açıklamadaki daire kodunu (örn. B17) ya da "Eşleştirme" sekmesindeki gönderen eşleşmesini bulur,
 *     kategoriyi anahtar kelimelerden seçer. Bulamazsa satırı "Kontrol bekliyor" yapar.
 *  4. Herkese açık "Hareketler" sekmesi Banka_Ham'dan formülle oluşur (isim içermez).
 *  5. Yeni hareket varsa ~10 dk sonra GitHub'daki site derlemesini tetikler (GITHUB_TOKEN tanımlıysa).
 *
 * Kurulum: README'deki "Banka bildirimleri" bölümüne bakın. Menüden "Banka > Kurulum" bir kez çalıştırılır.
 */

var AYAR = {
  GONDEREN: 'bilgilendirme@kuveytturk.com.tr',
  ARAMA_GUN: 7,            // her çalışmada son kaç günün e-postasına bakılır
  ILK_KURULUM_GUN: 60,     // Kurulum'da geriye dönük kaç gün işlenir
  SEKME_HAM: 'Banka_Ham',
  SEKME_ESLESTIRME: 'Eşleştirme',
  SEKME_SUNUM: 'Sunum2027',
  ETIKET: 'Banka hareketleri',  // işlenen bildirimler bu etikete taşınır, okundu yapılır, gelen kutusundan çıkar
  GITHUB_REPO: 'ulusoykemal/TerraceResidence',
  GITHUB_WORKFLOW: 'site.yml',
  GITHUB_REF: 'main',
  YAYIN_GECIKME_DK: 8,     // Google'ın yayınlanan CSV'yi yenilemesi için bekleme
  // Aidat dağıtımı
  SEKME_AIDAT: '2026-2027 aidat takip',
  SEKME_BASLANGIC: 'Aidat_Başlangıç',
  SEKME_DAGITIM: 'Aidat dağıtımı',
  SEKME_MALIK: 'Malik irtibatları',  // gizli; yalnızca gönderen adını daireyle eşleştirmek için okunur
  MILAT: '01.12.2026',      // bu tarihten itibaren ödemeler bankadan işlenir; öncesi elle girilmiş kabul edilir
  AIDAT_KATEGORILERI: ['Aidat', 'Gecikme bedeli'],
  GECIKME_ORANI: 0.05       // aylık; takvim ayı değişince işler (gecikmeAy, tablodaki "Gecikme süresi ay" ile aynı)
};

// Banka_Ham sütunları (0 tabanlı)
var S = { ID: 0, TARIH: 1, SAAT: 2, HESAPNO: 3, HESAP: 4, TUR: 5, KANAL: 6, TUTAR: 7, KARSI: 8,
          KARSI_BANKA: 9, ACIKLAMA: 10, DAIRE: 11, KATEGORI: 12, SITE_ACIKLAMA: 13, DURUM: 14, KONU: 15 };
var SUTUN_SAYISI = 16;

// ------------------------------------------------------------------ Ayrıştırma (saf fonksiyonlar)

var BILINEN_ALANLAR = ['Tutar', 'Gönderen Bankası', 'Gönderen IBAN', 'Gönderen', 'Alıcı Bankası', 'Alıcı IBAN',
  'Alıcı', 'Alıcı Adı', 'Açıklama', 'İşlem Zamanı', 'İşlem Tarihi', 'İşlem Türü', 'Bakiye',
  'Kullanılabilir Bakiye', 'Referans No', 'Sorgu No', 'Masraf', 'Ücret'];

function trUpper(s) { return String(s || '').replace(/i/g, 'İ').replace(/ı/g, 'I').toUpperCase(); }
function trLower(s) { return String(s || '').replace(/I/g, 'ı').replace(/İ/g, 'i').toLowerCase(); }
function normAd(s) { return trUpper(s).replace(/\s+/g, ' ').trim(); }
/** Ad karşılaştırması için: büyük harf, Türkçe harfler sadeleşir (bankalar bazen İ/Ş/Ğ'yi düz yazar). */
function adKatla(s) {
  return trUpper(s).replace(/İ/g, 'I').replace(/Ş/g, 'S').replace(/Ğ/g, 'G').replace(/Ü/g, 'U')
    .replace(/Ö/g, 'O').replace(/Ç/g, 'C').replace(/Â/g, 'A').replace(/Î/g, 'I').replace(/Û/g, 'U')
    .replace(/[^A-Z\s]/g, ' ').replace(/\s+/g, ' ').trim();
}
var AD_DOLGU = { KIRACI: 1, KIRACISI: 1, ESI: 1, TEMSILCISI: 1, ABISI: 1, KIZI: 1, OGLU: 1, ODEME: 1, YOLLAYAN: 1,
  DAMATLARI: 1, DAMADI: 1, BEY: 1, HANIM: 1, VE: 1, ILE: 1 };
/**
 * Malik irtibatları hücresindeki serbest metinden kişi adlarını çıkarır.
 * "MÜNÜRE D. (SÜLEYMAN D.), kiracı Mustafa A." -> ["MUNURE D", "SULEYMAN D", "MUSTAFA A"]
 * Tek kelimelik adlar (ör. "Saffet Bey") güvenilir olmadığından alınmaz.
 */
function adParcala(hucre) {
  var parcalar = String(hucre || '').split(/[(),\/;]|\s+(?:ve|ile)\s+/i), sonuc = [];
  parcalar.forEach(function (p) {
    var k = adKatla(p).split(' ').filter(function (w) { return w.length > 1 && !AD_DOLGU[w]; });
    if (k.length >= 2) sonuc.push(k.join(' '));
  });
  return sonuc;
}
/** Gönderen adı listedeki adla aynı kişi mi? Ad+soyad aynıysa (ikinci ad eksik olabilir) ya da listedeki tüm kelimeler gönderende varsa. */
function adEslesir(gonderen, ad) {
  var g = adKatla(gonderen).split(' '), a = ad.split(' ');
  if (g.length < 2 || a.length < 2) return false;
  if (g[0] === a[0] && g[g.length - 1] === a[a.length - 1]) return true;
  return a.every(function (w) { return g.indexOf(w) >= 0; });
}
function birlesim(listeler) {
  var d = [];
  listeler.forEach(function (l) { l.forEach(function (x) { if (x && d.indexOf(x) < 0) d.push(x); }); });
  return d;
}
/** Açıklamada adı (tüm kelimeleriyle) geçen malik/kiracıların daireleri. "B32 Anna Kulyba Kasım aidatı" -> B32 */
function aciklamaDaireleri(metin, malikler) {
  var t = ' ' + adKatla(metin) + ' ', d = [];
  (malikler || []).forEach(function (m) {
    if (m[0].split(' ').every(function (w) { return t.indexOf(' ' + w + ' ') >= 0; }) && d.indexOf(m[1]) < 0) d.push(m[1]);
  });
  return d;
}
/**
 * A blokta belediye kaydı dükkanları AA/AB, daireleri 1-12 diye numaralar; tapuda (esas alınan) dükkanlar A1-A2,
 * daireler A3-A14'tür. Açıklamadaki A1-A12, belediye numarasıyla yazılmışsa tapuda iki fazlasıdır.
 */
function belediyeNoTapu(kod, gecerli) {
  var m = /^A(\d+)$/.exec(kod);
  if (!m || +m[1] > 12) return '';
  var t = 'A' + (+m[1] + 2);
  return gecerli[t] ? t : '';
}
/**
 * malikler: [[ad, daire, malikMi], ...]. Göndereni tanıyan dairelerin tekil listesi.
 * yalnizMalik: kiracıları sayma (birden çok dairesi olan malikin ödemesi daireleri arasında paylaştırılır).
 */
function malikDaireleri(gonderen, malikler, yalnizMalik) {
  var d = [];
  (malikler || []).forEach(function (m) {
    if (yalnizMalik && m[2] === false) return;
    if (adEslesir(gonderen, m[0]) && d.indexOf(m[1]) < 0) d.push(m[1]);
  });
  return d;
}
/**
 * Bildirimde hesap ek numarası yoksa ("95780879 nolu hesabınıza") Eşleştirme'deki hesaplardan bulur:
 * aynı müşteri numaralı hesaplardan para birimine uyan tek hesap (TL için adında döviz/USD/EUR geçmeyen).
 */
function hesapCoz(hesapNo, paraBirimi, hesaplar) {
  var n = normHesap(hesapNo);
  if (!n || hesaplar[n] || n.indexOf('-') >= 0) return n;
  var aday = Object.keys(hesaplar).filter(function (k) { return k.split('-')[0] === n; });
  var dovizli = function (k) { return /döviz|usd|eur|gbp|dolar|euro/i.test(hesaplar[k]); };
  aday = aday.filter(function (k) { return (paraBirimi || 'TL') === 'TL' ? !dovizli(k) : dovizli(k); });
  return aday.length === 1 ? aday[0] : n;
}
function normHesap(s) { return String(s || '').replace(/[\s']/g, ''); }
function regexKacis(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** "200.00" -> 200, "1.250,50" -> 1250.5, "1,250.50" -> 1250.5, "1.250" -> 1250 */
function parseTutar(v) {
  var s = String(v || '').replace(/[^\d.,-]/g, '');
  if (!s) return null;
  var nokta = s.lastIndexOf('.'), virgul = s.lastIndexOf(',');
  if (nokta >= 0 && virgul >= 0) {
    s = nokta > virgul ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(',', '.');
  } else if (nokta >= 0) {
    s = (/^-?\d+\.\d{1,2}$/.test(s)) ? s : s.replace(/\./g, '');
  } else if (virgul >= 0) {
    s = (/^-?\d+,\d{1,2}$/.test(s)) ? s.replace(',', '.') : s.replace(/,/g, '');
  }
  var n = parseFloat(s);
  return isNaN(n) ? null : Math.round(n * 100) / 100;
}

/** Metinde "Alan: değer" biçimindeki değeri, bir sonraki bilinen alana kadar alır. */
function alan(metin, ad) {
  var digerleri = BILINEN_ALANLAR.map(regexKacis).join('|');
  var re = new RegExp('(?:^|\\s)' + regexKacis(ad) + '\\s*:\\s*(.*?)\\s*(?=(?:\\s(?:' + digerleri +
    ')\\s*:)|Kuveyt Türk Sağlam Bankacılık|$)');
  var m = metin.match(re);
  return m ? m[1].trim() : '';
}

/**
 * Bildirim e-postasını çözer. Hareket e-postası değilse null döner.
 * Dönüş: {tur, hesapNo, kanal, tutar, paraBirimi, karsi, karsiBanka, aciklama, tarih, saat, eksik:[]}
 */
function parseBildirim(konu, govde) {
  var t = (String(govde || '')).replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
  // Hareket bildirimi değilse (e-posta doğrulama vb.) null. Banka en az üç biçim kullanıyor:
  //   1) "... 95780879 - 2 numaralı hesabınıza FAST ile para geldi. Tutar: 200.00 TL Gönderen: ..."
  //   2) "... 95780879-2 numaralı hesabınıza 10.075,00 TL geldi. Gönderen: ... İşlem Zamanı: ... Açıklama: ..."
  //   3) "... 17/12/2026 09:54 saatinde AD SOYAD adlı kişiden 95780879 nolu hesabınıza 2,700.00 TL tutarında
  //       para gönderilmiştir. Açıklama: ... Bilgilerinize."
  // Konusu hareket bildirimi olan ama okunamayan e-posta null değil, eksik alanlı döner (uyarıya düşer).
  var hareketKonusu = /para geldi|para çık|para gönder|havale|eft|fast/i.test(trLower(konu));
  if (!/Tutar\s*:/.test(t) && !/(?:numaralı|nolu) hesab/i.test(t) && !hareketKonusu) return null;

  var r = { eksik: [] };
  var tm = t.match(/Tutar\s*:\s*(-?[\d.,]+)\s*(TL|TRY|USD|EUR|GBP)?/i) ||
           t.match(/(?:numaralı|nolu) hesab\S*\s+(?:\S+\s+){0,3}?(-?\d[\d.,]*)\s*(TL|TRY|USD|EUR|GBP)\b/i);
  r.tutar = tm ? parseTutar(tm[1]) : null;
  r.paraBirimi = tm && tm[2] ? tm[2].toUpperCase().replace('TRY', 'TL') : 'TL';

  var hm = t.match(/(\d{5,})(?:\s*-\s*(\d+))?\s*(?:numaralı|nolu) hesab/i);
  r.hesapNo = hm ? hm[1] + (hm[2] ? '-' + hm[2] : '') : '';  // ek numarası yoksa yalnızca müşteri no
  var km = t.match(/(?:numaralı|nolu) hesab\S*\s+(?:\S+\s+)?(FAST|EFT|Havale|virman|SWIFT|POS|ATM)\b/i);
  r.kanal = km ? km[1].toUpperCase() : '';

  var bag = trLower(konu + ' ' + t.slice(0, 200));
  if (/para geldi|hesabınıza .{0,40}(geldi|yatırıldı|gönderildi)|gelen (fast|eft|havale)/.test(bag)) r.tur = 'Gelir';
  else if (/para çıkışı|para çıktı|hesabınızdan|gönderdiniz|gönderiminiz|giden (fast|eft|havale)|ödeme (yapıldı|gerçekleşti)|çekildi/.test(bag)) r.tur = 'Gider';
  else r.tur = '';

  if (r.tur === 'Gider') {
    r.karsi = alan(t, 'Alıcı') || alan(t, 'Alıcı Adı') || alan(t, 'Gönderilen');
    r.karsiBanka = alan(t, 'Alıcı Bankası');
  } else {
    r.karsi = alan(t, 'Gönderen');
    r.karsiBanka = alan(t, 'Gönderen Bankası');
    if (!r.karsi) { var am = t.match(/saatinde\s+(.+?)\s+adlı kişiden/i); r.karsi = am ? am[1].trim() : ''; }
  }
  r.aciklama = alan(t, 'Açıklama').replace(/\s*Bilgilerinize\.?\s*$/i, '');
  if (/^İşlem (Zamanı|Tarihi)\s*:/.test(r.aciklama)) r.aciklama = '';  // açıklama boş gelmiş

  var zm = t.match(/İşlem (?:Zamanı|Tarihi)\s*:\s*(\d{2})[.\/](\d{2})[.\/](\d{4})(?:\s+(\d{2}:\d{2}(?::\d{2})?))?/) ||
           t.match(/(\d{2})[.\/](\d{2})[.\/](\d{4})\s+(\d{2}:\d{2}(?::\d{2})?)\s+saatinde/i);
  r.tarih = zm ? zm[1] + '.' + zm[2] + '.' + zm[3] : '';
  r.saat = zm && zm[4] ? zm[4] : '';

  if (r.tutar === null) r.eksik.push('tutar');
  if (!r.tur) r.eksik.push('giriş/çıkış yönü');
  if (!r.tarih) r.eksik.push('işlem zamanı');
  if (!r.hesapNo) r.eksik.push('hesap no');
  return r;
}

/**
 * "Talimatlı Faturanız Ödendi" e-postası (hesaptan otomatik fatura ödemesi). Banka hangi hesaptan ödendiğini
 * yazmıyor; "Fatura No" ekstredeki "Tesisat No" ile aynıdır. Fatura bildirimi değilse null.
 *   "Talimatlı CK Akdeniz Elektrik faturanız ödendi. Fatura No: 9817900735 Fatura Tutarı: 1,005.00 TL
 *    Son Ödeme Tarihi: 28.12.2026"
 */
function parseFatura(konu, govde) {
  var t = (String(govde || '')).replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/fatura/i.test(konu + ' ' + t) || !/faturanız ödendi/i.test(trLower(konu + ' ' + t))) return null;
  var r = { eksik: [] };
  var km = t.match(/Talimatlı\s+((?:(?!Talimatlı).)+?)\s+faturanız ödendi/i);
  r.kurum = km ? km[1].trim() : '';
  var nm = t.match(/(?:Fatura|Tesisat|Abone)\s*No\s*:\s*([0-9A-Za-z-]+)/i);
  r.tesisat = nm ? nm[1] : '';
  var tm = t.match(/(?:Fatura\s*)?Tutar[ıi]?\s*:\s*(-?[\d.,]+)\s*(TL|TRY|USD|EUR)?/i);
  r.tutar = tm ? parseTutar(tm[1]) : null;
  r.paraBirimi = tm && tm[2] ? tm[2].toUpperCase().replace('TRY', 'TL') : 'TL';
  if (!r.tesisat) r.eksik.push('fatura/tesisat no');
  if (r.tutar === null) r.eksik.push('tutar');
  return r;
}

/** Ekstre açıklamasındaki tesisat numarası: "Tesisat No:9817900735,Kurum Adı:..." -> "9817900735" */
function tesisatNo(aciklama) {
  var m = String(aciklama || '').match(/Tesisat\s*No\s*:\s*([0-9A-Za-z-]+)/i);
  return m ? m[1] : '';
}

/**
 * Sitenin talimatlı faturaları: Banka_Ham'da ekstreden gelmiş fatura satırlarından tesisat no -> hesap ve kategori.
 * Listede olmayan tesisat (ör. denetçinin kişisel faturası) işlenmez. satirlar: Banka_Ham satırları (görünen değerler).
 */
function faturaTesisatlari(satirlar, hesaplar) {
  var d = {};
  (satirlar || []).forEach(function (r) {
    if (r[S.TUR] !== 'Gider' || !hesaplar[normHesap(r[S.HESAPNO])]) return;
    var no = tesisatNo(r[S.ACIKLAMA]);
    if (!no) return;
    var km = String(r[S.ACIKLAMA]).match(/Kurum Adı\s*:\s*([^,]+)/i);
    d[no] = { hesapNo: normHesap(r[S.HESAPNO]), hesapAdi: r[S.HESAP], kategori: r[S.KATEGORI] || 'Sınıflandırılmadı',
              kurum: km ? km[1].trim() : '' };
  });
  return d;
}

/** Fatura e-postasından Banka_Ham satırı (ekstre satırının düzeninde; ekstre gelince aynı hareket olarak tanınır). */
function faturaSatiri(id, f, bilinen, tarih, saat, konu) {
  var kurum = bilinen.kurum || f.kurum;
  return [id, tarih, saat, bilinen.hesapNo, bilinen.hesapAdi, 'Gider', 'Fatura talimatı', f.tutar, '', '',
    'Tesisat No:' + f.tesisat + ',Kurum Adı:' + kurum + ',Fatura Ödeme Talimatı (e-posta bildirimi)', '',
    bilinen.kategori, '', 'Otomatik', konu];
}

/**
 * Açıklamadaki geçerli daire kodlarını bulur. Sakinlerin yazdığı biçimler (gerçek ekstrelerden):
 *   "B17", "A-5", "b 17", "b blok 31 nolu daire", "B/blok daire 10", "B/ blok,Daire:1",
 *   "daire 13a blok", "13 A blok", "27 daire", "26 dairesi" (blok yazılmamışsa numara tek blokta varsa).
 */
function daireKodlari(metin, gecerli) {
  var t = ' ' + trLower(metin).replace(/i̇/g, 'i') + ' ';
  var H = 'a-zçğıöşü0-9';
  var bulunan = {}, m;
  function ekle(blok, no) {
    var kod = blok.toUpperCase() + String(parseInt(no, 10));
    if (gecerli[kod]) bulunan[kod] = true;
  }
  var kaliplar = [
    new RegExp('(?:^|[^' + H + '])([a-z])\\s?[-\\/]?\\s?0*(\\d{1,3})(?![0-9])', 'g'),                  // B17, A-5, b 17
    new RegExp('([a-z])\\s*[\\/-]?\\s*blo[kğ][^0-9]{0,25}?(\\d{1,3})(?![0-9])', 'g'),               // b blok 31, B/ blok,Daire:1
    new RegExp('(?:^|[^' + H + '])0*(\\d{1,3})\\s*[-\\/]?\\s*([a-z])(?:\\s*blo[kğ]|[^a-zçğıöşü])', 'g')   // 13a blok, 13 A blok
  ];
  // Belediye kaydındaki dükkan kodları: AA = A1, AB = A2 (tapu); "a dükkanı", "b dükkan" da aynı
  var dk = /(?:^|[^a-zçğıöşü0-9])a-?([ab])(?![a-zçğıöşü0-9])|(?:^|[^a-zçğıöşü0-9])([ab])\s+dükkan/g;
  while ((m = dk.exec(t)) !== null) ekle('A', (m[1] || m[2]) === 'a' ? 1 : 2);
  for (var k = 0; k < kaliplar.length; k++) {
    while ((m = kaliplar[k].exec(t)) !== null) {
      if (k === 2) ekle(m[2], m[1]); else ekle(m[1], m[2]);
    }
  }
  if (Object.keys(bulunan).length) return Object.keys(bulunan);
  // Blok yazılmamış: "27 daire", "daire 27", "daire no: 27" -> numara yalnızca bir blokta varsa
  var re = /(?:(\d{1,3})\s*(?:no'?lu|nolu|numaralı|nr\.?)?\s*daire)|(?:daire(?:si|miz)?\s*(?:no|numarası)?\s*[:.]?\s*(\d{1,3}))(?![0-9])/g;
  while ((m = re.exec(t)) !== null) {
    var no = String(parseInt(m[1] || m[2], 10));
    var adaylar = Object.keys(gecerli).filter(function (kod) { return kod.replace(/^[A-Z]+/, '') === no; });
    if (adaylar.length === 1) bulunan[adaylar[0]] = true;
  }
  return Object.keys(bulunan);
}

/**
 * Bir harekete daire, kategori, sitedeki açıklama ve durum atar.
 * es = {hesaplar:{no:ad}, gonderenler:{AD:daire}, kelimeler:[[kelime,kategori]], daireler:{kod:true}}
 */
function siniflandir(h, es) {
  var sonuc = { daire: '', kategori: '', siteAciklama: '', durum: 'Otomatik', ogren: false, olasi: [] };
  // Büyük harf/Türkçe karakter farkı olmasın: "AIDAT", "aidat", "AİDAT" aynı sayılır
  var metin = adKatla(h.aciklama + ' ' + h.karsi);
  for (var i = 0; i < es.kelimeler.length; i++) {
    var kelime = adKatla(es.kelimeler[i][0]);
    if (kelime && metin.indexOf(kelime) >= 0) { sonuc.kategori = es.kelimeler[i][1]; break; }
  }
  if (h.tur === 'Gelir') {
    var kodlar = daireKodlari(h.aciklama, es.daireler);
    var ogrenilen = h.karsi ? es.gonderenler[normAd(h.karsi)] : '';
    var adGon = h.karsi ? malikDaireleri(h.karsi, es.malikler) : [];
    // Bu ödemeyi tanıyan daireler: öğrenilmiş gönderen, gönderenin adı, açıklamada geçen malik/kiracı adı
    var tanidik = birlesim([ogrenilen ? [ogrenilen] : [], adGon, aciklamaDaireleri(h.aciklama, es.malikler)]);
    if (kodlar.length === 1) {
      var kod = kodlar[0], tapu = belediyeNoTapu(kod, es.daireler);
      if (tapu && !tanidik.length) {
        // A blok: "A3" belediye numarasıyla A5 de olabilir; kimin ödediği bilinmiyor
        sonuc.olasi = [kod, tapu];
      } else if (!tanidik.length || tanidik.indexOf(kod) >= 0) {
        sonuc.daire = kod;
      } else if (tapu && tanidik.indexOf(tapu) >= 0) {
        sonuc.daire = tapu;
        sonuc.not = 'Açıklamada ' + kod + ' yazıyor; belediye numarası sayıldı, malik/kiracı bilgisine göre ' + tapu + ' kaydedildi.';
      } else {
        sonuc.olasi = [kod].concat(tanidik);  // açıklamadaki daire ile ödeyenin dairesi farklı
      }
      if (sonuc.daire) sonuc.ogren = !!h.karsi && !ogrenilen;
    } else if (kodlar.length > 1) {
      var ortak = kodlar.filter(function (k) { return tanidik.indexOf(k) >= 0; });
      var malikOldugu = h.karsi ? malikDaireleri(h.karsi, es.malikler, true) : [];
      if (ortak.length === 1) sonuc.daire = ortak[0];
      else if (malikOldugu.length > 1 && kodlar.every(function (k) { return malikOldugu.indexOf(k) >= 0; })) {
        // "A14 ve B44 aidatı": ödeyen hepsinin maliki, dağıtımda daireler arasında paylaştırılır
        sonuc.daire = kodlar[0];
        sonuc.daireler = kodlar;
      } else sonuc.olasi = kodlar;
    } else if (ogrenilen) {
      sonuc.daire = ogrenilen;
    } else if (h.karsi || tanidik.length) {
      // Açıklamada daire yoksa: Malik irtibatları'ndaki malik/kiracı adlarıyla karşılaştır
      var md = adGon.length ? adGon : tanidik;
      if (md.length === 1) sonuc.daire = md[0];
      else if (md.length > 1 && adGon.length && malikDaireleri(h.karsi, es.malikler, true).length === md.length) {
        // Birden çok dairenin maliki: ödeme dağıtımda bu daireler arasında paylaştırılır
        sonuc.daire = md[0];
        sonuc.daireler = md;
      } else sonuc.olasi = md;  // kimin adına olduğu belirsiz: sizin seçiminiz gerekir
    }
    if (!sonuc.kategori) sonuc.kategori = sonuc.daire ? 'Aidat' : 'Diğer gelir';
    if (sonuc.daire) sonuc.siteAciklama = sonuc.kategori + ' ödemesi, ' + (sonuc.daireler ? sonuc.daireler.join(' ve ') : sonuc.daire);
    else sonuc.durum = 'Kontrol bekliyor';
  } else {
    if (!sonuc.kategori) { sonuc.kategori = 'Sınıflandırılmadı'; sonuc.durum = 'Kontrol bekliyor'; }
  }
  // Açıklamada hem aidat hem tadilat geçiyorsa (ör. "aidat ve tadilat ödemesi") kategori sizin kararınız
  if (h.tur === 'Gelir' && /AIDAT|AYDAT/.test(metin) && /TADILAT/.test(metin)) {
    // Daire boş bırakılır: siz daireyi seçince satır onaylanır (önce Kategori'yi düzeltin)
    if (sonuc.daire) sonuc.olasi = sonuc.daireler || [sonuc.daire];
    sonuc.daire = ''; sonuc.daireler = undefined; sonuc.siteAciklama = ''; sonuc.ogren = false;
    sonuc.durum = 'Kontrol bekliyor';
    sonuc.not = (sonuc.not ? sonuc.not + ' ' : '') + 'Açıklamada hem aidat hem tadilat geçiyor; kategoriyi kontrol edin.';
  }
  if (h.paraBirimi !== 'TL') sonuc.durum = 'Kontrol bekliyor';
  return sonuc;
}

// ------------------------------------------------------------------ Aidat dağıtımı (saf fonksiyonlar)

/** "dd.mm.yyyy" -> gün numarası (UTC, 1970'ten beri). */
function gunNo(s) {
  var m = String(s || '').trim().match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/);
  return m ? Math.floor(Date.UTC(+m[3], +m[2] - 1, +m[1]) / 86400000) : null;
}
function gunMetni(n) {
  var d = new Date(n * 86400000);
  function iki(x) { return (x < 10 ? '0' : '') + x; }
  return iki(d.getUTCDate()) + '.' + iki(d.getUTCMonth() + 1) + '.' + d.getUTCFullYear();
}
/** Google Sheets tarih seri numarası (30.12.1899 = 0). */
function gunSeri(n) { return n + 25569; }
function yuvarla(x) { return Math.round(x * 100) / 100; }
/**
 * Gecikme ayı takvim ayıyla sayılır: vadenin ayından sonra başlayan her ay bir aydır.
 * Vade 30.11 ise 1-31 Aralık boyunca 1, 1 Ocak'tan itibaren 2. Ay içinde (son günü dahil) borç değişmez.
 */
function gecikmeAy(vade, gun) {
  if (vade === null || vade === undefined || gun <= vade) return 0;
  function ay(n) { var d = new Date(n * 86400000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); }
  return ay(gun) - ay(vade);
}

/**
 * Bir dairenin ödemelerini en eski açık kalemden başlayarak dağıtır.
 * kalemler: [{ad, anapara, vade (gunNo), tabanTarih (gunNo|null), tabanOdenen}] vade sırasıyla.
 *   tabanTarih dolu olan kalem milattan önce kapanmıştır, dokunulmaz.
 *   tabanOdenen: milattan önce elle girilmiş kısmi ödeme. tabanOdemeGun (gunNo) varsa o gün ödenmiş sayılır
 *   (gecikme o güne kadar; kalan borç milatta tablodaki gibi; milattan sonraki aylar kalan anaparadan);
 *   yoksa milat gününde ödenmiş sayılır.
 * odemeler: [{gun, tutar, ref}] tarih sırasıyla, milattan itibaren.
 * Kurallar: kısmi ödeme önce kalemin gecikmesine, sonra anaparaya sayılır (TBK m.100);
 * gecikme her yeni ayda o anki kalan anapara üzerinden %5 işler; vade sabittir.
 */
function aidatDagit(kalemler, odemeler, milat, bugun, oran) {
  oran = oran || 0.05;
  var log = [], fazla = [];
  function daireli(x, d) { if (d) x.daire = d; return x; }
  function borc(s) { return yuvarla(s.faizKalan + s.ana); }
  function tahakkuk(s, gun) {
    var ay = gecikmeAy(s.k.vade, gun);
    if (ay > s.ay) {
      var f = yuvarla(oran * s.ana * (ay - s.ay));
      s.faizKalan = yuvarla(s.faizKalan + f);
      s.faizToplam = yuvarla(s.faizToplam + f);
      s.ay = ay;
    }
  }
  function uygula(s, tutar) {
    var odenen = Math.min(tutar, borc(s));
    var f = Math.min(odenen, s.faizKalan);
    s.faizKalan = yuvarla(s.faizKalan - f);
    s.ana = yuvarla(s.ana - (odenen - f));
    return { odenen: yuvarla(odenen), faiz: yuvarla(f) };
  }
  var st = kalemler.map(function (k) {
    var s = { k: k, acik: !k.tabanTarih && k.anapara > 0, ana: k.anapara || 0, faizKalan: 0, faizToplam: 0,
              ay: 0, odenenYeni: 0, kapanis: null, dokunuldu: false };
    if (s.acik) {
      if (k.tabanOdenen && k.tabanOdemeGun !== null && k.tabanOdemeGun !== undefined && k.tabanOdemeGun <= milat) {
        // Milattan önce tarihli kısmi ödeme: gecikme o güne kadar hesaplanır, kalan borç milatta tabloda
        // yazdığı gibi kabul edilir (milattan önceki aylara yeni gecikme eklenmez); milattan sonra başlayan
        // her ay için kalan anaparanın %5'i eklenir.
        tahakkuk(s, k.tabanOdemeGun);
        uygula(s, k.tabanOdenen);
        s.ay = Math.max(s.ay, gecikmeAy(k.vade, milat));
      } else {
        tahakkuk(s, milat);
        if (k.tabanOdenen) uygula(s, k.tabanOdenen);
      }
      if (borc(s) <= 0) s.acik = false;
    }
    return s;
  });
  // Ödemenin hangi kalemlere hangi sırayla gideceği.
  // Tek daire: o dairenin kalemleri, sırayla. Havuz (aynı malikin birden çok dairesi):
  //   1) ödemede yazan dairenin vadesi gelmiş kalemleri, 2) gruptaki tüm dairelerin vadesi gelmiş
  //   kalemleri (en eski önce), 3) kalan tüm kalemler vade sırasıyla (eşitlikte yazan daire önce).
  // Daire el değiştirdiyse (o.sinir = devir günü): yeni dönemdeki ödeme, devirden önce vadesi gelmiş
  // (eski malike ait) kalemlere gitmez; yalnızca vadesi devir gününde ya da sonra olan kalemlere gider.
  function sira(o) {
    var liste = sira0(o);
    if (o.sinir === undefined || o.sinir === null) return liste;
    return liste.filter(function (i) {
      var k = st[i].k;
      if (o.sinirDaire && k.daire && k.daire !== o.sinirDaire) return true;
      return k.vade !== null && k.vade >= o.sinir;
    });
  }
  function sira0(o) {
    var idx = st.map(function (s, i) { return i; });
    if (!o.havuz) return idx.filter(function (i) { return !o.daire || !st[i].k.daire || st[i].k.daire === o.daire; });
    function vadeSirasi(a, b) {
      var va = st[a].k.vade === null ? Infinity : st[a].k.vade, vb = st[b].k.vade === null ? Infinity : st[b].k.vade;
      if (va !== vb) return va - vb;
      var oa = st[a].k.daire === o.daire ? 0 : 1, ob = st[b].k.daire === o.daire ? 0 : 1;
      return oa - ob || a - b;
    }
    function gelmis(i) { return st[i].k.vade !== null && st[i].k.vade <= o.gun; }
    var a = idx.filter(function (i) { return st[i].k.daire === o.daire && gelmis(i); });
    var b = idx.filter(gelmis).sort(vadeSirasi);
    var c = idx.slice().sort(vadeSirasi);
    return a.concat(b, c);
  }
  odemeler.forEach(function (o) {
    var kalan = yuvarla(o.tutar), sr = sira(o);
    for (var j = 0; j < sr.length && kalan > 0; j++) {
      var s = st[sr[j]];
      if (!s.acik) continue;
      tahakkuk(s, o.gun);
      var u = uygula(s, kalan);
      if (u.odenen <= 0) continue;
      s.dokunuldu = true;
      s.odenenYeni = yuvarla(s.odenenYeni + u.odenen);
      kalan = yuvarla(kalan - u.odenen);
      if (borc(s) <= 0) { s.acik = false; s.kapanis = o.gun; }
      log.push(daireli({ gun: o.gun, ref: o.ref, odeme: o.tutar, kalem: s.k.ad, gecikmeye: u.faiz,
                 anaparaya: yuvarla(u.odenen - u.faiz), kalanBorc: borc(s) }, s.k.daire || o.daire));
    }
    if (kalan > 0) {
      fazla.push(daireli({ gun: o.gun, tutar: kalan, ref: o.ref }, o.daire));
      log.push(daireli({ gun: o.gun, ref: o.ref, odeme: o.tutar, kalem: 'Fazladan ödeme', gecikmeye: 0, anaparaya: kalan, kalanBorc: 0 }, o.daire));
    }
  });
  st.forEach(function (s) { if (s.dokunuldu && s.acik) tahakkuk(s, bugun); });
  return {
    kalemler: st.map(function (s) {
      return daireli({ ad: s.k.ad, dokunuldu: s.dokunuldu, faizToplam: s.faizToplam,
               odenenToplam: yuvarla((s.k.tabanOdenen || 0) + s.odenenYeni), kapanis: s.kapanis, kalanBorc: borc(s) }, s.k.daire);
    }),
    log: log, fazla: fazla
  };
}

// ------------------------------------------------------------------ Aidat dağıtımı (Google tarafı)

/** Başlık satırından ay bloklarını bulur: her biri {ad, ana, vade, tarih, faiz, odenen, borc} sütun indeksleri (0 tabanlı). */
function aidatBloklari_(baslik) {
  var h = baslik.map(function (x) { return trLower(String(x)).trim(); });
  function geri(bas, kosul) { for (var c = bas; c >= 0; c--) if (kosul(h[c])) return c; return -1; }
  var bloklar = [];
  for (var c = 0; c < h.length; c++) {
    if (!/güncel (borç|aidat bakiyesi)/.test(h[c])) continue;
    var b = { borc: c };
    b.odenen = geri(c, function (x) { return x === 'ödenen miktar'; });
    b.faiz = geri(c, function (x) { return x === 'faiz'; });
    b.tarih = geri(c, function (x) { return x === 'ödeme yapılan tarih'; });
    b.vade = geri(c, function (x) { return x === 'ödenmesi gereken tarih'; });
    b.ana = geri(b.vade, function (x) { return /ana para|aidat bakiyesi/.test(x); });
    if ([b.odenen, b.faiz, b.tarih, b.vade, b.ana].some(function (i) { return i < 0; })) continue;
    b.ad = /öncesinden/.test(h[c]) ? 'Temmuz 2026 öncesi bakiye' : String(baslik[b.ana]).replace(/\s*ana para\s*/i, '').trim();
    bloklar.push(b);
  }
  var fazla = { tarih: h.indexOf('fazladan yapılan ödeme tarihi'), tutar: h.indexOf('fazladan yapılan ödeme tutarı') };
  return { bloklar: bloklar, fazla: fazla };
}

/** Milatta kapalı mı? Tarih yazılmış olsa da borç kalmışsa (eski kısmi ödemeler) açık sayılır. */
function kalemKapali_(t) {
  if (!t.tarih) return false;
  var b = String(t.borc || '').trim();
  return b === '' || trLower(b) === 'ödendi' || (parseTutar(b) !== null && parseTutar(b) <= 0);
}

/** Milat anındaki durumu bir kez kaydeder (geri alma ve tekrar hesap için). */
function aidatBaslangicKaydi_(ss, sekme, yapi) {
  var bas = ss.getSheetByName(AYAR.SEKME_BASLANGIC);
  if (bas && bas.getLastRow() > 1) {
    var kayit = {};
    bas.getRange(2, 1, bas.getLastRow() - 1, 3).getValues().forEach(function (r) {
      kayit[r[0]] = { satir: r[1], bloklar: JSON.parse(r[2]) };
    });
    return { sekme: bas, kayit: kayit };
  }
  if (!bas) bas = ss.insertSheet(AYAR.SEKME_BASLANGIC);
  var n = sekme.getLastRow();
  var deger = sekme.getRange(1, 1, n, sekme.getLastColumn()).getValues();
  var goster = sekme.getRange(1, 1, n, sekme.getLastColumn()).getDisplayValues();
  var formul = sekme.getRange(1, 1, n, sekme.getLastColumn()).getFormulas();
  var satirlar = [['Daire', 'Satır', 'Milattaki durum (script kullanır, elle değiştirmeyin)']], kayit = {};
  for (var r = 1; r < n; r++) {
    var daire = String(goster[r][0]).trim().toUpperCase();
    if (!/^[A-Z]{1,2}\d{1,3}$/.test(daire)) continue;
    var b = yapi.bloklar.map(function (bl) {
      return { tarih: goster[r][bl.tarih], tarihDeger: deger[r][bl.tarih] instanceof Date ? goster[r][bl.tarih] : deger[r][bl.tarih],
               odenen: deger[r][bl.odenen], faizFormul: formul[r][bl.faiz] || null, faizDeger: deger[r][bl.faiz],
               borc: goster[r][bl.borc] };
    });
    if (yapi.fazla.tutar >= 0) b.push({ fazla: true, tarih: goster[r][yapi.fazla.tarih], odenen: deger[r][yapi.fazla.tutar] });
    kayit[daire] = { satir: r + 1, bloklar: b };
    satirlar.push([daire, r + 1, JSON.stringify(b)]);
  }
  bas.getRange(1, 1, satirlar.length, 3).setValues(satirlar);
  bas.setTabColor('#cc1919');
  return { sekme: bas, kayit: kayit };
}

/** Banka_Ham'daki aidat ödemelerini aidat takip sayfasına dağıtır. Her çalışmada baştan hesaplar. */
function aidatDagitimi_(ss) {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('AIDAT_DAGITIM_KAPALI')) return;
  var sekme = ss.getSheetByName(AYAR.SEKME_AIDAT);
  var sutun = sekme.getLastColumn(), n = sekme.getLastRow();
  var yapi = aidatBloklari_(sekme.getRange(1, 1, 1, sutun).getValues()[0]);
  var bas = aidatBaslangicKaydi_(ss, sekme, yapi);
  var milat = gunNo(AYAR.MILAT);
  var bugun = gunNo(Utilities.formatDate(new Date(), 'Europe/Istanbul', 'dd.MM.yyyy'));

  // Ödemeler
  var ham = ss.getSheetByName(AYAR.SEKME_HAM), odemeler = {};
  if (ham.getLastRow() > 1) {
    ham.getRange(2, 1, ham.getLastRow() - 1, SUTUN_SAYISI).getDisplayValues().forEach(function (r) {
      var daire = String(r[S.DAIRE]).trim().toUpperCase(), gun = gunNo(r[S.TARIH]);
      if (r[S.TUR] !== 'Gelir' || !daire || r[S.DURUM] === 'Hariç' || r[S.DURUM] === 'Kontrol bekliyor') return;
      if (AYAR.AIDAT_KATEGORILERI.indexOf(r[S.KATEGORI]) < 0 || gun === null || gun < milat) return;
      (odemeler[daire] = odemeler[daire] || []).push({ daire: daire, gun: gun, tutar: parseTutar(r[S.TUTAR]), ref: r[S.ID], saat: r[S.SAAT], karsi: r[S.KARSI] });
    });
  }
  // Birden çok dairesi olan malik ödediyse ödeme o dairelerin havuzuna gider; bu daireler birlikte hesaplanır.
  var malikler = malikListesi_(ss), birlikte = {}, devirler = devirOku_(ss);
  function kok(d) { while (birlikte[d] && birlikte[d] !== d) d = birlikte[d]; return d; }
  Object.keys(odemeler).forEach(function (daire) {
    odemeler[daire].forEach(function (o) {
      var md = o.karsi ? malikDaireleri(o.karsi, malikler, true) : [];
      if (md.length < 2 || md.indexOf(daire) < 0) return;
      o.havuz = true;
      md.forEach(function (d) { var a = kok(d), b = kok(daire); if (a !== b) birlikte[a] = b; });
    });
  });

  var deger = sekme.getRange(1, 1, n, sutun).getDisplayValues();
  var yonetilen = JSON.parse(props.getProperty('AIDAT_YONETILEN') || '{}'), yeniYonetilen = {};
  var yazilacak = [], logSatir = [];
  var satirNo = {};
  for (var i = 1; i < n; i++) satirNo[String(deger[i][0]).trim().toUpperCase()] = i + 1;
  // Birlikte hesaplanacak daire grupları (çoğu tek daire)
  var gruplar = {};
  Object.keys(bas.kayit).forEach(function (daire) {
    if (!satirNo[daire]) return;
    var g = kok(daire);
    (gruplar[g] = gruplar[g] || []).push(daire);
  });
  Object.keys(gruplar).forEach(function (g) {
    var uyeler = gruplar[g], tek = uyeler.length === 1, kalemler = [], od = [];
    uyeler.forEach(function (daire) {
      var r = satirNo[daire] - 1;  // satır eklenmiş olabilir: koda göre bul
      yapi.bloklar.forEach(function (bl, i) {
        var t = bas.kayit[daire].bloklar[i];
        kalemler.push({ daire: tek ? undefined : daire, ad: bl.ad, anapara: parseTutar(deger[r][bl.ana]) || 0, vade: gunNo(deger[r][bl.vade]),
                        tabanTarih: kalemKapali_(t) ? gunNo(t.tarih) : null, tabanOdenen: parseTutar(t.odenen) || 0,
                        tabanOdemeGun: kalemKapali_(t) ? null : gunNo(t.tarih) });
      });
      var dv = devirler[daire];
      od = od.concat((odemeler[daire] || []).map(function (o) {
        // Devirden sonra gelen ödeme (eski malikten değilse) yalnızca yeni dönemin kalemlerine gider
        var yeniMalik = dv && o.gun >= dv.gun && !(dv.eski && o.karsi && adEslesir(o.karsi, adKatla(dv.eski)));
        return { daire: tek ? undefined : daire, havuz: !tek && o.havuz, gun: o.gun, tutar: o.tutar, ref: o.ref, saat: o.saat,
                 sinir: yeniMalik ? dv.gun : undefined, sinirDaire: yeniMalik && !tek ? daire : undefined };
      }));
    });
    od.sort(function (a, b) { return a.gun - b.gun || (a.saat < b.saat ? -1 : a.saat > b.saat ? 1 : 0); });
    var sonucG = aidatDagit(kalemler, od, milat, bugun, AYAR.GECIKME_ORANI);
    uyeler.forEach(function (daire) { daireyeYaz(daire, {
      kalemler: sonucG.kalemler.filter(function (k) { return tek || k.daire === daire; }),
      fazla: sonucG.fazla.filter(function (f) { return tek || f.daire === daire; }),
      log: sonucG.log.filter(function (l) { return tek || l.daire === daire; })
    }); });
  });
  function daireyeYaz(daire, sonuc) {
    var kay = { satir: satirNo[daire], bloklar: bas.kayit[daire].bloklar };
    sonuc.kalemler.forEach(function (k, i) {
      var bl = yapi.bloklar[i], anahtar = daire + ':' + i, t = kay.bloklar[i];
      if (k.dokunuldu) {
        yeniYonetilen[anahtar] = true;
        yazilacak.push([kay.satir, bl.faiz + 1, k.faizToplam]);
        yazilacak.push([kay.satir, bl.odenen + 1, k.odenenToplam]);
        yazilacak.push([kay.satir, bl.tarih + 1, k.kapanis !== null ? gunSeri(k.kapanis) : '']);
      } else if (yonetilen[anahtar]) {
        // Artık bu kaleme ödeme düşmüyor (ör. satır Hariç yapıldı): milattaki haline döndür
        yazilacak.push([kay.satir, bl.faiz + 1, t.faizFormul || t.faizDeger]);
        yazilacak.push([kay.satir, bl.odenen + 1, t.odenen]);
        yazilacak.push([kay.satir, bl.tarih + 1, t.tarihDeger]);
      }
    });
    var fz = kay.bloklar[yapi.bloklar.length];
    if (fz && yapi.fazla.tutar >= 0) {
      var anahtarF = daire + ':fazla';
      if (sonuc.fazla.length) {
        yeniYonetilen[anahtarF] = true;
        var toplam = sonuc.fazla.reduce(function (a, f) { return a + f.tutar; }, parseTutar(fz.odenen) || 0);
        yazilacak.push([kay.satir, yapi.fazla.tutar + 1, yuvarla(toplam)]);
        yazilacak.push([kay.satir, yapi.fazla.tarih + 1, gunSeri(sonuc.fazla[sonuc.fazla.length - 1].gun)]);
      } else if (yonetilen[anahtarF]) {
        yazilacak.push([kay.satir, yapi.fazla.tutar + 1, fz.odenen]);
        yazilacak.push([kay.satir, yapi.fazla.tarih + 1, fz.tarih]);
      }
    }
    sonuc.log.forEach(function (l) {
      logSatir.push([daire, gunMetni(l.gun), l.odeme, l.kalem, l.gecikmeye, l.anaparaya, l.kalanBorc, l.ref]);
    });
  }
  logSatir.sort(function (a, b) { return satirNo[a[0]] - satirNo[b[0]]; });  // tablodaki daire sırası

  // Yalnızca değişen hücreleri yaz (formüllere dokunmadan)
  var mevcutFormul = sekme.getRange(1, 1, n, sutun).getFormulas(), mevcutDeger = sekme.getRange(1, 1, n, sutun).getValues();
  yazilacak.forEach(function (y) {
    var r = y[0] - 1, c = y[1] - 1, v = y[2], hucre = sekme.getRange(y[0], y[1]);
    if (typeof v === 'string' && v.charAt(0) === '=') { if (mevcutFormul[r][c] !== v) hucre.setFormula(v); return; }
    var eski = mevcutDeger[r][c];
    if (eski instanceof Date) eski = gunSeri(Math.floor((eski.getTime() + 43200000) / 86400000));
    if (mevcutFormul[r][c] || String(eski) !== String(v)) hucre.setValue(v);
  });
  props.setProperty('AIDAT_YONETILEN', JSON.stringify(yeniYonetilen));

  var dag = ss.getSheetByName(AYAR.SEKME_DAGITIM) || ss.insertSheet(AYAR.SEKME_DAGITIM);
  dag.clearContents();
  var baslik = [['Daire', 'Ödeme tarihi', 'Ödeme tutarı', 'Kalem', 'Gecikmeye giden', 'Anaparaya giden', 'Kalemin kalan borcu', 'Banka satırı (Mesaj ID)']];
  dag.getRange(1, 1, 1, 8).setValues(baslik).setFontWeight('bold');
  if (logSatir.length) dag.getRange(2, 1, logSatir.length, 8).setValues(logSatir);
  dag.setFrozenRows(1);
  dag.setTabColor('#cc1919');
}

/** Script'in aidat takip sayfasına yazdığı her şeyi milattaki haline döndürür ve dağıtımı durdurur. */
function aidatDagitiminiGeriAl() {
  var ss = SpreadsheetApp.getActive(), props = PropertiesService.getScriptProperties();
  props.setProperty('AIDAT_YONETILEN_YEDEK', props.getProperty('AIDAT_YONETILEN') || '{}');
  props.setProperty('AIDAT_DAGITIM_KAPALI', '1');
  var sekme = ss.getSheetByName(AYAR.SEKME_AIDAT);
  var yapi = aidatBloklari_(sekme.getRange(1, 1, 1, sekme.getLastColumn()).getValues()[0]);
  var bas = aidatBaslangicKaydi_(ss, sekme, yapi);
  var yonetilen = JSON.parse(props.getProperty('AIDAT_YONETILEN') || '{}');
  var a = sekme.getRange(1, 1, sekme.getLastRow(), 1).getDisplayValues(), satirNo = {};
  for (var i = 1; i < a.length; i++) satirNo[String(a[i][0]).trim().toUpperCase()] = i + 1;
  Object.keys(yonetilen).forEach(function (anahtar) {
    var p = anahtar.split(':');
    if (!bas.kayit[p[0]] || !satirNo[p[0]]) return;
    var kay = { satir: satirNo[p[0]], bloklar: bas.kayit[p[0]].bloklar };
    if (p[1] === 'fazla') {
      var fz = kay.bloklar[yapi.bloklar.length];
      sekme.getRange(kay.satir, yapi.fazla.tutar + 1).setValue(fz.odenen);
      sekme.getRange(kay.satir, yapi.fazla.tarih + 1).setValue(fz.tarih);
      return;
    }
    var bl = yapi.bloklar[+p[1]], t = kay.bloklar[+p[1]];
    if (t.faizFormul) sekme.getRange(kay.satir, bl.faiz + 1).setFormula(t.faizFormul);
    else sekme.getRange(kay.satir, bl.faiz + 1).setValue(t.faizDeger);
    sekme.getRange(kay.satir, bl.odenen + 1).setValue(t.odenen);
    sekme.getRange(kay.satir, bl.tarih + 1).setValue(t.tarihDeger);
  });
  props.setProperty('AIDAT_YONETILEN', '{}');
  try { SpreadsheetApp.getUi().alert('Aidat takip sayfası milattaki haline döndürüldü. Otomatik dağıtım durduruldu; tekrar açmak için Banka > Aidat dağıtımını aç.'); } catch (e) {}
}

function aidatDagitiminiAc() {
  PropertiesService.getScriptProperties().deleteProperty('AIDAT_DAGITIM_KAPALI');
  aidatDagitimi_(SpreadsheetApp.getActive());
}

// ------------------------------------------------------------------ Google tarafı

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Banka')
    .addItem('Yeni e-postaları şimdi işle', 'bankaBildirimleriniIsle')
    .addItem('Siteyi şimdi güncelle', 'siteyiGuncelle')
    .addSeparator()
    .addItem('Aidat dağıtımını geri al', 'aidatDagitiminiGeriAl')
    .addItem('Aidat dağıtımını aç', 'aidatDagitiminiAc')
    .addSeparator()
    .addItem('Kurulum (bir kez)', 'kurulum')
    .addToUi();
}

/** Tetikleyiciyi kurar ve son ILK_KURULUM_GUN günü işler. */
function kurulum() {
  ScriptApp.getProjectTriggers().forEach(function (tr) {
    if (tr.getHandlerFunction() === 'bankaBildirimleriniIsle') ScriptApp.deleteTrigger(tr);
  });
  ScriptApp.newTrigger('bankaBildirimleriniIsle').timeBased().everyMinutes(10).create();
  GmailApp.getUserLabelByName(AYAR.ETIKET) || GmailApp.createLabel(AYAR.ETIKET);
  var n = isle_(AYAR.ILK_KURULUM_GUN);
  try {
    SpreadsheetApp.getUi().alert('Kurulum tamam. 10 dakikada bir çalışacak. Şimdi ' + n + ' yeni hareket işlendi.');
  } catch (e) { /* tetikleyiciden çalışınca arayüz yok */ }
}

function bankaBildirimleriniIsle() { isle_(AYAR.ARAMA_GUN); }

function isle_(gun) {
  var kilit = LockService.getScriptLock();
  if (!kilit.tryLock(30000)) return 0;
  try {
    bekleyenYayiniGonder_();
    var ss = SpreadsheetApp.getActive();
    var ham = ss.getSheetByName(AYAR.SEKME_HAM);
    var es = eslestirmeOku_(ss);
    elleDuzeltilenleriOgren_(ham, es, ss);

    var sonSatir = ham.getLastRow();
    var mevcut = {}, anahtarlar = {};
    if (sonSatir > 1) ham.getRange(2, 1, sonSatir - 1, SUTUN_SAYISI).getDisplayValues().forEach(function (r) {
      if (r[S.ID]) mevcut[r[S.ID]] = true;
      // Ekstreden aktarılan satırlarla aynı hareketin e-postası ikinci kez yazılmasın
      anahtarlar[hareketAnahtari(r[S.TARIH], parseTutar(r[S.TUTAR]), r[S.TUR], r[S.KARSI])] = true;
      if (r[S.TUR] === 'Gider' && tesisatNo(r[S.ACIKLAMA])) anahtarlar[hareketAnahtari(r[S.TARIH], parseTutar(r[S.TUTAR]), 'Fatura', tesisatNo(r[S.ACIKLAMA]))] = true;
    });

    var tesisatlar = sonSatir > 1 ? faturaTesisatlari(ham.getRange(2, 1, sonSatir - 1, SUTUN_SAYISI).getDisplayValues(), es.hesaplar) : {};

    var props = PropertiesService.getScriptProperties();
    var hatali = JSON.parse(props.getProperty('HATALI_IDLER') || '[]');
    var etiket = GmailApp.getUserLabelByName(AYAR.ETIKET) || GmailApp.createLabel(AYAR.ETIKET);

    var threads = GmailApp.search('from:' + AYAR.GONDEREN + ' newer_than:' + gun + 'd', 0, 200);
    var yeni = [], kontrol = [], hatalar = [], ogrenilen = [], bilgi = [];
    var tasinacak = [];
    threads.forEach(function (th) {
      var islendi = false, sorunlu = false;
      th.getMessages().forEach(function (msg) {
        var id = msg.getId();
        if (mevcut[id]) { islendi = true; return; }
        var f = parseFatura(msg.getSubject(), msg.getPlainBody());
        if (f) {
          // Talimatlı fatura: yalnızca sitenin tesisatlarıysa (daha önce ekstrede görülmüş) yazılır; kişisel faturalara dokunulmaz.
          var bilinen = tesisatlar[f.tesisat];
          // Aynı konulu kişisel fatura e-postaları aynı Gmail konuşmasına düşer: o konuşma gelen kutusunda kalsın.
          if (!bilinen || f.eksik.length || f.paraBirimi !== 'TL') { sorunlu = true; return; }
          var ft = Utilities.formatDate(msg.getDate(), 'Europe/Istanbul', 'dd.MM.yyyy');
          var fs = Utilities.formatDate(msg.getDate(), 'Europe/Istanbul', 'HH:mm:ss');
          var fa = hareketAnahtari(ft, f.tutar, 'Fatura', f.tesisat);  // aynı gün, tutar ve tesisat: ekstreden zaten var
          if (anahtarlar[fa]) { mevcut[id] = true; islendi = true; return; }  // ekstreden zaten girilmiş
          anahtarlar[fa] = true;
          yeni.push(faturaSatiri(id, f, bilinen, ft, fs, metinGuvenli_(msg.getSubject())));
          mevcut[id] = true;
          islendi = true;
          return;
        }
        var h = parseBildirim(msg.getSubject(), msg.getPlainBody());
        if (!h) return; // doğrulama, ekstre vb.: hareket değil
        // Aynı gönderenden gelen kişisel hesap bildirimleri (site hesabı değil) hiç işlenmez, dokunulmaz.
        if (h.hesapNo) h.hesapNo = hesapCoz(h.hesapNo, h.paraBirimi, es.hesaplar);
        if (h.hesapNo && !es.hesaplar[normHesap(h.hesapNo)]) return;
        if (!h.hesapNo && /fatura/i.test(msg.getSubject())) return;
        if (h.eksik.length) {
          sorunlu = true;  // okunamayan e-posta gelen kutusunda kalsın
          if (hatali.indexOf(id) < 0) {
            hatalar.push(msg.getSubject() + ' (' + msg.getDate() + '): eksik ' + h.eksik.join(', '));
            hatali.push(id);
          }
          return;
        }
        var anahtar = hareketAnahtari(h.tarih, h.tutar, h.tur, h.karsi);
        if (anahtarlar[anahtar]) { mevcut[id] = true; islendi = true; return; }
        anahtarlar[anahtar] = true;
        var sn = siniflandir(h, es);
        // Döviz (USD vb.) hareketi TL aidat borcundan otomatik düşülmesin: denetçi kontrol etsin.
        if (h.paraBirimi !== 'TL' && sn.daire && sn.durum === 'Otomatik') sn.durum = 'Kontrol bekliyor';
        if (sn.ogren) { es.gonderenler[normAd(h.karsi)] = sn.daire; ogrenilen.push([h.karsi, sn.daire]); }
        var hesapAdi = es.hesaplar[normHesap(h.hesapNo)] || ('Hesap ' + h.hesapNo);
        yeni.push([id, h.tarih, h.saat, h.hesapNo, hesapAdi, h.tur, h.kanal, h.tutar, metinGuvenli_(h.karsi),
          metinGuvenli_(h.karsiBanka), metinGuvenli_(h.aciklama), sn.daire, sn.kategori, sn.siteAciklama,
          sn.durum, metinGuvenli_(msg.getSubject())]);
        if (sn.not) bilgi.push(h.tarih + ' ' + h.tutar + ' ' + h.paraBirimi + ', ' + h.karsi + ': ' + sn.not);
        if (sn.durum !== 'Otomatik') kontrol.push(h.tarih + ' ' + h.tur + ' ' + h.tutar + ' ' + h.paraBirimi + ', ' + h.karsi + ': ' + h.aciklama +
          (sn.olasi.length ? ' (olası daireler: ' + sn.olasi.join(', ') + ')' : ''));
        mevcut[id] = true;
        islendi = true;
      });
      if (islendi && !sorunlu) tasinacak.push(th);
    });

    if (yeni.length) {
      yeni.sort(function (a, b) { return tarihSirasi_(a) < tarihSirasi_(b) ? -1 : 1; });
      ham.getRange(ham.getLastRow() + 1, 1, yeni.length, SUTUN_SAYISI).setValues(yeni);
      props.setProperty('BEKLEYEN_YAYIN', String(Date.now()));
    }
    // Tabloya yazıldıktan sonra: etiketle, okundu yap, gelen kutusundan çıkar.
    // (Arama gelen kutusuna/okunmamışlığa bakmadığı için bu, işlemeyi etkilemez; tekrar Mesaj ID ile engellenir.)
    tasinacak.forEach(function (th) {
      th.addLabel(etiket);
      if (th.isUnread()) th.markRead();
      if (th.isInInbox()) th.moveToArchive();
    });
    if (ogrenilen.length) {
      var esSekme = ss.getSheetByName(AYAR.SEKME_ESLESTIRME);
      var not = 'Otomatik öğrenildi ' + Utilities.formatDate(new Date(), 'Europe/Istanbul', 'dd.MM.yyyy');
      ogrenilen.forEach(function (o) { esSekme.appendRow(['Gönderen', metinGuvenli_(o[0]), o[1], '', not]); });
    }
    props.setProperty('HATALI_IDLER', JSON.stringify(hatali.slice(-300)));
    if (hatalar.length || kontrol.length || bilgi.length) uyariGonder_(hatalar, kontrol, ss.getUrl(), bilgi);
    try {
      aidatDagitimi_(ss);
    } catch (e) {
      if (props.getProperty('SON_AIDAT_HATASI') !== String(e.message)) {
        props.setProperty('SON_AIDAT_HATASI', String(e.message));
        uyariGonder_(['Aidat dağıtımı hatası: ' + e.message], [], ss.getUrl());
      }
      throw e;
    }
    props.deleteProperty('SON_AIDAT_HATASI');
    return yeni.length;
  } finally {
    kilit.releaseLock();
  }
}

/** Aynı hareketi ekstre satırı ve e-posta olarak iki kez saymamak için anahtar. */
function hareketAnahtari(tarih, tutar, tur, karsi) {
  return [String(tarih).trim(), Number(tutar).toFixed(2), tur, normAd(karsi)].join('|');
}

function tarihSirasi_(r) { var p = String(r[1]).split('.'); return p[2] + p[1] + p[0] + String(r[2]); }

/** Hücreye yazılacak serbest metnin formül gibi yorumlanmasını engeller. */
function metinGuvenli_(s) { s = String(s || ''); return /^[=+\-@]/.test(s) ? "'" + s : s; }

function eslestirmeOku_(ss) {
  var es = { hesaplar: {}, gonderenler: {}, kelimeler: [], daireler: {} };
  var sekme = ss.getSheetByName(AYAR.SEKME_ESLESTIRME);
  if (sekme.getLastRow() > 1) {
    sekme.getRange(2, 1, sekme.getLastRow() - 1, 4).getDisplayValues().forEach(function (r) {
      var tur = trLower(r[0]).trim();
      if (tur === 'hesap' && r[1]) es.hesaplar[normHesap(r[1])] = r[2];
      else if (tur === 'gönderen' && r[1] && r[2]) es.gonderenler[normAd(r[1])] = r[2].trim().toUpperCase();
      else if (tur === 'kelime' && r[1] && r[3]) es.kelimeler.push([r[1].trim(), r[3].trim()]);
    });
  }
  es.malikler = malikListesi_(ss);
  var sunum = ss.getSheetByName(AYAR.SEKME_SUNUM);
  sunum.getRange(2, 1, Math.max(sunum.getLastRow() - 1, 1), 1).getDisplayValues().forEach(function (r) {
    var k = String(r[0]).trim().toUpperCase();
    if (/^[A-Z]{1,2}\d{1,3}$/.test(k)) es.daireler[k] = true;
  });
  return es;
}

/**
 * Eşleştirme sekmesindeki "Devir" satırları: daire el değiştirdi.
 *   A: Devir   B: daire (B38)   C: devir tarihi (15.12.2026)   D: eski malikin adı (isteğe bağlı)
 * Devir tarihinden sonraki ödemeler (eski malikten gelmedikçe) devirden önce vadesi gelmiş borçlara gitmez.
 */
function devirOku_(ss) {
  var d = {}, sekme = ss.getSheetByName(AYAR.SEKME_ESLESTIRME);
  if (!sekme || sekme.getLastRow() < 2) return d;
  sekme.getRange(2, 1, sekme.getLastRow() - 1, 4).getDisplayValues().forEach(function (r) {
    if (trLower(r[0]).trim() !== 'devir') return;
    var daire = String(r[1]).trim().toUpperCase().replace(/[\s-]/g, ''), gun = gunNo(r[2]);
    if (daire && gun !== null) d[daire] = { gun: gun, eski: String(r[3] || '').trim() };
  });
  return d;
}

/** Malik irtibatları: "Birim NO", malik ve kiracı sütunlarından [ad, daire] listesi. Başlıklar ilk 5 satırda aranır. */
function malikListesi_(ss) {
  var sekme = ss.getSheetByName(AYAR.SEKME_MALIK), liste = [];
  if (!sekme || sekme.getLastRow() < 2) return liste;
  var v = sekme.getRange(1, 1, sekme.getLastRow(), Math.min(sekme.getLastColumn(), 12)).getDisplayValues();
  var bas = -1, cBirim = -1, cAd = [], malikSutun = {};
  for (var i = 0; i < Math.min(5, v.length) && bas < 0; i++) {
    v[i].forEach(function (h, j) {
      var t = adKatla(h);
      if (/^BIRIM|^DAIRE/.test(t)) cBirim = j;
      else if (/MALIK|KIRACI/.test(t)) { cAd.push(j); if (/MALIK/.test(t)) malikSutun[j] = true; }
    });
    if (cBirim >= 0 && cAd.length) bas = i; else { cBirim = -1; cAd = []; malikSutun = {}; }
  }
  if (bas < 0) return liste;
  for (var r = bas + 1; r < v.length; r++) {
    var daire = String(v[r][cBirim]).trim().toUpperCase().replace(/[\s-]/g, '');
    if (!/^[A-Z]{1,2}\d{1,3}$/.test(daire)) continue;
    cAd.forEach(function (c) { adParcala(v[r][c]).forEach(function (ad) { liste.push([ad, daire, !!malikSutun[c]]); }); });
  }
  return liste;
}

/** "Kontrol bekliyor" satırında daireyi elle seçtiyseniz: onaylar, açıklamayı doldurur, göndereni öğrenir. */
function elleDuzeltilenleriOgren_(ham, es, ss) {
  var n = ham.getLastRow() - 1;
  if (n < 1) return;
  var aralik = ham.getRange(2, 1, n, SUTUN_SAYISI);
  var v = aralik.getValues(), degisti = false, esSekme = ss.getSheetByName(AYAR.SEKME_ESLESTIRME);
  for (var i = 0; i < v.length; i++) {
    var r = v[i];
    if (r[S.DURUM] !== 'Kontrol bekliyor' || !r[S.DAIRE] || r[S.TUR] !== 'Gelir') continue;
    var daire = String(r[S.DAIRE]).trim().toUpperCase();
    if (!r[S.KATEGORI] || r[S.KATEGORI] === 'Diğer gelir') r[S.KATEGORI] = 'Aidat';
    if (!r[S.SITE_ACIKLAMA]) r[S.SITE_ACIKLAMA] = r[S.KATEGORI] + ' ödemesi, ' + daire;
    r[S.DURUM] = 'Onaylandı';
    degisti = true;
    if (r[S.KARSI] && !es.gonderenler[normAd(r[S.KARSI])]) {
      es.gonderenler[normAd(r[S.KARSI])] = daire;
      esSekme.appendRow(['Gönderen', metinGuvenli_(r[S.KARSI]), daire, '', 'Elle seçimden öğrenildi']);
    }
  }
  if (degisti) {
    // Yalnızca L:O sütunlarını geri yaz (tarih/saat biçimlerine dokunmadan)
    ham.getRange(2, S.DAIRE + 1, n, 4).setValues(v.map(function (r) { return r.slice(S.DAIRE, S.DURUM + 1); }));
    PropertiesService.getScriptProperties().setProperty('BEKLEYEN_YAYIN', String(Date.now()));
  }
}

function uyariGonder_(hatalar, kontrol, url, bilgi) {
  var govde = '';
  if (bilgi && bilgi.length) govde += 'Bilgi: daire numarası malik/kiracı kaydına göre düzeltilen ödemeler:\n- ' + bilgi.join('\n- ') + '\n\n';
  if (hatalar.length) govde += 'Okunamayan banka e-postaları (format değişmiş olabilir):\n- ' + hatalar.join('\n- ') + '\n\n';
  if (kontrol.length) govde += 'Kontrol bekleyen hareketler (Banka_Ham sekmesinde sarı satırlar). Daireyi veya kategoriyi seçmeniz yeterli:\n- ' + kontrol.join('\n- ') + '\n\n';
  govde += url;
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), 'Banka hareketleri: kontrol gerekiyor', govde);
}

/** Yeni hareketten YAYIN_GECIKME_DK dakika sonra GitHub'daki site derlemesini başlatır. */
function bekleyenYayiniGonder_() {
  var props = PropertiesService.getScriptProperties();
  var bekleyen = Number(props.getProperty('BEKLEYEN_YAYIN') || 0);
  if (!bekleyen || Date.now() - bekleyen < AYAR.YAYIN_GECIKME_DK * 60000) return;
  if (siteyiGuncelle()) props.deleteProperty('BEKLEYEN_YAYIN');
}

function siteyiGuncelle() {
  var token = PropertiesService.getScriptProperties().getProperty('GITHUB_TOKEN');
  if (!token) return true; // anlık yayın kurulmadıysa gece derlemesi yeterli
  var url = 'https://api.github.com/repos/' + AYAR.GITHUB_REPO + '/actions/workflows/' + AYAR.GITHUB_WORKFLOW + '/dispatches';
  var yanit = UrlFetchApp.fetch(url, {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' },
    payload: JSON.stringify({ ref: AYAR.GITHUB_REF })
  });
  var ok = yanit.getResponseCode() === 204;
  if (!ok) console.warn('GitHub tetikleme başarısız: ' + yanit.getResponseCode() + ' ' + yanit.getContentText());
  return ok;
}

// Node.js testleri için (Apps Script'te etkisizdir)
if (typeof module !== 'undefined') {
  module.exports = { parseTutar: parseTutar, parseBildirim: parseBildirim, parseFatura: parseFatura, tesisatNo: tesisatNo,
    faturaTesisatlari: faturaTesisatlari, faturaSatiri: faturaSatiri, daireKodlari: daireKodlari,
    siniflandir: siniflandir, hesapCoz: hesapCoz, belediyeNoTapu: belediyeNoTapu, aciklamaDaireleri: aciklamaDaireleri, normAd: normAd, hareketAnahtari: hareketAnahtari,
    aidatDagit: aidatDagit, gecikmeAy: gecikmeAy, aidatBloklari_: aidatBloklari_, kalemKapali_: kalemKapali_, gunNo: gunNo, gunMetni: gunMetni,
    adKatla: adKatla, adParcala: adParcala, adEslesir: adEslesir, malikDaireleri: malikDaireleri };
}
