#!/usr/bin/env python3
"""Terrace Residence şeffaflık sitesi üreticisi.

Google Sheets'te "Web'de yayınla" ile CSV olarak yayınlanan sekmeleri okur,
KVKK'ya uygun bir özet veri üretir ve tek dosyalık statik bir site oluşturur.

Kullanım:
  python scripts/build.py --sunum <URL|dosya> [--hareketler <URL|dosya>] \
      [--config site.config.json] [--out dist] [--today YYYY-MM-DD]

Ortam değişkenleri (GitHub Actions secret'ları): SUNUM_CSV_URL, HAREKETLER_CSV_URL

Yalnızca standart kütüphane kullanır.
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import io
import json
import os
import re
import sys
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import reports  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent

AYLAR = ["ocak", "şubat", "mart", "nisan", "mayıs", "haziran",
         "temmuz", "ağustos", "eylül", "ekim", "kasım", "aralık"]
AY_ADLARI = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran",
             "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"]

FLAT_RE = re.compile(r"^[A-Z]{1,2}\d{1,3}$")
# Ad-soyad gibi görünen değerleri yakalamak için: iki veya daha fazla harf kelimesi
NAME_LIKE_RE = re.compile(r"^[A-Za-zÇĞİÖŞÜçğıöşü]{2,}(\s+[A-Za-zÇĞİÖŞÜçğıöşü\.]{2,})+$")
PAID_WORDS = {"ödendi", "odendi", "ödendı"}


def tr_lower(s: str) -> str:
    return s.replace("I", "ı").replace("İ", "i").lower()


def read_source(src: str) -> str:
    """URL veya yerel dosyadan metin okur."""
    if re.match(r"^https?://", src):
        req = urllib.request.Request(src, headers={"User-Agent": "terrace-transparency-build"})
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read().decode("utf-8-sig")
    return Path(src).read_text(encoding="utf-8-sig")


def parse_amount(v: str) -> float | None:
    """Türkçe sayı biçimini çözer: '1.625' -> 1625, '1.234,50' -> 1234.5, '-50' -> -50."""
    if v is None:
        return None
    s = str(v).strip().replace("₺", "").replace("TL", "").replace(" ", "").replace(" ", "")
    if not s:
        return None
    if not re.match(r"^-?[\d\.,]+$", s):
        return None
    if "," in s:
        s = s.replace(".", "").replace(",", ".")
    else:
        s = s.replace(".", "")
    try:
        return float(s)
    except ValueError:
        return None


def parse_date(v: str) -> dt.date | None:
    v = (v or "").strip()
    for fmt in ("%d.%m.%Y", "%Y-%m-%d", "%d/%m/%Y"):
        try:
            return dt.datetime.strptime(v, fmt).date()
        except ValueError:
            pass
    return None


def month_from_header(h: str) -> tuple[int, int] | None:
    """'Ağustos 2026 GÜNCEL BORÇ' -> (2026, 8)."""
    low = tr_lower(h)
    if "güncel borç" not in low:
        return None
    m = re.search(r"([a-zçğıöşü]+)\s+(\d{4})", low)
    if not m or m.group(1) not in AYLAR:
        return None
    return int(m.group(2)), AYLAR.index(m.group(1)) + 1


def month_end(y: int, m: int) -> dt.date:
    nxt = dt.date(y + (m // 12), m % 12 + 1, 1)
    return nxt - dt.timedelta(days=1)


# ---------------------------------------------------------------- Sunum2027

def parse_sunum(text: str, today: dt.date) -> dict:
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        raise SystemExit("Sunum CSV boş")
    header = rows[0]
    month_cols: list[tuple[int, int, int]] = []  # (col, year, month)
    col_old = col_tadilat = col_extra = None
    for i, h in enumerate(header):
        lh = tr_lower(h)
        ym = month_from_header(h)
        if ym:
            month_cols.append((i, *ym))
        elif "öncesinden" in lh and "aidat" in lh:
            col_old = i
        elif "tadilat" in lh:
            col_tadilat = i
        elif "fazladan" in lh:
            col_extra = i
    if not month_cols:
        raise SystemExit("Sunum CSV'de 'AY YIL GÜNCEL BORÇ' sütunları bulunamadı")

    months = []
    for _, y, m in month_cols:
        due = month_end(y, m)
        months.append({
            "key": f"{y}-{m:02d}",
            "label": f"{AY_ADLARI[m-1]} {y}",
            "short": f"{AY_ADLARI[m-1][:3]} {str(y)[2:]}",
            "due": due.isoformat(),
            "overdue": due < today,
            "current": (y, m) == (today.year, today.month),
        })

    flats = []
    for r in rows[1:]:
        if not r or not FLAT_RE.match(r[0].strip()):
            continue
        code = r[0].strip()
        cell = lambda i: r[i].strip() if i is not None and i < len(r) else ""
        statuses = []
        for (ci, _, _), mo in zip(month_cols, months):
            raw = cell(ci)
            if tr_lower(raw) in PAID_WORDS:
                statuses.append({"paid": True, "due": 0.0})
            else:
                amt = parse_amount(raw)
                if amt is None:
                    statuses.append({"paid": None, "due": 0.0})
                elif amt <= 0:
                    # 0 veya eksi: borç yok (eksi = fazla ödeme/alacak)
                    statuses.append({"paid": True, "due": 0.0, "credit": -amt if amt < 0 else 0})
                else:
                    statuses.append({"paid": False, "due": amt})
        old = parse_amount(cell(col_old)) or 0.0
        tad = parse_amount(cell(col_tadilat)) or 0.0
        extra = parse_amount(cell(col_extra)) or 0.0
        overdue_amt = old + tad + sum(s["due"] for s, mo in zip(statuses, months) if mo["overdue"])
        overdue_months = sum(1 for s, mo in zip(statuses, months) if mo["overdue"] and s["paid"] is False)
        flats.append({
            "code": code,
            "block": re.match(r"^[A-Z]+", code).group(0),
            "old": old,
            "tadilat": tad,
            "extra": extra,
            "months": statuses,
            "overdue_amount": round(overdue_amt, 2),
            "overdue_months": overdue_months,
            "prepaid_months": sum(1 for s, mo in zip(statuses, months) if not mo["overdue"] and s["paid"]),
        })
    if not flats:
        raise SystemExit("Sunum CSV'de daire satırı (ör. A1, B12) bulunamadı")

    # Ay bazında tahsilat oranı
    for idx, mo in enumerate(months):
        paid = sum(1 for f in flats if f["months"][idx]["paid"] is True)
        known = sum(1 for f in flats if f["months"][idx]["paid"] is not None)
        mo["paid_count"] = paid
        mo["flat_count"] = known
        mo["rate"] = round(paid / known * 100, 1) if known else None
        mo["outstanding"] = round(sum(f["months"][idx]["due"] for f in flats), 2)

    # "Son güncelleme" hücresi (alt bilgi)
    last_update = None
    for r in rows:
        for i, c in enumerate(r):
            if "son güncelleme" in tr_lower(c):
                for c2 in r[i + 1:]:
                    if c2.strip():
                        last_update = c2.strip()
                        break
    return {"months": months, "flats": flats, "sheet_last_update": last_update}


# ---------------------------------------------------------------- Döviz

TCMB_ARSIV = "https://www.tcmb.gov.tr/kurlar/{d:%Y%m}/{d:%d%m%Y}.xml"
CURRENCY_RE = [("USD", re.compile(r"\b(usd|dolar)", re.I)),
               ("EUR", re.compile(r"\b(eur|euro|avro)", re.I))]


def account_currency(name: str) -> str:
    """Hesap adından para birimini çıkarır: 'Döviz hesabı (USD)' -> 'USD'; diğerleri 'TL'."""
    for code, rx in CURRENCY_RE:
        if rx.search(tr_lower(name)):
            return code
    return "TL"


def parse_tcmb(xml_text: str) -> dict:
    """TCMB kur XML'i -> {'date': 'YYYY-MM-DD', 'rates': {'USD': 42.5, ...}} (döviz alış kuru)."""
    root = ET.fromstring(xml_text)
    d = parse_date(root.get("Tarih", "")) or parse_date((root.get("Date") or "").replace("/", "."))
    rates = {}
    for c in root.findall("Currency"):
        code = c.get("CurrencyCode") or c.get("Kod")
        try:
            unit = float((c.findtext("Unit") or "1").strip())
            buy = float((c.findtext("ForexBuying") or "").strip())
        except ValueError:
            continue
        if code and unit:
            rates[code] = round(buy / unit, 4)
    return {"date": d.isoformat() if d else None, "rates": rates, "source": "TCMB döviz alış kuru"}


