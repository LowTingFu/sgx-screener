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
- **Auto-Updates:** GitHub Actions refreshes `data/sgx_screener.json` every weekday at 5:30 PM SGT (09:30 UTC) and supports manual `workflow_dispatch`.

## Data Sources
1. **SGX Public Securities API** — active Mainboard/Catalist stocks, REITs, and business trusts (excluding `SUSP` counters).
2. **TradingView Singapore Scanner** — market cap (converted to SGD via live Yahoo FX), sector, and industry.
3. **Yahoo Finance (`yfinance`)** — 18 months of daily split-adjusted, non-dividend-adjusted OHLCV for `<CODE>.SI` and `^STI`.

## Local Development
```bash
python -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
pytest -v
python scripts/update_data.py
python -m http.server 8000
```
