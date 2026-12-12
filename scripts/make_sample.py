#!/usr/bin/env python3
"""Deneme için sahte (rastgele) Sunum ve Hareketler CSV'leri üretir. Gerçek veri içermez."""
import csv, random
from pathlib import Path
random.seed(7)
out = Path(__file__).resolve().parent.parent / "sample"
out.mkdir(exist_ok=True)
aylar = ["Temmuz 2026","Ağustos 2026","Eylül 2026","Ekim 2026","Kasım 2026","Aralık 2026",
         "OCAK 2027","ŞUBAT 2027","MART 2027","NİSAN 2027","MAYIS 2027","HAZİRAN 2027"]
hdr = ["", "19 Temmuz 2026 öncesinden güncel aidat bakiyesi", "Tadilat planı borcu"] + \
      [f"{a} GÜNCEL BORÇ" for a in aylar] + ["Fazladan yapılan ödeme tutarı", "İŞLEM NOTLARI"]
due_late = [1625,1560,1495,1430,1365]
def fmt(n): return f"{n:,}".replace(",", ".")
rows = [hdr]
for code in [f"A{i}" for i in range(1,15)] + [f"B{i}" for i in range(1,49)]:
    r = [code, random.choice(["0"]*8+["81","50","1.706"]), random.choice(["0"]*12+["980"])]
    late = random.random() < 0.15
    for i in range(12):
        if i < 5:
            r.append(fmt(due_late[i]) if (late or random.random()<0.08) else "ödendi")
        else:
            r.append("ödendi" if (i==5 and random.random()<0.35) or (i==6 and random.random()<0.15) else "1.300")
    r += ["", ""]
    rows.append(r)
rows += [[], ["", "", "Son güncelleme: ", "", "12.12.2026 00:14:43"]]
with open(out/"sunum.csv", "w", newline="", encoding="utf-8") as f: csv.writer(f).writerows(rows)

tx = [["Tarih","Hesap","Tür","Kategori","Açıklama","Tutar"],
      ["19.07.2026","Aidat hesabı","Açılış","Devir","Önceki dönemden devir","142.500"],
      ["19.07.2026","Tadilat hesabı","Açılış","Tadilat","Önceki dönemden devir","64.000"]]
for m in range(7,13):
    mm = f"{m:02d}"
    tx.append([f"05.{mm}.2026","Aidat hesabı","Gelir","Aidat","Aylık aidat tahsilatı", fmt(random.randint(52,62)*1300)])
    tx.append([f"10.{mm}.2026","Aidat hesabı","Gider","Elektrik","Ortak alan elektriği", fmt(random.randint(4,12)*1000)])
    tx.append([f"10.{mm}.2026","Aidat hesabı","Gider","Su","Ortak alan suyu", fmt(random.randint(2,9)*1000)])
    tx.append([f"12.{mm}.2026","Aidat hesabı","Gider","Asansör bakımı","Aylık bakım","3.500"])
    tx.append([f"15.{mm}.2026","Aidat hesabı","Gider","Temizlik","Aylık temizlik","8.000"])
    tx.append([f"28.{mm}.2026","Aidat hesabı","Gider","Yönetim ücreti","Yönetim heyeti","6.667"])
    if m in (7,8): tx.append([f"20.{mm}.2026","Aidat hesabı","Gider","Havuz","Havuz bakım ve kimyasal", fmt(random.randint(10,18)*1000)])
    if m in (8,9,10): tx.append([f"03.{mm}.2026","Tadilat hesabı","Gelir","Tadilat","Tadilat bedeli tahsilatı", fmt(random.randint(10,25)*1000)])
    if m in (9,11): tx.append([f"22.{mm}.2026","Tadilat hesabı","Gider","Tadilat","Çatı izolasyonu hakediş", fmt(random.randint(30,45)*1000)])
tx.append(["11.12.2026","Aidat hesabı","Gelir","Aidat","AHMET YILMAZ","1.300"])  # KVKK filtresi testi
with open(out/"hareketler.csv", "w", newline="", encoding="utf-8") as f: csv.writer(f).writerows(tx)
print("sample/ yazıldı")
