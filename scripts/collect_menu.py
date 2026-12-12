#!/usr/bin/env python3
"""ESTÜ yemekhane menülerini toplayıp JSON ve iCalendar çıktıları üretir.

Betik yalnızca Python standart kütüphanesini kullanır:
- Akademik Kulüp: `akademik-kulup` sayfasındaki statik HTML kartlarını doğrudan
  ayrıştırır (yemek adı + fiyat); HTML yapısı değişirse aynı sayfadaki haftalık
  PDF bağlantısına otomatik fallback yapar.
- Ana Yemekhane: `yemekhaneler` sayfasındaki `.yemekhane-bolumu` PDF bağlantısını
  bulup `pdftotext -layout` ile tüm ayın günlerini tek seferde ayrıştırır.
- Takvim Önbelleği (`data/calendar.json`): Ayrıştırılan tüm günler tarih anahtarıyla
  saklanır. Mevcut ay/hafta zaten yüklüyse ESTÜ sunucularına hiç istek atılmaz.
- Geriye Dönük Uyumluluk: `data/menu.json` mevcut iOS Kestirmeleriyle uyumlu
  kalır; ek olarak opsiyonel fiyatlı liste ve `site/estu-menu.ics` üretilir.
"""

from __future__ import annotations

import argparse
import hashlib
import html as html_lib
import json
import os
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Iterable
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urljoin, urlparse
from urllib.request import Request, urlopen
from zoneinfo import ZoneInfo

ESTU_HOST = "saglikkulturspor.eskisehir.edu.tr"
ESTU_BASE = f"https://{ESTU_HOST}"
MAIN_PAGE_URL = f"{ESTU_BASE}/tr/Icerik/Detay/yemekhaneler"
CLUB_PAGE_URL = f"{ESTU_BASE}/tr/Icerik/Detay/akademik-kulup"
CLUB_PAGE_PUBLIC_URL = f"{CLUB_PAGE_URL}#akp-menu"
SITE_PUBLIC_URL = "https://beytullahgol.github.io/estu-menu/"

TIMEZONE = ZoneInfo("Europe/Istanbul")
USER_AGENT = "ESTU-menu-github-actions/2.0 (+https://github.com/beytullahgol/estu-menu)"

MONTH_NAMES: dict[int, tuple[str, ...]] = {
    1: ("ocak",),
    2: ("şubat", "subat"),
    3: ("mart",),
    4: ("nisan",),
    5: ("mayıs", "mayis"),
    6: ("haziran",),
    7: ("temmuz",),
    8: ("ağustos", "agustos"),
    9: ("eylül", "eylul"),
    10: ("ekim",),
    11: ("kasım", "kasim"),
    12: ("aralık", "aralik"),
}

MONTH_NAME_TO_NUM: dict[str, int] = {
    variant: num for num, variants in MONTH_NAMES.items() for variant in variants
}

DATE_RE = re.compile(r"(?<!\d)(\d{1,2})\.(\d{1,2})\.(\d{4})(?!\d)")
YEAR_RE = re.compile(r"\b(20\d{2})\b")
DAY_MONTH_RE = re.compile(r"(\d{1,2})\s+([A-Za-zÇĞİÖŞÜçğıöşü]+)")

MONTHLY_RECORD_RE = re.compile(
    r"(\S.*?)\s+\d+(?:[.,]\d+)?\s*(?:gr\.?|ml\.?)(?:\s*\+\s*garn\.?)?\s+(?:\d+(?:[.,]\d+)?|-)",
    re.IGNORECASE,
)
WEEKLY_RECORD_RE = re.compile(
    r"(\S.*?)\s+\d+(?:[.,]\d+)?\s*kcal\s+(\d+(?:[.,]\d+)?\s*(?:₺|TL))",
    re.IGNORECASE,
)

CONTINUATION_SUFFIXES = (
    "çorbası",
    "çorbasi",
    "çorba",
    "pilavı",
    "pilavi",
    "yemeği",
    "yemegi",
    "tatlısı",
    "tatlisi",
    "kebabı",
    "kebabi",
    "böreği",
    "boregi",
    "makarna",
    "salata",
    "salatası",
    "salatasi",
    "graten",
    "kavurma",
    "oturtma",
    "helvası",
    "helvasi",
    "sote",
    "köfte",
    "kofte",
    "dolma",
    "dolması",
    "dolmasi",
)

HEADER_NOISE_RE = re.compile(
    r"SERVİS SAATİ|MİKTAR|KALORİ|TARİHLİ HAFTALIK MENÜ|GENEL YEMEK MENÜSÜ|"
    r"PAZARTESİ|SALI|ÇARŞAMBA|PERŞEMBE|CUMA|CUMARTESİ|PAZAR|"
    r"TÜRK GIDA MEVZUATI|ONAYINIZA SUNULMUŞTUR|^\*?ETSİZ$",
    re.IGNORECASE,
)

RETRY_SCHEDULE = ["08:15", "09:17", "11:17", "13:17", "15:17"]


@dataclass
class Link:
    url: str
    label: str
    in_yemekhane_section: bool = False


@dataclass
class FetchResult:
    body: bytes | None
    final_url: str
    not_modified: bool
    etag: str | None
    last_modified: str | None


def tr_lower(value: str) -> str:
    """Türkçe büyük/küçük harf dönüşümünü doğru yapar (I->ı, İ->i)."""
    return value.replace("İ", "i").replace("I", "ı").lower()


def tr_ascii_fold(value: str) -> str:
    folded = tr_lower(value)
    return folded.translate(str.maketrans("çğıöşü", "cgiosu"))


def normalize_spaces(value: str) -> str:
    value = html_lib.unescape(value).replace("\xa0", " ")
    value = value.replace("\r", " ").replace("\n", " ").replace("\t", " ")
    return re.sub(r"\s+", " ", value).strip()


def is_allowed_estu_url(url: str) -> bool:
    parsed = urlparse(url)
    return parsed.scheme == "https" and (parsed.hostname or "").lower() == ESTU_HOST


def resolve_estu_url(href: str, page_url: str) -> str | None:
    href = html_lib.unescape(href.strip())
    if not href:
        return None
    resolved = urljoin(page_url, href)
    return resolved if is_allowed_estu_url(resolved) else None


def remove_duplicate_items(items: Iterable[str]) -> list[str]:
    output: list[str] = []
    seen: set[str] = set()
    for item in items:
        cleaned = normalize_spaces(item)
        if not cleaned:
            continue
        key = tr_lower(cleaned)
        if key in seen:
            continue
        seen.add(key)
        output.append(cleaned)
    return output


