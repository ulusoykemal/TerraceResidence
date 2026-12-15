import sys, unittest, datetime as dt
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import build  # noqa: E402

SUNUM = '''"",19 Temmuz 2026 öncesinden güncel aidat bakiyesi,Tadilat planı borcu,Kasım 2026 GÜNCEL BORÇ,Aralık 2026 GÜNCEL BORÇ,OCAK 2027 GÜNCEL BORÇ,Fazladan yapılan ödeme tutarı
A1,0,0,1.365,1.300,1.300,
A2,1.706,980,ödendi,ödendi,1.300,
B1,0,0,-50,ödendi,ödendi,
,,Son güncelleme: ,,12.12.2026 00:14:43
'''
HAREKET = '''Tarih,Hesap,Tür,Kategori,Açıklama,Tutar
01.11.2026,Aidat hesabı,Açılış,Devir,Devir,"10.000"
05.11.2026,Aidat hesabı,Gelir,Aidat,KEMAL UYAR,"1.300"
10.11.2026,Aidat hesabı,Gider,Elektrik,Fatura,"2.500,50"
12.11.2026,Tadilat hesabı,Gelir,Tadilat,Tahsilat,"5.000"
'''

TCMB = '''<?xml version="1.0" encoding="UTF-8"?>
<Tarih_Date Tarih="12.12.2026" Date="12/12/2026" Bulten_No="2026/235">
<Currency CrossOrder="0" Kod="USD" CurrencyCode="USD"><Unit>1</Unit><Isim>ABD DOLARI</Isim><ForexBuying>42.5000</ForexBuying><ForexSelling>42.5800</ForexSelling></Currency>
<Currency CrossOrder="8" Kod="JPY" CurrencyCode="JPY"><Unit>100</Unit><Isim>JAPON YENİ</Isim><ForexBuying>28.0000</ForexBuying><ForexSelling>28.2</ForexSelling></Currency>
<Currency CrossOrder="9" Kod="XDR" CurrencyCode="XDR"><Unit>1</Unit><Isim>ÖZEL ÇEKME HAKKI</Isim><ForexBuying></ForexBuying></Currency>
</Tarih_Date>
'''

