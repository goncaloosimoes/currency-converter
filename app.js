/* ---------------------------------------------------------------
   Currency Converter — app logic
   Rates come from ExchangeRate-API's free, keyless endpoint.
   Frankfurter (ECB) is used as a secondary fallback.
---------------------------------------------------------------- */

(() => {
  "use strict";

  const CACHE_KEY = "currency-converter.rates.v1";
  const PREFS_KEY = "currency-converter.prefs.v1";
  const CACHE_TTL = 1000 * 60 * 60 * 24 * 7; // 7 days
  const REQUEST_TIMEOUT = 12000;
  const DEFAULT_FROM = "USD";
  const DEFAULT_TO = "EUR";
  const MAX_DIGITS = 9;
  const MAX_DECIMALS = 2;
  const MAX_RECENT_CURRENCIES = 4;
  const MAX_HISTORY = 5;
  const CURRENCY_CODE = /^[A-Z]{3}$/;

  const POPULAR_CURRENCIES = ["USD", "EUR", "GBP", "JPY", "CHF", "CAD", "AUD", "BRL"];
  const DEFAULT_PAIRS = [
    ["USD", "EUR"],
    ["EUR", "GBP"],
    ["USD", "JPY"],
    ["EUR", "BRL"],
  ];

  const API_SOURCES = [
    {
      name: "ExchangeRate-API",
      url: "https://open.er-api.com/v6/latest/USD",
      parse(raw) {
        if (!raw || raw.result !== "success" || !raw.rates) {
          throw new Error("Unexpected response from ExchangeRate-API");
        }
        return {
          rates: { ...raw.rates, USD: raw.rates.USD ?? 1 },
          updated: raw.time_last_update_utc ?? null,
        };
      },
    },
    {
      name: "Frankfurter (ECB)",
      url: "https://api.frankfurter.dev/v1/latest?base=USD",
      parse(raw) {
        if (!raw || !raw.rates) {
          throw new Error("Unexpected response from Frankfurter");
        }
        return {
          rates: { USD: 1, ...raw.rates },
          updated: raw.date ?? null,
        };
      },
    },
  ];

  const els = {
    shell: document.querySelector(".shell"),
    amount: document.getElementById("amount"),
    amountWrap: document.getElementById("amount-wrap"),
    amountClear: document.getElementById("amount-clear"),
    amountSymbol: document.getElementById("amount-symbol"),
    amountError: document.getElementById("amount-error"),
    amountErrorText: document.getElementById("amount-error-text"),
    fromTrigger: document.getElementById("from-trigger"),
    fromBadge: document.getElementById("from-badge"),
    fromCode: document.getElementById("from-code"),
    fromName: document.getElementById("from-name"),
    toTrigger: document.getElementById("to-trigger"),
    toBadge: document.getElementById("to-badge"),
    toCode: document.getElementById("to-code"),
    toName: document.getElementById("to-name"),
    swap: document.getElementById("swap"),
    result: document.getElementById("result"),
    resultSymbol: document.getElementById("result-symbol"),
    rateLine: document.getElementById("rate-line"),
    metaLine: document.getElementById("meta-line"),
    status: document.getElementById("status"),
    statusText: document.getElementById("status-text"),
    banner: document.getElementById("banner"),
    bannerText: document.getElementById("banner-text"),
    retry: document.getElementById("retry"),
    copy: document.getElementById("copy"),
    copyLabel: document.getElementById("copy-label"),
    pairList: document.getElementById("pair-list"),
    historyList: document.getElementById("history-list"),
    historyEmpty: document.getElementById("history-empty"),
    clearHistory: document.getElementById("clear-history"),
    popover: document.getElementById("currency-popover"),
    popoverBackdrop: document.getElementById("popover-backdrop"),
    popoverTitle: document.getElementById("popover-title"),
    popoverClose: document.getElementById("popover-close"),
    currencySearch: document.getElementById("currency-search"),
    currencyStatus: document.getElementById("currency-status"),
    currencyList: document.getElementById("currency-list"),
    toast: document.getElementById("toast"),
  };

  const state = {
    rates: null,
    codes: [],
    currencies: new Map(),
    from: DEFAULT_FROM,
    to: DEFAULT_TO,
    updated: null,
    sourceName: null,
    status: "loading",
    populated: false,
    refreshing: false,
    recentCurrencies: [],
    history: [],
  };

  const ui = {
    lastError: "",
    copyValue: null,
    swapAngle: 0,
    toastTimer: null,
    copyTimer: null,
    historyTimer: null,
    closeTimer: null,
    statusTimer: null,
    typeAheadTimer: null,
    typeAhead: "",
    activeTarget: null, // "from" | "to" | null
    activeOptionIndex: -1,
    visibleOptions: [],
  };

  const moneyFormat = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

  const rateFormat = new Intl.NumberFormat("en-US", {
    maximumSignificantDigits: 5,
  });

  let displayNames = null;
  try {
    displayNames = new Intl.DisplayNames(["en"], { type: "currency" });
  } catch {
    displayNames = null;
  }

  /* ----------------------------- formatting ----------------------------- */

  function currencyName(code) {
    if (!displayNames) return code;
    try {
      const name = displayNames.of(code);
      return name && name !== code ? name : code;
    } catch {
      return code;
    }
  }

  function currencySymbol(code) {
    if (!CURRENCY_CODE.test(code)) return "$";
    try {
      const parts = new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: code,
        currencyDisplay: "narrowSymbol",
      }).formatToParts(0);
      const symbol = parts.find((part) => part.type === "currency");
      return symbol ? symbol.value : code;
    } catch {
      return code;
    }
  }

  function formatUpdated(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return {
      short: new Intl.DateTimeFormat(undefined, {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      }).format(date),
      full: new Intl.DateTimeFormat(undefined, {
        dateStyle: "full",
        timeStyle: "short",
      }).format(date),
    };
  }

  function roundToCents(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function badgeTextFor(symbol, code) {
    if (symbol && symbol !== code && symbol.length <= 3) {
      return { text: symbol, isCode: false };
    }
    return { text: code, isCode: true };
  }

  /* ------------------------------- helpers ------------------------------- */

  function setStatus(status) {
    state.status = status;
    const labels = {
      loading: "Fetching…",
      live: "Live",
      cached: "Saved",
      error: "Offline",
    };
    const ariaLabels = {
      loading: "Fetching exchange rates",
      live: "Live exchange rates — activate to refresh",
      cached: "Saved exchange rates from cache — activate to refresh",
      error: "Exchange rates offline — activate to retry",
    };
    els.status.dataset.state = status;
    els.statusText.textContent = labels[status] ?? labels.loading;
    els.status.setAttribute("aria-label", ariaLabels[status] ?? "Refresh exchange rates");
    els.status.title = ariaLabels[status] ?? "Refresh exchange rates";
  }

  function showToast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("is-visible");
    clearTimeout(ui.toastTimer);
    ui.toastTimer = setTimeout(() => {
      els.toast.classList.remove("is-visible");
    }, 2600);
  }

  function setBanner(visible, message) {
    els.banner.hidden = !visible;
    if (message) els.bannerText.textContent = message;
  }

  function setAmountError(message) {
    const invalid = Boolean(message);
    els.amountErrorText.textContent = message;
    els.amountError.hidden = !invalid;
    els.amountWrap.classList.toggle("is-invalid", invalid);
    els.amount.setAttribute("aria-invalid", String(invalid));

    if (invalid && message !== ui.lastError) {
      els.amountWrap.classList.remove("shake");
      void els.amountWrap.offsetWidth;
      els.amountWrap.classList.add("shake");
      els.amountWrap.removeEventListener("animationend", clearShake);
      els.amountWrap.addEventListener("animationend", clearShake, { once: true });
    }
    ui.lastError = message;
  }

  function clearShake() {
    els.amountWrap.classList.remove("shake");
  }

  /* ------------------------------- storage ------------------------------- */

  function readCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || !data.rates || typeof data.rates.USD !== "number") return null;
      if (typeof data.savedAt !== "number" || Date.now() - data.savedAt > CACHE_TTL) return null;
      return data;
    } catch {
      return null;
    }
  }

  function writeCache(rates) {
    try {
      localStorage.setItem(
        CACHE_KEY,
        JSON.stringify({
          rates,
          updated: state.updated,
          sourceName: state.sourceName,
          savedAt: Date.now(),
        })
      );
    } catch {
      /* storage is optional */
    }
  }

  function readPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (!data || typeof data !== "object") return;
      if (CURRENCY_CODE.test(data.from)) state.from = data.from;
      if (CURRENCY_CODE.test(data.to)) state.to = data.to;
      if (Array.isArray(data.recentCurrencies)) {
        state.recentCurrencies = data.recentCurrencies
          .filter((code) => CURRENCY_CODE.test(code))
          .slice(0, MAX_RECENT_CURRENCIES);
      }
      if (Array.isArray(data.history)) {
        state.history = data.history
          .filter(
            (item) =>
              item &&
              typeof item.amount === "number" &&
              Number.isFinite(item.amount) &&
              CURRENCY_CODE.test(item.from) &&
              CURRENCY_CODE.test(item.to) &&
              typeof item.converted === "number" &&
              Number.isFinite(item.converted)
          )
          .slice(0, MAX_HISTORY);
      }
    } catch {
      /* storage is optional */
    }
  }

  function writePrefs() {
    try {
      localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({
          from: state.from,
          to: state.to,
          recentCurrencies: state.recentCurrencies,
          history: state.history,
        })
      );
    } catch {
      /* storage is optional */
    }
  }

  function recordRecentCurrency(code) {
    if (!CURRENCY_CODE.test(code)) return;
    state.recentCurrencies = [
      code,
      ...state.recentCurrencies.filter((item) => item !== code),
    ].slice(0, MAX_RECENT_CURRENCIES);
    writePrefs();
  }

  function recordHistoryEntry() {
    if (!state.rates) return;
    const { amount, error } = validateAmount(els.amount.value);
    if (error || amount === null || amount <= 0) return;

    const fromRate = state.rates[state.from];
    const toRate = state.rates[state.to];
    if (!fromRate || !toRate) return;

    const converted = roundToCents((amount / fromRate) * toRate);
    const rate = toRate / fromRate;

    const existing = state.history[0];
    if (
      existing &&
      existing.amount === amount &&
      existing.from === state.from &&
      existing.to === state.to
    ) {
      return;
    }

    state.history = [
      { amount, from: state.from, to: state.to, converted, rate },
      ...state.history.filter(
        (item) => !(item.amount === amount && item.from === state.from && item.to === state.to)
      ),
    ].slice(0, MAX_HISTORY);

    writePrefs();
    renderHistory();
  }

  function scheduleHistoryRecord() {
    clearTimeout(ui.historyTimer);
    ui.historyTimer = setTimeout(recordHistoryEntry, 1100);
  }

  /* --------------------------------- rates -------------------------------- */

  async function requestSource(source) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
    try {
      const response = await fetch(source.url, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return source.parse(await response.json());
    } finally {
      clearTimeout(timer);
    }
  }

  function isUsable(rates) {
    if (!rates || typeof rates !== "object") return false;
    const codes = Object.keys(rates);
    return (
      typeof rates.USD === "number" &&
      Number.isFinite(rates.USD) &&
      codes.length >= 2 &&
      codes.every((code) => CURRENCY_CODE.test(code) && Number.isFinite(rates[code]))
    );
  }

  async function fetchRates() {
    if (state.refreshing) return;
    state.refreshing = true;

    setStatus("loading");
    if (!state.rates) setBanner(false);
    els.status.disabled = true;

    let loaded = false;
    for (const source of API_SOURCES) {
      try {
        const { rates, updated } = await requestSource(source);
        if (!isUsable(rates)) throw new Error("Invalid rate table");
        applyRates(rates, updated, source.name);
        setBanner(false);
        setStatus("live");
        writeCache(rates);
        loaded = true;
        break;
      } catch (error) {
        console.warn(`Could not load rates from ${source.name}:`, error);
      }
    }

    state.refreshing = false;
    els.status.disabled = false;

    if (loaded) return;

    if (state.rates) {
      setStatus("cached");
      updateMeta();
      showToast("Couldn't refresh. Showing saved rates.");
    } else {
      setStatus("error");
      els.fromTrigger.disabled = true;
      els.toTrigger.disabled = true;
      els.swap.disabled = true;
      els.fromName.textContent = "Unavailable";
      els.toName.textContent = "Unavailable";
      setBanner(true, "Couldn't load exchange rates. Check your connection and try again.");
      renderQuickPairs();
      update();
    }
  }

  function applyRates(rates, updated, sourceName) {
    state.rates = rates;
    state.updated = updated;
    state.sourceName = sourceName;
    populateCurrencies(rates);
    updateMeta();
    renderQuickPairs();
    renderHistory();
    update();
  }

  function populateCurrencies(rates) {
    const codes = Object.keys(rates)
      .filter((code) => CURRENCY_CODE.test(code))
      .sort((a, b) => a.localeCompare(b));

    state.codes = codes;
    state.currencies.clear();

    for (const code of codes) {
      const name = currencyName(code);
      const symbol = currencySymbol(code);
      state.currencies.set(code, {
        code,
        name,
        symbol,
        searchText: `${code} ${name} ${symbol}`.toLowerCase(),
      });
    }

    if (!codes.includes(state.from)) {
      state.from = codes.includes(DEFAULT_FROM) ? DEFAULT_FROM : codes[0];
    }
    if (!codes.includes(state.to)) {
      const preferred = codes.includes(DEFAULT_TO) && DEFAULT_TO !== state.from ? DEFAULT_TO : null;
      state.to = preferred ?? codes.find((code) => code !== state.from) ?? codes[0];
    }

    state.populated = true;
    els.fromTrigger.disabled = false;
    els.toTrigger.disabled = false;
    els.swap.disabled = false;
    syncTriggers();
  }

  function syncTriggers() {
    const fromMeta = state.currencies.get(state.from);
    const toMeta = state.currencies.get(state.to);

    if (fromMeta) {
      const badge = badgeTextFor(fromMeta.symbol, fromMeta.code);
      els.fromBadge.textContent = badge.text;
      els.fromBadge.classList.toggle("is-code", badge.isCode);
      els.fromCode.textContent = fromMeta.code;
      els.fromName.textContent = fromMeta.name;
      els.amountSymbol.textContent = fromMeta.symbol;
    }

    if (toMeta) {
      const badge = badgeTextFor(toMeta.symbol, toMeta.code);
      els.toBadge.textContent = badge.text;
      els.toBadge.classList.toggle("is-code", badge.isCode);
      els.toCode.textContent = toMeta.code;
      els.toName.textContent = toMeta.name;
      els.resultSymbol.textContent = toMeta.symbol;
    }
  }

  function updateMeta() {
    els.metaLine.removeAttribute("title");
    els.metaLine.removeAttribute("aria-label");
    if (!state.rates) {
      els.metaLine.textContent =
        state.status === "error" ? "Exchange rates unavailable" : "Fetching latest rates…";
      return;
    }
    const updated = formatUpdated(state.updated);
    const displayParts = [state.sourceName];
    const accessibleParts = [state.sourceName];
    if (updated) {
      displayParts.push(`Updated ${updated.short}`);
      accessibleParts.push(`Updated ${updated.full}`);
    }
    if (state.status === "cached") {
      displayParts.push("saved on device");
      accessibleParts.push("saved on device");
    }
    els.metaLine.textContent = displayParts.join(" · ");
    const accessibleLabel = accessibleParts.join(" · ");
    els.metaLine.title = accessibleLabel;
    els.metaLine.setAttribute("aria-label", accessibleLabel);
  }

  /* --------------------------------- input -------------------------------- */

  function validateAmount(raw) {
    const value = raw.trim();
    if (value === "" || value === ".") return { amount: null, error: "" };

    if (!/^\d*\.?\d*$/.test(value)) {
      return { amount: null, error: "Enter a valid number — digits and a dot only." };
    }

    const [integerPart, decimalPart = ""] = value.split(".");
    if (integerPart.length > MAX_DIGITS) {
      return { amount: null, error: `Amount can have at most ${MAX_DIGITS} digits.` };
    }
    if (decimalPart.length > MAX_DECIMALS) {
      return { amount: null, error: `Use at most ${MAX_DECIMALS} decimal places.` };
    }

    const amount = Number(value);
    if (!Number.isFinite(amount)) {
      return { amount: null, error: "Enter a valid number." };
    }

    return { amount, error: "" };
  }

  function clampAmount(raw) {
    if (!/^\d*(\.\d*)?$/.test(raw)) return raw;
    const [integerPart, decimalPart] = raw.split(".");
    let output = integerPart.slice(0, MAX_DIGITS);
    if (decimalPart !== undefined) {
      output += "." + decimalPart.slice(0, MAX_DECIMALS);
    }
    return output;
  }

  function update() {
    const { amount, error } = validateAmount(els.amount.value);
    setAmountError(error);

    els.amount.classList.toggle("is-long", els.amount.value.trim().length >= 10);
    els.amountWrap.classList.toggle(
      "is-near-limit",
      els.amount.value.split(".")[0].length >= MAX_DIGITS - 2
    );
    els.amountClear.hidden = els.amount.value.length === 0;

    if (state.populated) {
      syncTriggers();
    }

    const from = state.from;
    const to = state.to;

    if (!state.rates) {
      els.result.textContent = state.status === "error" ? "—" : "···";
      els.result.classList.add("is-muted");
      els.result.classList.remove("is-long");
      els.rateLine.textContent =
        state.status === "error" ? "Exchange rates unavailable" : "Loading exchange rates…";
      els.copy.disabled = true;
      els.result.disabled = true;
      els.result.setAttribute("aria-label", "Copy converted amount");
      ui.copyValue = null;
      return;
    }

    if (amount === null) {
      els.result.textContent = "—";
      els.result.classList.add("is-muted");
      els.result.classList.remove("is-long");
      els.rateLine.textContent = error
        ? "Fix the amount to see a conversion"
        : "Enter an amount to convert";
      els.copy.disabled = true;
      els.result.disabled = true;
      els.result.setAttribute("aria-label", "Copy converted amount");
      ui.copyValue = null;
      return;
    }

    const fromRate = state.rates[from];
    const toRate = state.rates[to];
    if (!fromRate || !toRate) {
      els.result.textContent = "—";
      els.result.classList.add("is-muted");
      els.result.classList.remove("is-long");
      els.rateLine.textContent = "This currency isn't supported right now";
      els.copy.disabled = true;
      els.result.disabled = true;
      els.result.setAttribute("aria-label", "Copy converted amount");
      ui.copyValue = null;
      return;
    }

    const converted = (amount / fromRate) * toRate;
    const rounded = roundToCents(converted);
    const formatted = moneyFormat.format(converted);

    els.result.textContent = formatted;
    els.result.disabled = false;
    els.result.setAttribute("aria-label", `Copy ${formatted} converted amount`);
    els.result.classList.remove("is-muted");
    els.result.classList.toggle("is-long", formatted.length >= 11);
    els.copy.disabled = false;
    ui.copyValue = rounded.toFixed(2);

    els.rateLine.textContent = `1 ${from} = ${rateFormat.format(toRate / fromRate)} ${to}`;

    renderQuickPairs();
  }

  /* ----------------------- quick pairs & history -------------------------- */

  function createArrowSvg(className) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.5");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    if (className) svg.setAttribute("class", className);

    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    line.setAttribute("d", "M5 12h14");
    const head = document.createElementNS("http://www.w3.org/2000/svg", "path");
    head.setAttribute("d", "m13 6 6 6-6 6");
    svg.append(line, head);
    return svg;
  }

  function renderQuickPairs() {
    const fragment = document.createDocumentFragment();

    for (const [from, to] of DEFAULT_PAIRS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "pair-btn";
      const isActive = state.from === from && state.to === to;
      btn.setAttribute("aria-pressed", String(isActive));
      if (isActive) {
        btn.classList.add("is-active");
      }
      btn.disabled = !state.populated;

      const checkSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      checkSvg.setAttribute("class", "pair-check");
      checkSvg.setAttribute("viewBox", "0 0 24 24");
      checkSvg.setAttribute("fill", "none");
      checkSvg.setAttribute("stroke", "currentColor");
      checkSvg.setAttribute("stroke-width", "1.75");
      checkSvg.setAttribute("stroke-linecap", "round");
      checkSvg.setAttribute("stroke-linejoin", "round");
      checkSvg.setAttribute("aria-hidden", "true");
      const checkPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
      checkPath.setAttribute("d", "m5 12 5 5L20 7");
      checkSvg.appendChild(checkPath);

      const fromSpan = document.createElement("span");
      fromSpan.textContent = from;
      const srArrow = document.createElement("span");
      srArrow.className = "sr-only";
      srArrow.textContent = " to ";
      const toSpan = document.createElement("span");
      toSpan.textContent = to;

      btn.append(checkSvg, fromSpan, createArrowSvg(), srArrow, toSpan);
      btn.addEventListener("click", () => {
        if (!state.populated) return;
        state.from = from;
        state.to = to;
        recordRecentCurrency(from);
        recordRecentCurrency(to);
        update();
        recordHistoryEntry();
      });

      fragment.appendChild(btn);
    }

    els.pairList.replaceChildren(fragment);
  }

  function renderHistory() {
    const hasItems = state.history.length > 0;
    els.clearHistory.hidden = !hasItems;
    els.historyEmpty.hidden = hasItems;

    if (!hasItems) {
      els.historyList.replaceChildren();
      return;
    }

    const fragment = document.createDocumentFragment();
    for (const item of state.history) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "history-row";

      const amounts = document.createElement("span");
      amounts.className = "history-amounts";

      const fromText = document.createElement("span");
      fromText.className = "history-from";
      fromText.textContent = `${moneyFormat.format(item.amount)} ${item.from}`;

      const toText = document.createElement("span");
      toText.className = "history-to";
      toText.textContent = `${moneyFormat.format(item.converted)} ${item.to}`;

      amounts.append(fromText, createArrowSvg("history-arrow"), toText);

      const rateText = document.createElement("span");
      rateText.className = "history-rate";
      rateText.textContent = `1 ${item.from} = ${rateFormat.format(item.rate)} ${item.to}`;

      btn.append(amounts, rateText);
      btn.setAttribute("aria-label", `Restore ${item.amount} ${item.from} to ${item.to}`);
      btn.addEventListener("click", () => {
        if (!state.populated) return;
        els.amount.value = String(item.amount);
        state.from = item.from;
        state.to = item.to;
        writePrefs();
        update();
        els.amount.focus({ preventScroll: true });
      });

      li.appendChild(btn);
      fragment.appendChild(li);
    }

    els.historyList.replaceChildren(fragment);
  }

  /* --------------------------- currency popover --------------------------- */

  function isMobileLayout() {
    return window.innerWidth <= 560;
  }

  function shouldAutoFocusSearch() {
    return !isMobileLayout() && !window.matchMedia("(pointer: coarse)").matches;
  }

  function setBodyScrollLock(locked) {
    document.documentElement.classList.toggle("has-popover-open", locked);
    document.body.classList.toggle("has-popover-open", locked);
  }

  function positionPopover(trigger) {
    if (isMobileLayout()) {
      const vv = window.visualViewport;
      if (vv) {
        const keyboardOffset = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
        const maxSheetHeight = Math.max(200, Math.floor(vv.height * 0.85));
        els.popover.style.left = "";
        els.popover.style.top = "";
        els.popover.style.bottom = `${Math.round(keyboardOffset)}px`;
        els.popover.style.maxHeight = `${maxSheetHeight}px`;
      } else {
        els.popover.style.left = "";
        els.popover.style.top = "";
        els.popover.style.bottom = "";
        els.popover.style.maxHeight = "";
      }
      return;
    }

    const rect = trigger.getBoundingClientRect();
    const popWidth = Math.min(380, window.innerWidth - 24);

    let left = rect.right - popWidth;
    if (left < 12) left = 12;
    if (left + popWidth > window.innerWidth - 12) {
      left = window.innerWidth - popWidth - 12;
    }

    const spaceBelow = window.innerHeight - rect.bottom - 20;
    const spaceAbove = rect.top - 20;

    els.popover.style.left = `${Math.round(left)}px`;
    if (spaceBelow >= 260 || spaceBelow >= spaceAbove) {
      els.popover.style.top = `${Math.round(rect.bottom + 8)}px`;
      els.popover.style.bottom = "auto";
      els.popover.style.maxHeight = `${Math.max(200, Math.min(420, Math.floor(spaceBelow)))}px`;
    } else {
      els.popover.style.top = "auto";
      els.popover.style.bottom = `${Math.round(window.innerHeight - rect.top + 8)}px`;
      els.popover.style.maxHeight = `${Math.max(200, Math.min(420, Math.floor(spaceAbove)))}px`;
    }
  }

  function renderCurrencyOptions(query) {
    const trimmed = query.trim().toLowerCase();
    const selectedCode = ui.activeTarget === "from" ? state.from : state.to;
    const fragment = document.createDocumentFragment();
    ui.visibleOptions = [];
    ui.activeOptionIndex = -1;

    function buildOption(code) {
      const info = state.currencies.get(code);
      if (!info) return null;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "currency-option";
      btn.setAttribute("role", "option");
      btn.id = `opt-${code}-${ui.visibleOptions.length}`;
      const isSelected = code === selectedCode;
      btn.setAttribute("aria-selected", String(isSelected));
      btn.dataset.code = code;

      const badge = document.createElement("span");
      const badgeInfo = badgeTextFor(info.symbol, info.code);
      badge.className = badgeInfo.isCode ? "currency-badge is-code" : "currency-badge";
      badge.textContent = badgeInfo.text;
      badge.setAttribute("aria-hidden", "true");

      const codeEl = document.createElement("span");
      codeEl.className = "option-code";
      codeEl.textContent = info.code;

      const nameEl = document.createElement("span");
      nameEl.className = "option-name";
      nameEl.textContent = info.name;

      const checkSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      checkSvg.setAttribute("class", "option-check");
      checkSvg.setAttribute("viewBox", "0 0 24 24");
      checkSvg.setAttribute("fill", "none");
      checkSvg.setAttribute("stroke", "currentColor");
      checkSvg.setAttribute("stroke-width", "1.75");
      checkSvg.setAttribute("stroke-linecap", "round");
      checkSvg.setAttribute("stroke-linejoin", "round");
      checkSvg.setAttribute("aria-hidden", "true");
      const checkPath = document.createElementNS("http://www.w3.org/2000/svg", "path");
      checkPath.setAttribute("d", "m5 12 5 5L20 7");
      checkSvg.appendChild(checkPath);

      btn.append(badge, codeEl, nameEl, checkSvg);
      btn.addEventListener("click", () => selectCurrency(code));

      const index = ui.visibleOptions.length;
      ui.visibleOptions.push(btn);
      if (isSelected && ui.activeOptionIndex === -1) {
        ui.activeOptionIndex = index;
      }
      return btn;
    }

    function appendGroup(label, codes, groupKey) {
      if (codes.length === 0) return;
      const group = document.createElement("div");
      group.setAttribute("role", "group");
      const headingId = `group-${groupKey}`;
      group.setAttribute("aria-labelledby", headingId);

      const heading = document.createElement("div");
      heading.id = headingId;
      heading.className = "list-group-label";
      heading.setAttribute("role", "presentation");
      heading.textContent = label;
      group.appendChild(heading);

      for (const code of codes) {
        const option = buildOption(code);
        if (option) group.appendChild(option);
      }

      fragment.appendChild(group);
    }

    if (!trimmed) {
      const recent = state.recentCurrencies.filter((c) => state.currencies.has(c));
      const popular = POPULAR_CURRENCIES.filter(
        (c) => state.currencies.has(c) && !recent.includes(c)
      );

      appendGroup("Recent", recent, "recent");
      appendGroup("Popular", popular, "popular");
      appendGroup("All currencies", state.codes, "all");
    } else {
      const matches = [];
      for (const code of state.codes) {
        const info = state.currencies.get(code);
        if (info && info.searchText.includes(trimmed)) {
          matches.push(info);
        }
      }

      matches.sort((a, b) => {
        const aCodeExact = a.code.toLowerCase() === trimmed ? 0 : 1;
        const bCodeExact = b.code.toLowerCase() === trimmed ? 0 : 1;
        if (aCodeExact !== bCodeExact) return aCodeExact - bCodeExact;

        const aCodeStart = a.code.toLowerCase().startsWith(trimmed) ? 0 : 1;
        const bCodeStart = b.code.toLowerCase().startsWith(trimmed) ? 0 : 1;
        if (aCodeStart !== bCodeStart) return aCodeStart - bCodeStart;

        const aNameStart = a.name.toLowerCase().startsWith(trimmed) ? 0 : 1;
        const bNameStart = b.name.toLowerCase().startsWith(trimmed) ? 0 : 1;
        if (aNameStart !== bNameStart) return aNameStart - bNameStart;

        return a.code.localeCompare(b.code);
      });

      if (matches.length === 0) {
        const empty = document.createElement("div");
        empty.className = "list-empty";
        empty.textContent = `No currencies matching “${query.trim()}”`;
        fragment.appendChild(empty);
      } else {
        for (const info of matches) {
          const option = buildOption(info.code);
          if (option) fragment.appendChild(option);
        }
      }
    }

    els.currencyList.replaceChildren(fragment);

    if (ui.activeOptionIndex === -1 && ui.visibleOptions.length > 0) {
      ui.activeOptionIndex = 0;
    }
    setActiveOption(ui.activeOptionIndex, false);
    announceCurrencyCount(trimmed, query.trim(), ui.visibleOptions.length);
  }

  function announceCurrencyCount(trimmed, rawQuery, count) {
    clearTimeout(ui.statusTimer);
    const updateStatus = () => {
      if (!trimmed) {
        els.currencyStatus.textContent = `${state.codes.length} currencies available`;
      } else if (count === 0) {
        els.currencyStatus.textContent = `No currencies matching ${rawQuery}`;
      } else if (count === 1) {
        els.currencyStatus.textContent = "1 currency found";
      } else {
        els.currencyStatus.textContent = `${count} currencies found`;
      }
    };

    if (!trimmed) {
      updateStatus();
    } else {
      ui.statusTimer = setTimeout(updateStatus, 220);
    }
  }

  function setActiveOption(index, scroll = true) {
    if (ui.visibleOptions.length === 0) {
      els.currencySearch.removeAttribute("aria-activedescendant");
      els.currencyList.removeAttribute("aria-activedescendant");
      return;
    }

    const clamped = Math.max(0, Math.min(index, ui.visibleOptions.length - 1));
    for (let i = 0; i < ui.visibleOptions.length; i++) {
      ui.visibleOptions[i].classList.toggle("is-active", i === clamped);
    }
    ui.activeOptionIndex = clamped;
    const activeEl = ui.visibleOptions[clamped];
    els.currencySearch.setAttribute("aria-activedescendant", activeEl.id);
    els.currencyList.setAttribute("aria-activedescendant", activeEl.id);
    if (scroll) {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }

  function handleListboxTypeAhead(char) {
    clearTimeout(ui.typeAheadTimer);
    ui.typeAhead += char.toLowerCase();
    ui.typeAheadTimer = setTimeout(() => {
      ui.typeAhead = "";
    }, 700);

    const startIndex = Math.max(0, ui.activeOptionIndex);
    const total = ui.visibleOptions.length;
    for (let offset = 0; offset < total; offset++) {
      const index = (startIndex + offset) % total;
      const option = ui.visibleOptions[index];
      const code = option.dataset.code || "";
      const info = state.currencies.get(code);
      if (
        info &&
        (info.code.toLowerCase().startsWith(ui.typeAhead) ||
          info.name.toLowerCase().startsWith(ui.typeAhead))
      ) {
        setActiveOption(index, true);
        return;
      }
    }
  }

  function openPopover(target) {
    if (!state.populated) return;

    if (ui.activeTarget === target && !els.popover.hidden) {
      closePopover();
      return;
    }

    clearTimeout(ui.closeTimer);
    ui.activeTarget = target;
    const trigger = target === "from" ? els.fromTrigger : els.toTrigger;
    const otherTrigger = target === "from" ? els.toTrigger : els.fromTrigger;

    trigger.setAttribute("aria-expanded", "true");
    otherTrigger.setAttribute("aria-expanded", "false");
    els.currencySearch.setAttribute("aria-expanded", "true");
    els.popoverTitle.textContent =
      target === "from" ? "Select source currency" : "Select destination currency";

    els.currencySearch.value = "";
    renderCurrencyOptions("");

    if (els.shell) {
      els.shell.inert = true;
      els.shell.setAttribute("aria-hidden", "true");
    }
    els.popoverBackdrop.hidden = false;
    els.popover.hidden = false;
    setBodyScrollLock(true);
    positionPopover(trigger);

    requestAnimationFrame(() => {
      els.popoverBackdrop.classList.add("is-open");
      els.popover.classList.add("is-open");
      if (shouldAutoFocusSearch()) {
        els.currencySearch.focus({ preventScroll: true });
      } else {
        els.currencyList.focus({ preventScroll: true });
      }
      if (ui.activeOptionIndex >= 0 && ui.visibleOptions[ui.activeOptionIndex]) {
        ui.visibleOptions[ui.activeOptionIndex].scrollIntoView({ block: "center" });
      }
    });
  }

  function closePopover(restoreFocus = true) {
    if (els.popover.hidden) return;
    const target = ui.activeTarget;
    ui.activeTarget = null;

    els.fromTrigger.setAttribute("aria-expanded", "false");
    els.toTrigger.setAttribute("aria-expanded", "false");
    els.currencySearch.setAttribute("aria-expanded", "false");
    els.popoverBackdrop.classList.remove("is-open");
    els.popover.classList.remove("is-open");
    setBodyScrollLock(false);
    if (els.shell) {
      els.shell.inert = false;
      els.shell.removeAttribute("aria-hidden");
    }

    clearTimeout(ui.closeTimer);
    ui.closeTimer = setTimeout(() => {
      if (ui.activeTarget === null) {
        els.popoverBackdrop.hidden = true;
        els.popover.hidden = true;
        els.popover.style.left = "";
        els.popover.style.top = "";
        els.popover.style.bottom = "";
        els.popover.style.maxHeight = "";
      }
    }, 170);

    if (restoreFocus && target) {
      const trigger = target === "from" ? els.fromTrigger : els.toTrigger;
      trigger.focus({ preventScroll: true });
    }
  }

  function selectCurrency(code) {
    if (!ui.activeTarget || !state.currencies.has(code)) return;

    if (ui.activeTarget === "from") {
      state.from = code;
    } else {
      state.to = code;
    }

    recordRecentCurrency(code);
    closePopover(true);
    update();
    recordHistoryEntry();
  }

  /* -------------------------------- actions ------------------------------- */

  function handleAmountInput() {
    const raw = els.amount.value;
    const clamped = clampAmount(raw);

    if (clamped !== raw) {
      const [integerPart] = raw.split(".");
      const message =
        integerPart.length > MAX_DIGITS
          ? `Maximum ${MAX_DIGITS} digits allowed.`
          : `Maximum ${MAX_DECIMALS} decimal places allowed.`;
      els.amount.value = clamped;
      showToast(message);
    }

    update();
    scheduleHistoryRecord();
  }

  function swapCurrencies() {
    if (!state.populated) return;

    const prevFrom = state.from;
    state.from = state.to;
    state.to = prevFrom;
    writePrefs();

    ui.swapAngle += 180;
    const icon = els.swap.querySelector("svg");
    if (icon) icon.style.transform = `rotate(${ui.swapAngle}deg)`;

    update();
    recordHistoryEntry();
  }

  async function copyResult() {
    if (ui.copyValue === null) return;
    const text = ui.copyValue;

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        throw new Error("Clipboard API unavailable");
      }
    } catch {
      const helper = document.createElement("textarea");
      helper.value = text;
      helper.setAttribute("readonly", "");
      helper.style.position = "fixed";
      helper.style.top = "-1000px";
      helper.style.opacity = "0";
      document.body.appendChild(helper);
      helper.select();
      try {
        document.execCommand("copy");
      } catch {
        showToast("Copy isn't available in this browser.");
        helper.remove();
        return;
      }
      helper.remove();
    }

    els.copy.classList.add("is-done");
    els.copyLabel.textContent = "Copied";
    els.copy.setAttribute("aria-label", "Copied");
    showToast("Copied to clipboard");
    recordHistoryEntry();

    clearTimeout(ui.copyTimer);
    ui.copyTimer = setTimeout(() => {
      els.copy.classList.remove("is-done");
      els.copyLabel.textContent = "Copy";
      els.copy.setAttribute("aria-label", "Copy converted amount");
    }, 1600);
  }

  /* --------------------------------- events ------------------------------- */

  els.amountWrap.addEventListener("click", (event) => {
    if (!event.target.closest("button")) {
      els.amount.focus();
    }
  });

  els.amount.addEventListener("input", handleAmountInput);
  els.amount.addEventListener("focus", () => els.amount.select());
  els.amount.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      update();
      recordHistoryEntry();
    }
  });
  els.amount.addEventListener("blur", () => {
    const raw = els.amount.value.trim();
    if (raw !== els.amount.value) {
      els.amount.value = raw;
      update();
    }
    recordHistoryEntry();
  });

  els.amountClear.addEventListener("click", () => {
    els.amount.value = "";
    handleAmountInput();
    els.amount.focus({ preventScroll: true });
  });

  els.fromTrigger.addEventListener("click", () => openPopover("from"));
  els.toTrigger.addEventListener("click", () => openPopover("to"));

  els.swap.addEventListener("click", () => {
    swapCurrencies();
    els.swap.focus({ preventScroll: true });
  });

  els.copy.addEventListener("click", copyResult);
  els.result.addEventListener("click", copyResult);
  els.retry.addEventListener("click", fetchRates);
  els.status.addEventListener("click", () => {
    if (!state.refreshing) fetchRates();
  });

  els.clearHistory.addEventListener("click", () => {
    state.history = [];
    writePrefs();
    renderHistory();
  });

  els.currencySearch.addEventListener("input", () => {
    renderCurrencyOptions(els.currencySearch.value);
  });

  els.currencySearch.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveOption(ui.activeOptionIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveOption(ui.activeOptionIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActiveOption(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActiveOption(ui.visibleOptions.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      const active = ui.visibleOptions[ui.activeOptionIndex];
      if (active && active.dataset.code) {
        selectCurrency(active.dataset.code);
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      closePopover(true);
    }
  });

  els.currencyList.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveOption(ui.activeOptionIndex + 1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveOption(ui.activeOptionIndex - 1);
    } else if (event.key === "Home") {
      event.preventDefault();
      setActiveOption(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActiveOption(ui.visibleOptions.length - 1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const active = ui.visibleOptions[ui.activeOptionIndex];
      if (active && active.dataset.code) {
        selectCurrency(active.dataset.code);
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      closePopover(true);
    } else if (/^[a-z0-9]$/i.test(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      handleListboxTypeAhead(event.key);
    }
  });

  els.popover.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;

    const focusables = [els.currencySearch, els.popoverClose, els.currencyList].filter(Boolean);
    if (focusables.length === 0) return;

    const currentIndex = focusables.indexOf(document.activeElement);
    event.preventDefault();
    if (currentIndex === -1) {
      focusables[0].focus();
      return;
    }
    const nextIndex = event.shiftKey
      ? (currentIndex - 1 + focusables.length) % focusables.length
      : (currentIndex + 1) % focusables.length;
    focusables[nextIndex].focus();
  });

  els.popoverClose.addEventListener("click", () => closePopover(true));
  els.popoverBackdrop.addEventListener("click", () => closePopover(true));

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !els.popover.hidden) {
      event.preventDefault();
      closePopover(true);
      return;
    }

    if (
      (event.key === "s" || event.key === "S") &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      els.popover.hidden
    ) {
      const activeTag = document.activeElement?.tagName;
      if (activeTag !== "INPUT" && activeTag !== "TEXTAREA") {
        event.preventDefault();
        swapCurrencies();
      }
    }
  });

  window.addEventListener("resize", () => {
    if (!els.popover.hidden && ui.activeTarget) {
      const trigger = ui.activeTarget === "from" ? els.fromTrigger : els.toTrigger;
      positionPopover(trigger);
    }
  });

  if (window.visualViewport) {
    const syncViewportSheet = () => {
      if (!els.popover.hidden && ui.activeTarget && isMobileLayout()) {
        const trigger = ui.activeTarget === "from" ? els.fromTrigger : els.toTrigger;
        positionPopover(trigger);
      }
    };
    window.visualViewport.addEventListener("resize", syncViewportSheet);
    window.visualViewport.addEventListener("scroll", syncViewportSheet);
  }

  /* ---------------------------------- init -------------------------------- */

  function init() {
    readPrefs();
    renderQuickPairs();
    renderHistory();

    const cached = readCache();
    if (cached) {
      applyRates(cached.rates, cached.updated, cached.sourceName ?? "Saved rates");
      setStatus("cached");
      updateMeta();
    }

    update();
    updateMeta();
    fetchRates();
  }

  init();
})();