class ScopedAnchorParser(HTMLParser):
    """HTML sayfasındaki bağlantıları `.yemekhane-bolumu` bağlamıyla birlikte toplar."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.links: list[tuple[str, str, bool]] = []
        self._current_href: str | None = None
        self._current_text: list[str] = []
        self._current_in_yemekhane = False
        self._yemekhane_depth = 0
        self._tag_stack: list[tuple[str, bool]] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag_l = tag.lower()
        attr_map = dict(attrs)
        classes = set((attr_map.get("class") or "").split())
        entered = "yemekhane-bolumu" in classes
        if entered:
            self._yemekhane_depth += 1
        if tag_l not in {"br", "hr", "img", "input", "meta", "link"}:
            self._tag_stack.append((tag_l, entered))

        if tag_l == "a" and self._current_href is None:
            self._current_href = attr_map.get("href") or ""
            self._current_text = []
            self._current_in_yemekhane = self._yemekhane_depth > 0

    def handle_data(self, data: str) -> None:
        if self._current_href is not None:
            self._current_text.append(data)

    def handle_endtag(self, tag: str) -> None:
        tag_l = tag.lower()
        if tag_l == "a" and self._current_href is not None:
            self.links.append(
                (self._current_href, " ".join(self._current_text), self._current_in_yemekhane)
            )
            self._current_href = None
            self._current_text = []
            self._current_in_yemekhane = False

        for idx in range(len(self._tag_stack) - 1, -1, -1):
            open_tag, entered = self._tag_stack[idx]
            if open_tag == tag_l:
                for _, was_entered in self._tag_stack[idx:]:
                    if was_entered:
                        self._yemekhane_depth = max(0, self._yemekhane_depth - 1)
                del self._tag_stack[idx:]
                break


class AkademikKulupHTMLParser(HTMLParser):
    """`akademik-kulup` sayfasındaki `.ak-week` haftalık menüsünü ayrıştırır."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.week_heading: str = ""
        self.pdf_hrefs: list[str] = []
        self.days: list[dict[str, Any]] = []

        self._stack: list[tuple[str, set[str]]] = []
        self._in_ak_head = False
        self._in_ak_head_h2 = False
        self._head_h2_buf: list[str] = []

        self._in_ak_week = False
        self._current_day: dict[str, Any] | None = None
        self._capture_field: str | None = None
        self._capture_buf: list[str] = []
        self._current_item: dict[str, str] | None = None

    def _has_ancestor_class(self, class_name: str) -> bool:
        return any(class_name in classes for _, classes in self._stack)

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        tag_l = tag.lower()
        attr_map = dict(attrs)
        classes = set((attr_map.get("class") or "").split())

        if tag_l == "a":
            href = (attr_map.get("href") or "").strip()
            if href and re.search(r"\.pdf(?:[?#]|$)", href, re.IGNORECASE):
                if "ak-link" in classes or "ak-btn" in classes or self._has_ancestor_class("ak-p-menu"):
                    self.pdf_hrefs.append(href)

        if tag_l not in {"br", "hr", "img", "input", "meta", "link"}:
            self._stack.append((tag_l, classes))

        if "ak-head" in classes:
            self._in_ak_head = True
        if self._in_ak_head and tag_l == "h2":
            self._in_ak_head_h2 = True
            self._head_h2_buf = []

        if "ak-week" in classes:
            self._in_ak_week = True
        if self._in_ak_week and "ak-day" in classes:
            self._current_day = {"dateText": "", "items": []}
        if self._current_day is not None:
            if "ak-date" in classes:
                self._capture_field = "date"
                self._capture_buf = []
            elif tag_l == "li":
                self._current_item = {"name": "", "price": ""}
            elif self._current_item is not None:
                if "ak-name" in classes:
                    self._capture_field = "name"
                    self._capture_buf = []
                elif "ak-price" in classes:
                    self._capture_field = "price"
                    self._capture_buf = []

    def handle_data(self, data: str) -> None:
        if self._in_ak_head_h2:
            self._head_h2_buf.append(data)
        if self._capture_field is not None:
            self._capture_buf.append(data)

    def handle_endtag(self, tag: str) -> None:
        tag_l = tag.lower()

        if self._in_ak_head_h2 and tag_l == "h2":
            heading = normalize_spaces("".join(self._head_h2_buf))
            if heading and not self.week_heading:
                self.week_heading = heading
            self._in_ak_head_h2 = False

        if self._capture_field is not None and tag_l in {"span", "div", "p", "h3"}:
            text = normalize_spaces("".join(self._capture_buf))
            if self._capture_field == "date" and self._current_day is not None:
                self._current_day["dateText"] = text
            elif self._capture_field == "name" and self._current_item is not None:
                self._current_item["name"] = text
            elif self._capture_field == "price" and self._current_item is not None:
                self._current_item["price"] = text
            self._capture_field = None
            self._capture_buf = []

        if tag_l == "li" and self._current_item is not None and self._current_day is not None:
            if self._current_item["name"]:
                self._current_day["items"].append(self._current_item)
            self._current_item = None

        popped_classes: set[str] = set()
        for idx in range(len(self._stack) - 1, -1, -1):
            if self._stack[idx][0] == tag_l:
                for _, cls in self._stack[idx:]:
                    popped_classes |= cls
                del self._stack[idx:]
                break

        if "ak-head" in popped_classes:
            self._in_ak_head = False
        if "ak-day" in popped_classes and self._current_day is not None:
            if self._current_day["dateText"] and self._current_day["items"]:
                self.days.append(self._current_day)
            self._current_day = None
        if "ak-week" in popped_classes:
            self._in_ak_week = False


def extract_pdf_links(page_html: bytes, page_url: str) -> list[Link]:
    parser = ScopedAnchorParser()
    parser.feed(page_html.decode("utf-8", errors="replace"))
    links: list[Link] = []
    for href, label, in_yemekhane in parser.links:
        url = resolve_estu_url(href, page_url)
        if url is None or re.search(r"\.pdf(?:[?#]|$)", url, re.IGNORECASE) is None:
            continue
        links.append(
            Link(
                url=url,
                label=normalize_spaces(label),
                in_yemekhane_section=in_yemekhane,
            )
        )
    return links


def _matches_month_year(text: str, month_variants: tuple[str, ...], year: int) -> bool:
    folded = tr_lower(text)
    ascii_folded = tr_ascii_fold(text)
    year_full = str(year)
    year_short = year_full[-2:]
    for variant in month_variants:
        for candidate in (folded, ascii_folded):
            pattern = rf"\b{re.escape(variant)}[\s._-]*({year_full}|{year_short})\b"
            if re.search(pattern, candidate):
                return True
    return False