class T(unittest.TestCase):
    def test_amount(self):
        self.assertEqual(build.parse_amount("1.625"), 1625)
        self.assertEqual(build.parse_amount("2.500,50"), 2500.5)
        self.assertEqual(build.parse_amount("-50"), -50)
        self.assertIsNone(build.parse_amount("ödendi"))

    def test_sunum(self):
        d = build.parse_sunum(SUNUM, dt.date(2026, 12, 12))
        self.assertEqual([m["key"] for m in d["months"]], ["2026-11", "2026-12", "2027-01"])
        self.assertEqual([m["overdue"] for m in d["months"]], [True, False, False])
        a1, a2, b1 = d["flats"]
        self.assertEqual(a1["overdue_amount"], 1365)
        self.assertEqual(a1["overdue_months"], 1)
        self.assertEqual(a2["overdue_amount"], 1706 + 980)
        self.assertEqual(b1["overdue_amount"], 0)
        self.assertEqual(d["months"][0]["rate"], 66.7)
        self.assertEqual(d["sheet_last_update"], "12.12.2026 00:14:43")

    def test_ledger_hides_names(self):
        d = build.parse_hareketler(HAREKET)
        self.assertNotIn("KEMAL UYAR", str(d))
        bal = {b["account"]: b["balance"] for b in d["balances"]}
        self.assertAlmostEqual(bal["Aidat hesabı"], 10000 + 1300 - 2500.5)
        self.assertEqual(d["tadilat"], {"in": 5000, "out": 0})

    def test_recent_last_30_days_and_cats_period(self):
        h = HAREKET + '20.12.2026,Aidat hesabı,Gider,Su,Fatura,"100"\n'
        d = build.parse_hareketler(h, dt.date(2026, 12, 20))
        # 21.11.2026 öncesi hareketler son 30 güne girmez
        self.assertEqual([t["date"] for t in d["recent"]], ["2026-12-20"])
        self.assertEqual(d["recent_since"], "2026-11-21")
        self.assertEqual(d["cats_period"], {"from": "2026-11-01", "to": "2026-12-20", "out_total": 2600.5})
        self.assertEqual(sum(v for _, v in d["cats_out"]), 2600.5)

    def test_tadilat_only_from_tadilat_account(self):
        # Aidat hesabındaki "Tadilat" kategorili kalemler tadilat fonu kutusuna girmez
        h = HAREKET + '13.11.2026,Aidat hesabı,Gider,Tadilat (ortak alan fayans),Fayans,"74.000"\n'
        d = build.parse_hareketler(h)
        self.assertEqual(d["tadilat"], {"in": 5000, "out": 0})
        self.assertIn(["Tadilat (ortak alan fayans)", 74000], d["cats_out"])
        h2 = HAREKET.replace("Tadilat hesabı", "Aidat hesabı")
        self.assertEqual(build.parse_hareketler(h2)["tadilat"], {"in": 0, "out": 0})

    def test_usd_account(self):
        h = HAREKET + '12.12.2026,Döviz hesabı (USD),Açılış,Devir,Dönem başı bakiye,"1.746,00"\n'
        d = build.parse_hareketler(h)
        bal = {b["account"]: b for b in d["balances"]}
        self.assertEqual(bal["Döviz hesabı (USD)"]["currency"], "USD")
        self.assertEqual(bal["Döviz hesabı (USD)"]["balance"], 1746)
        self.assertEqual(bal["Aidat hesabı"]["currency"], "TL")
        # USD hareketleri TL aylık toplamlarına karışmaz
        self.assertEqual(sum(m["in"] for m in d["monthly"]), 1300 + 5000)
        fx = build.parse_tcmb(TCMB)
        self.assertEqual(fx["date"], "2026-12-12")
        self.assertEqual(fx["rates"]["USD"], 42.5)
        self.assertEqual(fx["rates"]["JPY"], 0.28)
        build.apply_fx(d, fx)
        self.assertEqual(bal["Döviz hesabı (USD)"]["tl_equiv"], 74205)
        self.assertEqual(d["fx"]["rates"], {"USD": 42.5})
        self.assertAlmostEqual(d["total_tl"], 10000 + 1300 - 2500.5 + 5000 + 74205)

    def test_usd_without_rate(self):
        d = build.parse_hareketler('Tarih,Hesap,Tür,Kategori,Açıklama,Tutar\n12.12.2026,Döviz hesabı (USD),Açılış,Devir,,"1.746"\n')
        build.apply_fx(d, None)
        self.assertNotIn("tl_equiv", d["balances"][0])
        self.assertIsNone(d["fx"])
        self.assertIsNone(d["total_tl"])
        self.assertIsNone(build.fetch_tcmb(dt.date(2026, 12, 13), "/olmayan/dosya.xml"))

    def test_tcmb_previous_business_day_and_cache(self):
        import tempfile
        calls = []
        def fake(url):
            calls.append(url)
            if url.endswith("/11122026.xml"):
                return None  # tatil gibi: bülten yok
            return TCMB.replace("12.12.2026", "10.12.2026")
        with tempfile.TemporaryDirectory() as tmp:
            # Pazar 13.12 -> Cuma 11.12 (yok) -> Perşembe 10.12
            fx = build.fetch_tcmb(dt.date(2026, 12, 13), cache_dir=tmp, download=fake)
            self.assertEqual(fx["date"], "2026-12-10")
            self.assertEqual(calls, ["https://www.tcmb.gov.tr/kurlar/202612/11122026.xml",
                                     "https://www.tcmb.gov.tr/kurlar/202612/10122026.xml"])
            # Aynı gün ikinci derleme: tamamen önbellekten, TCMB'ye hiç gidilmez
            calls.clear()
            self.assertEqual(build.fetch_tcmb(dt.date(2026, 12, 13), cache_dir=tmp, download=fake)["date"], "2026-12-10")
            self.assertEqual(calls, [])
            # Ertesi gün TCMB'ye ulaşılamazsa saklanan son kur kullanılır
            def down(url): raise OSError("ağ yok")
            self.assertEqual(build.fetch_tcmb(dt.date(2026, 12, 15), cache_dir=tmp, download=down)["date"], "2026-12-10")
        # Pazartesi -> Cuma
        self.assertEqual(next(build.previous_business_days(dt.date(2026, 12, 14))), dt.date(2026, 12, 11))

    def test_guard(self):
        with self.assertRaises(SystemExit):
            build.kvkk_guard({"x": ["BUĞRA MUSTAFA ÖZSÖKMEN"]}, set())
        build.kvkk_guard({"config": {"a": "AHMET YILMAZ"}, "x": "A12"}, set())

class BankPage(unittest.TestCase):
    def test_balances_only_on_bank_page(self):
        L = build.parse_hareketler(HAREKET)
        data = {"generated_at": "x", "today": "2026-12-12", "sample": False, "config": {}, "dues": {}, "ledger": L, "reports": []}
        home, bank = build.split_bank(data)
        for k in build.BANK_KEYS:
            self.assertNotIn(k, home["ledger"])
        self.assertIn("monthly", home["ledger"])
        self.assertIn("recent", bank["bank"])
        self.assertEqual(bank["page"], "banka")
        self.assertEqual(bank["bank"]["balances"], L["balances"])
        self.assertNotIn("dues", bank)
        self.assertIn("balances", L)  # asıl veri değişmez


if __name__ == "__main__":
    unittest.main()
