# SGX Price Action Screener

Custom dark-mode price-action & Relative Strength (RS) stock screener for Singapore Exchange (SGX) equities, REITs, and business trusts, hosted on GitHub Pages.

**Live app:** https://lowtingfu.github.io/sgx-screener/

## Features
- **Relative Strength (1–99 across active SGX):**
  - **12M RS:** IBD-style weighted score (`0.40 × Q1 + 0.20 × Q2 + 0.20 × Q3 + 0.20 × Q4`, 63-session quarters).
  - **3M RS & 1M RS:** 63-session and 21-session return percentile ranks.
  - **RS New High vs. ^STI:** Flags `RS NH` (RS line within 0.5% of 52W high) and `RS NH Pre-BO` (RS at 52W high while price is still >2% below its 52W high).
- **One-click Presets:** All SGX, Near 52W High / Breakouts (≤5% / ≤10%), Momentum Leaders (1D / 1W / 2W / 1M), and RS New High.
- **ATR x 50MA:** Sortable "# of ATR from 50MA" column, `(close / SMA50 − 1) / (ATR14 / close)`, using a 50-day SMA and 14-day Wilder ATR. Green from 0 to 4, amber from 7 to under 10, red at 10 or more; negatives and values from 4 to 7 stay neutral.
- **Fast Filtering:** Stocks vs. REITs & Trusts toggle, SGD-normalized Market Cap pills + custom minimum, Min 12M/3M/1M RS, 20-day Avg Daily Value, Mainboard/Catalist, Sector, search, CSV export, 60-day sparklines, and direct TradingView chart links (`SGX:<CODE>`).
- **CPF Investment Scheme:** CPF-eligible stocks carry a small `CPF` badge next to the name. The **CPF only** toggle in the filter bar works with every preset, shows as a removable chip, is saved with saved screens (older saved screens default to off), clears with Reset, and `cpf` is included in the CSV export.
- **Watchlist:** One watchlist, saved in this browser only (`sgx_screener_watchlist_v1`; the preview uses `preview_sgx_screener_watchlist_v1`). Click the ☆ star beside a ticker to add or remove it. The **Watchlist** tab next to the presets shows only watchlist stocks (the other filters still apply) with a live count, and shows a hint when the watchlist is empty.
- **Chart Card:** A chart card sits to the right of the stocks card on desktop, with a draggable divider between them (double-click the divider to reset; the split is remembered in `sgx_screener_chart_split_v1`). Clicking a row loads that stock's daily chart; the first row is shown by default. The chart shows 1 year of candlesticks, volume, EMA 10, EMA 21, SMA 50 and SMA 200. The free TradingView embed widget shows "This symbol isn't available here" for SGX symbols, so the chart is drawn with TradingView's open-source Lightweight Charts library (vendored in `vendor/`) from `history/<CODE>.json`, which `scripts/update_data.py` writes from the same Yahoo Finance daily prices as the screener. `history/` sits outside `data/` because the preview deploy replaces `preview/data/` with `main`'s `data/`; the daily data workflow publishes `history/` to the `chart-data` branch (see below), not to `main`. On phones the chart stacks below the table.
- **Saved Screens:** Save Current Filters stores the current filters and sort as a named tab with a live count; any saved screen can be the default on page load.
- **Auto-Updates:** GitHub Actions refreshes `data/sgx_screener.json` every weekday at 5:30 PM SGT (09:30 UTC) and supports manual `workflow_dispatch`. A separate weekly workflow refreshes the CPF list every Monday at 8:00 AM SGT (00:00 UTC) and commits only when the list changed; if the fetch fails or the list looks suspiciously small, the previous list is kept.

