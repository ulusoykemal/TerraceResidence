"""Denetim raporları: raporlar/*.json dosyalarından rapor sayfaları üretir.

Her rapor bir JSON dosyasıdır (örnek: raporlar/2026-temmuz-ekim.json). Derleme sırasında:
  * toplamlar kendi içinde tutarlı mı diye kontrol edilir (gelir, gider, aylık banka özeti, bakiye),
  * KVKK kontrolü yapılır: daire kodu (ör. B37) ve BÜYÜK HARFLİ ad-soyad benzeri metin bulunamaz,
  * dist/raporlar/<slug>.html sayfası yazılır.
"""
from __future__ import annotations

import datetime as dt
import html
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
REPORTS_DIR = ROOT / "raporlar"

# Daire kodu: A01, B7, AA... gibi blok harfi + numara. ("A blok", "A ve B blok" gibi ifadeler eşleşmez.)
FLAT_CODE_RE = re.compile(r"\b[A-B]\s?-?\d{1,2}\b")
NAME_LIKE_RE = re.compile(r"\b[A-ZÇĞİÖŞÜ]{2,}\s+[A-ZÇĞİÖŞÜ]{2,}\b")

AYLAR = ["Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran",
         "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"]


def tl(v: float) -> str:
    s = f"{abs(v):,.2f}".replace(",", "X").replace(".", ",").replace("X", ".")
    return ("-" if v < 0 else "") + s + " TL"


def tarih(iso: str) -> str:
    return dt.date.fromisoformat(iso).strftime("%d.%m.%Y")


def onceki_gun(iso: str) -> str:
    return (dt.date.fromisoformat(iso) - dt.timedelta(days=1)).strftime("%d.%m.%Y")


def _strings(o):
    if isinstance(o, str):
        yield o
    elif isinstance(o, dict):
        for v in o.values():
            yield from _strings(v)
    elif isinstance(o, list):
        for v in o:
            yield from _strings(v)


def kvkk_check(r: dict, allow: set[str] = frozenset()) -> None:
    for s in _strings({k: v for k, v in r.items() if k not in ("prepared_by",)}):
        m = FLAT_CODE_RE.search(s)
        if m:
            raise SystemExit(f"KVKK kontrolü ({r['slug']}): raporda daire kodu var: {m.group(0)!r} — {s[:60]!r}")
        m = NAME_LIKE_RE.search(s)
        if m and m.group(0) not in allow:
            raise SystemExit(f"KVKK kontrolü ({r['slug']}): ad-soyad benzeri metin var: {m.group(0)!r}")


def totals(r: dict) -> dict:
    inc = round(sum(v for _, v in r["income"]), 2)
    cats = [(c["name"], round(sum(i[2] for i in c["items"]), 2)) for c in r["expense_categories"]]
    exp = round(sum(v for _, v in cats), 2)
    m_in = round(sum(m[1] for m in r["bank_monthly"]), 2)
    m_out = round(sum(m[2] for m in r["bank_monthly"]), 2)
    return {"income": inc, "expense": exp, "cats": cats, "m_in": m_in, "m_out": m_out,
            "net": round(inc - exp, 2)}


def validate(r: dict) -> dict:
    t = totals(r)
    errs = []
    if abs(t["income"] - t["m_in"]) > 0.005:
        errs.append(f"gelir toplamı {tl(t['income'])} ≠ aylık giriş toplamı {tl(t['m_in'])}")
    if abs(t["expense"] - t["m_out"]) > 0.005:
        errs.append(f"gider dökümü {tl(t['expense'])} ≠ aylık çıkış toplamı {tl(t['m_out'])}")
    exp_close = round(r["opening_balance"] + t["income"] - t["expense"], 2)
    if abs(exp_close - r["closing_balance"]) > 0.005:
        errs.append(f"dönem sonu bakiyesi {tl(r['closing_balance'])} ≠ hesaplanan {tl(exp_close)}")
    d = r.get("debt_summary")
    if d:
        if abs(d["aidat"] + d["tadilat"] - d["principal"] - d["late_fee"]) > 0.005:
            errs.append("borç özeti: aidat + tadilat ≠ ana para + gecikme faizi")
        if abs(d["principal_aidat"] + d["principal_tadilat"] - d["principal"]) > 0.005:
            errs.append("borç özeti: ana para kırılımı tutmuyor")
    names = {m[0] for m in r["bank_monthly"]}
    for ay, v in (r.get("bank_monthly_fx") or {}).items():
        gelen = next((m[1] for m in r["bank_monthly"] if m[0] == ay), None)
        if ay not in names or ay not in AYLAR:
            errs.append(f"bank_monthly_fx: bilinmeyen ay {ay!r}")
        elif v > gelen:
            errs.append(f"bank_monthly_fx: {ay} döviz tutarı gelen paradan büyük")
    if errs:
        raise SystemExit(f"Rapor tutarlılık kontrolü ({r['slug']}): " + "; ".join(errs))
    return t


