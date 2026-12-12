#!/usr/bin/env python3
"""ESTÜ Menü toplayıcı, HTML/PDF ayrıştırıcı, önbellek ve ICS birim testleri.

Harici PDF ikilisi gerektirmez; saf metin/HTML fixture'larıyla milisaniyeler içinde çalışır.
"""

from __future__ import annotations

import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import collect_menu as cm  # noqa: E402


SAMPLE_CLUB_HTML = """
<div class="ak-page ak-p-menu">
  <div class="ak-lift">
    <div class="ak-card">
      <div class="ak-head">
        <div><p class="ak-kicker">Haftalık Menü</p><h2>7 – 11 Aralık 2026</h2></div>
        <a class="ak-link" href="/Uploads/saglikkulturspor/files/Haftalik-Menu-2026-12-07.pdf">Haftalık menü (PDF) →</a>
      </div>
      <div class="ak-week">
        <div class="ak-day">
          <h3><span>Pazartesi</span><span class="ak-date">7 Aralık</span></h3>
          <ul>
            <li><span class="ak-name">Kıymalı Arpa Şehriye Çorbası</span><span class="ak-kcal">210 kcal</span><span class="ak-price">115 ₺</span></li>
            <li><span class="ak-name">Izgara Antrikot</span><span class="ak-kcal">560 kcal</span><span class="ak-price">450 ₺</span></li>
          </ul>
        </div>
        <div class="ak-day">
          <h3><span>Cuma</span><span class="ak-date">11 Aralık</span></h3>
          <ul>
            <li><span class="ak-name">Güveç Çorbası</span><span class="ak-kcal">200 kcal</span><span class="ak-price">115 ₺</span></li>
            <li><span class="ak-name">Erişte (Cevizli)</span><span class="ak-kcal">450 kcal</span><span class="ak-price">100 ₺</span></li>
          </ul>
        </div>
      </div>
    </div>
  </div>
</div>
""".encode("utf-8")


SAMPLE_CLUB_CROSS_YEAR_HTML = """
<div class="ak-page ak-p-menu">
  <div class="ak-head"><h2>29 Aralık – 2 Ocak 2027</h2></div>
  <div class="ak-week">
    <div class="ak-day">
      <h3><span>Salı</span><span class="ak-date">29 Aralık</span></h3>
      <ul><li><span class="ak-name">Mercimek Çorbası</span><span class="ak-price">90 ₺</span></li></ul>
    </div>
    <div class="ak-day">
      <h3><span>Cumartesi</span><span class="ak-date">2 Ocak</span></h3>
      <ul><li><span class="ak-name">Izgara Köfte</span><span class="ak-price">260 ₺</span></li></ul>
    </div>
  </div>
</div>
""".encode("utf-8")


SAMPLE_YEMEKHANE_HTML = """
<div class="estu-appearance-custom">
  <p><strong>AKADEMİK KULÜP Dahili - 7217</strong></p>
  <div class="menu-item">
    <a href="/Uploads/saglikkulturspor/files/Haftalik-Menu-2026-11-09(3).pdf"><strong>Haftalık Yemek Menüsü (23.02.2026)</strong></a>
  </div>
  <div class="yemekhane-bolumu">
    <div class="baslik-satiri"><strong><span class="baslik">YEMEKHANE</span></strong></div>
    <div class="menu-item">
      <a href="/Uploads/saglikkulturspor/files/ARALIK%2026%20MEN%c3%9c.pdf"><strong>Yemek Menüsü (Aralık-2026)</strong></a>
    </div>
    <div class="menu-item">
      <a href="/Uploads/saglikkulturspor/files/N%C4%B0SAN%2026%20MEN%C3%9C.pdf"><strong>Yemek Menüsü (NİSAN 2026)</strong></a>
    </div>
    <div class="menu-item">
      <a href="https://yemekhane.eskisehir.edu.tr/User/Login"><strong>Rezervasyon İşlemleri</strong></a>
    </div>
  </div>
</div>
""".encode("utf-8")


SAMPLE_MONTHLY_LAYOUT = [
    "                                                    ARALIK 2026 GENEL YEMEK MENÜSÜ",
    "                                       01.12.2026 Salı   Miktar  Kalori        02.12.2026 Çarşamba   Miktar  Kalori        04.12.2026 Cuma     Miktar      Kalori",
    "                           YAYLA ÇORBA                  200 gr.  190    DOMATES ÇORBA               200 gr.  220    MERCİMEK ÇORBA            200 gr.      225",
    "                           FIRINDA TAVUK+SEBZE GARN.    200 gr.  300    ETLİ BAMYA YEMEĞİ           200 gr.  320    FIRINDA BALIK+ROKA        120gr+Garn.  300",
    "                           ZY. BROKOLİ*                 180 gr.  255    MADEN SUYU                  200 ml.   -     ETSİZ KAPUSKA*            200 gr.      250",
    "*ETSİZ",
    "İlgili menü, Türk Gıda Mevzuatı hükümlerine uygun olarak tarafımca hazırlanmış, onayınıza sunulmuştur.",
]