def previous_business_days(today: dt.date, n: int = 10):
    """Bugünden önceki iş günleri, yeniden eskiye (hafta sonu atlanır; resmî tatiller
    TCMB arşivinde bulunmadığı için bir önceki güne geçilir)."""
    d = today
    while n:
        d -= dt.timedelta(days=1)
        if d.weekday() < 5:
            yield d
            n -= 1


def _download(url: str) -> str | None:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (terrace-transparency-build)"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return None  # tatil: o gün bülten yok
        raise


def fetch_tcmb(today: dt.date, src: str | None = None, cache_dir: str | None = None,
               download=_download) -> dict | None:
    """Bir önceki iş gününün TCMB kurunu döndürür. Kur günde bir kez indirilir:
    cache_dir içinde o günün dosyası varsa ağa hiç çıkılmaz. Alınamazsa None
    (site yine derlenir, TL karşılığı gösterilmez)."""
    try:
        if src:  # test / elle verilen dosya
            text = Path(src).read_text(encoding="utf-8") if not re.match(r"^https?://", src) else download(src)
            fx = parse_tcmb(text) if text else None
            return fx if fx and fx["rates"] else None
        cache = Path(cache_dir) if cache_dir else None
        if cache:
            cache.mkdir(parents=True, exist_ok=True)
        for d in previous_business_days(today):
            f = cache / f"kur-{d:%Y-%m-%d}.xml" if cache else None
            if f and f.with_suffix(".yok").exists():
                continue  # tatil olduğu daha önce görüldü
            if f and f.exists():
                text = f.read_text(encoding="utf-8")
            else:
                text = download(TCMB_ARSIV.format(d=d))
                if text is None:
                    if f:
                        f.with_suffix(".yok").write_text("", encoding="utf-8")
                    continue
                if f:
                    f.write_text(text, encoding="utf-8")
            fx = parse_tcmb(text)
            if fx["rates"]:
                return fx
        return None
    except Exception as e:  # ağ hatası, bozuk XML vb.
        old = sorted(Path(cache_dir).glob("kur-*.xml")) if cache_dir and Path(cache_dir).is_dir() else []
        if old:
            print(f"::warning::TCMB kuru alınamadı ({e}); saklanan son kur kullanılıyor: {old[-1].name}")
            try:
                return parse_tcmb(old[-1].read_text(encoding="utf-8"))
            except Exception:
                pass
        print(f"::warning::TCMB kuru alınamadı ({e}); döviz hesapları TL karşılığı olmadan gösterilecek.")
        return None


