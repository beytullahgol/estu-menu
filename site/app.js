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

    const todayIso = getIstanbulTodayIso();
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
      btn.className =
        "day-pill" +
        (iso === state.selectedIso ? " is-selected" : "") +
        (iso === todayIso ? " is-today" : "");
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

  function pickDefaultDate(cal, todayIso) {
    if (!isWeekendIso(todayIso)) return todayIso;
    const days = cal?.days || {};
    const thisMon = getMondayIso(todayIso);
    const nextMon = shiftIso(thisMon, 7);
    const nextEntry = days[nextMon];
    if (nextEntry && ((nextEntry.anaYemekhane || []).length || (nextEntry.akademikKulup || []).length)) {
      return nextMon;
    }
    const fri = shiftIso(thisMon, 4);
    const friEntry = days[fri];
    if (friEntry && ((friEntry.anaYemekhane || []).length || (friEntry.akademikKulup || []).length)) {
      return fri;
    }
    return nextMon;
  }

  function render() {
    const iso = state.selectedIso;
    const weekend = isWeekendIso(iso);

    const statusNote = document.getElementById("statusNote");
    const mainList = document.getElementById("mainList");
    const clubList = document.getElementById("clubList");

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
      statusNote.textContent = "Hafta sonu yemekhaneler kapalıdır.";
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
        showPrices: true,
        prices: clubPrices,
        emptyMessage: weekLoaded
          ? "Bu gün için Akademik Kulüp menüsü bulunmuyor (tatil/kapalı gün olabilir)."
          : "Bu haftanın Akademik Kulüp menüsü henüz yayımlanmadı."
      });
    }

    const mainSrc = cal.sources?.anaYemekhane;
    const clubSrc = cal.sources?.akademikKulup;
    const mainLink = document.getElementById("mainSourceLink");
    const clubLink = document.getElementById("clubSourceLink");

    if (mainLink) {
      const shortLabel = formatMainSourceLabel(mainSrc?.pdfLabel, iso);
      mainLink.textContent = `${shortLabel} ↗`;
      if (mainSrc?.pdfLabel) mainLink.title = mainSrc.pdfLabel;
      if (mainSrc?.pdfUrl) mainLink.href = mainSrc.pdfUrl;
    }
    if (clubLink) {
      if (clubSrc?.weekLabel) {
        clubLink.textContent = `${clubSrc.weekLabel} ↗`;
        clubLink.title = clubSrc.weekLabel;
      }
      if (clubSrc?.pageUrl) clubLink.href = clubSrc.pageUrl;
    }
  }

  function formatMainSourceLabel(rawLabel, fallbackIso) {
    const raw = String(rawLabel || "").trim();
    if (raw) {
      const lower = raw.toLocaleLowerCase("tr-TR");
      const yearMatch = raw.match(/\b(20\d{2})\b/);
      const matchedMonth = TR_MONTHS.find((m) => lower.includes(m.toLocaleLowerCase("tr-TR")));
      if (matchedMonth) {
        const yr = yearMatch ? yearMatch[1] : (fallbackIso ? fallbackIso.slice(0, 4) : "");
        return yr ? `${matchedMonth} ${yr}` : matchedMonth;
      }
      const cleaned = raw
        .replace(/yemek\s*(menüsü|menusu|listesi)/gi, "")
        .replace(/[()]/g, " ")
        .replace(/[-_]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (cleaned) return cleaned;
    }
    if (fallbackIso) {
      const dt = isoToUtcDate(fallbackIso);
      return `${TR_MONTHS[dt.getUTCMonth()]} ${dt.getUTCFullYear()}`;
    }
    return "Aylık menü";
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
      return { bat: `${pct}%`, chg: b.charging ? "şarjda" : "pil" };
    } catch (_) {
      return null;
    }
  }

  async function loadCalendarData() {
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
      return;
    }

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

  function setupPwaAutoUpdate() {
    let swReg = null;
    let lastCheckAt = Date.now();

    if ("serviceWorker" in navigator) {
      const hadController = Boolean(navigator.serviceWorker.controller);
      let reloading = false;

      navigator.serviceWorker.addEventListener("controllerchange", () => {
        if (!hadController || reloading) return;
        reloading = true;
        window.location.reload();
      });

      navigator.serviceWorker
        .register("./sw.js", { updateViaCache: "none" })
        .then((reg) => {
          swReg = reg;
          reg.update().catch(() => {});
        })
        .catch(() => {});
    }

    async function handleResume() {
      const now = Date.now();
      if (swReg && now - lastCheckAt > 30000) {
        lastCheckAt = now;
        swReg.update().catch(() => {});
      }

      const todayIso = getIstanbulTodayIso();
      const dayChanged = todayIso !== state.lastLoadedTodayIso;
      const staleData = now - (state.lastSyncAt || 0) > 4 * 60 * 60 * 1000;

      if (dayChanged || staleData) {
        state.lastLoadedTodayIso = todayIso;
        state.lastSyncAt = now;
        await loadCalendarData();
        if (dayChanged) {
          state.selectedIso = pickDefaultDate(state.calendar, todayIso);
        }
        render();
      }
    }

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") handleResume();
    });

    window.addEventListener("pageshow", (event) => {
      if (event.persisted) handleResume();
    });
  }

  function shiftWeekdayInSameWeek(iso, dir) {
    const mondayIso = getMondayIso(iso);
    const dt = isoToUtcDate(iso);
    const jsDay = dt.getUTCDay(); // 1=Pzt..5=Cum
    const curIdx = jsDay >= 1 && jsDay <= 5 ? jsDay - 1 : 0;
    const nextIdx = (curIdx + dir + 5) % 5;
    return shiftIso(mondayIso, nextIdx);
  }

  function setupWeekSwipe() {
    const gridEl = document.querySelector(".menu-grid-fit");
    if (!gridEl) return;

    let isSwiping = false;
    let activePointerId = null;
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let dx = 0;
    let lockedAxis = null;
    let animTimer = null;

    function clearInlineStyle() {
      gridEl.style.transition = "";
      gridEl.style.transform = "";
      gridEl.style.opacity = "";
    }

    function transitionDay(dir) {
      clearTimeout(animTimer);
      const outX = dir > 0 ? -36 : 36;
      const inX = dir > 0 ? 32 : -32;

      gridEl.style.transition = "transform 0.1s ease-out, opacity 0.1s ease-out";
      gridEl.style.transform = `translate3d(${outX}px, 0, 0)`;
      gridEl.style.opacity = "0";

      animTimer = setTimeout(() => {
        state.selectedIso = shiftWeekdayInSameWeek(state.selectedIso, dir);
        render();

        gridEl.style.transition = "none";
        gridEl.style.transform = `translate3d(${inX}px, 0, 0)`;
        gridEl.style.opacity = "0";
        void gridEl.offsetWidth;

        gridEl.style.transition = "transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease";
        gridEl.style.transform = "translate3d(0, 0, 0)";
        gridEl.style.opacity = "1";

        animTimer = setTimeout(clearInlineStyle, 230);
      }, 105);
    }

    gridEl.addEventListener("pointerdown", (e) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if (e.pointerType === "touch" && e.clientX < 24) return;
      if (e.target.closest("a, button")) return;
      clearTimeout(animTimer);
      isSwiping = true;
      activePointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      startTime = performance.now();
      dx = 0;
      lockedAxis = null;
    });

    gridEl.addEventListener("pointermove", (e) => {
      if (!isSwiping || e.pointerId !== activePointerId) return;
      const mx = e.clientX - startX;
      const my = e.clientY - startY;
      if (!lockedAxis) {
        if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
        if (Math.abs(mx) >= Math.abs(my)) {
          lockedAxis = "x";
          gridEl.style.transition = "none";
          try { gridEl.setPointerCapture(e.pointerId); } catch (_) {}
        } else {
          lockedAxis = "y";
          isSwiping = false;
          return;
        }
      }
      dx = mx;
      const shift = Math.max(-120, Math.min(120, dx * 0.55));
      const fade = Math.max(0.72, 1 - Math.abs(dx) / 420);
      gridEl.style.transform = `translate3d(${shift.toFixed(1)}px, 0, 0)`;
      gridEl.style.opacity = fade.toFixed(3);
    });

    function finishSwipe(e) {
      if (!isSwiping || e.pointerId !== activePointerId) return;
      isSwiping = false;
      try { gridEl.releasePointerCapture(e.pointerId); } catch (_) {}
      if (lockedAxis !== "x") return;

      const elapsed = Math.max(16, performance.now() - startTime);
      const velocity = dx / elapsed;
      const threshold = Math.max(44, gridEl.clientWidth * 0.14);

      if (dx < -threshold || velocity < -0.35) {
        transitionDay(1);
      } else if (dx > threshold || velocity > 0.35) {
        transitionDay(-1);
      } else {
        gridEl.style.transition = "transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.22s ease";
        gridEl.style.transform = "translate3d(0, 0, 0)";
        gridEl.style.opacity = "1";
        animTimer = setTimeout(clearInlineStyle, 230);
      }
    }

    gridEl.addEventListener("pointerup", finishSwipe);
    gridEl.addEventListener("pointercancel", finishSwipe);

    document.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        transitionDay(1);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        transitionDay(-1);
      }
    });
  }

  async function init() {
    setupPwaAutoUpdate();
    setupInstallPrompts();
    setupWeekSwipe();

    const todayIso = getIstanbulTodayIso();
    state.lastLoadedTodayIso = todayIso;
    state.lastSyncAt = Date.now();

    await loadCalendarData();

    state.selectedIso = pickDefaultDate(state.calendar, todayIso);
    render();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