def load_reports(directory: Path = REPORTS_DIR, allow: set[str] = frozenset()) -> list[dict]:
    out = []
    for p in sorted(directory.glob("*.json")):
        r = json.loads(p.read_text(encoding="utf-8"))
        r.setdefault("slug", p.stem)
        kvkk_check(r, allow)
        r["_totals"] = validate(r)
        out.append(r)
    out.sort(key=lambda r: r["period_end"], reverse=True)
    return out


def monthly(r: dict) -> list[dict]:
    """Raporun banka özetindeki ayları sitenin aylık gelir-gider biçimine çevirir.
    Gelen para raporla birebir aynıdır; içindeki döviz bozdurma tutarı 'fx' olarak dipnot için taşınır."""
    start = dt.date.fromisoformat(r["period_start"])
    fxs = r.get("bank_monthly_fx") or {}
    out = []
    for ay, gelen, giden in r["bank_monthly"]:
        mo = AYLAR.index(ay) + 1
        y = start.year + (1 if mo < start.month else 0)
        fx = float(fxs.get(ay, 0))
        out.append({"key": f"{y}-{mo:02d}", "in": round(gelen, 2), "out": round(giden, 2),
                    "fx": round(fx, 2), "source": "rapor", "report": r["slug"],
                    "label": f"{AYLAR[mo-1][:3]} {str(y)[2:]}"})
    return out


def summary(r: dict) -> dict:
    t = r["_totals"]
    return {"slug": r["slug"], "title": r["title"], "period": r["period_label"],
            "date": tarih(r["prepared_date"]), "by": r["prepared_by"],
            "income": t["income"], "expense": t["expense"],
            "opening": r["opening_balance"], "closing": r["closing_balance"]}


# ---------------------------------------------------------------- HTML

NUM = ' class="n"'


def _table(head: list[str], rows: list[list[str]], num_cols: set[int], foot: list[str] | None = None) -> str:
    def row(cells, tag="td"):
        return "<tr>" + "".join(
            f"<{tag}{NUM if i in num_cols else ''}>{c}</{tag}>" for i, c in enumerate(cells)) + "</tr>"
    h = "<div class=\"tablewrap\"><table><thead>" + row(head, "th") + "</thead><tbody>"
    h += "".join(row(r) for r in rows) + "</tbody>"
    if foot:
        h += "<tfoot>" + row(foot) + "</tfoot>"
    return h + "</table></div>"


