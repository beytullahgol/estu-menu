/**
 * ESTÜ Yemekhane Menüsü — Cloudflare Worker
 *
 * GitHub Pages'teki `data/calendar.json` ve `data/estu-menu.ics` dosyalarını
 * Cloudflare edge önbelleğiyle (15 dk) okur ve Türkiye saatine (Europe/Istanbul)
 * göre ANLIK bugünün menüsünü üretir.
 *
 * Uç noktalar:
 *   GET /                 -> Bugünün menüsü (JSON, shortcutText dâhil)
 *   GET /?date=2026-12-11 -> Belirli tarih (YYYY-AA-GG veya GG.AA.YYYY)
 *   GET /text             -> Doğrudan hazır düz metin (2 kutucuklu iPhone Kestirmesi)
 *   GET /text?sade=1      -> Fiyatlar olmadan düz metin
 *   GET /calendar.json    -> Tüm ay/hafta takvimi (PWA için)
 *   GET /estu-menu.ics    -> Otomatik Takvim beslemesi (Apple & Google Takvim)
 *
 * Gizlilik dostu anonim istatistikler (Cloudflare D1 — ctx.waitUntil ile 0 ms gecikme):
 *   IP adresi veya kişisel veri ASLA kaydedilmez; yalnızca aylık dönen SHA-256 özeti
 *   ile platform, saatlik yoğunluk ve aylık aktif kullanıcı (MAU) sayılır.
 */

const CALENDAR_URLS = [
  "https://beytullahgol.github.io/estu-menu/data/calendar.json",
  "https://raw.githubusercontent.com/beytullahgol/estu-menu/main/data/calendar.json",
];

const ICS_URLS = [
  "https://beytullahgol.github.io/estu-menu/estu-menu.ics",
  "https://raw.githubusercontent.com/beytullahgol/estu-menu/main/data/estu-menu.ics",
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

const ALLOWED_SRC_CHANNELS = new Set([
  "ios_pwa",
  "ios_web",
  "android_pwa",
  "android_web",
  "desktop_web",
]);

const BOT_UA_RE = /googlebot|bingbot|yandex|baiduspider|duckduckbot|semrush|ahrefs|mj12bot|slurp/i;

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
  const hourNum = Number(map.hour) % 24;
  const generatedAt = `${isoDate}T${map.hour}:${map.minute}:${map.second}+03:00`;
  return {
    isoDate,
    ym: isoDate.slice(0, 7),
    hourTr: hourNum,
    generatedAt,
  };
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

async function fetchWithFallback(urls, asJson = true, cacheTtl = 900) {
  let lastError = "Veri alınamadı";
  for (const url of urls) {
    try {
      const fetchOpts = {
        headers: { "User-Agent": "ESTU-Menu-Cloudflare-Worker/2.1" },
      };
      if (cacheTtl > 0) {
        fetchOpts.cf = { cacheTtl, cacheEverything: true };
      } else {
        fetchOpts.cache = "no-store";
      }
      const res = await fetch(url, fetchOpts);
      if (res.ok) {
        return asJson ? await res.json() : await res.text();
      }
      lastError = `HTTP ${res.status} (${url})`;
    } catch (err) {
      lastError = String(err);
    }
  }
  throw new Error(lastError);
}

const GH_DISPATCH_URL =
  "https://api.github.com/repos/beytullahgol/estu-menu/actions/workflows/collect_menu.yml/dispatches";
const DISPATCH_COOLDOWN_SEC = 900; // 15 dakika soğuma kilidi

function isCalendarMissingToday(cal, info) {
  if (!cal || info.isWeekend) return false;
  const missingMonth = !(Array.isArray(cal.monthsLoaded) && cal.monthsLoaded.includes(info.monthKey));
  const missingWeek = !(Array.isArray(cal.clubWeeksLoaded) && cal.clubWeeksLoaded.includes(info.weekMonday));
  return missingMonth || missingWeek;
}

async function triggerGitHubWorkflow(env) {
  const token = env && env.GH_DISPATCH_TOKEN;
  if (!token) return { triggered: false, reason: "missing_token" };
  try {
    const res = await fetch(GH_DISPATCH_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
        "User-Agent": "ESTU-Menu-Cloudflare-Worker/2.2",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ ref: "main" }),
    });
    return { triggered: res.status === 204, status: res.status };
  } catch (err) {
    return { triggered: false, error: String(err) };
  }
}