SAMPLE_WEEKLY_LAYOUT = [
    "     10.08.2026 Pazartesi          11.08.2026 Salı               12.08.2026 Çarşamba",
    "SOĞUK AYRAN AŞI 180 kcal 90 ₺   MERCİMEK ÇORBA 200 kcal 90 ₺   DOMATES ÇORBA 190 kcal 90 ₺",
    "ÇORBASI",
    "AKÇAABAT KÖFTE 420 kcal 260 ₺   TAVUK SOTE 380 kcal 250 ₺      ERİŞTE 350 kcal 100 ₺",
    "SERVİS SAATİMİZ 12.00 - 14.00",
]


class CollectorTests(unittest.TestCase):
    def test_akademik_kulup_html_parser(self) -> None:
        days, heading, pdf_url = cm.parse_akademik_kulup_html(
            SAMPLE_CLUB_HTML, cm.CLUB_PAGE_URL, 2026
        )
        self.assertEqual(heading, "7 – 11 Aralık 2026")
        self.assertEqual(
            pdf_url,
            "https://saglikkulturspor.eskisehir.edu.tr/Uploads/saglikkulturspor/files/Haftalik-Menu-2026-12-07.pdf",
        )
        self.assertIn("2026-12-07", days)
        self.assertEqual(
            days["2026-12-07"]["items"],
            ["Kıymalı Arpa Şehriye Çorbası", "Izgara Antrikot"],
        )
        self.assertEqual(
            days["2026-12-07"]["priced"],
            ["Kıymalı Arpa Şehriye Çorbası — 115 ₺", "Izgara Antrikot — 450 ₺"],
        )
        self.assertEqual(days["2026-12-11"]["prices"]["Erişte (Cevizli)"], "100 ₺")

    def test_akademik_kulup_cross_year_boundary(self) -> None:
        days, _, _ = cm.parse_akademik_kulup_html(
            SAMPLE_CLUB_CROSS_YEAR_HTML, cm.CLUB_PAGE_URL, 2026
        )
        self.assertIn("2026-12-29", days)
        self.assertIn("2027-01-02", days)

    def test_monthly_pdf_selection_and_turkish_case(self) -> None:
        links = cm.extract_pdf_links(SAMPLE_YEMEKHANE_HTML, cm.MAIN_PAGE_URL)
        self.assertEqual(len(links), 3)

        dec_link = cm.select_monthly_pdf(links, datetime(2026, 12, 11, tzinfo=cm.TIMEZONE))
        self.assertIsNotNone(dec_link)
        assert dec_link is not None
        self.assertTrue(dec_link.in_yemekhane_section)
        self.assertIn("ARALIK%2026", dec_link.url)

        apr_link = cm.select_monthly_pdf(links, datetime(2026, 4, 15, tzinfo=cm.TIMEZONE))
        self.assertIsNotNone(apr_link)
        assert apr_link is not None
        self.assertIn("N%C4%B0SAN", apr_link.url)

    def test_monthly_layout_edge_cases(self) -> None:
        parsed = cm.extract_grid_items_from_lines(SAMPLE_MONTHLY_LAYOUT, "monthly")
        self.assertEqual(
            parsed["2026-12-04"]["items"],
            ["MERCİMEK ÇORBA", "FIRINDA BALIK+ROKA", "ETSİZ KAPUSKA*"],
        )
        self.assertIn("MADEN SUYU", parsed["2026-12-02"]["items"])
        for entry in parsed.values():
            for item in entry["items"]:
                self.assertNotIn("ETSİZ", item) if item == "*ETSİZ" else None
                self.assertNotIn("Gıda Mevzuatı", item)

    def test_weekly_layout_continuation_and_price(self) -> None:
        parsed = cm.extract_grid_items_from_lines(SAMPLE_WEEKLY_LAYOUT, "weekly")
        self.assertEqual(
            parsed["2026-08-10"]["items"],
            ["SOĞUK AYRAN AŞI ÇORBASI", "AKÇAABAT KÖFTE"],
        )
        self.assertEqual(
            parsed["2026-08-10"]["prices"]["SOĞUK AYRAN AŞI ÇORBASI"],
            "90 ₺",
        )

    def test_self_healing_and_holiday_handling(self) -> None:
        cal = {
            "schemaVersion": 2,
            "updatedAt": None,
            "monthsLoaded": ["2026-12"],
            "clubWeeksLoaded": ["2026-12-07"],
            "sources": {},
            "days": {
                "2026-12-07": {
                    "date": "07.12.2026",
                    "anaYemekhane": ["TARHANA ÇORBA"],
                    "akademikKulup": ["Izgara Antrikot"],
                }
            },
        }
        # Ay ve hafta yüklüyse, kayıt olmayan gün tatil kabul edilir ve 0 ESTÜ isteği yapılır.
        holiday_target = datetime(2026, 12, 9, tzinfo=cm.TIMEZONE)
        self.assertEqual(cm.decide_refresh_sources(cal, holiday_target, "auto"), set())
        out = cm.build_menu_output(holiday_target, cal, {}, [], "2026-12-09T08:17:00+03:00")
        self.assertEqual(out["status"], "not_published")
        self.assertIn("resmi tatil", out["message"])
        self.assertEqual(out["retrySchedule"], [])

        # Yeni hafta yüklü değilse Salı günü bile club otomatik yenilenir (self-healing).
        next_tuesday = datetime(2026, 12, 15, tzinfo=cm.TIMEZONE)
        self.assertEqual(cm.decide_refresh_sources(cal, next_tuesday, "auto"), {"club"})

        # Yeni ay yüklü değilse hem main hem club yenilenir.
        next_month = datetime(2027, 1, 4, tzinfo=cm.TIMEZONE)
        self.assertEqual(cm.decide_refresh_sources(cal, next_month, "auto"), {"main", "club"})

        # Hafta sonu asla yenileme yapılmaz.
        sat = datetime(2026, 12, 12, tzinfo=cm.TIMEZONE)
        self.assertEqual(cm.decide_refresh_sources(cal, sat, "auto"), set())

    def test_ics_feed_and_line_folding(self) -> None:
        cal = {
            "days": {
                "2026-12-11": {
                    "date": "11.12.2026",
                    "anaYemekhane": ["TOYGA ÇORBA", "KIYMALI KARNABAHAR GRATEN, ÖZEL SOSLU"],
                    "akademikKulup": ["Güveç Çorbası"],
                    "akademikKulupFiyatli": ["Güveç Çorbası — 115 ₺"],
                }
            }
        }
        ics = cm.build_ics_feed(cal)
        self.assertTrue(ics.startswith("BEGIN:VCALENDAR\r\n"))
        self.assertIn("DTSTART:20261211T083000Z\r\n", ics)
        self.assertIn("DTEND:20261211T110000Z\r\n", ics)
        self.assertIn("UID:estu-menu-2026-12-11@beytullahgol.github.io\r\n", ics)
        for line in ics.split("\r\n"):
            self.assertLessEqual(len(line.encode("utf-8")), 75)

    def test_semantic_diff_ignores_generated_at(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "menu.json"
            payload1 = {"status": "ok", "anaYemekhane": ["Çorba"], "generatedAt": "2026-12-11T08:00:00+03:00"}
            payload2 = {"status": "ok", "anaYemekhane": ["Çorba"], "generatedAt": "2026-12-11T09:00:00+03:00"}
            payload3 = {"status": "ok", "anaYemekhane": ["Pilav"], "generatedAt": "2026-12-11T10:00:00+03:00"}
            self.assertTrue(cm.write_json_if_changed(p, payload1, {"generatedAt"}))
            self.assertFalse(cm.write_json_if_changed(p, payload2, {"generatedAt"}))
            self.assertTrue(cm.write_json_if_changed(p, payload3, {"generatedAt"}))

    def test_shortcut_text_generation(self) -> None:
        cal = {
            "monthsLoaded": ["2026-12"],
            "clubWeeksLoaded": ["2026-12-07"],
            "days": {
                "2026-12-11": {
                    "date": "11.12.2026",
                    "anaYemekhane": ["TOYGA ÇORBA"],
                    "akademikKulup": ["Güveç Çorbası"],
                    "akademikKulupFiyatli": ["Güveç Çorbası — 115 ₺"],
                },
                "2026-12-14": {
                    "date": "14.12.2026",
                    "anaYemekhane": ["MISIR ÇORBA"],
                    "akademikKulup": [],
                },
            },
        }
        cm.populate_calendar_shortcut_texts(cal)
        self.assertIn("11.12.2026 Cuma", cal["days"]["2026-12-11"]["shortcutText"])
        self.assertIn("Güveç Çorbası — 115 ₺", cal["days"]["2026-12-11"]["shortcutText"])
        self.assertNotIn("115 ₺", cal["days"]["2026-12-11"]["shortcutTextSade"])
        self.assertIn("Henüz yayımlanmadı", cal["days"]["2026-12-14"]["shortcutText"])

        weekend = cm.build_menu_output(
            datetime(2026, 12, 12, tzinfo=cm.TIMEZONE), cal, {}, [], "2026-12-12T08:17:00+03:00"
        )
        self.assertIn("hafta sonu", weekend["shortcutText"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
