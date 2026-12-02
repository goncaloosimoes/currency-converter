<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo_dark_mode_256.jpg" />
    <img
      src="assets/logo_light_mode_256.jpg"
      width="40"
      height="40"
      alt=""
      align="middle"
    />
  </picture>
  Currency Converter
</h1>

A client-side currency converter built with vanilla HTML, CSS, and JavaScript. It needs no build step or runtime dependencies.

[Open Currency Converter](https://goncaloosimoes.github.io/currency-converter/)

[![CI](https://github.com/goncaloosimoes/currency-converter/actions/workflows/ci.yml/badge.svg)](https://github.com/goncaloosimoes/currency-converter/actions/workflows/ci.yml)

## Features

- Converts currencies as you type, with up to 9 whole-number digits and 2 decimal places.
- Search currencies, swap the selected pair, or copy the converted amount.
- Browse frequent pairs and recent conversions.
- Uses live exchange rates, with a cached fallback for offline use.
- Responsive desktop and mobile layouts, light and dark themes, keyboard shortcuts, and accessible controls.

## Project structure

```text
.
├── index.html
├── src/
│   ├── app.js
│   └── styles.css
├── assets/
├── tests/
└── .github/workflows/
```

The root `index.html` loads files directly from `src/`; no build step is required.

## Run locally

Serve the project with Python or any static file server:

```bash
python3 -m http.server 4173
```

Open <http://localhost:4173>. No install or build is needed to run the app.

## Input rules

- Enter digits and an optional decimal point. Invalid input shows an inline error.
- Extra digits or decimal places are trimmed to the 9-digit and 2-decimal limits.
- Results are rounded and displayed to 2 decimal places.
- Clearing the amount pauses conversion; selecting the same currency shows an identity conversion.

## Rates and storage

The app fetches USD-based rates from [ExchangeRate-API](https://www.exchangerate-api.com) and falls back to [Frankfurter](https://frankfurter.dev). Cross-rates are calculated as `amount / rate[from] * rate[to]`.

Successful rates are cached in `localStorage` for up to 7 days. A valid cache is shown while fresh rates load. Currency preferences and recent conversions are also stored locally. No API key or application server is required.

## Development

Checks require Node.js 22+ and the development dependencies:

```bash
npm ci
npx playwright install chromium
npm run validate
npm run test:smoke
```

GitHub Actions runs linting, formatting, link checks, Playwright smoke tests, and Lighthouse CI. A successful push to `main` deploys the static app to GitHub Pages.