def apply_fx(ledger: dict | None, fx: dict | None) -> None:
    """Döviz hesaplarının bakiyesine TL karşılığını ve kur bilgisini ekler."""
    if not ledger:
        return
    total, complete = 0.0, True
    for b in ledger["balances"]:
        if b["currency"] == "TL":
            total += b["balance"]
            continue
        rate = (fx or {}).get("rates", {}).get(b["currency"])
        if rate:
            b["rate"] = rate
            b["tl_equiv"] = round(b["balance"] * rate, 2)
            total += b["tl_equiv"]
        else:
            complete = False
    ledger["fx"] = {"date": fx["date"], "source": fx["source"],
                    "rates": {b["currency"]: b["rate"] for b in ledger["balances"] if b.get("rate")}} if fx else None
    has_fx = any(b["currency"] != "TL" for b in ledger["balances"])
    ledger["total_tl"] = round(total, 2) if has_fx and complete and len(ledger["balances"]) > 1 else None


# ---------------------------------------------------------------- Hareketler

HAREKET_COLS = {
    "tarih": "date", "hesap": "account", "tür": "type", "tur": "type",
    "kategori": "category", "açıklama": "desc", "aciklama": "desc", "tutar": "amount",
}


def is_conversion(category: str) -> bool:
    """Döviz bozdurma / hesaplar arası aktarım: girişe dahildir, sitede dipnotla belirtilir."""
    c = tr_lower(category)
    return "döviz bozdurma" in c or "doviz bozdurma" in c or "dönüşüm" in c or "virman" in c or "hesaplar arası" in c