## Data Sources
1. **SGX Public Securities API** — active Mainboard/Catalist stocks, REITs, and business trusts (excluding `SUSP` counters).
2. **TradingView Singapore Scanner** — market cap (converted to SGD via live Yahoo FX), sector, and industry.
3. **Yahoo Finance (`yfinance`)** — 18 months of daily split-adjusted, non-dividend-adjusted OHLCV for `<CODE>.SI` and `^STI`.
4. **SGX CPF Investment Scheme list** — the JSON feed behind [SGX's CPF page](https://www.sgx.com/securities/stocks-under-cpf-investment-scheme) (`api3.sgx.com/infofeed/Apps?A=COW_App_DB&B=StocksNameByInitial&R_C=A&C_T=-1`). It lists full names without stock codes, so `scripts/update_cpf.py` maps names to codes with SGX's daily ISIN code file and writes `data/cpf_stocks.json`. Non-SGD counters are not flagged, since SGX notes that non-Singapore-dollar counters (excluding ETFs) are not CPF eligible. The daily job reads the saved list and sets `cpf` on each row.

## Local Development
```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
pytest -v
python scripts/update_cpf.py     # refresh data/cpf_stocks.json and flag rows (add --apply-only to skip fetching)
python scripts/update_data.py    # rebuild prices/RS and re-apply the saved CPF list
python -m http.server 8000
```

## Preview and version control

**Preview:** https://lowtingfu.github.io/sgx-screener/preview/

Whatever is on the long-lived `preview` branch is published at the preview URL, and whatever is on `main` is the live site. The preview header shows a small amber **PREVIEW** badge.

- **Same data as live.** The deploy copies `main`'s `data/` into `/preview/data/`, so the preview always shows the same fresh data as live. Data is only ever committed to `main`; never commit data to `preview`.
- **Separate saved screens.** The preview keeps its own saved screens and default screen under `preview_`-prefixed browser storage keys. On the first preview visit they are copied from the live ones, and changes made in the preview never touch the live saved screens.
- **One deploy workflow.** `.github/workflows/deploy-pages.yml` builds both: it checks out `main` into the site root and `preview` into `/preview/`, then deploys with GitHub Actions. It runs on every push to `main` or `preview`, and on manual dispatch. The daily data refresh and the weekly CPF refresh call it after they commit, because commits pushed with the workflow token do not trigger push workflows themselves.

- **Chart files on `chart-data`.** The per-stock chart files (`history/<CODE>.json`, about 11 MB) are not committed to `main` or `preview`; `history/` is gitignored there. Each daily refresh replaces the orphan branch `chart-data` with a single new commit holding only `history/`, so old copies never pile up. The deploy copies `chart-data`'s `history/` into `history/` on live and `/preview/history/` on preview. Reverting code with `git restore --source <tag>` does not touch `chart-data`, and neither does checking out an old tag, so charts always show the latest prices.

### Making a round of changes
1. **Save a restore point.** Tag the current `main` before changing anything, e.g. `v1.1`, `v1.2`, with a one-line note:
   ```bash
   git checkout main && git pull
   git tag -a v1.1 -m "SGX screener v1.1: <what this version contains>"
   git push origin v1.1
   gh release create v1.1 --title "v1.1" --notes "<what this version contains>"
   ```
2. **Build on preview.** Bring `preview` up to date with `main`, then commit the changes to `preview` and push:
   ```bash
   git checkout preview && git pull
   git merge main
   # ...make the changes...
   git commit -am "<change>" && git push origin preview
   ```
3. **Check the preview URL.** The live site stays untouched while you test.
4. **Go live.** Once the preview is approved, merge `preview` into `main` and push:
   ```bash
   git checkout main && git pull
   git merge preview && git push origin main
   ```

### Reverting code to a saved version
Restore the code files from the tag, but keep the latest data. Do not reset or force-push `main`, because that would also roll the data back.
```bash
git checkout main && git pull
git restore --source v1.0 -- index.html app.js styles.css README.md scripts tests .github
git commit -m "revert: restore screener code to v1.0 (data unchanged)"
git push origin main
```
`data/` is deliberately left out of the restore, so the daily and weekly refreshes stay current. Try the revert on `preview` first if you want to check it before it goes live.
