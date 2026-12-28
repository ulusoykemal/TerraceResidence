#!/usr/bin/env python3
"""Kuveyt Türk hesap ekstresini (PDF) Banka_Ham ile karşılaştırır.

Banka bildirim e-postaları hesaba GELEN paralar ve talimatlı fatura ödemeleri
için geliyor; diğer para çıkışları (giderler, masraflar) e-postayla gelmiyor.
Bu yüzden giderler Banka_Ham'a ekstreden girer. Ay sonu/ay başı yüklenen ekstre:

  1. Satır satır okunur; her satırın bakiyesi bir öncekine tutarı ekleyerek
     doğrulanır (okuma hatası varsa durur).
  2. Banka_Ham'daki satırlarla eşleştirilir:
       - aynı referans (Mesaj ID "EKSTRE-" + referans kodu), ya da
       - e-postadan gelmiş satır: aynı hesap, gün, yön ve tutar (talimatlı fatura
         e-postasında aynı tesisat no ve tutar, tarih ±3 gün)
         (bir ödemenin daireler arasında bölünmüş parçaları toplanır:
          "<id>" ve "<id>-B44" gibi).
  3. Eksik satırlar Banka_Ham sütun düzeninde çıkarılır (gider kategorisi
     anahtar kelimeyle tahmin edilir; bulunamazsa ya da gelirse
     "Kontrol bekliyor").
  4. Ekstrenin dönem sonu bakiyesi, Banka_Ham'ın aynı güne kadarki
     bakiyesiyle karşılaştırılır.

Kullanım:
  python3 scripts/ekstre.py EKSTRE.pdf --ham banka_ham.json [--json yeni.json]
banka_ham.json: Sheets API values.get çıktısı ({"values": [[...], ...]}),
başlık satırı dahil (Banka_Ham!A1:P).
"""
import argparse, json, re, subprocess, sys
from collections import defaultdict

SATIR = re.compile(r"^\s*(\d\d\.\d\d\.\d{4})\s+(\S+?\d\d/\d\d/\d{4}\d*)\s*(.*?)\s+(-?[\d.]+,\d\d)\s+(-?[\d.]+,\d\d)\s*$")
ALAN = {
    "hesap": re.compile(r"Hesap Bilgileri:\s*(\d+)\s*-\s*(\d+)"),
    "acilis": re.compile(r"Dönem Başı Devreden Bakiye:\s*(-?[\d.]+,\d\d)"),
    "kapanis": re.compile(r"Dönem Sonu Devreden Bakiye:\s*(-?[\d.]+,\d\d)"),
    "donem": re.compile(r"Dönem:\s*(\d\d\.\d\d\.\d{4})\s*[–-]\s*(\d\d\.\d\d\.\d{4})"),
    "doviz": re.compile(r"Döviz Türü ve Hesap Adı:\s*(.+?)\s*–"),
}
# Gider kategorisi tahmini: (anahtar kelime deseni, kategori). Sıra önemlidir.
GIDER_KURALLARI = [
    (r"antalya su|kurum adı:\s*asat", "Su"),
    (r"elektrik", "Elektrik"),
    (r"yönetici|yonetici", "Yönetici ücreti"),
    (r"denetçi|denetci", "Denetçi ücreti"),
    (r"\basns\b|asansör|asansor", "Asansör"),
    (r"temizlik", "Temizlik"),
    (r"havuz.*(kaçak|kacak|çatlak|catlak|izolasyon|kırım|kirim|onarım|onarim)", "Havuz onarımı"),
    (r"havuz operatör|havuz operator", "Havuz işletmesi"),
    (r"ücreti? - hesaba gelen|masraf|komisyon|transfer ödenmesi ücreti", "Banka masrafı"),
    (r"döviz satış|doviz satis", "Döviz bozdurma"),
    (r"havuz|klor|asit|tamir|bakım|bakim|onarım|onarim|malzeme|boru|çimento", "Bakım onarım"),
]
BOS = 16  # Banka_Ham sütun sayısı (A..P)


def tutar(s):
    return float(s.replace(".", "").replace(",", "."))


def tl(x):
    s = f"{abs(x):,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
    return ("-" if x < 0 else "") + s


