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
  ETIKET: 'Banka/Islendi',
  GITHUB_REPO: 'ulusoykemal/TerraceResidence',
  GITHUB_WORKFLOW: 'site.yml',
  GITHUB_REF: 'main',
  YAYIN_GECIKME_DK: 8      // Google'ın yayınlanan CSV'yi yenilemesi için bekleme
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
  if (!/Tutar\s*:/.test(t)) return null;

  var r = { eksik: [] };
  var tm = t.match(/Tutar\s*:\s*(-?[\d.,]+)\s*(TL|TRY|USD|EUR|GBP)?/i);
  r.tutar = tm ? parseTutar(tm[1]) : null;
  r.paraBirimi = tm && tm[2] ? tm[2].toUpperCase().replace('TRY', 'TL') : 'TL';

  var hm = t.match(/(\d{5,})\s*-\s*(\d+)\s*numaralı hesab/i);
  r.hesapNo = hm ? hm[1] + '-' + hm[2] : '';
  var km = t.match(/numaralı hesab\S*\s+(?:\S+\s+)?(FAST|EFT|Havale|virman|SWIFT|POS|ATM)\b/i);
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
  }
  r.aciklama = alan(t, 'Açıklama');

  var zm = t.match(/İşlem (?:Zamanı|Tarihi)\s*:\s*(\d{2})[.\/](\d{2})[.\/](\d{4})(?:\s+(\d{2}:\d{2}(?::\d{2})?))?/);
  r.tarih = zm ? zm[1] + '.' + zm[2] + '.' + zm[3] : '';
  r.saat = zm && zm[4] ? zm[4] : '';

  if (r.tutar === null) r.eksik.push('tutar');
  if (!r.tur) r.eksik.push('giriş/çıkış yönü');
  if (!r.tarih) r.eksik.push('işlem zamanı');
  if (!r.hesapNo) r.eksik.push('hesap no');
  return r;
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
  var sonuc = { daire: '', kategori: '', siteAciklama: '', durum: 'Otomatik', ogren: false };
  var metin = trLower(h.aciklama + ' ' + h.karsi);
  for (var i = 0; i < es.kelimeler.length; i++) {
    if (es.kelimeler[i][0] && metin.indexOf(trLower(es.kelimeler[i][0])) >= 0) { sonuc.kategori = es.kelimeler[i][1]; break; }
  }
  if (h.tur === 'Gelir') {
    var kodlar = daireKodlari(h.aciklama, es.daireler);
    if (kodlar.length === 1) {
      sonuc.daire = kodlar[0];
      sonuc.ogren = !!h.karsi && !es.gonderenler[normAd(h.karsi)];
    } else if (kodlar.length === 0 && es.gonderenler[normAd(h.karsi)]) {
      sonuc.daire = es.gonderenler[normAd(h.karsi)];
    }
    if (!sonuc.kategori) sonuc.kategori = sonuc.daire ? 'Aidat' : 'Diğer gelir';
    if (sonuc.daire) sonuc.siteAciklama = sonuc.kategori + ' ödemesi, ' + sonuc.daire;
    else sonuc.durum = 'Kontrol bekliyor';
  } else {
    if (!sonuc.kategori) { sonuc.kategori = 'Sınıflandırılmadı'; sonuc.durum = 'Kontrol bekliyor'; }
  }
  if (h.paraBirimi !== 'TL') sonuc.durum = 'Kontrol bekliyor';
  return sonuc;
}

// ------------------------------------------------------------------ Google tarafı

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Banka')
    .addItem('Yeni e-postaları şimdi işle', 'bankaBildirimleriniIsle')
    .addItem('Siteyi şimdi güncelle', 'siteyiGuncelle')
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
    });

    var props = PropertiesService.getScriptProperties();
    var hatali = JSON.parse(props.getProperty('HATALI_IDLER') || '[]');
    var etiket = GmailApp.getUserLabelByName(AYAR.ETIKET) || GmailApp.createLabel(AYAR.ETIKET);

    var threads = GmailApp.search('from:' + AYAR.GONDEREN + ' newer_than:' + gun + 'd', 0, 200);
    var yeni = [], kontrol = [], hatalar = [], ogrenilen = [];
    threads.forEach(function (th) {
      var islendi = false;
      th.getMessages().forEach(function (msg) {
        var id = msg.getId();
        if (mevcut[id]) { islendi = true; return; }
        var h = parseBildirim(msg.getSubject(), msg.getPlainBody());
        if (!h) return; // doğrulama, ekstre vb.: hareket değil
        if (h.eksik.length) {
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
        if (sn.ogren) { es.gonderenler[normAd(h.karsi)] = sn.daire; ogrenilen.push([h.karsi, sn.daire]); }
        var hesapAdi = es.hesaplar[normHesap(h.hesapNo)] || ('Hesap ' + h.hesapNo);
        yeni.push([id, h.tarih, h.saat, h.hesapNo, hesapAdi, h.tur, h.kanal, h.tutar, metinGuvenli_(h.karsi),
          metinGuvenli_(h.karsiBanka), metinGuvenli_(h.aciklama), sn.daire, sn.kategori, sn.siteAciklama,
          sn.durum, metinGuvenli_(msg.getSubject())]);
        if (sn.durum !== 'Otomatik') kontrol.push(h.tarih + ' ' + h.tur + ' ' + h.tutar + ' ' + h.paraBirimi + ', ' + h.karsi + ': ' + h.aciklama);
        mevcut[id] = true;
        islendi = true;
      });
      if (islendi) th.addLabel(etiket);
    });

    if (yeni.length) {
      yeni.sort(function (a, b) { return tarihSirasi_(a) < tarihSirasi_(b) ? -1 : 1; });
      ham.getRange(ham.getLastRow() + 1, 1, yeni.length, SUTUN_SAYISI).setValues(yeni);
      props.setProperty('BEKLEYEN_YAYIN', String(Date.now()));
    }
    if (ogrenilen.length) {
      var esSekme = ss.getSheetByName(AYAR.SEKME_ESLESTIRME);
      var not = 'Otomatik öğrenildi ' + Utilities.formatDate(new Date(), 'Europe/Istanbul', 'dd.MM.yyyy');
      ogrenilen.forEach(function (o) { esSekme.appendRow(['Gönderen', metinGuvenli_(o[0]), o[1], '', not]); });
    }
    props.setProperty('HATALI_IDLER', JSON.stringify(hatali.slice(-300)));
    if (hatalar.length || kontrol.length) uyariGonder_(hatalar, kontrol, ss.getUrl());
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
  var sunum = ss.getSheetByName(AYAR.SEKME_SUNUM);
  sunum.getRange(2, 1, Math.max(sunum.getLastRow() - 1, 1), 1).getDisplayValues().forEach(function (r) {
    var k = String(r[0]).trim().toUpperCase();
    if (/^[A-Z]{1,2}\d{1,3}$/.test(k)) es.daireler[k] = true;
  });
  return es;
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

function uyariGonder_(hatalar, kontrol, url) {
  var govde = '';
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
  module.exports = { parseTutar: parseTutar, parseBildirim: parseBildirim, daireKodlari: daireKodlari,
    siniflandir: siniflandir, normAd: normAd, hareketAnahtari: hareketAnahtari };
}
