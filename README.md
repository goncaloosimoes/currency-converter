# Currency Converter

A fast, dependency-free currency converter built with vanilla HTML, CSS and JavaScript. Type an amount, pick two currencies, and the converted value updates instantly using live exchange rates.

## Features

- **Instant conversion** — the result updates as soon as the amount or either currency changes.
- **Up to 9 digits** — amounts are limited to nine whole digits with up to two decimals, and extra digits are trimmed with a short notice.
- **166 currencies**, sorted alphabetically by ISO code, with full currency names.
- **Validation** — non-numeric input is rejected with an inline alert, red field state and a shake animation.
- **Rounding** — the converted amount is always displayed with two decimal places.
- **Swap currencies** — one click flips the source and destination selections.
- **Copy result** — copy the converted amount to the clipboard in one click.
- **Live rates** — fetched on load from [ExchangeRate-API](https://www.exchangerate-api.com) (no API key required), with [Frankfurter](https://frankfurter.dev) (ECB data) as a fallback.
- **Offline friendly** — rates are cached in `localStorage` for up to seven days, so the app keeps working if a refresh fails.
- **Accessible & responsive** — labelled controls, ARIA live regions, keyboard support, focus styles, reduced-motion support, and light/dark themes that follow the OS preference.

## Getting started

No build step or npm install is needed. Serve the folder with any static file server:

```bash
# Python
python3 -m http.server 4173

# or Node.js
npx serve .
```

Then open <http://localhost:4173>.

Opening `index.html` directly in a browser also works, although the clipboard fallback and some browsers' storage rules behave best over HTTP.

## How it works

1. On first load the app asks `https://open.er-api.com/v6/latest/USD` for a USD-based rate table and computes any cross-rate as `amount / rate[from] * rate[to]`.
2. If that request fails, it tries `https://api.frankfurter.dev/v1/latest?base=USD`.
3. Successful rate tables are cached in `localStorage` (`currency-converter.rates.v1`) with a seven-day expiry. Cached rates render immediately on the next visit while a fresh request runs in the background.
4. If both providers fail and no cache exists, a retry banner is shown. The pill in the header also refreshes rates on click.

The app displays 166 currencies. Currency names come from the browser's `Intl.DisplayNames` API, so no large currency-name file is bundled.

## Project structure

```
.
├── index.html   # Markup: amount field, currency selects, result panel
├── styles.css   # Theme, layout, responsive and reduced-motion styles
├── app.js       # Rate fetching, caching, validation and conversion logic
└── README.md
```

## Input rules

| Rule                                     | Behaviour                                                          |
| ---------------------------------------- | ------------------------------------------------------------------ |
| Empty input                              | Result shows `—` and a hint, no error                              |
| More than 9 whole digits                 | Extra digits removed with a toast                                  |
| More than 2 decimal places               | Extra decimals removed with a toast                                |
| Letters, spaces, commas or multiple dots | Inline "Enter a valid number" alert; conversion pauses until fixed |
| Same source and destination              | Shows an identity conversion (`1 USD = 1 USD`)                     |

## Notes

- Free rate APIs are typically updated daily (ExchangeRate-API's free tier is daily; Frankfurter is ECB working-day data), so the timestamp under the converter indicates when the data was last refreshed.
- The app is entirely client-side; no keys, secrets or server code are involved.

## CI/CD

[![CI](https://github.com/goncaloosimoes/currency-conversor/actions/workflows/ci.yml/badge.svg)](https://github.com/goncaloosimoes/currency-conversor/actions/workflows/ci.yml)

The repository uses GitHub Actions for continuous integration (`.github/workflows/ci.yml`) and continuous deployment (`.github/workflows/deploy.yml`):

- **CI** runs on every `push` to `main` and every `pull_request` targeting `main`, executing HTML/CSS/JS linting, Prettier formatting checks, broken-link checks (`lychee`), Playwright smoke tests (with mocked rate APIs), and Lighthouse CI audits (saving reports as workflow artifacts).
- **CD** runs automatically on `main` after `CI` succeeds (or manually via `workflow_dispatch`) and publishes only `index.html`, `styles.css`, and `app.js` to GitHub Pages.

### Running checks locally

Install the development tooling (Node.js 20+ required; no runtime dependencies are added to the app):

```bash
npm install
```

Run the same validation checks as CI:

```bash
npm run validate
```

Run the Playwright smoke tests locally (install Chromium once with `npx playwright install chromium`):

```bash
npm run test:smoke
```

### Enabling GitHub Pages

1. Open your repository on GitHub and go to **Settings → Pages**.
2. Under **Build and deployment**, set **Source** to **GitHub Actions**.
3. Push or merge to `main` (or run the **Deploy** workflow manually from the **Actions** tab).