def merge_report_months(ledger: dict | None, months: list[dict]) -> None:
    """Denetim raporlarındaki aylık banka özetini, banka hareketi olmayan aylar için ekler.
    Bir ay yalnızca tek kaynaktan gelir: banka hareketi varsa o kullanılır (çift sayım olmaz)."""
    if not ledger:
        return
    have = {m["key"]: m for m in ledger["monthly"]}
    for m in months:
        b = have.get(m["key"])
        if b is None:
            have[m["key"]] = dict(m)
            ledger["monthly"].append(have[m["key"]])
        elif abs(b["in"] - m["in"]) > 1 or abs(b["out"] - m["out"]) > 1:
            print(f"::warning::{m['label']}: banka hareketleri (giriş {b['in']:.2f}, çıkış {b['out']:.2f}) "
                  f"ile denetim raporu (giriş {m['in']:.2f}, çıkış {m['out']:.2f}) farklı; banka hareketleri kullanıldı.")
    ledger["monthly"].sort(key=lambda m: m["key"])
    for m in ledger["monthly"]:
        for k in ("in", "out", "fx"):
            m[k] = round(m.get(k, 0.0), 2)


def parse_hareketler(text: str, today: dt.date | None = None) -> dict:
    rows = list(csv.reader(io.StringIO(text)))
    if not rows:
        return {}
    idx = {}
    for i, h in enumerate(rows[0]):
        key = HAREKET_COLS.get(tr_lower(h.strip()))
        if key:
            idx[key] = i
    missing = {"date", "type", "category", "amount"} - idx.keys()
    if missing:
        raise SystemExit(f"Hareketler CSV'de eksik sütun(lar): {missing}")

    tx = []
    for r in rows[1:]:
        g = lambda k: r[idx[k]].strip() if k in idx and idx[k] < len(r) else ""
        d = parse_date(g("date"))
        amt = parse_amount(g("amount"))
        if not d or amt is None:
            continue
        t = tr_lower(g("type"))
        kind = "in" if t.startswith("gelir") or t.startswith("giriş") or t.startswith("giris") else \
               "out" if t.startswith("gider") or t.startswith("çıkış") or t.startswith("cikis") else \
               "open" if t.startswith("açılış") or t.startswith("acilis") or t.startswith("devir") else None
        if not kind:
            continue
        desc = g("desc")
        if NAME_LIKE_RE.match(desc) and desc.upper() == desc:
            # Büyük harfli ad-soyad gibi görünüyor: KVKK gereği gizle
            desc = ""
        tx.append({
            "date": d.isoformat(),
            "account": g("account") or "Genel",
            "kind": kind,
            "category": g("category") or "Diğer",
            "desc": desc[:80],
            "amount": abs(amt),
        })
    tx.sort(key=lambda x: x["date"])
    for t in tx:
        t["currency"] = account_currency(t["account"])

    # Hesap bakiyeleri (her hesap kendi para biriminde)
    balances: dict[str, float] = {}
    for t in tx:
        sign = -1 if t["kind"] == "out" else 1
        balances[t["account"]] = balances.get(t["account"], 0.0) + sign * t["amount"]

    # Aylık, kategori ve tadilat toplamları TL'dir; döviz hesabı hareketleri bunlara karıştırılmaz.
    all_tx, tx = tx, [t for t in tx if t["currency"] == "TL"]

    # Aylık gelir/gider (döviz bozdurma girişleri gelire dahildir; tutarı dipnot için "fx" olarak da tutulur)
    monthly: dict[str, dict] = {}
    for t in tx:
        if t["kind"] == "open":
            continue
        k = t["date"][:7]
        m = monthly.setdefault(k, {"key": k, "in": 0.0, "out": 0.0, "fx": 0.0, "source": "banka"})
        m[t["kind"]] += t["amount"]
        if t["kind"] == "in" and is_conversion(t["category"]):
            m["fx"] += t["amount"]
    for k, m in monthly.items():
        y, mo = map(int, k.split("-"))
        m["label"] = f"{AY_ADLARI[mo-1][:3]} {str(y)[2:]}"

    # Kategori dağılımı
    cats_in: dict[str, float] = {}
    cats_out: dict[str, float] = {}
    for t in tx:
        if t["kind"] == "in":
            cats_in[t["category"]] = cats_in.get(t["category"], 0) + t["amount"]
        elif t["kind"] == "out":
            cats_out[t["category"]] = cats_out.get(t["category"], 0) + t["amount"]

    # Tadilat fonu: yalnızca adında "tadilat" geçen ayrı bir hesap varsa hesaplanır.
    # Tadilat parası aidat hesabında tutulduğunda (bugünkü durum) toplanan ile harcanan
    # ayrıştırılamaz: karışık "aidat ve tadilat" ödemeleri ve devir bakiyesi bölünemez.
    # Bu durumda yanıltıcı bir "kalan" göstermemek için kutu gizlenir; tadilat
    # kalemleri kategori dağılımında yine görünür.
    tad_tx = [t for t in tx if "tadilat" in tr_lower(t["account"])]
    tad_in = sum(t["amount"] for t in tad_tx if t["kind"] in ("in", "open"))
    tad_out = sum(t["amount"] for t in tad_tx if t["kind"] == "out")

    # Son 30 günün hareketleri (bugün dahil), en yeni en üstte
    moves = [t for t in all_tx if t["kind"] != "open"]
    ref = today or (dt.date.fromisoformat(moves[-1]["date"]) if moves else None)
    since = (ref - dt.timedelta(days=29)).isoformat() if ref else ""
    recent = [t for t in reversed(moves) if t["date"] >= since]

    # Gider dağılımının dönemi ve toplamı (yalnızca TL hareketleri)
    outs = [t for t in tx if t["kind"] == "out"]
    cats_period = {
        "from": tx[0]["date"] if tx else None,
        "to": tx[-1]["date"] if tx else None,
        "out_total": round(sum(t["amount"] for t in outs), 2),
    }
    return {
        "balances": [{"account": a, "balance": round(b, 2), "currency": account_currency(a)}
                     for a, b in balances.items()],
        "monthly": [monthly[k] for k in sorted(monthly)],
        "cats_in": sorted(([k, round(v, 2)] for k, v in cats_in.items()), key=lambda x: -x[1]),
        "cats_out": sorted(([k, round(v, 2)] for k, v in cats_out.items()), key=lambda x: -x[1]),
        "tadilat": {"in": round(tad_in, 2), "out": round(tad_out, 2)},
        "recent": recent,
        "recent_since": since or None,
        "cats_period": cats_period,
        "first_date": all_tx[0]["date"] if all_tx else None,
        "last_date": all_tx[-1]["date"] if all_tx else None,
    }


