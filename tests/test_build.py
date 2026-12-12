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

    def test_guard(self):
        with self.assertRaises(SystemExit):
            build.kvkk_guard({"x": ["BUĞRA MUSTAFA ÖZSÖKMEN"]}, set())
        build.kvkk_guard({"config": {"a": "AHMET YILMAZ"}, "x": "A12"}, set())

if __name__ == "__main__":
    unittest.main()