def ref_anahtari(ref):
    """Referans kodunun kanal ekini atar: 'A0LO601/12/20251' -> 'A0LO601/12/2025'.
    Farklı dönemlerde indirilen ekstreler aynı hareket için ek kısmını farklı
    gösterebiliyor; Mesaj ID'leri bu kısa biçimle yazılır."""
    m = re.match(r"(.*?\d\d/\d\d/\d{4})", ref)
    return m.group(1) if m else ref


def tesisat_no(aciklama):
    m = re.search(r"Tesisat\s*No\s*:\s*([0-9A-Za-z-]+)", aciklama or "", re.I)
    return m.group(1) if m else ""


def gun_farki(a, b):
    from datetime import date
    return (date.fromisoformat(a) - date.fromisoformat(b)).days


def tr_lower(s):
    return str(s or "").replace("I", "ı").replace("İ", "i").lower()


def pdf_metni(yol):
    if yol.lower().endswith(".pdf"):
        return subprocess.run(["pdftotext", "-layout", yol, "-"], check=True,
                              capture_output=True, text=True).stdout
    return open(yol, encoding="utf-8").read()


def ekstre_oku(metin):
    """Ekstre metninden başlık bilgilerini ve hareket satırlarını çıkarır."""
    bilgi = {}
    for ad, rx in ALAN.items():
        m = rx.search(metin)
        if m:
            bilgi[ad] = m.groups()
    if "hesap" not in bilgi or "acilis" not in bilgi:
        raise ValueError("Bu bir Kuveyt Türk hesap ekstresine benzemiyor (hesap/devir bilgisi yok).")
    hesap = "-".join(bilgi["hesap"])
    doviz = "TL" if "türk liras" in tr_lower(bilgi.get("doviz", ["Türk Lirası"])[0]) else "USD"
    acilis, kapanis = tutar(bilgi["acilis"][0]), tutar(bilgi["kapanis"][0])

    # Boş satırlarla ayrılan bloklar: her hareket kendi bloğunda, açıklaması
    # tarih satırının üstüne ve altına taşabilir.
    satirlar, blok = [], []
    for ln in metin.splitlines() + [""]:
        if ln.strip():
            blok.append(ln)
            continue
        if blok:
            esler = [(i, SATIR.match(x)) for i, x in enumerate(blok)]
            esler = [(i, m) for i, m in esler if m]
            if len(esler) == 1:
                i, m = esler[0]
                parca = [x.strip() for j, x in enumerate(blok) if j != i]
                ust, alt = [p for j, p in zip([j for j in range(len(blok)) if j != i], parca) if j < i], \
                           [p for j, p in zip([j for j in range(len(blok)) if j != i], parca) if j > i]
                aciklama = " ".join(ust + ([m.group(3).strip()] if m.group(3).strip() else []) + alt)
                gun, ay, yil = m.group(1).split(".")
                satirlar.append({
                    "tarih": m.group(1), "iso": f"{yil}-{ay}-{gun}", "ref": m.group(2),
                    "aciklama": re.sub(r"\s+", " ", aciklama).strip(),
                    "tutar": tutar(m.group(4)), "bakiye": tutar(m.group(5)),
                })
            elif len(esler) > 1:
                raise ValueError("Bir blokta birden çok hareket var: " + " / ".join(b.strip() for b in blok))
            blok = []

    # Zincir kontrolü: her bakiye = önceki bakiye + tutar
    b = acilis
    for s in satirlar:
        b = round(b + s["tutar"], 2)
        if abs(b - s["bakiye"]) > 0.005:
            raise ValueError(f"Bakiye zinciri tutmuyor: {s['tarih']} {s['ref']} beklenen {tl(b)}, ekstrede {tl(s['bakiye'])}")
    if satirlar and abs(b - kapanis) > 0.005:
        raise ValueError(f"Dönem sonu bakiyesi tutmuyor: hesaplanan {tl(b)}, ekstrede {tl(kapanis)}")
    return {"hesap": hesap, "doviz": doviz, "acilis": acilis, "kapanis": kapanis,
            "donem": bilgi.get("donem"), "satirlar": satirlar}


def karsi_taraf(aciklama, giris):
    anahtar = "Gönderen" if giris else "Alıcı"
    m = re.search(anahtar + r"\s*:\s*([^,]+)", aciklama)
    return m.group(1).strip() if m else ""


