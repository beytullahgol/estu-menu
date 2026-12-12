(() => {
  const TR_WEEKDAYS = ["Pazar", "Pazartesi", "Salı", "Çarşamba", "Perşembe", "Cuma", "Cumartesi"];
  const TR_WEEKDAYS_SHORT = ["Paz", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];
  const TR_MONTHS = [
    "Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran",
    "Temmuz", "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"
  ];

  const state = {
    calendar: null,
    selectedIso: getIstanbulTodayIso(),
    showPrices: localStorage.getItem("estu_show_prices") !== "0",
    deferredPrompt: null
  };

  function getIstanbulTodayIso() {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Istanbul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(new Date());
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    return `${map.year}-${map.month}-${map.day}`;
  }

  function isoToUtcDate(iso) {
    const [y, m, d] = iso.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }

  function utcDateToIso(dt) {
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const d = String(dt.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function shiftIso(iso, deltaDays) {
    const dt = isoToUtcDate(iso);
    dt.setUTCDate(dt.getUTCDate() + deltaDays);
    return utcDateToIso(dt);
  }

  function getMondayIso(iso) {
    const dt = isoToUtcDate(iso);
    const dow = dt.getUTCDay(); // 0=Sun..6=Sat
    const diff = dow === 0 ? -6 : 1 - dow;
    dt.setUTCDate(dt.getUTCDate() + diff);
    return utcDateToIso(dt);
  }

  function formatFullDate(iso) {
    const dt = isoToUtcDate(iso);
    const day = dt.getUTCDate();
    const month = TR_MONTHS[dt.getUTCMonth()];
    const year = dt.getUTCFullYear();
    const weekday = TR_WEEKDAYS[dt.getUTCDay()];
    return `${day} ${month} ${year}, ${weekday}`;
  }

  function isWeekendIso(iso) {
    const dow = isoToUtcDate(iso).getUTCDay();
    return dow === 0 || dow === 6;
  }

  async function loadJsonWithFallback(paths) {
    for (const p of paths) {
      try {
        const res = await fetch(p, { cache: "no-cache" });
        if (res.ok) return await res.json();
      } catch (_) {
        // Sıradaki yolu dene
      }
    }
    return null;
  }

  function renderDishList(listEl, items, options = {}) {
    listEl.innerHTML = "";
    if (!items || items.length === 0) {
      const li = document.createElement("li");
      li.className = "empty-state";
      li.textContent = options.emptyMessage || "Bu gün için yemek kaydı bulunmuyor.";
      listEl.appendChild(li);
      return;
    }

    const prices = options.prices || {};
    for (const rawName of items) {
      const li = document.createElement("li");
      const nameSpan = document.createElement("span");
      nameSpan.className = "dish-name";

      if (options.markMeatless && rawName.endsWith("*")) {
        nameSpan.textContent = rawName.slice(0, -1).trim();
        const badge = document.createElement("span");
        badge.className = "dish-tag";
        badge.textContent = "Etsiz";
        nameSpan.appendChild(badge);
      } else {
        nameSpan.textContent = rawName;
      }

      li.appendChild(nameSpan);

      if (options.showPrices && prices[rawName]) {
        const priceSpan = document.createElement("span");
        priceSpan.className = "dish-price";
        priceSpan.textContent = prices[rawName];
        li.appendChild(priceSpan);
      }
      listEl.appendChild(li);
    }
  }

  function renderWeekStrip() {
    const strip = document.getElementById("weekStrip");
    if (!strip) return;
    strip.innerHTML = "";

    const mondayIso = getMondayIso(state.selectedIso);
    const daysMap = state.calendar?.days || {};

    for (let i = 0; i < 5; i++) {
      const iso = shiftIso(mondayIso, i);
      const dt = isoToUtcDate(iso);
      const entry = daysMap[iso] || {};
      const hasMain = (entry.anaYemekhane || []).length > 0;
      const hasClub = (entry.akademikKulup || []).length > 0;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "day-pill" + (iso === state.selectedIso ? " is-selected" : "");
      btn.setAttribute("role", "tab");
      btn.setAttribute("aria-selected", String(iso === state.selectedIso));
      btn.innerHTML = `
        <span class="day-pill-name">${TR_WEEKDAYS_SHORT[dt.getUTCDay()]}</span>
        <span class="day-pill-num">${dt.getUTCDate()}</span>
        <span class="day-pill-dots" aria-hidden="true">
          <span class="dot ${hasMain ? "" : "dot-muted"}"></span>
          <span class="dot ${hasClub ? "" : "dot-muted"}"></span>
        </span>
      `;
      btn.addEventListener("click", () => {
        state.selectedIso = iso;
        render();
      });
      strip.appendChild(btn);
    }
  }

  function render() {
    const todayIso = getIstanbulTodayIso();
    const iso = state.selectedIso;
    const weekend = isWeekendIso(iso);

    const heading = document.getElementById("selectedDateHeading");
    const meta = document.getElementById("selectedDateMeta");
    const statusNote = document.getElementById("statusNote");
    const mainList = document.getElementById("mainList");
    const clubList = document.getElementById("clubList");
    const todayBtn = document.getElementById("todayBtn");

    if (heading) heading.textContent = formatFullDate(iso);
    if (meta) {
      if (iso === todayIso) {
        meta.textContent = weekend ? "Bugün hafta sonu" : "Bugünün menüsü (Türkiye saati)";
      } else {
        const diffDays = Math.round((isoToUtcDate(iso) - isoToUtcDate(todayIso)) / 86400000);
        if (diffDays === 1) meta.textContent = "Yarın";
        else if (diffDays === -1) meta.textContent = "Dün";
        else meta.textContent = diffDays > 0 ? `${diffDays} gün sonra` : `${Math.abs(diffDays)} gün önce`;
      }
    }
    if (todayBtn) {
      todayBtn.disabled = iso === todayIso;
    }

    renderWeekStrip();

    const cal = state.calendar;
    if (!cal) {
      statusNote.className = "status-note is-visible is-warn";
      statusNote.textContent = "Menü verisi alınamadı. İnternet bağlantınızı kontrol edip yenileyin.";
      renderDishList(mainList, [], { emptyMessage: "Veri yüklenemedi." });
      renderDishList(clubList, [], { emptyMessage: "Veri yüklenemedi." });
      return;
    }

    const dayEntry = (cal.days || {})[iso] || {};
    const mainItems = dayEntry.anaYemekhane || [];
    const clubItems = dayEntry.akademikKulup || [];
    const clubPrices = dayEntry.akademikKulupFiyatlar || {};
    const monthKey = iso.slice(0, 7);
    const weekKey = getMondayIso(iso);
    const monthLoaded = (cal.monthsLoaded || []).includes(monthKey);
    const weekLoaded = (cal.clubWeeksLoaded || []).includes(weekKey);

    if (weekend) {
      statusNote.className = "status-note is-visible is-warn";
      statusNote.textContent = "Hafta sonu yemekhaneler kapalıdır. Yukarıdan pazartesi veya önceki günleri inceleyebilirsiniz.";
      renderDishList(mainList, [], { emptyMessage: "Hafta sonu kapalı." });
      renderDishList(clubList, [], { emptyMessage: "Hafta sonu kapalı." });
    } else {
      if (mainItems.length === 0 && clubItems.length === 0) {
        statusNote.className = "status-note is-visible is-warn";
        statusNote.textContent = monthLoaded && weekLoaded
          ? "Bu dönemin menüsü yüklü ancak seçili gün için yemek kaydı yok (resmi tatil veya kapalı gün olabilir)."
          : "Seçili günün menüsü ESTÜ sitesinde henüz yayımlanmadı veya önbellekte bulunmuyor.";
      } else {
        statusNote.className = "status-note";
        statusNote.textContent = "";
      }

      renderDishList(mainList, mainItems, {
        markMeatless: true,
        emptyMessage: monthLoaded
          ? "Bu gün için Ana Yemekhane menüsü bulunmuyor (tatil/kapalı gün olabilir)."
          : "Bu ayın Ana Yemekhane menüsü henüz yayımlanmadı."
      });

      renderDishList(clubList, clubItems, {
        showPrices: state.showPrices,
        prices: clubPrices,
        emptyMessage: weekLoaded
          ? "Bu gün için Akademik Kulüp menüsü bulunmuyor (tatil/kapalı gün olabilir)."
          : "Bu haftanın Akademik Kulüp menüsü henüz yayımlanmadı."
      });
    }

    const mainSrc = cal.sources?.anaYemekhane;
    const clubSrc = cal.sources?.akademikKulup;
    const mainMeta = document.getElementById("mainMeta");
    const clubMeta = document.getElementById("clubMeta");
    const mainLink = document.getElementById("mainSourceLink");
    const clubLink = document.getElementById("clubSourceLink");

    if (mainMeta && mainSrc?.pdfLabel) mainMeta.textContent = mainSrc.pdfLabel;
    if (mainLink && mainSrc?.pdfUrl) mainLink.href = mainSrc.pdfUrl;
    if (clubMeta && clubSrc?.weekLabel) clubMeta.textContent = `${clubSrc.weekLabel} · 12.00–14.00`;
    if (clubLink && clubSrc?.pageUrl) clubLink.href = clubSrc.pageUrl;

    const updatedFooter = document.getElementById("updatedFooter");
    if (updatedFooter && cal.updatedAt) {
      updatedFooter.textContent = `Son güncelleme: ${cal.updatedAt.replace("T", " ").slice(0, 16)} (TR)`;
    }
  }

  function setupInstallPrompts() {
    const installBtn = document.getElementById("installBtn");
    const iosBanner = document.getElementById("iosInstallBanner");
    const dismissIosBtn = document.getElementById("dismissIosBanner");

    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      state.deferredPrompt = event;
      if (installBtn) installBtn.hidden = false;
    });

    if (installBtn) {
      installBtn.addEventListener("click", async () => {
        if (!state.deferredPrompt) return;
        state.deferredPrompt.prompt();
        await state.deferredPrompt.userChoice;
        state.deferredPrompt = null;
        installBtn.hidden = true;
      });
    }

    window.addEventListener("appinstalled", () => {
      if (installBtn) installBtn.hidden = true;
    });

    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
    if (iosBanner && isIos && !isStandalone && localStorage.getItem("estu_ios_banner_dismissed") !== "1") {
      iosBanner.classList.add("is-visible");
    }
    if (dismissIosBtn && iosBanner) {
      dismissIosBtn.addEventListener("click", () => {
        iosBanner.classList.remove("is-visible");
        localStorage.setItem("estu_ios_banner_dismissed", "1");
      });
    }
  }

  function detectPwaChannel() {
    const ua = navigator.userAgent || "";
    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      window.navigator.standalone === true;
    if (/iphone|ipad|ipod/i.test(ua)) return isStandalone ? "ios_pwa" : "ios_web";
    if (/android/i.test(ua)) return isStandalone ? "android_pwa" : "android_web";
    return "desktop_web";
  }

  function getAnonUid() {
    try {
      let uid = localStorage.getItem("estu_anon_uid");
      if (!uid) {
        const bytes = new Uint8Array(6);
        crypto.getRandomValues(bytes);
        uid = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
        localStorage.setItem("estu_anon_uid", uid);
      }
      return uid;
    } catch (_) {
      return "";
    }
  }

  async function getCoarseBattery() {
    try {
      if (typeof navigator.getBattery !== "function") return null;
      const b = await Promise.race([
        navigator.getBattery(),
        new Promise((resolve) => setTimeout(() => resolve(null), 150)),
      ]);
      if (!b || typeof b.level !== "number") return null;
      const pct = Math.round(b.level * 100);
      const bucket = pct <= 20 ? "0-20%" : pct <= 50 ? "21-50%" : pct <= 80 ? "51-80%" : "81-100%";
      return { bat: bucket, chg: b.charging ? "şarjda" : "pil" };
    } catch (_) {
      return null;
    }
  }

  async function init() {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }

    setupInstallPrompts();

    const priceToggle = document.getElementById("showPricesToggle");
    if (priceToggle) {
      priceToggle.checked = state.showPrices;
      priceToggle.addEventListener("change", () => {
        state.showPrices = priceToggle.checked;
        localStorage.setItem("estu_show_prices", state.showPrices ? "1" : "0");
        render();
      });
    }

    document.getElementById("prevDayBtn")?.addEventListener("click", () => {
      state.selectedIso = shiftIso(state.selectedIso, -1);
      render();
    });
    document.getElementById("nextDayBtn")?.addEventListener("click", () => {
      state.selectedIso = shiftIso(state.selectedIso, 1);
      render();
    });
    document.getElementById("todayBtn")?.addEventListener("click", () => {
      state.selectedIso = getIstanbulTodayIso();
      render();
    });

    const params = new URLSearchParams({
      src: detectPwaChannel(),
      theme: window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light",
    });
    const uid = getAnonUid();
    if (uid) params.set("uid", uid);
    const lang = (navigator.language || "").slice(0, 2).toLowerCase();
    if (/^[a-z]{2}$/.test(lang)) params.set("lang", lang);
    const battery = await getCoarseBattery();
    if (battery) {
      params.set("bat", battery.bat);
      params.set("chg", battery.chg);
    }

    const workerCalUrl = `https://estu-menu.beytullahgol.workers.dev/calendar.json?${params.toString()}`;

    const cal = await loadJsonWithFallback([workerCalUrl, "./data/calendar.json", "../data/calendar.json"]);
    if (cal) {
      state.calendar = cal;
    } else {
      const single = await loadJsonWithFallback(["./data/menu.json", "../data/menu.json"]);
      if (single && single.isoDate) {
        state.calendar = {
          updatedAt: single.generatedAt,
          monthsLoaded: [],
          clubWeeksLoaded: [],
          sources: {},
          days: {
            [single.isoDate]: {
              date: single.date,
              anaYemekhane: single.anaYemekhane || [],
              akademikKulup: single.akademikKulup || [],
              akademikKulupFiyatlar: single.akademikKulupFiyatlar || {}
            }
          }
        };
      }
    }

    // Hafta sonundaysak ve bir sonraki/önceki iş günü verisi varsa yine bugünü göster (kullanıcı tek tıkla geçebilir).
    render();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
