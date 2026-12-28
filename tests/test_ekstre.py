import sys, unittest
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import ekstre  # noqa: E402

# Kuveyt Türk ekstresinin pdftotext -layout çıktısını taklit eder (isimler uydurma).
EKSTRE = """
                                                    Hesap Bilgileri:                   11112222 - 2
                                                    Döviz Türü ve Hesap Adı:           Türk Lirası –
                                                    Dönem:                             01.12.2026 – 20.12.2026
                                                    Dönem Başı Devreden Bakiye:         1.000,00
HESAP ÖZETİ                                         Dönem Sonu Devreden Bakiye: 5.554,36


             Devir Bakiyesi                                                                          1.000,00


01.12.2026 A00AR01/12/2026124 Tesisat No:1,Kurum Adı:Antalya Su, Su, Fatura Ödeme Talimatı,Ödeme Tipi:Hesap      -95,64   904,36


                                  B9 aralık aidatı - Gönderen:AYŞE ÖRNEK, Alıcı:Site Yönetimi, FAST Para
02.12.2026 A4SOP02/12/20261                                                                         1.300,00   2.204,36
                                  Transferi


                                  A 14 ve B 44 aralık aidatı - Para Transferi, Gönderen: ALİ ÖRNEK ,
17.12.2026 B01DN17/12/2026261                                                                       2.700,00   4.904,36
                                  Alıcı: SİTE YÖNETİMİ, Ödeme Türü: Diğer


                                  havuz kaçak tespiti ve kırım bedeli - Gönderen:SİTE YÖNETİMİ, Alıcı:USTA ÖRNEK
18.12.2026 BVF9G18/12/202699                                                                       -1.000,00   3.904,36
                                  , FAST Para Transferi


                                  Ortak alan temizliği - Gönderen:SİTE YÖNETİMİ, Alıcı:Temizlikçi
19.12.2026 B111119/12/202699                                                                         -350,00   3.554,36
                                  , FAST Para Transferi


19.12.2026 B222219/12/20261       Gönderen:VELİ ÖRNEK, Alıcı:Site Yönetimi, FAST Para Transferi        2.000,00   5.554,36


KUVEYT TÜRK KATILIM BANKASI A.Ş.                                                                  444 0 123
"""

BAS = ["Mesaj ID", "Tarih", "Saat", "Hesap no", "Hesap", "Tür", "Kanal", "Tutar (TL)", "Karşı taraf",
       "Karşı banka", "Banka açıklaması", "Daire", "Kategori", "Sitede görünecek açıklama", "Durum", "E-posta konusu"]


def satir(id_, tarih, tur, tutar, durum="Otomatik"):
    r = [""] * 16
    r[0], r[1], r[3], r[4], r[5], r[7], r[14] = id_, tarih, "11112222-2", "Aidat hesabı", tur, tutar, durum
    return r


HAM = [BAS,
       satir("EKSTRE-ACILIS-11112222-2", "01.12.2026", "Açılış", "1.000,00", "Devir"),
       # Önceki ekstreden: referansın kanal eki farklı/yok
       satir("EKSTRE-A00AR01/12/2026", "01.12.2026", "Gider", "95,64"),
       satir("EKSTRE-A4SOP02/12/20261", "02.12.2026", "Gelir", "1.300,00"),
       # E-postadan gelen ve iki daireye bölünmüş ödeme
       satir("1a282c85e7aa5535", "17.12.2026", "Gelir", "1.350,00"),
       satir("1a282c85e7aa5535-B44", "17.12.2026", "Gelir", "1.350,00"),
       # E-postadan gelen gelir
       satir("1a28ef48ad9ded49", "19.12.2026", "Gelir", "2.000,00"),
       # Hariç tutulan satır hesaba girmez
       satir("x", "19.12.2026", "Gelir", "999,00", "Hariç")]