def render_body(r: dict, site_name: str) -> str:
    e = html.escape
    t = r["_totals"]
    p = []
    p.append(f'<p class="back"><a href="../">← {e(site_name)}</a></p>')
    p.append(f'<header class="cover"><div class="kicker">TERRACE RESIDENCE</div><h1>{e(r["title"])}</h1>'
             f'<div class="period">{e(r["period_label"])}</div>'
             f'<div class="sub">{e(r.get("subtitle", ""))}</div>'
             f'<div class="sub">Hazırlayan: {e(r["prepared_by"])} ({e(r.get("prepared_role", "Denetçi"))}) · {tarih(r["prepared_date"])}</div>'
             f'<div class="actions"><button onclick="window.print()">Yazdır / PDF indir</button></div></header>')

    kp = [(tl(t["income"]), "Toplam banka girişi"), (tl(t["expense"]), "Toplam gider"),
          (tl(r["opening_balance"]), f"Dönem başı bakiye ({onceki_gun(r['period_start'])})"),
          (tl(r["closing_balance"]), f"Dönem sonu bakiye ({tarih(r['period_end'])})")]
    p.append('<section><h2>Özet</h2><div class="kpis">' + "".join(
        f'<div class="kpi"><div class="v">{e(v)}</div><div class="l">{e(l)}</div></div>' for v, l in kp) + "</div></section>")

    p.append(f'<section><h2>1. Genel bilgiler</h2><p>{e(r["general"])}</p></section>')

    p.append("<section><h2>2. Gelirler</h2>" + _table(
        ["Gelir kalemi", "Tutar"], [[e(k), tl(v)] for k, v in r["income"]], {1},
        ["<b>Toplam banka girişi</b>", f"<b>{tl(t['income'])}</b>"]) +
        (f'<p class="note">{e(r["income_note"])}</p>' if r.get("income_note") else "") + "</section>")

    mx = max(v for _, v in t["cats"])
    bars = "".join(
        f'<div class="bar-h"><span>{e(n)}</span><div class="track"><div class="fill" style="width:{v / mx * 100:.1f}%"></div></div>'
        f'<span class="n">{tl(v)}</span></div>' for n, v in sorted(t["cats"], key=lambda x: -x[1]))
    p.append(f'<section><h2>3. Giderler</h2><p>{tarih(r["period_start"])}–{tarih(r["period_end"])} dönemindeki toplam '
             f'banka çıkışı ve gider tutarı <b>{tl(t["expense"])}</b>’dir.</p><h3>Kategorilere göre dağılım</h3>{bars}')
    for i, c in enumerate(r["expense_categories"], 1):
        has_desc = any(it[1] for it in c["items"])
        tot = sum(it[2] for it in c["items"])
        if has_desc:
            tb = _table(["Tarih", "Açıklama", "Tutar"], [[tarih(d), e(a), tl(v)] for d, a, v in c["items"]], {2},
                        ["", "<b>Kategori toplamı</b>", f"<b>{tl(tot)}</b>"])
        else:
            tb = _table(["Tarih", "Tutar"], [[tarih(d), tl(v)] for d, _, v in c["items"]], {1},
                        ["<b>Kategori toplamı</b>", f"<b>{tl(tot)}</b>"])
        p.append(f'<details class="cat"><summary><span>3.{i}. {e(c["name"])}</span><span class="n">{tl(tot)}</span></summary>{tb}</details>')
    p.append(f'<p><b>Giderlerin genel toplamı: {tl(t["expense"])}</b></p></section>')

    rows = [[e(m), tl(i), tl(o), tl(i - o)] for m, i, o in r["bank_monthly"]]
    net = t["m_in"] - t["m_out"]
    p.append("<section><h2>4. Banka hesabı özeti</h2>" + _table(
        ["Ay", "Gelen para", "Giden para", "Net değişim"], rows, {1, 2, 3},
        ["<b>Toplam</b>", f"<b>{tl(t['m_in'])}</b>", f"<b>{tl(t['m_out'])}</b>", f"<b>{tl(net)}</b>"]) +
        f'<div class="box">Dönem başı banka bakiyesi ({onceki_gun(r["period_start"])}): <b>{tl(r["opening_balance"])}</b><br>'
        f'Dönem sonu banka bakiyesi ({tarih(r["period_end"])}): <b>{tl(r["closing_balance"])}</b><br>'
        f'Dönem içindeki net {"azalış" if net < 0 else "artış"}: <b>{tl(abs(net))}</b></div>' +
        (f'<p>{e(r["bank_note"])}</p>' if r.get("bank_note") else "") + "</section>")

    d = r.get("debt_summary")
    if d:
        kp = [(f'{d["debtor_count"]} / {d["flat_count"]}', "Borcu bulunan daire"),
              (tl(d["aidat"]), "Aidat alacağı"), (tl(d["tadilat"]), "Tadilat planı alacağı"),
              (tl(d["aidat"] + d["tadilat"]), "Toplam alacak")]
        p.append(f'<section><h2>5. Dairelerin borç durumu</h2><p>{tarih(d["as_of"])} sonu itibarıyla takip tablosundaki '
                 f'{d["flat_count"]} dairenin {d["debtor_count"]} tanesinin borcu bulunmaktadır.</p><div class="kpis">' +
                 "".join(f'<div class="kpi"><div class="v">{e(v)}</div><div class="l">{e(l)}</div></div>' for v, l in kp) +
                 f'</div><p>Toplam {tl(d["aidat"] + d["tadilat"])} alacağın {tl(d["principal"])}’si ana para '
                 f'({tl(d["principal_aidat"])} aidat + {tl(d["principal_tadilat"])} tadilat), {tl(d["late_fee"])}’si ise gecikme faizidir.</p>'
                 f'<p class="note">Kişisel verilerin korunması amacıyla daire bazındaki borç listesi bu sayfada yer almaz. '
                 f'Dairelerin güncel durumu için <a href="../#daireler">Daire durumları</a> bölümüne bakabilirsiniz.</p></section>')

    p.append("<section><h2>6. Denetçi değerlendirmesi</h2>" + "".join(f"<p>{e(x)}</p>" for x in r["evaluation"]) +
             f'<div class="sign"><div><div class="sub">Ad Soyadı</div>{e(r["prepared_by"])}</div>'
             f'<div><div class="sub">Tarih</div>{tarih(r["prepared_date"])}</div></div></section>')
    return "\n".join(p)


def render_page(r: dict, site_name: str, generated_at: str) -> str:
    tpl = (ROOT / "templates" / "rapor.html").read_text(encoding="utf-8")
    title = f'{r["title"]} · {r["period_label"]} · {site_name}'
    return (tpl.replace("__TITLE__", html.escape(title))
               .replace("__BODY__", render_body(r, site_name))
               .replace("__FOOTER__", html.escape(f"{site_name} · {r['period_label']} · Sayfa üretildi: {generated_at}")))


def write_all(reports: list[dict], out: Path, site_name: str, generated_at: str) -> None:
    d = out / "raporlar"
    d.mkdir(parents=True, exist_ok=True)
    for r in reports:
        (d / f'{r["slug"]}.html').write_text(render_page(r, site_name, generated_at), encoding="utf-8")