async function maybeDispatchRefresh(cal, env, now, isCron = false) {
  if (!env || !env.GH_DISPATCH_TOKEN) return;
  const info = isoDateInfo(now.isoDate);
  if (info.isWeekend) return;
  // Kullanıcı olayı tetiklemesini yalnızca mesai saatlerinde (07:00–18:59 TR) çalıştır.
  if (!isCron && (now.hourTr < 7 || now.hourTr >= 19)) return;
  if (!isCalendarMissingToday(cal, info)) return;

  const lockReq = new Request(
    `https://estu-menu.internal/dispatch-lock/${info.monthKey}/${info.weekMonday}`
  );
  try {
    const hit = await caches.default.match(lockReq);
    if (hit) return;
    await caches.default.put(
      lockReq,
      new Response("1", {
        headers: { "Cache-Control": `public, max-age=${DISPATCH_COOLDOWN_SEC}` },
      })
    );
  } catch (_) {}

  // Kullanıcı isteğinde 15 dk edge cache eski olabilir: tetiklemeden önce taze veriyi doğrula.
  if (!isCron) {
    try {
      const freshCal = await fetchWithFallback(CALENDAR_URLS, true, 0);
      if (!isCalendarMissingToday(freshCal, info)) return;
    } catch (_) {}
  }

  await triggerGitHubWorkflow(env);
}

function detectChannel(url, ua) {
  const srcParam = (url.searchParams.get("src") || "").trim().toLowerCase();
  if (ALLOWED_SRC_CHANNELS.has(srcParam)) {
    return srcParam;
  }

  const path = url.pathname.toLowerCase();
  const uaLow = ua.toLowerCase();

  if (path === "/estu-menu.ics") {
    if (uaLow.includes("google")) return "google_calendar";
    if (
      uaLow.includes("calendar") ||
      uaLow.includes("dataaccess") ||
      uaLow.includes("cfnetwork") ||
      uaLow.includes("darwin") ||
      uaLow.includes("ios") ||
      uaLow.includes("mac")
    ) {
      return "apple_calendar";
    }
    return "calendar_ics";
  }

  if (path === "/text" || path === "/text/") {
    if (
      uaLow.includes("backgroundshortcutrunner") ||
      uaLow.includes("shortcuts") ||
      uaLow.includes("cfnetwork") ||
      uaLow.includes("darwin") ||
      uaLow.includes("iphone") ||
      uaLow.includes("ipad")
    ) {
      return "ios_shortcut";
    }
    if (uaLow.includes("android")) return "android_shortcut";
    return "shortcut_text";
  }

  if (
    uaLow.includes("backgroundshortcutrunner") ||
    uaLow.includes("shortcuts") ||
    uaLow.includes("cfnetwork")
  ) {
    return "ios_shortcut_json";
  }
  if (uaLow.includes("iphone") || uaLow.includes("ipad")) return "ios_web";
  if (uaLow.includes("android")) return "android_web";
  if (uaLow.includes("mozilla") || uaLow.includes("chrome") || uaLow.includes("safari")) {
    return "desktop_web";
  }
  return "api_json";
}

const VALID_THEMES = new Set(["dark", "light"]);
const BATTERY_PCT_RE = /^(?:100|[1-9]?\d)%$/;
const VALID_CHARGING = new Set(["şarjda", "pil"]);

