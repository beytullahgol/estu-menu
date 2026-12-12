/**
 * ESTÜ Yemekhane Menüsü — Cloudflare Worker
 *
 * GitHub Pages'teki `data/calendar.json` dosyasını Cloudflare edge önbelleğiyle
 * (15 dk) okur ve Türkiye saatine (Europe/Istanbul) göre ANLIK bugünün menüsünü
 * üretir. GitHub Actions cron gecikmesinden %100 bağımsızdır.
 *
 * Uç noktalar:
 *   GET /                 -> Bugünün menüsü (JSON, shortcutText dâhil)
 *   GET /?date=2026-12-11 -> Belirli tarih (YYYY-AA-GG veya GG.AA.YYYY)
 *   GET /text             -> Doğrudan hazır düz metin (shortcutText)
 *   GET /text?sade=1      -> Fiyatlar olmadan düz metin
 *   GET /calendar.json    -> Tüm ay/hafta takvimi
 */

const CALENDAR_URLS = [
  "https://beytullahgol.github.io/estu-menu/data/calendar.json",
  "https://raw.githubusercontent.com/beytullahgol/estu-menu/main/data/calendar.json",
];

const WEEKDAYS_TR = [
  "Pazar",
  "Pazartesi",
  "Salı",
  "Çarşamba",
  "Perşembe",
  "Cuma",
  "Cumartesi",
];

function getIstanbulNow() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Istanbul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const isoDate = `${map.year}-${map.month}-${map.day}`;
  const generatedAt = `${isoDate}T${map.hour}:${map.minute}:${map.second}+03:00`;
  return { isoDate, generatedAt };
}

function parseRequestedIso(raw) {
  if (!raw) return null;
  const trimmed = raw.trim();
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  const trMatch = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(trimmed);
  if (trMatch) {
    return `${trMatch[3]}-${trMatch[2].padStart(2, "0")}-${trMatch[1].padStart(2, "0")}`;
  }
  return null;
}

function isoDateInfo(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  const jsDay = utc.getUTCDay(); // 0=Sun..6=Sat
  const isoWeekday = jsDay === 0 ? 7 : jsDay; // 1=Mon..7=Sun
  const diffToMon = jsDay === 0 ? -6 : 1 - jsDay;
  const mon = new Date(Date.UTC(y, m - 1, d + diffToMon));
  const weekMonday = mon.toISOString().slice(0, 10);
  const trDate = `${String(d).padStart(2, "0")}.${String(m).padStart(2, "0")}.${y}`;
  return {
    trDate,
    weekdayName: WEEKDAYS_TR[jsDay],
    isoWeekday,
    isWeekend: isoWeekday >= 6,
    monthKey: iso.slice(0, 7),
    weekMonday,
  };
}

function formatShortcutText(trDate, weekdayName, ana, club, fallbackMessage) {
  const header = `${trDate} ${weekdayName}`;
  if (!ana.length && !club.length) {
    return `${header}\n\n${fallbackMessage || "Bugün yemekhane kapalı veya menü henüz yayımlanmadı."}`;
  }
  const anaBlock = ana.length
    ? ana.map((item) => `• ${item}`).join("\n")
    : "Henüz yayımlanmadı veya bugün kapalı.";
  const clubBlock = club.length
    ? club.map((item) => `• ${item}`).join("\n")
    : "Henüz yayımlanmadı veya bugün kapalı.";
  return `${header}\n\n🍽️ ANA YEMEKHANE\n${anaBlock}\n\n✨ AKADEMİK KULÜP\n${clubBlock}`;
}

async function fetchCalendar() {
  let lastError = "Takvim verisi alınamadı";
  for (const url of CALENDAR_URLS) {
    try {
      const res = await fetch(url, {
        cf: { cacheTtl: 900, cacheEverything: true },
        headers: { "User-Agent": "ESTU-Menu-Cloudflare-Worker/1.0" },
      });
      if (res.ok) {
        return await res.json();
      }
      lastError = `HTTP ${res.status} (${url})`;
    } catch (err) {
      lastError = String(err);
    }
  }
  throw new Error(lastError);
}