def banka_aciklamasi(aciklama):
    """'<müşteri açıklaması> - Gönderen:..., Alıcı:..., FAST ...' biçiminden müşteri açıklamasını alır."""
    m = re.match(r"(.*?)\s+-\s+(Para Transferi, )?Gönderen\s*:", aciklama)
    if m:
        return m.group(1).strip()
    if re.match(r"Gönderen\s*:", aciklama):
        return ""
    return aciklama


def gider_kategorisi(aciklama):
    a = tr_lower(aciklama)
    for desen, kat in GIDER_KURALLARI:
        if re.search(desen, a):
            return kat
    return ""


def ham_satiri(s, hesap, hesap_adi):
    giris = s["tutar"] > 0
    kanal = "FAST" if "FAST" in s["aciklama"] else ("Fatura talimatı" if "Fatura Ödeme Talimatı" in s["aciklama"] else "")
    kat = "" if giris else gider_kategorisi(s["aciklama"])
    durum = "Otomatik" if kat else "Kontrol bekliyor"
    r = [""] * BOS
    r[0] = "EKSTRE-" + ref_anahtari(s["ref"])
    r[1] = s["tarih"]
    r[3] = hesap
    r[4] = hesap_adi
    r[5] = "Gelir" if giris else "Gider"
    r[6] = kanal
    r[7] = tl(abs(s["tutar"]))
    r[8] = karsi_taraf(s["aciklama"], giris)
    r[10] = banka_aciklamasi(s["aciklama"]) or s["aciklama"]
    r[12] = kat or ("" if giris else "Sınıflandırılmadı")
    r[14] = durum
    r[15] = ""
    return r


def ham_oku(values):
    bas, *satirlar = values
    out = []
    for i, r in enumerate(satirlar, start=2):
        r = list(r) + [""] * (BOS - len(r))
        if not r[1] or not r[7]:
            continue
        g, a, y = r[1].split(".")
        out.append({"satir": i, "id": r[0], "tarih": r[1], "iso": f"{y}-{a}-{g}", "hesap": r[3],
                    "hesap_adi": r[4], "tur": r[5], "tutar": tutar(r[7]), "durum": r[14],
                    "aciklama": r[10]})
    return out


def karsilastir(eks, ham):
    """Ekstre satırlarını Banka_Ham ile eşleştirir; eksikleri ve bakiye farkını döndürür."""
    hesap = eks["hesap"]
    mine = [h for h in ham if h["hesap"] == hesap and h["durum"] != "Hariç"]
    hesap_adi = next((h["hesap_adi"] for h in mine if h["hesap_adi"]), "")
    hareket = [h for h in mine if h["tur"] in ("Gelir", "Gider")]
    acilis = sorted((h for h in mine if h["tur"] == "Açılış"), key=lambda h: h["iso"])
    ham_bas = acilis[-1]["iso"] if acilis else min((h["iso"] for h in hareket), default="9999")

    # Bölünmüş ödemeleri (id ve id-B44 gibi) tek kayıt olarak topla
    gruplar = defaultdict(lambda: {"tutar": 0.0, "satirlar": []})
    for h in hareket:
        kok = h["id"]
        if kok.startswith("EKSTRE-"):
            kok = "EKSTRE-" + ref_anahtari(kok[7:])
        elif "-" in kok:  # e-posta satırının daire payları ("<id>-B44")
            kok = kok.rsplit("-", 1)[0]
        g = gruplar[kok]
        g.update(id=kok, iso=h["iso"], tur=h["tur"], tesisat=tesisat_no(h.get("aciklama", "")))
        g["tutar"] = round(g["tutar"] + h["tutar"], 2)
        g["satirlar"].append(h["satir"])
    kullanildi = set()
    eslesen, eksik, once = [], [], 0
    for s in eks["satirlar"]:
        if s["iso"] < ham_bas:
            once += 1
            continue
        tur = "Gelir" if s["tutar"] > 0 else "Gider"
        k = "EKSTRE-" + ref_anahtari(s["ref"])
        if k in gruplar and k not in kullanildi:
            kullanildi.add(k); eslesen.append((s, k)); continue
        aday = next((gid for gid, g in gruplar.items() if gid not in kullanildi and not gid.startswith("EKSTRE-")
                     and g["iso"] == s["iso"] and g["tur"] == tur and abs(g["tutar"] - abs(s["tutar"])) < 0.005), None)
        if not aday and tur == "Gider" and tesisat_no(s["aciklama"]):
            # Talimatlı fatura e-postası: e-posta tarihi ile ekstre tarihi birkaç gün farklı olabilir
            aday = next((gid for gid, g in gruplar.items() if gid not in kullanildi and not gid.startswith("EKSTRE-")
                         and g["tur"] == "Gider" and g["tesisat"] == tesisat_no(s["aciklama"])
                         and abs(gun_farki(g["iso"], s["iso"])) <= 3 and abs(g["tutar"] - abs(s["tutar"])) < 0.005), None)
        if aday:
            kullanildi.add(aday); eslesen.append((s, aday)); continue
        eksik.append(s)

    son = eks["satirlar"][-1]["iso"] if eks["satirlar"] else ham_bas
    ilk = next((s["iso"] for s in eks["satirlar"] if s["iso"] >= ham_bas), son)
    fazla = [g for gid, g in gruplar.items() if gid not in kullanildi and ilk <= g["iso"] <= son]

    # Bakiye: Banka_Ham'ın son açılışından ekstrenin son gününe kadar (eksikler eklenince)
    def ham_bakiye(ek):
        b = acilis[-1]["tutar"] if acilis else 0.0
        for h in hareket:
            if h["iso"] <= son and h["iso"] >= ham_bas:
                b += h["tutar"] if h["tur"] == "Gelir" else -h["tutar"]
        for s in ek:
            b += s["tutar"]
        return round(b, 2)
    ekstre_son = eks["satirlar"][-1]["bakiye"] if eks["satirlar"] else eks["kapanis"]
    return {
        "hesap": hesap, "hesap_adi": hesap_adi, "eslesen": len(eslesen), "once": once,
        "eksik": eksik, "fazla": fazla, "son": son,
        "ham_bakiye": ham_bakiye([]), "ham_bakiye_sonra": ham_bakiye(eksik), "ekstre_bakiye": ekstre_son,
        "yeni_satirlar": [ham_satiri(s, hesap, hesap_adi) for s in eksik],
    }


