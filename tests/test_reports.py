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


if __name__ == "__main__":
    unittest.main()
