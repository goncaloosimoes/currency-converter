/* ---------------------------------------------------------------
   Currency Converter — app logic
   Rates come from ExchangeRate-API's free, keyless endpoint.
   Frankfurter (ECB) is used as a secondary fallback.
---------------------------------------------------------------- */

(() => {
  "use strict";

  const CACHE_KEY = "currency-converter.rates.v1";
  const CACHE_TTL = 1000 * 60 * 60 * 24 * 7; // 7 days
  const REQUEST_TIMEOUT = 12000;
  const DEFAULT_FROM = "USD";
  const DEFAULT_TO = "EUR";
  const MAX_DIGITS = 9;
  const MAX_DECIMALS = 2;
  const CURRENCY_CODE = /^[A-Z]{3}$/;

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
    form: document.getElementById("converter"),
    amount: document.getElementById("amount"),
    amountWrap: document.getElementById("amount-wrap"),
    amountSymbol: document.getElementById("amount-symbol"),
    amountError: document.getElementById("amount-error"),
    from: document.getElementById("from"),
    to: document.getElementById("to"),
    swap: document.getElementById("swap"),
    result: document.getElementById("result"),
    resultCode: document.getElementById("result-code"),
    rateLine: document.getElementById("rate-line"),
    metaLine: document.getElementById("meta-line"),
    status: document.getElementById("status"),
    statusText: document.getElementById("status-text"),
    banner: document.getElementById("banner"),
    bannerText: document.getElementById("banner-text"),
    retry: document.getElementById("retry"),
    copy: document.getElementById("copy"),
    toast: document.getElementById("toast"),
  };

  const state = {
    rates: null,
    updated: null,
    sourceName: null,
    status: "loading",
    populated: false,
    refreshing: false,
  };

  const ui = {
    lastError: "",
    copyValue: null,
    swapAngle: 0,
    toastTimer: null,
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
    return date.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function roundToCents(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  /* ------------------------------- helpers ------------------------------- */

  function setStatus(status) {
    state.status = status;
    const labels = {
      loading: "Fetching rates…",
      live: "Live rates",
      cached: "Saved rates",
      error: "Rates offline",
    };
    els.status.dataset.state = status;
    els.statusText.textContent = labels[status] ?? labels.loading;
    els.status.setAttribute("aria-label", `${labels[status] ?? "Rates"} — tap to refresh`);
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
    els.amountError.textContent = message;
    const invalid = Boolean(message);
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
      for (const select of [els.from, els.to]) {
        select.replaceChildren(new Option("Rates unavailable", ""));
        select.disabled = true;
      }
      els.swap.disabled = true;
      setBanner(true, "Couldn't load exchange rates. Check your connection and try again.");
      update();
    }
  }

  function applyRates(rates, updated, sourceName) {
    state.rates = rates;
    state.updated = updated;
    state.sourceName = sourceName;
    populateCurrencies(rates);
    updateMeta();
    update();
  }

  function populateCurrencies(rates) {
    const codes = Object.keys(rates)
      .filter((code) => CURRENCY_CODE.test(code))
      .sort((a, b) => a.localeCompare(b));

    const previousFrom = els.from.value;
    const previousTo = els.to.value;
    const keepFrom = state.populated && codes.includes(previousFrom);
    const keepTo = state.populated && codes.includes(previousTo);

    for (const select of [els.from, els.to]) {
      const fragment = document.createDocumentFragment();

      for (const code of codes) {
        const option = document.createElement("option");
        const name = currencyName(code);
        option.value = code;
        option.textContent = name === code ? code : `${code} — ${name}`;
        fragment.appendChild(option);
      }

      select.replaceChildren(fragment);
      select.disabled = false;
    }

    els.from.value = keepFrom
      ? previousFrom
      : codes.includes(DEFAULT_FROM)
        ? DEFAULT_FROM
        : codes[0];

    if (keepTo) {
      els.to.value = previousTo;
    } else {
      const preferred =
        codes.includes(DEFAULT_TO) && DEFAULT_TO !== els.from.value ? DEFAULT_TO : null;
      els.to.value =
        preferred ?? codes.find((code) => code !== els.from.value) ?? codes[0];
    }

    state.populated = true;
    els.swap.disabled = false;
  }

  function updateMeta() {
    if (!state.rates) {
      els.metaLine.textContent = "Fetching latest exchange rates…";
      return;
    }
    const updated = formatUpdated(state.updated);
    const parts = [`Rates by ${state.sourceName}`];
    if (updated) parts.push(`Updated ${updated}`);
    if (state.status === "cached") parts.push("saved on this device");
    els.metaLine.textContent = parts.join(" · ");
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

    const from = els.from.value;
    const to = els.to.value;

    if (CURRENCY_CODE.test(from)) {
      els.amountSymbol.textContent = currencySymbol(from);
    }
    els.resultCode.textContent = CURRENCY_CODE.test(to) ? to : "";
    els.resultCode.hidden = !CURRENCY_CODE.test(to);

    if (!state.rates) {
      els.result.textContent = state.status === "error" ? "—" : "···";
      els.rateLine.textContent =
        state.status === "error" ? "Exchange rates unavailable." : "Loading exchange rates…";
      els.copy.disabled = true;
      ui.copyValue = null;
      return;
    }

    if (amount === null) {
      els.result.textContent = "—";
      els.rateLine.textContent = error
        ? "Fix the amount to see a conversion."
        : "Enter an amount to convert.";
      els.copy.disabled = true;
      ui.copyValue = null;
      return;
    }

    const fromRate = state.rates[from];
    const toRate = state.rates[to];
    if (!fromRate || !toRate) {
      els.result.textContent = "—";
      els.rateLine.textContent = "This currency isn't supported right now.";
      els.copy.disabled = true;
      ui.copyValue = null;
      return;
    }

    const converted = (amount / fromRate) * toRate;
    const rounded = roundToCents(converted);

    els.result.textContent = moneyFormat.format(converted);
    els.copy.disabled = false;
    ui.copyValue = rounded.toFixed(2);
    els.rateLine.textContent = `1 ${from} = ${rateFormat.format(toRate / fromRate)} ${to}`;
  }

  /* -------------------------------- actions ------------------------------- */

  function handleAmountInput() {
    const raw = els.amount.value;
    const clamped = clampAmount(raw);

    if (clamped !== raw) {
      const [integerPart, decimalPart = ""] = raw.split(".");
      const message =
        integerPart.length > MAX_DIGITS
          ? `Maximum ${MAX_DIGITS} digits allowed.`
          : `Maximum ${MAX_DECIMALS} decimal places allowed.`;
      els.amount.value = clamped;
      showToast(message);
    }

    update();
  }

  function swapCurrencies() {
    if (!state.populated) return;

    const from = els.from.value;
    els.from.value = els.to.value;
    els.to.value = from;

    ui.swapAngle += 180;
    const icon = els.swap.querySelector("svg");
    if (icon) icon.style.transform = `rotate(${ui.swapAngle}deg)`;

    update();
    els.swap.focus({ preventScroll: true });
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
    els.copy.setAttribute("aria-label", "Copied");
    showToast("Copied to clipboard");
    setTimeout(() => {
      els.copy.classList.remove("is-done");
      els.copy.setAttribute("aria-label", "Copy converted amount");
    }, 1600);
  }

  /* --------------------------------- events ------------------------------- */

  els.form.addEventListener("submit", (event) => {
    event.preventDefault();
    update();
  });

  els.amount.addEventListener("input", handleAmountInput);
  els.from.addEventListener("change", update);
  els.to.addEventListener("change", update);
  els.swap.addEventListener("click", swapCurrencies);
  els.copy.addEventListener("click", copyResult);
  els.retry.addEventListener("click", fetchRates);
  els.status.addEventListener("click", () => {
    if (!state.refreshing) fetchRates();
  });

  els.amount.addEventListener("blur", () => {
    const raw = els.amount.value.trim();
    if (raw !== els.amount.value) {
      els.amount.value = raw;
      update();
    }
  });

  /* ---------------------------------- init -------------------------------- */

  function init() {
    const cached = readCache();
    if (cached) {
      applyRates(cached.rates, cached.updated, cached.sourceName ?? "saved rates");
      setStatus("cached");
      updateMeta();
    }

    update();
    updateMeta();
    fetchRates();
  }

  init();
})();