def rapor(eks, k):
    birim = eks["doviz"]
    y = [f"Hesap {k['hesap']} ({k['hesap_adi'] or birim}), ekstre {eks['donem'][0]}–{eks['donem'][1] if eks['donem'] else ''}: "
         f"{len(eks['satirlar'])} hareket, bakiye zinciri doğru."]
    y.append(f"  Banka_Ham'da zaten olan: {k['eslesen']}; Banka_Ham başlangıcından önceki (atlandı): {k['once']}")
    y.append(f"  Eksik (eklenecek): {len(k['eksik'])}")
    for s, r in zip(k["eksik"], k["yeni_satirlar"]):
        y.append(f"    {s['tarih']} {tl(s['tutar'])} {birim}  [{r[12] or 'gelir, daire seçilecek'}; {r[14]}]  {s['aciklama'][:110]}")
    if k["fazla"]:
        y.append(f"  Banka_Ham'da olup ekstrede bulunmayan: {len(k['fazla'])}")
        for g in k["fazla"]:
            y.append(f"    {g['iso']} {g['tur']} {tl(g['tutar'])} (satır {', '.join(map(str, g['satirlar']))})")
    durum = "TUTUYOR" if abs(k["ham_bakiye_sonra"] - k["ekstre_bakiye"]) < 0.005 else "TUTMUYOR"
    y.append(f"  {k['son']} gün sonu bakiye: ekstre {tl(k['ekstre_bakiye'])}, Banka_Ham şimdi {tl(k['ham_bakiye'])}, "
             f"eksikler eklenince {tl(k['ham_bakiye_sonra'])} → {durum}")
    return "\n".join(y)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("ekstre", nargs="+", help="Ekstre PDF'leri (veya pdftotext -layout çıktısı)")
    ap.add_argument("--ham", required=True, help="Banka_Ham değerleri (Sheets values.get JSON)")
    ap.add_argument("--json", help="Eklenecek satırları bu dosyaya yaz (Banka_Ham A:P düzeninde)")
    a = ap.parse_args(argv)
    ham = ham_oku(json.load(open(a.ham, encoding="utf-8"))["values"])
    yeni = []
    for yol in a.ekstre:
        eks = ekstre_oku(pdf_metni(yol))
        k = karsilastir(eks, ham)
        print(rapor(eks, k))
        yeni += k["yeni_satirlar"]
    if a.json:
        json.dump(yeni, open(a.json, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    return 0


if __name__ == "__main__":
    sys.exit(main())