def select_monthly_pdf(links: Iterable[Link], target: datetime) -> Link | None:
    """Ana yemekhane aylık PDF bağlantısını seçer (`.yemekhane-bolumu` öncelikli)."""
    month_variants = MONTH_NAMES[target.month]
    link_list = list(links)
    # `.yemekhane-bolumu` içindeki bağlantıları önce değerlendir.
    ordered = sorted(link_list, key=lambda item: (not item.in_yemekhane_section,))

    fallback: Link | None = None
    for link in ordered:
        decoded_url = unquote(link.url)
        label_folded = tr_lower(link.label)
        url_folded = tr_lower(decoded_url)
        is_academic = "akademik" in label_folded or "akademik" in url_folded
        is_weekly = (
            "haftalık" in label_folded
            or "haftalik" in label_folded
            or "haftalik" in url_folded
            or "haftalık" in url_folded
        )
        has_menu_marker = (
            link.in_yemekhane_section
            or "yemek menüsü" in label_folded
            or "yemek menusu" in label_folded
            or "menü" in url_folded
            or "menu" in url_folded
        )
        if is_academic or is_weekly or not has_menu_marker:
            continue
        if fallback is None:
            fallback = link
        if _matches_month_year(link.label, month_variants, target.year) or _matches_month_year(
            decoded_url, month_variants, target.year
        ):
            return link
    return fallback


def select_weekly_pdf(links: Iterable[Link]) -> Link | None:
    for link in links:
        label_folded = tr_lower(link.label)
        url_folded = tr_lower(unquote(link.url))
        if (
            "haftalık" in label_folded
            or "haftalik" in label_folded
            or "haftalik" in url_folded
            or "haftalık" in url_folded
        ):
            return link
    return None


def parse_akademik_kulup_html(
    page_html: bytes,
    page_url: str,
    fallback_year: int,
) -> tuple[dict[str, dict[str, Any]], str, str | None]:
    """Akademik Kulüp sayfasından haftalık gün menülerini (ad + fiyat) çıkarır.

    Dönüş: (days_by_iso, week_heading, pdf_url_or_none)
    """
    parser = AkademikKulupHTMLParser()
    parser.feed(page_html.decode("utf-8", errors="replace"))

    pdf_url: str | None = None
    for href in parser.pdf_hrefs:
        resolved = resolve_estu_url(href, page_url)
        if resolved:
            pdf_url = resolved
            break

    heading_years = [int(y) for y in YEAR_RE.findall(parser.week_heading)]
    if not heading_years and pdf_url:
        m = re.search(r"(20\d{2})-\d{2}-\d{2}", pdf_url)
        if m:
            heading_years = [int(m.group(1))]
    if not heading_years:
        heading_years = [fallback_year]

    parsed_dates: list[tuple[int, int, dict[str, Any]]] = []
    for day_entry in parser.days:
        m = DAY_MONTH_RE.search(day_entry["dateText"])
        if not m:
            continue
        day_num = int(m.group(1))
        month_token = tr_lower(m.group(2))
        month_num = MONTH_NAME_TO_NUM.get(month_token) or MONTH_NAME_TO_NUM.get(tr_ascii_fold(month_token))
        if not month_num:
            continue
        parsed_dates.append((day_num, month_num, day_entry))

    months_seen = {m for _, m, _ in parsed_dates}
    spans_year_boundary = 12 in months_seen and 1 in months_seen

    days_by_iso: dict[str, dict[str, Any]] = {}
    for day_num, month_num, day_entry in parsed_dates:
        if spans_year_boundary:
            if len(set(heading_years)) >= 2:
                year = min(heading_years) if month_num == 12 else max(heading_years)
            else:
                base_year = max(heading_years)
                year = base_year - 1 if month_num == 12 else base_year
        else:
            year = heading_years[0]

        try:
            iso = date(year, month_num, day_num).isoformat()
        except ValueError:
            continue

        names: list[str] = []
        prices: dict[str, str] = {}
        seen_names: set[str] = set()
        for raw_item in day_entry["items"]:
            name = normalize_spaces(raw_item.get("name", ""))
            price = normalize_spaces(raw_item.get("price", ""))
            if not name:
                continue
            key = tr_lower(name)
            if key in seen_names:
                continue
            seen_names.add(key)
            names.append(name)
            if price:
                prices[name] = price

        if names:
            priced = [f"{n} — {prices[n]}" if n in prices else n for n in names]
            days_by_iso[iso] = {
                "items": names,
                "priced": priced,
                "prices": prices,
            }

    return days_by_iso, parser.week_heading, pdf_url


def pdftotext_layout(pdf_data: bytes) -> list[str]:
    """PDF'i Poppler'ın grid koruyan metin çıktısına çevirir."""
    with tempfile.NamedTemporaryFile(suffix=".pdf") as pdf_file:
        pdf_file.write(pdf_data)
        pdf_file.flush()
        try:
            result = subprocess.run(
                ["pdftotext", "-layout", "-enc", "UTF-8", pdf_file.name, "-"],
                check=True,
                capture_output=True,
                timeout=30,
            )
        except FileNotFoundError as exc:
            raise RuntimeError("pdftotext bulunamadı; Poppler kurulmalıdır.") from exc
        except subprocess.CalledProcessError as exc:
            detail = exc.stderr.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"pdftotext başarısız: {detail or 'bilinmeyen hata'}") from exc
        except subprocess.TimeoutExpired as exc:
            raise RuntimeError("pdftotext zaman aşımına uğradı.") from exc
    return result.stdout.decode("utf-8", errors="replace").splitlines()


def clean_grid_cell(value: str, source: str) -> str:
    """Bir grid hücresinden miktar, kalori, fiyat ve tasarım metnini ayırır."""
    value = normalize_spaces(value)
    if not value:
        return ""
    if source == "weekly":
        value = re.sub(r"\s+\d+(?:[.,]\d+)?\s*kcal\b", "", value, flags=re.IGNORECASE)
        value = re.sub(r"\s+\d+(?:[.,]\d+)?\s*(?:₺|TL\b)", "", value, flags=re.IGNORECASE)
        value = re.sub(r"\s+\d+(?:[.,]\d+)?\s*$", "", value)
    else:
        value = re.sub(
            r"\s+\d+(?:[.,]\d+)?\s*(?:gr\.?|ml\.?)(?:\s*\+\s*garn\.?)?",
            "",
            value,
            flags=re.IGNORECASE,
        )
        value = re.sub(r"\s+(?:\d+(?:[.,]\d+)?|-)\s*$", "", value)
    value = re.sub(r"\s+", " ", value).strip()
    if not value or re.fullmatch(r"[+\-]?Garn\.?", value, re.IGNORECASE):
        return ""
    if HEADER_NOISE_RE.search(value):
        return ""
    return value