# ---------------------------------------------------------------- Çıktı

def kvkk_guard(data: dict, allow: set[str]) -> None:
    """Yayından önce son kontrol: sheet'ten gelen veride ad-soyad benzeri büyük harfli metin olmasın.
    (Malik isimleri sheet'te BÜYÜK HARFLE tutuluyor.) Yanlış alarm veren ifadeler
    site.config.json içindeki kvkk_allow listesine eklenebilir."""
    blob = json.dumps({k: v for k, v in data.items() if k != "config"}, ensure_ascii=False)
    for s in re.findall(r'"([^"]{5,80})"', blob):
        if NAME_LIKE_RE.match(s) and s.upper() == s and s not in allow:
            raise SystemExit(f"KVKK kontrolü: çıktıda ad-soyad benzeri metin bulundu: {s!r}")


BANK_KEYS = ("balances", "fx", "total_tl", "tadilat", "cats_out", "cats_period", "recent", "recent_since")


def split_bank(data: dict) -> tuple[dict, dict]:
    """Anlık banka bakiyeleri ana sayfada yer almasın: ana sayfa verisinden çıkarılır ve
    yalnızca menüdeki ayrı 'Banka hesapları' sayfasına (banka.html) konur."""
    ledger = data.get("ledger")
    home = dict(data)
    if ledger:
        home["ledger"] = {k: v for k, v in ledger.items() if k not in BANK_KEYS}
    bank = {k: data[k] for k in ("generated_at", "today", "sample", "config")}
    bank["page"] = "banka"
    bank["bank"] = ({k: ledger.get(k) for k in BANK_KEYS} | {"last_date": ledger.get("last_date")}) if ledger else None
    return home, bank


