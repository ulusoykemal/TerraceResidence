import copy, json, sys, tempfile, unittest
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import reports  # noqa: E402


class T(unittest.TestCase):
    def setUp(self):
        self.r = json.loads((ROOT / "raporlar" / "2026-temmuz-ekim.json").read_text(encoding="utf-8"))

    def test_real_reports_load_and_reconcile(self):
        rs = reports.load_reports()
        self.assertTrue(rs)
        t = next(r for r in rs if r["slug"] == "2026-temmuz-ekim")["_totals"]
        self.assertAlmostEqual(t["income"], 250503.96)
        self.assertAlmostEqual(t["expense"], 355251.80)

    def test_flat_code_blocked(self):
        r = copy.deepcopy(self.r)
        r["evaluation"].append("B37 dairesinin borcu yüksektir.")
        with self.assertRaises(SystemExit):
            reports.kvkk_check(r)

    def test_upper_name_blocked(self):
        r = copy.deepcopy(self.r)
        r["expense_categories"][0]["items"][0][1] = "AHMET YILMAZ ödemesi"
        with self.assertRaises(SystemExit):
            reports.kvkk_check(r)

    def test_block_words_allowed(self):
        reports.kvkk_check(self.r)  # "A ve B blok", "A blok tavan" daire kodu sayılmaz

    def test_mismatch_blocked(self):
        r = copy.deepcopy(self.r)
        r["closing_balance"] += 1
        with self.assertRaises(SystemExit):
            reports.validate(r)

    def test_render(self):
        with tempfile.TemporaryDirectory() as d:
            reports.write_all(reports.load_reports(), Path(d), "Site", "13.12.2026 10:00")
            h = (Path(d) / "raporlar" / "2026-temmuz-ekim.html").read_text(encoding="utf-8")
        self.assertIn("355.251,80 TL", h)
        self.assertIn("30.06.2026", h)
        self.assertIn("Yazdır / PDF indir", h)


class Monthly(unittest.TestCase):
    def test_report_months_and_fx(self):
        r = reports.load_reports()[-1]
        ms = {m["key"]: m for m in reports.monthly(r)}
        self.assertEqual(sorted(ms), ["2026-07", "2026-08", "2026-09", "2026-10"])
        self.assertAlmostEqual(ms["2026-09"]["in"], 74328.96)  # raporla birebir
        self.assertAlmostEqual(ms["2026-09"]["fx"], 19108.96)
        self.assertAlmostEqual(ms["2026-08"]["out"], 178661.06)

    def test_merge_no_double_count(self):
        import build
        csv = ("Tarih,Hesap,Tür,Kategori,Açıklama,Tutar\n"
               "01.11.2026,Aidat hesabı,Açılış,Devir,Devir,\"45.841,38\"\n"
               "05.11.2026,Aidat hesabı,Gelir,Aidat,x,\"1.300\"\n"
               "06.10.2026,Aidat hesabı,Gelir,Döviz bozdurma,x,\"500\"\n"
               "07.10.2026,Aidat hesabı,Gider,Su,x,\"100\"\n")
        L = build.parse_hareketler(csv)
        oct_ = next(m for m in L["monthly"] if m["key"] == "2026-10")
        self.assertEqual((oct_["in"], oct_["fx"], oct_["out"]), (500, 500, 100))
        build.merge_report_months(L, reports.monthly(reports.load_reports()[-1]))
        keys = [m["key"] for m in L["monthly"]]
        self.assertEqual(keys, ["2026-07", "2026-08", "2026-09", "2026-10", "2026-11"])
        oct_ = next(m for m in L["monthly"] if m["key"] == "2026-10")
        self.assertEqual(oct_["source"], "banka")  # banka hareketi olan ay rapordan alınmaz
        self.assertEqual(next(m for m in L["monthly"] if m["key"] == "2026-07")["source"], "rapor")
        bal = {b["account"]: b["balance"] for b in L["balances"]}
        self.assertAlmostEqual(bal["Aidat hesabı"], 45841.38 + 1300 + 500 - 100)  # rapor bakiyeye karışmaz


if __name__ == "__main__":
    unittest.main()