def extract_grid_items_from_lines(lines: list[str], source: str) -> dict[str, dict[str, Any]]:
    """`pdftotext -layout` satırlarından tarih bazlı menüleri çıkarır (ISO tarih anahtarlı)."""
    result: dict[str, dict[str, Any]] = {}

    header_indices: list[int] = []
    for index, line in enumerate(lines):
        matches = list(DATE_RE.finditer(line))
        if matches:
            if source == "weekly" and len(matches) < 3:
                continue
            header_indices.append(index)

    record_re = WEEKLY_RECORD_RE if source == "weekly" else MONTHLY_RECORD_RE

    for i, header_index in enumerate(header_indices):
        line = lines[header_index]
        matches = list(DATE_RE.finditer(line))
        dates = [(int(m.group(1)), int(m.group(2)), int(m.group(3))) for m in matches]
        all_starts = [m.start() for m in matches]

        end_index = header_indices[i + 1] if i + 1 < len(header_indices) else len(lines)
        for index in range(header_index + 1, end_index):
            if source == "weekly" and re.search(r"SERVİS SAATİMİZ", lines[index], re.IGNORECASE):
                end_index = index
                break
            if re.search(r"TÜRK GIDA MEVZUATI|^\s*\*ETSİZ\s*$", lines[index], re.IGNORECASE):
                end_index = index
                break

        cols = len(dates)
        chunks_per_col: list[list[tuple[str, bool, str]]] = [[] for _ in range(cols)]

        for index in range(header_index + 1, end_index):
            cur_line = lines[index]
            records = list(record_re.finditer(cur_line))

            for c in range(cols):
                left_boundary = (all_starts[c - 1] + all_starts[c]) / 2 if c > 0 else -1
                right_boundary = (
                    (all_starts[c] + all_starts[c + 1]) / 2 if c + 1 < cols else float("inf")
                )

                target_records = [r for r in records if left_boundary <= r.start() < right_boundary]
                if target_records:
                    rec = target_records[0]
                    cell = clean_grid_cell(rec.group(1), source)
                    price = normalize_spaces(rec.group(2)) if source == "weekly" else ""
                    if cell and not DATE_RE.search(cell):
                        chunks_per_col[c].append((cell, True, price))
                    continue

                start = max(0, int(left_boundary))
                stop = (
                    min(len(cur_line), int(right_boundary))
                    if right_boundary != float("inf")
                    else len(cur_line)
                )
                continuation = clean_grid_cell(cur_line[start:stop], source)
                if (
                    continuation
                    and len(continuation) <= 28
                    and not DATE_RE.search(continuation)
                    and not re.search(r"\d|₺|\bTL\b|\bkcal\b", continuation, re.IGNORECASE)
                ):
                    chunks_per_col[c].append((continuation, False, ""))

        for c in range(cols):
            items: list[str] = []
            prices: dict[str, str] = {}
            for chunk, is_record, price in chunks_per_col[c]:
                lower_chunk = tr_lower(chunk)
                if items and not is_record and (
                    lower_chunk in CONTINUATION_SUFFIXES
                    or lower_chunk.endswith(CONTINUATION_SUFFIXES)
                ):
                    old_name = items[-1]
                    new_name = normalize_spaces(f"{old_name} {chunk}")
                    items[-1] = new_name
                    if old_name in prices:
                        prices[new_name] = prices.pop(old_name)
                else:
                    items.append(chunk)
                    if price:
                        prices[chunk] = price

            deduped = remove_duplicate_items(items)
            day_num, month_num, year_num = dates[c]
            try:
                iso = date(year_num, month_num, day_num).isoformat()
            except ValueError:
                continue
            if deduped:
                entry: dict[str, Any] = {"items": deduped}
                if source == "weekly" and prices:
                    clean_prices = {n: prices[n] for n in deduped if n in prices}
                    entry["prices"] = clean_prices
                    entry["priced"] = [
                        f"{n} — {clean_prices[n]}" if n in clean_prices else n for n in deduped
                    ]
                result[iso] = entry

    return result


def extract_grid_items(pdf_data: bytes, source: str) -> dict[str, dict[str, Any]]:
    """PDF baytlarından ISO tarih anahtarlı menüleri çıkarır."""
    return extract_grid_items_from_lines(pdftotext_layout(pdf_data), source)