def render(tpl: str, data: dict, config: dict) -> str:
    payload = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    return tpl.replace("/*__DATA__*/null", payload).replace("__TITLE__", config.get("site_name", "Şeffaflık Paneli"))


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--sunum", default=os.environ.get("SUNUM_CSV_URL"))
    ap.add_argument("--hareketler", default=os.environ.get("HAREKETLER_CSV_URL") or None)
    ap.add_argument("--config", default=str(ROOT / "site.config.json"))
    ap.add_argument("--out", default=str(ROOT / "dist"))
    ap.add_argument("--today", default=None, help="YYYY-MM-DD (test için)")
    ap.add_argument("--sample", action="store_true", help="Sayfada 'ÖRNEK VERİ' uyarısı göster")
    ap.add_argument("--kur", default=None,
                    help="TCMB kur XML dosyası (test için); verilmezse önceki iş gününün kuru TCMB arşivinden alınır")
    ap.add_argument("--kur-cache", default=os.environ.get("TCMB_KUR_CACHE") or None,
                    help="Kur dosyalarının saklandığı klasör (günde bir indirme)")
    a = ap.parse_args()
    if not a.sunum:
        sys.exit("--sunum veya SUNUM_CSV_URL gerekli")

    today = dt.date.fromisoformat(a.today) if a.today else \
        (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=3)).date()  # Türkiye saati
    config = json.loads(Path(a.config).read_text(encoding="utf-8"))
    if not a.hareketler and not a.sample:
        # Hareketler sekmesi isim içermez; yayın linki secret yerine yapılandırmada da tutulabilir
        a.hareketler = config.get("hareketler_csv_url") or None

    sunum = parse_sunum(read_source(a.sunum), today)
    if not config.get("show_per_flat", True):
        for f in sunum["flats"]:
            f.pop("months", None)
    hareket = parse_hareketler(read_source(a.hareketler), today) if a.hareketler else None
    if hareket and any(b["currency"] != "TL" for b in hareket["balances"]):
        apply_fx(hareket, fetch_tcmb(today, a.kur, a.kur_cache))
    allow = set(config.get("kvkk_allow", []))
    raporlar = reports.load_reports(allow=allow)
    merge_report_months(hareket, [m for r in raporlar for m in reports.monthly(r)])

    data = {
        "generated_at": (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=3)).strftime("%d.%m.%Y %H:%M"),
        "today": today.isoformat(),
        "sample": a.sample,
        "config": config,
        "dues": sunum,
        "ledger": hareket,
        "reports": [reports.summary(r) for r in raporlar],
    }
    kvkk_guard(data, allow)

    home, bank = split_bank(data)
    tpl = (ROOT / "templates" / "index.html").read_text(encoding="utf-8")
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "index.html").write_text(render(tpl, home, config), encoding="utf-8")
    (out / "banka.html").write_text(render(tpl, bank, config), encoding="utf-8")
    reports.write_all(raporlar, out, config.get("site_name", "Şeffaflık Paneli"), data["generated_at"])
    (out / "robots.txt").write_text("User-agent: *\nDisallow: /\n", encoding="utf-8")
    (out / ".nojekyll").write_text("", encoding="utf-8")
    print(f"OK: {len(sunum['flats'])} daire, {len(sunum['months'])} ay"
          + (f", {len(hareket['recent'])}+ hareket" if hareket else ", hareket verisi yok")
          + f", {len(raporlar)} denetim raporu"
          + f" -> {out/'index.html'}")


if __name__ == "__main__":
    main()