function parseOS(ua) {
  let m;
  if ((m = /(?:iPhone OS|CPU OS)\s+(\d+)/i.exec(ua))) return `iOS ${m[1]}`;
  if ((m = /\biOS\/(\d+)/i.exec(ua))) return `iOS ${m[1]}`;
  if ((m = /Android\s+(\d+)/i.exec(ua))) return `Android ${m[1]}`;
  if (/Windows NT 10\.0/i.test(ua)) return "Windows 10/11";
  if ((m = /Windows NT\s+(\d+\.\d+)/i.exec(ua))) return `Windows ${m[1]}`;
  if ((m = /Mac OS X\s+(\d+)/i.exec(ua))) return `macOS ${m[1]}`;
  if (/CFNetwork|Darwin/i.test(ua)) return "iOS / Apple";
  if (/CrOS/i.test(ua)) return "ChromeOS";
  if (/Linux/i.test(ua)) return "Linux";
  return "Diğer";
}

function parseBrowser(ua, channel) {
  if (channel === "ios_shortcut" || channel === "ios_shortcut_json") return "iOS Kestirmeler";
  if (channel === "apple_calendar") return "Apple Takvim";
  if (channel === "google_calendar") return "Google Takvim";
  let m;
  if ((m = /Edg(?:A|iOS)?\/(\d+)/i.exec(ua))) return `Edge ${m[1]}`;
  if ((m = /OPR\/(\d+)/i.exec(ua))) return `Opera ${m[1]}`;
  if ((m = /SamsungBrowser\/(\d+)/i.exec(ua))) return `Samsung Internet ${m[1]}`;
  if ((m = /(?:Firefox|FxiOS)\/(\d+)/i.exec(ua))) return `Firefox ${m[1]}`;
  if ((m = /(?:Chrome|CriOS)\/(\d+)/i.exec(ua))) return `Chrome ${m[1]}`;
  if ((m = /Version\/(\d+).*Safari/i.exec(ua))) return `Safari ${m[1]}`;
  if (/Safari/i.test(ua)) return "Safari";
  return "Diğer";
}

function extractCity(request) {
  const cf = request.cf || {};
  if (cf.city && cf.country) return `${cf.city}, ${cf.country}`;
  if (cf.country) return String(cf.country);
  return null;
}

function extractLang(request, url) {
  const param = (url.searchParams.get("lang") || "").trim().toLowerCase();
  if (/^[a-z]{2}$/.test(param)) return param;
  const header = request.headers.get("Accept-Language") || "";
  const m = /^([a-z]{2})\b/i.exec(header.trim());
  return m ? m[1].toLowerCase() : null;
}

async function computeAnonId(rawSeed) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(rawSeed));
  const bytes = new Uint8Array(buf);
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