def request_estu(
    url: str,
    etag: str | None = None,
    last_modified: str | None = None,
) -> FetchResult:
    """ESTÜ sunucusuna koşullu (ETag / If-Modified-Since) GET isteği atar."""
    if not is_allowed_estu_url(url):
        raise ValueError(f"Engellenen ESTÜ dışı URL: {url}")

    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/pdf;q=0.9,*/*;q=0.5",
    }
    if etag:
        headers["If-None-Match"] = etag
    if last_modified:
        headers["If-Modified-Since"] = last_modified

    req = Request(url, headers=headers, method="GET")
    try:
        with urlopen(req, timeout=30) as response:
            final_url = response.geturl()
            if not is_allowed_estu_url(final_url):
                raise ValueError(f"Yönlendirme ESTÜ dışına çıktı: {final_url}")
            return FetchResult(
                body=response.read(),
                final_url=final_url,
                not_modified=False,
                etag=response.headers.get("ETag"),
                last_modified=response.headers.get("Last-Modified"),
            )
    except HTTPError as exc:
        if exc.code == 304:
            return FetchResult(
                body=None,
                final_url=url,
                not_modified=True,
                etag=etag,
                last_modified=last_modified,
            )
        raise RuntimeError(f"İstek başarısız ({url}): HTTP {exc.code}") from exc
    except (URLError, TimeoutError) as exc:
        raise RuntimeError(f"İstek başarısız ({url}): {exc}") from exc


def parse_date(value: str | None) -> datetime:
    if not value:
        return datetime.now(TIMEZONE)
    for fmt in ("%d.%m.%Y", "%Y-%m-%d"):
        try:
            return datetime.strptime(value, fmt).replace(tzinfo=TIMEZONE)
        except ValueError:
            continue
    raise ValueError("Tarih GG.AA.YYYY veya YYYY-AA-GG biçiminde olmalıdır.")


def week_monday_iso(d: date) -> str:
    return (d - timedelta(days=d.weekday())).isoformat()


def write_text_atomic(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(
        mode="w", encoding="utf-8", delete=False, dir=path.parent, newline=""
    ) as tf:
        tf.write(content)
        temp_name = tf.name
    os.chmod(temp_name, 0o644)
    os.replace(temp_name, path)


def write_json_atomic(path: Path, value: dict[str, Any]) -> None:
    content = json.dumps(value, ensure_ascii=False, indent=2) + "\n"
    write_text_atomic(path, content)


def read_json_if_exists(path: Path) -> dict[str, Any] | None:
    if not path.exists():
        return None
    try:
        loaded = json.loads(path.read_text(encoding="utf-8"))
        return loaded if isinstance(loaded, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def calendar_path(root: Path) -> Path:
    return root / "data" / "calendar.json"


def source_state_path(root: Path) -> Path:
    return root / "data" / "cache" / "source_state.json"


def load_calendar(root: Path) -> dict[str, Any]:
    loaded = read_json_if_exists(calendar_path(root)) or {}
    return {
        "schemaVersion": 2,
        "updatedAt": loaded.get("updatedAt"),
        "monthsLoaded": list(loaded.get("monthsLoaded") or []),
        "clubWeeksLoaded": list(loaded.get("clubWeeksLoaded") or []),
        "sources": dict(loaded.get("sources") or {}),
        "days": dict(loaded.get("days") or {}),
    }


def load_source_state(root: Path) -> dict[str, dict[str, Any]]:
    loaded = read_json_if_exists(source_state_path(root)) or {}
    state: dict[str, dict[str, Any]] = {
        str(k): dict(v) for k, v in loaded.items() if isinstance(v, dict)
    }
    state.setdefault("anaYemekhane", {})
    state.setdefault("akademikKulup", {})
    return state


def prune_calendar(cal: dict[str, Any], reference_date: date) -> None:
    """Takvim önbelleğini 60 günden eski kayıtlardan temizler."""
    cutoff = reference_date - timedelta(days=60)
    days = cal.get("days", {})
    kept_days: dict[str, Any] = {}
    for iso in sorted(days):
        try:
            d = date.fromisoformat(iso)
        except ValueError:
            continue
        if d >= cutoff:
            kept_days[iso] = days[iso]
    cal["days"] = kept_days

    cutoff_month = cutoff.strftime("%Y-%m")
    cal["monthsLoaded"] = sorted(
        {m for m in cal.get("monthsLoaded", []) if isinstance(m, str) and m >= cutoff_month}
    )
    cutoff_week = week_monday_iso(cutoff)
    cal["clubWeeksLoaded"] = sorted(
        {w for w in cal.get("clubWeeksLoaded", []) if isinstance(w, str) and w >= cutoff_week}
    )


def decide_refresh_sources(
    cal: dict[str, Any],
    target: datetime,
    mode: str,
) -> set[str]:
    """Hangi kaynakların ESTÜ'den tazelenmesi gerektiğini belirler."""
    if mode == "cache-only" or target.isoweekday() >= 6:
        return set()
    if mode == "refresh":
        return {"main", "club"}
    if mode == "main":
        return {"main"}
    if mode == "club":
        return {"club"}
    if mode != "auto":
        raise ValueError(f"Bilinmeyen çalışma modu: {mode}")

    target_d = target.date()
    iso = target_d.isoformat()
    day_data = cal["days"].get(iso, {})
    month_key = target_d.strftime("%Y-%m")
    week_key = week_monday_iso(target_d)

    refresh: set[str] = set()
    # Ayın PDF'i zaten yüklüyse (resmi tatil olsa bile) tekrar ESTÜ'ye sorulmaz.
    if not day_data.get("anaYemekhane") and month_key not in cal["monthsLoaded"]:
        refresh.add("main")
    # Haftanın Akademik Kulüp menüsü zaten yüklüyse tekrar ESTÜ'ye sorulmaz.
    if not day_data.get("akademikKulup") and week_key not in cal["clubWeeksLoaded"]:
        refresh.add("club")
    return refresh


def needs_pdf_tool(root: Path, target: datetime, mode: str) -> bool:
    """GitHub Actions'ın poppler-utils kurmasına gerek olup olmadığını söyler (0 ağ isteği)."""
    if mode in ("refresh", "main"):
        return True
    if mode in ("cache-only", "club") or target.isoweekday() >= 6:
        return False
    cal = load_calendar(root)
    return "main" in decide_refresh_sources(cal, target, mode)


def merge_day_entry(cal: dict[str, Any], iso: str, updates: dict[str, Any]) -> None:
    d = date.fromisoformat(iso)
    entry = cal["days"].setdefault(
        iso,
        {
            "date": d.strftime("%d.%m.%Y"),
            "anaYemekhane": [],
            "akademikKulup": [],
        },
    )
    entry["date"] = d.strftime("%d.%m.%Y")
    entry.update(updates)


def refresh_main_source(
    cal: dict[str, Any],
    state: dict[str, dict[str, Any]],
    target: datetime,
) -> dict[str, Any]:
    """Ana Yemekhane aylık PDF'ini indirip tüm ayın günlerini takvime yazar."""
    entry = state.setdefault("anaYemekhane", {})
    page_res = request_estu(
        MAIN_PAGE_URL,
        etag=entry.get("pageEtag"),
        last_modified=entry.get("pageLastModified"),
    )

    if page_res.not_modified:
        return {
            "anaYemekhanePage": MAIN_PAGE_URL,
            "anaYemekhaneNotModified": True,
            "anaYemekhanePdf": entry.get("pdfUrl"),
            "anaYemekhanePdfLabel": entry.get("pdfLabel"),
        }

    assert page_res.body is not None
    entry["pageUrl"] = MAIN_PAGE_URL
    entry["finalPageUrl"] = page_res.final_url
    if page_res.etag:
        entry["pageEtag"] = page_res.etag
    if page_res.last_modified:
        entry["pageLastModified"] = page_res.last_modified

    pdf_links = extract_pdf_links(page_res.body, page_res.final_url)
    main_link = select_monthly_pdf(pdf_links, target)
    if main_link is None:
        raise RuntimeError("Ana yemekhane için aylık PDF bağlantısı bulunamadı.")

    same_url = main_link.url == entry.get("pdfUrl")
    pdf_res = request_estu(
        main_link.url,
        etag=entry.get("pdfEtag") if same_url else None,
        last_modified=entry.get("pdfLastModified") if same_url else None,
    )

    if pdf_res.not_modified:
        return {
            "anaYemekhanePage": MAIN_PAGE_URL,
            "anaYemekhanePdf": main_link.url,
            "anaYemekhanePdfLabel": main_link.label,
            "anaYemekhanePdfNotModified": True,
        }

    assert pdf_res.body is not None
    pdf_sha = hashlib.sha256(pdf_res.body).hexdigest()
    entry.update(
        {
            "pdfUrl": main_link.url,
            "finalPdfUrl": pdf_res.final_url,
            "pdfLabel": main_link.label,
            "pdfSha256": pdf_sha,
            "pdfEtag": pdf_res.etag,
            "pdfLastModified": pdf_res.last_modified,
        }
    )

    parsed_days = extract_grid_items(pdf_res.body, "monthly")
    months_found: set[str] = set()
    for iso, payload in parsed_days.items():
        merge_day_entry(cal, iso, {"anaYemekhane": payload["items"]})
        months_found.add(iso[:7])

    if months_found:
        cal["monthsLoaded"] = sorted(set(cal["monthsLoaded"]) | months_found)

    src_info = {
        "pageUrl": MAIN_PAGE_URL,
        "pdfUrl": main_link.url,
        "pdfLabel": main_link.label,
    }
    cal["sources"]["anaYemekhane"] = src_info
    return {
        "anaYemekhanePage": MAIN_PAGE_URL,
        "anaYemekhanePdf": main_link.url,
        "anaYemekhanePdfLabel": main_link.label,
        "anaYemekhaneDaysParsed": len(parsed_days),
    }


def refresh_club_source(
    cal: dict[str, Any],
    state: dict[str, dict[str, Any]],
    target: datetime,
) -> dict[str, Any]:
    """Akademik Kulüp haftalık menüsünü HTML-first (PDF fallback) olarak yeniler."""
    entry = state.setdefault("akademikKulup", {})
    page_res = request_estu(
        CLUB_PAGE_URL,
        etag=entry.get("pageEtag"),
        last_modified=entry.get("pageLastModified"),
    )

    if page_res.not_modified:
        return {
            "akademikKulupPage": CLUB_PAGE_PUBLIC_URL,
            "akademikKulupNotModified": True,
            "akademikKulupMethod": entry.get("method", "html"),
        }

    assert page_res.body is not None
    entry["pageUrl"] = CLUB_PAGE_PUBLIC_URL
    entry["finalPageUrl"] = page_res.final_url
    if page_res.etag:
        entry["pageEtag"] = page_res.etag
    if page_res.last_modified:
        entry["pageLastModified"] = page_res.last_modified

    parsed_days, week_heading, pdf_url = parse_akademik_kulup_html(
        page_res.body, page_res.final_url, target.year
    )
    method = "html"

    # HTML yapısı değişmiş ve menü çıkmamışsa haftalık PDF'e fallback yap.
    if not parsed_days:
        fallback_pdf = pdf_url
        if not fallback_pdf:
            weekly_link = select_weekly_pdf(extract_pdf_links(page_res.body, page_res.final_url))
            fallback_pdf = weekly_link.url if weekly_link else None
        if not fallback_pdf:
            raise RuntimeError("Akademik Kulüp için HTML menüsü veya PDF bağlantısı bulunamadı.")
        pdf_res = request_estu(fallback_pdf)
        if pdf_res.body:
            parsed_days = extract_grid_items(pdf_res.body, "weekly")
            method = "pdf_fallback"
            pdf_url = fallback_pdf

    if not parsed_days:
        raise RuntimeError("Akademik Kulüp sayfasından haftalık yemek kaydı çıkarılamadı.")

    weeks_found: set[str] = set()
    for iso, payload in parsed_days.items():
        updates: dict[str, Any] = {"akademikKulup": payload["items"]}
        if payload.get("priced"):
            updates["akademikKulupFiyatli"] = payload["priced"]
        if payload.get("prices"):
            updates["akademikKulupFiyatlar"] = payload["prices"]
        merge_day_entry(cal, iso, updates)
        weeks_found.add(week_monday_iso(date.fromisoformat(iso)))

    if weeks_found:
        cal["clubWeeksLoaded"] = sorted(set(cal["clubWeeksLoaded"]) | weeks_found)

    entry.update(
        {
            "method": method,
            "weekLabel": week_heading,
            "pdfUrl": pdf_url,
            "pageSha256": hashlib.sha256(page_res.body).hexdigest(),
        }
    )

    cal["sources"]["akademikKulup"] = {
        "pageUrl": CLUB_PAGE_PUBLIC_URL,
        "method": method,
        "weekLabel": week_heading,
        "pdfUrl": pdf_url,
    }
    return {
        "akademikKulupPage": CLUB_PAGE_PUBLIC_URL,
        "akademikKulupMethod": method,
        "akademikKulupWeek": week_heading,
        "akademikKulupPdf": pdf_url,
        "akademikKulupDaysParsed": len(parsed_days),
    }


def _semantic_copy(payload: dict[str, Any], volatile_keys: set[str]) -> dict[str, Any]:
    return {k: v for k, v in payload.items() if k not in volatile_keys}


def write_json_if_changed(
    path: Path,
    payload: dict[str, Any],
    volatile_keys: set[str],
) -> bool:
    """Zaman damgası dışındaki içerik değişmediyse dosyayı yeniden yazmaz."""
    existing = read_json_if_exists(path)
    if existing is not None and _semantic_copy(existing, volatile_keys) == _semantic_copy(
        payload, volatile_keys
    ):
        return False
    write_json_atomic(path, payload)
    return True


def _ics_escape(text: str) -> str:
    return (
        text.replace("\\", "\\\\")
        .replace(";", "\\;")
        .replace(",", "\\,")
        .replace("\r\n", "\\n")
        .replace("\n", "\\n")
    )


def _ics_fold(line: str) -> str:
    """RFC 5545 gereği 75 oktetlik satır katlaması uygular."""
    encoded = line.encode("utf-8")
    if len(encoded) <= 75:
        return line
    parts: list[str] = []
    current = bytearray()
    limit = 75
    for ch in line:
        ch_bytes = ch.encode("utf-8")
        if len(current) + len(ch_bytes) > limit:
            parts.append(current.decode("utf-8"))
            current = bytearray(b" " + ch_bytes)
            limit = 75
        else:
            current.extend(ch_bytes)
    if current:
        parts.append(current.decode("utf-8"))
    return "\r\n".join(parts)


def build_ics_feed(cal: dict[str, Any]) -> str:
    """`calendar.json` içeriğinden RFC 5545 iCalendar (`.ics`) beslemesi üretir."""
    lines = [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//beytullahgol//ESTU Yemekhane Menusu//TR",
        "CALSCALE:GREGORIAN",
        "METHOD:PUBLISH",
        "X-WR-CALNAME:ESTÜ Yemek Menüsü",
        _ics_fold(
            "X-WR-CALDESC:Eskişehir Teknik Üniversitesi Ana Yemekhane ve Akademik Kulüp günlük menüleri"
        ),
        "X-WR-TIMEZONE:Europe/Istanbul",
        "REFRESH-INTERVAL;VALUE=DURATION:PT12H",
        "X-PUBLISHED-TTL:PT12H",
    ]

    for iso in sorted(cal.get("days", {})):
        day_data = cal["days"][iso]
        ana: list[str] = day_data.get("anaYemekhane") or []
        club_priced: list[str] = (
            day_data.get("akademikKulupFiyatli") or day_data.get("akademikKulup") or []
        )
        if not ana and not club_priced:
            continue

        try:
            d = date.fromisoformat(iso)
        except ValueError:
            continue

        compact = d.strftime("%Y%m%d")
        desc_sections: list[str] = []
        if ana:
            desc_sections.append("ANA YEMEKHANE:\n" + "\n".join(f"• {item}" for item in ana))
        if club_priced:
            desc_sections.append(
                "AKADEMİK KULÜP:\n" + "\n".join(f"• {item}" for item in club_priced)
            )
        desc_sections.append(f"Detaylar: {SITE_PUBLIC_URL}")
        description = "\n\n".join(desc_sections)

        # Türkiye kalıcı UTC+3 olduğu için 11:30–14:00 TR = 08:30Z–11:00Z.
        lines.extend(
            [
                "BEGIN:VEVENT",
                f"UID:estu-menu-{iso}@beytullahgol.github.io",
                f"DTSTAMP:{compact}T050000Z",
                f"DTSTART:{compact}T083000Z",
                f"DTEND:{compact}T110000Z",
                _ics_fold("SUMMARY:ESTÜ Öğle Yemeği Menüsü"),
                _ics_fold(f"DESCRIPTION:{_ics_escape(description)}"),
                _ics_fold(f"URL:{SITE_PUBLIC_URL}"),
                "END:VEVENT",
            ]
        )

    lines.append("END:VCALENDAR")
    return "\r\n".join(lines) + "\r\n"


def write_ics_if_changed(path: Path, cal: dict[str, Any]) -> bool:
    content = build_ics_feed(cal)
    content_bytes = content.encode("utf-8")
    if path.exists():
        try:
            if path.read_bytes() == content_bytes:
                return False
        except OSError:
            pass
    write_text_atomic(path, content)
    return True


WEEKDAY_NAMES: dict[int, str] = {
    1: "Pazartesi",
    2: "Salı",
    3: "Çarşamba",
    4: "Perşembe",
    5: "Cuma",
    6: "Cumartesi",
    7: "Pazar",
}


def format_shortcut_text(
    target_d: date,
    ana_items: list[str],
    club_items: list[str],
    fallback_message: str | None = None,
) -> str:
    """iPhone Kestirmesi ve Siri için tek adımda gösterilebilir hazır menü metni üretir."""
    header = f"{target_d.strftime('%d.%m.%Y')} {WEEKDAY_NAMES[target_d.isoweekday()]}"
    if not ana_items and not club_items:
        body = fallback_message or "Bugün yemekhane kapalı veya menü henüz yayımlanmadı."
        return f"{header}\n\n{body}"

    ana_block = (
        "\n".join(f"• {item}" for item in ana_items)
        if ana_items
        else "Henüz yayımlanmadı veya bugün kapalı."
    )
    club_block = (
        "\n".join(f"• {item}" for item in club_items)
        if club_items
        else "Henüz yayımlanmadı veya bugün kapalı."
    )
    return f"{header}\n\n🍽️ ANA YEMEKHANE\n{ana_block}\n\n✨ AKADEMİK KULÜP\n{club_block}"


def populate_calendar_shortcut_texts(cal: dict[str, Any]) -> None:
    """Takvimdeki her gün kaydına hazır shortcutText (fiyatlı) ve shortcutTextSade ekler."""
    for iso, day_data in cal.get("days", {}).items():
        if not isinstance(day_data, dict):
            continue
        try:
            d = date.fromisoformat(iso)
        except ValueError:
            continue
        ana: list[str] = list(day_data.get("anaYemekhane") or [])
        club_plain: list[str] = list(day_data.get("akademikKulup") or [])
        club_priced: list[str] = list(day_data.get("akademikKulupFiyatli") or club_plain)
        day_data["shortcutText"] = format_shortcut_text(d, ana, club_priced)
        day_data["shortcutTextSade"] = format_shortcut_text(d, ana, club_plain)


def build_menu_output(
    target: datetime,
    cal: dict[str, Any],
    sources: dict[str, Any],
    errors: list[str],
    now_str: str,
) -> dict[str, Any]:
    target_d = target.date()
    iso = target_d.isoformat()
    is_weekend = target.isoweekday() >= 6

    if is_weekend:
        weekend_msg = "Bugün hafta sonu, yemekhaneler kapalı."
        weekend_text = format_shortcut_text(target_d, [], [], weekend_msg)
        return {
            "ok": True,
            "status": "weekend_closed",
            "date": target.strftime("%d.%m.%Y"),
            "isoDate": iso,
            "weekday": target.isoweekday(),
            "isWeekend": True,
            "message": weekend_msg,
            "shortcutText": weekend_text,
            "shortcutTextSade": weekend_text,
            "retrySchedule": [],
            "anaYemekhane": [],
            "akademikKulup": [],
            "akademikKulupFiyatli": [],
            "akademikKulupFiyatlar": {},
            "generatedAt": now_str,
            "sources": {},
            "errors": [],
        }

    day_data = cal["days"].get(iso, {})
    ana_items: list[str] = list(day_data.get("anaYemekhane") or [])
    club_items: list[str] = list(day_data.get("akademikKulup") or [])
    club_priced: list[str] = list(day_data.get("akademikKulupFiyatli") or club_items)
    club_prices: dict[str, str] = dict(day_data.get("akademikKulupFiyatlar") or {})

    month_loaded = target_d.strftime("%Y-%m") in cal["monthsLoaded"]
    week_loaded = week_monday_iso(target_d) in cal["clubWeeksLoaded"]

    if ana_items and club_items:
        status = "ok"
        message = None
        retry: list[str] = []
    elif ana_items or club_items:
        status = "partial"
        if not ana_items and month_loaded:
            message = "Ana yemekhane bugün kapalı olabilir (resmi tatil veya liste boş)."
            retry = []
        elif not club_items and week_loaded:
            message = "Akademik Kulüp bugün kapalı olabilir (resmi tatil veya liste boş)."
            retry = []
        else:
            message = "Menülerin bir kısmı henüz ESTÜ sitesinde yayımlanmadı."
            retry = RETRY_SCHEDULE
    else:
        status = "not_published"
        if month_loaded and week_loaded:
            message = (
                "Bu dönemin menüsü yüklü ancak bugün için yemek kaydı bulunmuyor "
                "(resmi tatil veya kapalı gün olabilir)."
            )
            retry = []
        else:
            message = (
                "Bugünün yemek listesi ESTÜ sitesinde henüz yayımlanmadı. "
                "Yeni liste yayınlandığında otomatik güncellenecektir."
            )
            retry = RETRY_SCHEDULE

    return {
        "ok": bool(ana_items or club_items),
        "status": status,
        "date": target.strftime("%d.%m.%Y"),
        "isoDate": iso,
        "weekday": target.isoweekday(),
        "isWeekend": False,
        "message": message,
        "shortcutText": format_shortcut_text(target_d, ana_items, club_priced, message),
        "shortcutTextSade": format_shortcut_text(target_d, ana_items, club_items, message),
        "retrySchedule": retry,
        "anaYemekhane": ana_items,
        "akademikKulup": club_items,
        "akademikKulupFiyatli": club_priced,
        "akademikKulupFiyatlar": club_prices,
        "generatedAt": now_str,
        "sources": sources,
        "errors": errors,
    }


def collect(
    root: Path,
    target: datetime,
    output_path: Path,
    mode: str = "auto",
    ics_path: Path | None = None,
) -> int:
    now_str = datetime.now(TIMEZONE).isoformat(timespec="seconds")
    cal = load_calendar(root)
    state = load_source_state(root)

    if target.isoweekday() >= 6 and mode == "auto":
        populate_calendar_shortcut_texts(cal)
        cal["updatedAt"] = now_str
        cal_changed = write_json_if_changed(calendar_path(root), cal, {"updatedAt"})
        output = build_menu_output(target, cal, {}, [], now_str)
        changed = write_json_if_changed(output_path, output, {"generatedAt"})
        if ics_path:
            write_ics_if_changed(ics_path, cal)
        print(
            f"Hafta sonu: {target.strftime('%d.%m.%Y')}; ESTÜ isteği yapılmadı "
            f"(menu.json değişti={changed}, cal değişti={cal_changed})."
        )
        return 0

    refresh_sources = decide_refresh_sources(cal, target, mode)
    errors: list[str] = []

    if "main" in refresh_sources:
        try:
            refresh_main_source(cal, state, target)
        except Exception as exc:
            errors.append(f"Ana yemekhane: {exc}")

    if "club" in refresh_sources:
        try:
            refresh_club_source(cal, state, target)
        except Exception as exc:
            errors.append(f"Akademik Kulüp: {exc}")

    prune_calendar(cal, target.date())
    populate_calendar_shortcut_texts(cal)
    cal["updatedAt"] = now_str

    main_src = cal["sources"].get("anaYemekhane") or {}
    club_src = cal["sources"].get("akademikKulup") or {}
    sources: dict[str, Any] = {
        "anaYemekhanePage": main_src.get("pageUrl") or MAIN_PAGE_URL,
        "anaYemekhanePdf": main_src.get("pdfUrl"),
        "anaYemekhanePdfLabel": main_src.get("pdfLabel"),
        "akademikKulupPage": club_src.get("pageUrl") or CLUB_PAGE_PUBLIC_URL,
        "akademikKulupMethod": club_src.get("method"),
        "akademikKulupWeek": club_src.get("weekLabel"),
        "akademikKulupPdf": club_src.get("pdfUrl"),
    }

    # Takvim ve state yalnızca anlamlı değişiklik varsa yazılır.
    cal_changed = write_json_if_changed(calendar_path(root), cal, {"updatedAt"})
    if refresh_sources:
        write_json_if_changed(source_state_path(root), state, set())

    output = build_menu_output(target, cal, sources, errors, now_str)
    menu_changed = write_json_if_changed(output_path, output, {"generatedAt"})
    ics_changed = write_ics_if_changed(ics_path, cal) if ics_path else False

    print(
        f"{output['date']} tamamlandı: ana={len(output['anaYemekhane'])}, "
        f"akademik={len(output['akademikKulup'])}, durum={output['status']}, "
        f"yenilenen={','.join(sorted(refresh_sources)) or 'yok'}, "
        f"değişen=(menu:{menu_changed}, cal:{cal_changed}, ics:{ics_changed})"
    )
    for error in errors:
        print(f"UYARI: {error}", file=sys.stderr)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--date", help="Hedef tarih (GG.AA.YYYY veya YYYY-AA-GG)")
    parser.add_argument(
        "--mode",
        choices=("auto", "cache-only", "main", "club", "refresh"),
        default="auto",
        help="auto: eksik ay/hafta varsa yenile; cache-only: dış istek yapma",
    )
    parser.add_argument(
        "--output",
        default=None,
        help="Günlük JSON çıktı yolu (varsayılan: data/menu.json)",
    )
    parser.add_argument(
        "--ics-output",
        default=None,
        help="iCalendar (.ics) çıktı yolu (varsayılan: data/estu-menu.ics)",
    )
    parser.add_argument(
        "--needs-pdf",
        action="store_true",
        help="Bu çalışmada poppler/pdftotext gerekip gerekmediğini yazdır ve çık",
    )
    args = parser.parse_args()

    root = Path(__file__).resolve().parents[1]
    try:
        target = parse_date(args.date)
    except ValueError as exc:
        print(f"HATA: {exc}", file=sys.stderr)
        return 2

    if args.needs_pdf:
        print("true" if needs_pdf_tool(root, target, args.mode) else "false")
        return 0

    output_path = Path(args.output).resolve() if args.output else root / "data" / "menu.json"
    ics_path = (
        Path(args.ics_output).resolve()
        if args.ics_output
        else (None if args.output else root / "data" / "estu-menu.ics")
    )
    return collect(root, target, output_path, mode=args.mode, ics_path=ics_path)


if __name__ == "__main__":
    raise SystemExit(main())