function buildDailyPayload(cal, isoDate, generatedAt) {
  const info = isoDateInfo(isoDate);

  if (info.isWeekend) {
    const message = "Bugün hafta sonu, yemekhaneler kapalı.";
    const text = formatShortcutText(info.trDate, info.weekdayName, [], [], message);
    return {
      ok: true,
      status: "weekend_closed",
      date: info.trDate,
      isoDate,
      weekday: info.isoWeekday,
      isWeekend: true,
      message,
      shortcutText: text,
      shortcutTextSade: text,
      anaYemekhane: [],
      akademikKulup: [],
      akademikKulupFiyatli: [],
      akademikKulupFiyatlar: {},
      generatedAt,
      sources: cal.sources || {},
      servedBy: "cloudflare-worker",
    };
  }

  const day = (cal.days && cal.days[isoDate]) || {};
  const ana = Array.isArray(day.anaYemekhane) ? day.anaYemekhane : [];
  const club = Array.isArray(day.akademikKulup) ? day.akademikKulup : [];
  const clubPriced = Array.isArray(day.akademikKulupFiyatli) ? day.akademikKulupFiyatli : club;
  const clubPrices = day.akademikKulupFiyatlar || {};

  const monthLoaded = Array.isArray(cal.monthsLoaded) && cal.monthsLoaded.includes(info.monthKey);
  const weekLoaded = Array.isArray(cal.clubWeeksLoaded) && cal.clubWeeksLoaded.includes(info.weekMonday);

  let status;
  let message = null;
  if (ana.length && club.length) {
    status = "ok";
  } else if (ana.length || club.length) {
    status = "partial";
    if (!ana.length && monthLoaded) {
      message = "Ana yemekhane bugün kapalı olabilir (resmi tatil veya liste boş).";
    } else if (!club.length && weekLoaded) {
      message = "Akademik Kulüp bugün kapalı olabilir (resmi tatil veya liste boş).";
    } else {
      message = "Menülerin bir kısmı henüz ESTÜ sitesinde yayımlanmadı.";
    }
  } else {
    status = "not_published";
    message =
      monthLoaded && weekLoaded
        ? "Bu dönemin menüsü yüklü ancak bugün için yemek kaydı bulunmuyor (resmi tatil veya kapalı gün olabilir)."
        : "Bugünün yemek listesi ESTÜ sitesinde henüz yayımlanmadı.";
  }

  return {
    ok: Boolean(ana.length || club.length),
    status,
    date: info.trDate,
    isoDate,
    weekday: info.isoWeekday,
    isWeekend: false,
    message,
    shortcutText:
      day.shortcutText ||
      formatShortcutText(info.trDate, info.weekdayName, ana, clubPriced, message),
    shortcutTextSade:
      day.shortcutTextSade ||
      formatShortcutText(info.trDate, info.weekdayName, ana, club, message),
    anaYemekhane: ana,
    akademikKulup: club,
    akademikKulupFiyatli: clubPriced,
    akademikKulupFiyatlar: clubPrices,
    generatedAt,
    sources: cal.sources || {},
    servedBy: "cloudflare-worker",
  };
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      const cal = await fetchCalendar();

      if (url.pathname === "/calendar.json") {
        return new Response(JSON.stringify(cal, null, 2), {
          headers: {
            ...cors,
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=300",
          },
        });
      }

      const now = getIstanbulNow();
      const requested = parseRequestedIso(url.searchParams.get("date"));
      if (url.searchParams.has("date") && !requested) {
        return new Response(
          JSON.stringify({ ok: false, error: "Geçersiz tarih. Örnek: ?date=2026-12-11 veya ?date=11.12.2026" }),
          { status: 400, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } }
        );
      }

      const payload = buildDailyPayload(cal, requested || now.isoDate, now.generatedAt);

      if (url.pathname === "/text" || url.pathname === "/text/") {
        const plain = url.searchParams.get("sade") === "1" ? payload.shortcutTextSade : payload.shortcutText;
        return new Response(plain, {
          headers: {
            ...cors,
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "public, max-age=180",
          },
        });
      }

      return new Response(JSON.stringify(payload, null, 2), {
        headers: {
          ...cors,
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=180",
        },
      });
    } catch (err) {
      return new Response(
        JSON.stringify({
          ok: false,
          status: "error",
          message: "ESTÜ menü verisi geçici olarak alınamadı.",
          shortcutText: "ESTÜ menü verisi geçici olarak alınamadı. Lütfen biraz sonra tekrar deneyin.",
          error: String(err),
        }),
        { status: 502, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } }
      );
    }
  },
};