async function recordUsage(db, request, url, now) {
  if (!db) return;
  if (request.method !== "GET") return;
  const path = url.pathname.toLowerCase();
  if (path === "/favicon.ico" || path === "/robots.txt") return;

  const ua = request.headers.get("User-Agent") || "";
  if (BOT_UA_RE.test(ua)) return;

  const channel = detectChannel(url, ua);
  const clientUid = (url.searchParams.get("uid") || "").trim();
  const ip = request.headers.get("CF-Connecting-IP") || "unknown";
  // IP ASLA saklanmaz; sadece aylık dönen tek yönlü özet (hash) üretilir.
  const seed = clientUid && /^[a-z0-9_-]{6,40}$/i.test(clientUid)
    ? `uid:${clientUid}:${now.ym}`
    : `net:${ip}:${ua.slice(0, 80)}:${now.ym}`;
  const anonId = await computeAnonId(seed);

  // Kişiyle eşleşmeyen toplu boyut sayaçları (monthly_dimensions)
  const dims = [
    ["os", parseOS(ua)],
    ["browser", parseBrowser(ua, channel)],
  ];
  const city = extractCity(request);
  if (city) dims.push(["city", city]);
  const lang = extractLang(request, url);
  if (lang) dims.push(["lang", lang]);

  const theme = (url.searchParams.get("theme") || "").trim().toLowerCase();
  if (VALID_THEMES.has(theme)) dims.push(["theme", theme]);

  const bat = (url.searchParams.get("bat") || "").trim();
  if (BATTERY_PCT_RE.test(bat)) dims.push(["battery", bat]);

  const chg = (url.searchParams.get("chg") || "").trim().toLowerCase();
  if (VALID_CHARGING.has(chg)) dims.push(["charging", chg]);

  const dimStmt = db.prepare(
    `INSERT INTO monthly_dimensions (ym, dim, val, hits)
     VALUES (?1, ?2, ?3, 1)
     ON CONFLICT(ym, dim, val) DO UPDATE SET hits = hits + 1`
  );

  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO monthly_users (ym, anon_id, channel, first_seen, last_seen, hits)
           VALUES (?1, ?2, ?3, ?4, ?4, 1)
           ON CONFLICT(ym, anon_id, channel) DO UPDATE SET
             last_seen = excluded.last_seen,
             hits = hits + 1`
        )
        .bind(now.ym, anonId, channel, now.generatedAt),
      db
        .prepare(
          `INSERT INTO hourly_hits (ym, hour_tr, channel, hits)
           VALUES (?1, ?2, ?3, 1)
           ON CONFLICT(ym, hour_tr, channel) DO UPDATE SET hits = hits + 1`
        )
        .bind(now.ym, now.hourTr, channel),
      db
        .prepare(
          `INSERT INTO daily_hits (day, channel, hits)
           VALUES (?1, ?2, 1)
           ON CONFLICT(day, channel) DO UPDATE SET hits = hits + 1`
        )
        .bind(now.isoDate, channel),
      ...dims.map(([dim, val]) => dimStmt.bind(now.ym, dim, val)),
    ]);
  } catch (_) {
    // İstatistik yazımı hiçbir zaman kullanıcı yanıtını etkilemez.
  }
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

async function constantTimeEqual(a, b) {
  if (!a || !b) return false;
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(a)),
    crypto.subtle.digest("SHA-256", enc.encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

async function handleStatsRequest(request, env, url, now, cors) {
  const jsonHeaders = {
    ...cors,
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  };

  const expected = env && env.STATS_KEY ? String(env.STATS_KEY) : "";
  const provided = request.headers.get("X-Stats-Key") || "";
  if (!expected || !(await constantTimeEqual(provided, expected))) {
    return new Response(JSON.stringify({ ok: false, error: "Yetkisiz erişim" }), {
      status: 401,
      headers: jsonHeaders,
    });
  }

  if (!env || !env.DB) {
    return new Response(JSON.stringify({ ok: false, error: "D1 bağlı değil" }), {
      status: 500,
      headers: jsonHeaders,
    });
  }

  const rawYm = (url.searchParams.get("ym") || now.ym).trim().toLowerCase();
  const isAll = rawYm === "all";
  const selectedYm = isAll || /^\d{4}-\d{2}$/.test(rawYm) ? rawYm : now.ym;

  const db = env.DB;
  const queries = isAll
    ? [
        db.prepare("SELECT DISTINCT ym FROM monthly_users ORDER BY ym DESC"),
        db.prepare(
          `SELECT channel, COUNT(DISTINCT ym || ':' || anon_id) AS active_users,
                  SUM(hits) AS total_hits, MAX(last_seen) AS last_seen
           FROM monthly_users GROUP BY channel ORDER BY active_users DESC, total_hits DESC`
        ),
        db.prepare(
          `SELECT COUNT(DISTINCT ym || ':' || anon_id) AS distinct_users,
                  COALESCE(SUM(hits), 0) AS total_hits
           FROM monthly_users`
        ),
        db.prepare(
          `SELECT hour_tr, channel, SUM(hits) AS hits
           FROM hourly_hits GROUP BY hour_tr, channel ORDER BY hour_tr ASC`
        ),
        db.prepare(
          `SELECT day, channel, hits FROM daily_hits
           WHERE day >= date('now', '-30 days') ORDER BY day ASC`
        ),
        db.prepare(
          `SELECT dim, val, SUM(hits) AS hits
           FROM monthly_dimensions GROUP BY dim, val ORDER BY dim ASC, hits DESC`
        ),
      ]
    : [
        db.prepare("SELECT DISTINCT ym FROM monthly_users ORDER BY ym DESC"),
        db
          .prepare(
            `SELECT channel, COUNT(*) AS active_users,
                    SUM(hits) AS total_hits, MAX(last_seen) AS last_seen
             FROM monthly_users WHERE ym = ?1
             GROUP BY channel ORDER BY active_users DESC, total_hits DESC`
          )
          .bind(selectedYm),
        db
          .prepare(
            `SELECT COUNT(DISTINCT anon_id) AS distinct_users,
                    COALESCE(SUM(hits), 0) AS total_hits
             FROM monthly_users WHERE ym = ?1`
          )
          .bind(selectedYm),
        db
          .prepare(
            `SELECT hour_tr, channel, hits FROM hourly_hits
             WHERE ym = ?1 ORDER BY hour_tr ASC`
          )
          .bind(selectedYm),
        db
          .prepare(
            `SELECT day, channel, hits FROM daily_hits
             WHERE day LIKE ?1 ORDER BY day ASC`
          )
          .bind(`${selectedYm}-%`),
        db
          .prepare(
            `SELECT dim, val, hits FROM monthly_dimensions
             WHERE ym = ?1 ORDER BY dim ASC, hits DESC`
          )
          .bind(selectedYm),
      ];

  const [monthsRes, channelsRes, totalsRes, hourlyRes, dailyRes, dimsRes] = await db.batch(queries);

  const monthSet = new Set((monthsRes.results || []).map((r) => r.ym));
  monthSet.add(now.ym);
  const availableMonths = Array.from(monthSet).sort().reverse();

  const channels = channelsRes.results || [];
  const totalsRow = (totalsRes.results && totalsRes.results[0]) || { distinct_users: 0, total_hits: 0 };

  const hourly = Array.from({ length: 24 }, (_, hour) => ({ hour, hits: 0, byChannel: {} }));
  for (const row of hourlyRes.results || []) {
    const h = Number(row.hour_tr);
    if (h >= 0 && h < 24) {
      const hits = Number(row.hits) || 0;
      hourly[h].hits += hits;
      hourly[h].byChannel[row.channel] = (hourly[h].byChannel[row.channel] || 0) + hits;
    }
  }

  let peakHour = null;
  let peakHourHits = 0;
  for (const slot of hourly) {
    if (slot.hits > peakHourHits) {
      peakHourHits = slot.hits;
      peakHour = slot.hour;
    }
  }

  const dailyMap = new Map();
  for (const row of dailyRes.results || []) {
    if (!dailyMap.has(row.day)) {
      dailyMap.set(row.day, { day: row.day, hits: 0, byChannel: {} });
    }
    const item = dailyMap.get(row.day);
    const hits = Number(row.hits) || 0;
    item.hits += hits;
    item.byChannel[row.channel] = (item.byChannel[row.channel] || 0) + hits;
  }
  const daily = Array.from(dailyMap.values());

  const dimensions = {
    os: [],
    browser: [],
    city: [],
    theme: [],
    lang: [],
    battery: [],
    charging: [],
  };
  let batWeightedSum = 0;
  let batSamples = 0;
  let chgYes = 0;
  let chgTotal = 0;

  for (const row of dimsRes.results || []) {
    const hits = Number(row.hits) || 0;
    if (dimensions[row.dim]) {
      dimensions[row.dim].push({ val: row.val, hits });
    }
    if (row.dim === "battery") {
      const m = /^(\d+)%$/.exec(row.val);
      if (m) {
        batWeightedSum += Number(m[1]) * hits;
        batSamples += hits;
      }
    }
    if (row.dim === "charging") {
      chgTotal += hits;
      if (row.val === "şarjda") chgYes += hits;
    }
  }

  return new Response(
    JSON.stringify({
      ok: true,
      ym: selectedYm,
      currentYm: now.ym,
      availableMonths,
      generatedAt: now.generatedAt,
      summary: {
        activeUsers: Number(totalsRow.distinct_users) || 0,
        totalHits: Number(totalsRow.total_hits) || 0,
        peakHour,
        peakHourHits,
        avgBattery: batSamples > 0 ? Math.round(batWeightedSum / batSamples) : null,
        batterySamples: batSamples,
        chargingPct: chgTotal > 0 ? Math.round((chgYes / chgTotal) * 100) : null,
      },
      channels,
      hourly,
      daily,
      dimensions,
    }),
    { headers: jsonHeaders }
  );
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "X-Stats-Key",
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    const now = getIstanbulNow();

    // Özel istatistik ucu: kendini istatistiklere saymaz ve STATS_KEY gerektirir.
    if (url.pathname === "/stats" || url.pathname === "/stats/") {
      return handleStatsRequest(request, env, url, now, cors);
    }

    if (env && env.DB && ctx) {
      ctx.waitUntil(recordUsage(env.DB, request, url, now));
    }

    try {
      if (url.pathname === "/estu-menu.ics") {
        const ics = await fetchWithFallback(ICS_URLS, false);
        return new Response(ics, {
          headers: {
            ...cors,
            "Content-Type": "text/calendar; charset=utf-8",
            "Cache-Control": "public, max-age=900",
          },
        });
      }

      const cal = await fetchWithFallback(CALENDAR_URLS, true);
      const todayInfo = isoDateInfo(now.isoDate);
      const missingToday = isCalendarMissingToday(cal, todayInfo);

      // Olay güdümlü (event-driven) tetikleme: eksik ay/hafta varsa kullanıcıya 0 ms gecikmeyle arka planda başlat.
      if (missingToday && ctx) {
        ctx.waitUntil(maybeDispatchRefresh(cal, env, now, false));
      }

      if (url.pathname === "/calendar.json") {
        return new Response(JSON.stringify(cal), {
          headers: {
            ...cors,
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": missingToday ? "public, max-age=60" : "public, max-age=300",
          },
        });
      }

      const requested = parseRequestedIso(url.searchParams.get("date"));
      if (url.searchParams.has("date") && !requested) {
        return new Response(
          JSON.stringify({ ok: false, error: "Geçersiz tarih. Örnek: ?date=2026-12-11 veya ?date=11.12.2026" }),
          { status: 400, headers: { ...cors, "Content-Type": "application/json; charset=utf-8" } }
        );
      }

      const payload = buildDailyPayload(cal, requested || now.isoDate, now.generatedAt);
      const dailyCache = missingToday ? "public, max-age=60" : "public, max-age=180";

      if (url.pathname === "/text" || url.pathname === "/text/") {
        const plain = url.searchParams.get("sade") === "1" ? payload.shortcutTextSade : payload.shortcutText;
        return new Response(plain, {
          headers: {
            ...cors,
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": dailyCache,
          },
        });
      }

      return new Response(JSON.stringify(payload, null, 2), {
        headers: {
          ...cors,
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": dailyCache,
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

  async scheduled(controller, env, ctx) {
    const now = getIstanbulNow();
    const info = isoDateInfo(now.isoDate);
    if (info.isWeekend) return;

    let cal;
    try {
      cal = await fetchWithFallback(CALENDAR_URLS, true, 0);
    } catch (_) {
      cal = { days: {}, monthsLoaded: [], clubWeeksLoaded: [], sources: {} };
    }

    await maybeDispatchRefresh(cal, env, now, true);
  },
};