class T(unittest.TestCase):
    def setUp(self):
        self.eks = ekstre.ekstre_oku(EKSTRE)

    def test_okuma(self):
        e = self.eks
        self.assertEqual(e["hesap"], "11112222-2")
        self.assertEqual(e["doviz"], "TL")
        self.assertEqual(len(e["satirlar"]), 6)
        s = e["satirlar"][3]
        self.assertEqual(s["tutar"], -1000)
        self.assertIn("havuz kaçak tespiti", s["aciklama"])
        self.assertIn("FAST Para Transferi", s["aciklama"])

    def test_bakiye_zinciri_bozuksa_durur(self):
        with self.assertRaises(ValueError):
            ekstre.ekstre_oku(EKSTRE.replace("2.204,36", "2.205,36"))

    def test_karsilastirma(self):
        k = ekstre.karsilastir(self.eks, ekstre.ham_oku(HAM))
        self.assertEqual(k["eslesen"], 4)
        self.assertEqual([s["ref"] for s in k["eksik"]], ["BVF9G18/12/202699", "B111119/12/202699"])
        self.assertEqual(k["fazla"], [])
        self.assertEqual(k["ham_bakiye"], 6904.36)
        self.assertEqual(k["ham_bakiye_sonra"], k["ekstre_bakiye"])
        r1, r2 = k["yeni_satirlar"]
        self.assertEqual(r1[0], "EKSTRE-BVF9G18/12/2026")
        self.assertEqual((r1[5], r1[7], r1[12], r1[14]), ("Gider", "1.000,00", "Havuz onarımı", "Otomatik"))
        self.assertEqual(r1[8], "USTA ÖRNEK")
        self.assertEqual(r1[10], "havuz kaçak tespiti ve kırım bedeli")
        self.assertEqual((r2[12], r2[14]), ("Temizlik", "Otomatik"))
        self.assertEqual(len(r1), 16)

    def test_ekstrede_olmayan_satir_bildirilir(self):
        ham = HAM + [satir("abc", "18.12.2026", "Gelir", "500,00")]
        k = ekstre.karsilastir(self.eks, ekstre.ham_oku(ham))
        self.assertEqual(len(k["fazla"]), 1)
        self.assertEqual(k["fazla"][0]["tutar"], 500)

    def test_gelir_eksikse_kontrol_bekler(self):
        ham = [r for r in HAM if not r[0].startswith("1a28ef")]
        k = ekstre.karsilastir(self.eks, ekstre.ham_oku(ham))
        gelir = [r for r in k["yeni_satirlar"] if r[5] == "Gelir"][0]
        self.assertEqual(gelir[14], "Kontrol bekliyor")
        self.assertEqual(gelir[8], "VELİ ÖRNEK")

    def test_kategori(self):
        self.assertEqual(ekstre.gider_kategorisi("Kurum Adı:CK Akdeniz Elektrik"), "Elektrik")
        self.assertEqual(ekstre.gider_kategorisi("yönetici maaş"), "Yönetici ücreti")
        self.assertEqual(ekstre.gider_kategorisi("asns"), "Asansör")
        self.assertEqual(ekstre.gider_kategorisi("25 kg toz klor"), "Bakım onarım")
        self.assertEqual(ekstre.gider_kategorisi("fayans indirme forklift"), "")

    def test_fatura_epostasi_tekrar_eklenmez(self):
        # 01.12 su faturası ekstreden değil, iki gün önce gelen e-postadan girilmiş
        ham = [r for r in HAM if not r[0].startswith("EKSTRE-A00AR")]
        e = satir("1a2bb06bbb36d160", "29.11.2026", "Gider", "95,64")
        e[10] = "Tesisat No:1,Kurum Adı:Antalya Su,Fatura Ödeme Talimatı (e-posta bildirimi)"
        ham.append(e)
        k = ekstre.karsilastir(self.eks, ekstre.ham_oku(ham))
        self.assertNotIn("A00AR01/12/2026124", [s["ref"] for s in k["eksik"]])
        # başka tesisat ya da başka tutar eşleşmez
        e[10] = "Tesisat No:2,Kurum Adı:Antalya Su"
        k = ekstre.karsilastir(self.eks, ekstre.ham_oku(ham))
        self.assertIn("A00AR01/12/2026124", [s["ref"] for s in k["eksik"]])


if __name__ == "__main__":
    unittest.main()
