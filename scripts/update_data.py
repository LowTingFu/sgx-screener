"""Fetch SGX universe, TradingView metadata, and Yahoo Finance OHLCV to build data/sgx_screener.json."""

from __future__ import annotations

import json
import math
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

import pandas as pd
import requests
import yfinance as yf

# Support running as either python scripts/update_data.py or python -m scripts.update_data
ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts.metrics import (
    assign_universe_rs_ratings,
    compute_benchmark_summary,
    compute_stock_price_metrics,
)

SGT = timezone(timedelta(hours=8))

SGX_URL = "https://api.sgx.com/securities/v1.1?excludetypes=bonds"
TV_URL = "https://scanner.tradingview.com/singapore/scan"

TV_COLUMNS = [
    "name",
    "description",
    "market_cap_basic",
    "currency",
    "sector",
    "industry",
    "close",
    "volume",
    "average_volume_30d_calc",
    "price_52_week_high",
    "price_52_week_low",
]

FX_PAIRS = {
    "USD": "USDSGD=X",
    "HKD": "HKDSGD=X",
    "EUR": "EURSGD=X",
    "AUD": "AUDSGD=X",
    "GBP": "GBPSGD=X",
    "CNY": "CNYSGD=X",
    "JPY": "JPYSGD=X",
    "MYR": "MYRSGD=X",
}

FX_FALLBACKS = {
    "SGD": 1.0,
    "USD": 1.35,
    "HKD": 0.173,
    "EUR": 1.41,
    "AUD": 0.85,
    "GBP": 1.70,
    "CNY": 0.185,
    "JPY": 0.0086,
    "MYR": 0.30,
}

BOARD_LABELS = {
    "MAINBOARD": "Mainboard",
    "CATALIST": "Catalist",
    "GLOBAL_QUOTE": "GlobalQuote",
}

SUBTYPE_MAP = {
    "stocks": ("stock", "stock"),
    "reits": ("reit_trust", "reit"),
    "businesstrusts": ("reit_trust", "businesstrust"),
}


def fetch_sgx_universe() -> list[dict[str, Any]]:
    """Fetch active SGX stocks, REITs, and business trusts, excluding SUSP counters."""
    resp = requests.get(
        SGX_URL,
        headers={"User-Agent": "Mozilla/5.0 (compatible; sgx-screener/1.0)"},
        timeout=30,
    )
    resp.raise_for_status()
    prices = resp.json().get("data", {}).get("prices", [])

    universe: list[dict[str, Any]] = []
    seen: set[str] = set()
    for p in prices:
        raw_type = p.get("type")
        if raw_type not in SUBTYPE_MAP:
            continue
        code = (p.get("nc") or "").strip()
        if not code or code in seen:
            continue
        status_flag = (p.get("i") or "").strip().upper()
        if "SUSP" in status_flag:
            continue
        seen.add(code)
        asset_class, subtype = SUBTYPE_MAP[raw_type]
        raw_board = (p.get("m") or "").strip().upper()
        board = BOARD_LABELS.get(raw_board, raw_board.title() if raw_board else "Mainboard")
        currency = (p.get("cur") or "SGD").strip().upper()
        universe.append(
            {
                "code": code,
                "name": (p.get("n") or code).strip(),
                "asset_class": asset_class,
                "subtype": subtype,
                "board": board,
                "currency": currency,
                "sgx_last": p.get("lt") if isinstance(p.get("lt"), (int, float)) else None,
            }
        )
    return universe


def fetch_tradingview_metadata() -> dict[str, dict[str, Any]]:
    """Fetch SGX market cap, sector, industry, and snapshot fields from TradingView scanner."""
    payload = {
        "filter": [{"left": "exchange", "operation": "equal", "right": "SGX"}],
        "options": {"lang": "en"},
        "markets": ["singapore"],
        "symbols": {"query": {"types": []}, "tickers": []},
        "columns": TV_COLUMNS,
        "sort": {"sortBy": "name", "sortOrder": "asc"},
        "range": [0, 5000],
    }
    headers = {
        "Content-Type": "application/json",
        "User-Agent": (
            "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
        ),
        "Origin": "https://www.tradingview.com",
        "Referer": "https://www.tradingview.com/",
    }
    resp = requests.post(TV_URL, json=payload, headers=headers, timeout=45)
    resp.raise_for_status()
    data = resp.json().get("data", [])

    by_code: dict[str, dict[str, Any]] = {}
    for row in data:
        vals = row.get("d") or []
        if len(vals) != len(TV_COLUMNS):
            continue
        rec = dict(zip(TV_COLUMNS, vals))
        code = (rec.get("name") or "").strip()
        if code:
            by_code[code] = rec
    return by_code


def fetch_fx_rates_to_sgd() -> dict[str, float]:
    """Fetch live FX rates to SGD via yfinance with safe fallback defaults."""
    rates = dict(FX_FALLBACKS)
    tickers = list(FX_PAIRS.values())
    try:
        df = yf.download(
            tickers=tickers,
            period="5d",
            auto_adjust=False,
            threads=True,
            progress=False,
            group_by="ticker",
        )
        for ccy, sym in FX_PAIRS.items():
            try:
                if isinstance(df.columns, pd.MultiIndex):
                    s = df[sym]["Close"].dropna()
                else:
                    s = df["Close"].dropna()
                if not s.empty:
                    val = float(s.iloc[-1])
                    if math.isfinite(val) and val > 0:
                        rates[ccy] = round(val, 6)
            except Exception:
                continue
    except Exception as exc:
        print(f"[warn] FX fetch failed, using fallbacks: {exc}", file=sys.stderr)
    return rates


def _extract_ticker_df(batch_df: pd.DataFrame, sym: str, single: bool) -> pd.DataFrame | None:
    if batch_df is None or batch_df.empty:
        return None
    try:
        if single:
            sub = batch_df
        elif isinstance(batch_df.columns, pd.MultiIndex):
            if sym not in batch_df.columns.get_level_values(0):
                return None
            sub = batch_df[sym]
        else:
            return None
        if sub is None or sub.empty:
            return None
        sub = sub.dropna(how="all")
        if sub.empty or "Close" not in sub.columns:
            return None
        idx = pd.to_datetime(sub.index)
        if getattr(idx, "tz", None) is not None:
            idx = idx.tz_localize(None)
        sub = sub.copy()
        sub.index = idx.normalize()
        sub = sub[~sub.index.duplicated(keep="last")].sort_index()
        return sub
    except Exception:
        return None


def download_yfinance_history(
    symbols: list[str],
    period: str = "18mo",
    chunk_size: int = 120,
) -> dict[str, pd.DataFrame]:
    """Batch download unadjusted daily OHLCV from Yahoo Finance."""
    result: dict[str, pd.DataFrame] = {}
    for i in range(0, len(symbols), chunk_size):
        chunk = symbols[i : i + chunk_size]
        single = len(chunk) == 1
        for attempt in range(2):
            try:
                df = yf.download(
                    tickers=chunk if not single else chunk[0],
                    period=period,
                    auto_adjust=False,
                    threads=True,
                    progress=False,
                    group_by="ticker",
                )
                for sym in chunk:
                    sub = _extract_ticker_df(df, sym, single=single)
                    if sub is not None and not sub["Close"].dropna().empty:
                        result[sym] = sub
                break
            except Exception as exc:
                print(
                    f"[warn] yf chunk {i}-{i+len(chunk)} attempt {attempt+1} failed: {exc}",
                    file=sys.stderr,
                )
                time.sleep(2)
    return result


def build_dataset() -> dict[str, Any]:
    t0 = time.time()
    print("[1/4] Fetching SGX universe...")
    universe = fetch_sgx_universe()
    print(f"      Active SGX equities/REITs/trusts (non-SUSP): {len(universe)}")

    print("[2/4] Fetching TradingView SGX metadata & FX rates...")
    tv_meta = fetch_tradingview_metadata()
    fx_rates = fetch_fx_rates_to_sgd()
    print(f"      TradingView rows: {len(tv_meta)} | USD/SGD={fx_rates.get('USD')}")

    print("[3/4] Downloading 18mo daily OHLCV from Yahoo Finance...")
    yf_symbols = ["^STI"] + [f"{u['code']}.SI" for u in universe]
    history = download_yfinance_history(yf_symbols, period="18mo", chunk_size=120)
    # Longer history for the chart card only (metrics keep using the 18mo download above).
    chart_source = download_yfinance_history(yf_symbols[1:], period=CHART_HISTORY_PERIOD, chunk_size=120)
    sti_df = history.get("^STI")
    if sti_df is None or sti_df.empty:
        raise RuntimeError("Failed to download ^STI benchmark history from Yahoo Finance")
    sti_closes = sti_df["Close"].dropna().astype(float)
    sti_summary = compute_benchmark_summary(sti_closes)
    print(
        f"      Downloaded {len(history) - 1}/{len(universe)} stocks | "
        f"^STI close={sti_summary.get('close')} as of {sti_summary.get('as_of_date')}"
    )

    print("[4/4] Computing RS ratings and price-action metrics...")
    rows: list[dict[str, Any]] = []
    chart_history: dict[str, dict[str, Any]] = {}
    for u in universe:
        code = u["code"]
        sym = f"{code}.SI"
        df = history.get(sym)
        if df is None:
            continue

        ccy = u["currency"]
        fx = fx_rates.get(ccy, 1.0)
        pm = compute_stock_price_metrics(df, sti_closes, fx_to_sgd=fx)
        if pm is None:
            continue

        tv = tv_meta.get(code, {})
        raw_mcap = tv.get("market_cap_basic")
        tv_ccy = (tv.get("currency") or ccy or "SGD").strip().upper()
        mcap_sgd: int | None = None
        if isinstance(raw_mcap, (int, float)) and math.isfinite(raw_mcap) and raw_mcap > 0:
            mcap_sgd = int(round(float(raw_mcap) * fx_rates.get(tv_ccy, fx)))

        sector = (tv.get("sector") or "").strip() or None
        industry = (tv.get("industry") or "").strip() or None
        desc = (tv.get("description") or "").strip()
        display_name = desc if desc else u["name"]

        chart = compact_chart_history(chart_source.get(sym, df))
        if chart is not None:
            chart_history[code] = chart

        rows.append(
            {
                "code": code,
                "name": display_name,
                "sgx_name": u["name"],
                "asset_class": u["asset_class"],
                "subtype": u["subtype"],
                "board": u["board"],
                "currency": ccy,
                "sector": sector,
                "industry": industry,
                "market_cap_sgd": mcap_sgd,
                **pm,
            }
        )

    assign_universe_rs_ratings(rows)

    rows.sort(
        key=lambda r: (
            r["rs_12m"] if r["rs_12m"] is not None else -1,
            r["rs_3m"] if r["rs_3m"] is not None else -1,
            r["market_cap_sgd"] if r["market_cap_sgd"] is not None else -1,
        ),
        reverse=True,
    )

    now_sgt = datetime.now(SGT)
    as_of_date = sti_summary.get("as_of_date") or max(
        (r["last_date"] for r in rows if r.get("last_date")),
        default=now_sgt.strftime("%Y-%m-%d"),
    )

    sectors = sorted({r["sector"] for r in rows if r.get("sector")})
    meta = {
        "updated_at_sgt": now_sgt.strftime("%Y-%m-%d %H:%M SGT"),
        "updated_at_iso": now_sgt.isoformat(timespec="seconds"),
        "as_of_date": as_of_date,
        "sti": sti_summary,
        "fx_to_sgd": fx_rates,
        "counts": {
            "total_sgx_active": len(universe),
            "with_price_data": len(rows),
            "stocks": sum(1 for r in rows if r["asset_class"] == "stock"),
            "reits_trusts": sum(1 for r in rows if r["asset_class"] == "reit_trust"),
            "rs_nh": sum(1 for r in rows if r["rs_new_high"]),
            "rs_nh_before_price": sum(1 for r in rows if r["rs_nh_before_price"]),
            "new_52w_high": sum(1 for r in rows if r["new_52w_high"]),
            "near_52w_5pct": sum(
                1
                for r in rows
                if r["pct_from_52w_high"] is not None and r["pct_from_52w_high"] >= -5.0
            ),
            "near_52w_10pct": sum(
                1
                for r in rows
                if r["pct_from_52w_high"] is not None and r["pct_from_52w_high"] >= -10.0
            ),
        },
        "sectors": sectors,
        "elapsed_sec": round(time.time() - t0, 2),
    }

    dataset = {"meta": meta, "stocks": rows}
    dataset["_chart_history"] = chart_history
    return dataset


CHART_HISTORY_PERIOD = "3y"
CHART_HISTORY_SESSIONS = 460  # ~1 year shown plus ~200 sessions so the 200 SMA is defined across it
CHART_HISTORY_DIR = ROOT / "history"


def _round_chart_price(val: Any) -> float | None:
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(f) or f <= 0:
        return None
    return round(f, 4)


def compact_chart_history(df: pd.DataFrame) -> dict[str, Any] | None:
    """Compact daily OHLCV (same cleaning as the metrics) for the chart card."""
    if df is None or df.empty or "Close" not in df.columns:
        return None
    clean = df[df["Close"].notna() & (df["Close"] > 0)].sort_index().tail(CHART_HISTORY_SESSIONS)
    if clean.empty:
        return None
    closes = clean["Close"].astype(float)
    opens = clean["Open"].astype(float) if "Open" in clean.columns else closes
    highs = clean["High"].astype(float) if "High" in clean.columns else closes
    lows = clean["Low"].astype(float) if "Low" in clean.columns else closes
    vols = clean["Volume"].fillna(0.0).astype(float) if "Volume" in clean.columns else closes * 0

    out: dict[str, list[Any]] = {"d": [], "o": [], "h": [], "l": [], "c": [], "v": []}
    for i, idx in enumerate(clean.index):
        c = _round_chart_price(closes.iloc[i])
        if c is None:
            continue
        o = _round_chart_price(opens.iloc[i]) or c
        h = _round_chart_price(highs.iloc[i]) or c
        lo = _round_chart_price(lows.iloc[i]) or c
        h = max(h, o, c)
        lo = min(lo, o, c)
        v = vols.iloc[i]
        out["d"].append(idx.strftime("%Y-%m-%d") if hasattr(idx, "strftime") else str(idx)[:10])
        out["o"].append(o)
        out["h"].append(h)
        out["l"].append(lo)
        out["c"].append(c)
        out["v"].append(int(round(v)) if math.isfinite(v) and v > 0 else 0)
    return out if out["d"] else None


def write_chart_history(dataset: dict[str, Any], out_dir: Path = CHART_HISTORY_DIR) -> None:
    """Write history/<CODE>.json per ticker (loaded on demand by the chart card) and remove stale files."""
    chart_history: dict[str, dict[str, Any]] = dataset.pop("_chart_history", {})
    if not chart_history:
        print("[warn] no chart history built; leaving history/ unchanged", file=sys.stderr)
        return
    out_dir.mkdir(parents=True, exist_ok=True)
    as_of = dataset["meta"].get("as_of_date")
    keep = set()
    total = 0
    for code, series in chart_history.items():
        safe = "".join(ch for ch in code if ch.isalnum() or ch in "-_")
        if not safe:
            continue
        path = out_dir / f"{safe}.json"
        payload = {"code": code, "as_of": as_of, **series}
        path.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
        keep.add(path.name)
        total += path.stat().st_size
    removed = 0
    for old in out_dir.glob("*.json"):
        if old.name not in keep:
            old.unlink()
            removed += 1
    print(f"Wrote {len(keep)} chart history files to {out_dir} ({total / 1024.0:.0f} KB, removed {removed} stale)")


def apply_saved_cpf_flags(dataset: dict[str, Any]) -> None:
    """Flag rows from the saved weekly CPF list (data/cpf_stocks.json); never fetches."""
    from scripts.update_cpf import CPF_PATH, apply_cpf_flags, load_json

    try:
        cpf = load_json(CPF_PATH)
    except Exception as exc:
        print(f"[warn] could not read {CPF_PATH}: {exc}", file=sys.stderr)
        cpf = None
    if not cpf:
        print(f"[warn] no saved CPF list at {CPF_PATH}; cpf flags set to false", file=sys.stderr)
    n = apply_cpf_flags(dataset, cpf)
    print(f"      CPF-eligible rows flagged: {n}")


def main() -> None:
    out_path = ROOT / "data" / "sgx_screener.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    dataset = build_dataset()
    apply_saved_cpf_flags(dataset)
    write_chart_history(dataset)
    out_path.write_text(
        json.dumps(dataset, separators=(",", ":"), ensure_ascii=False),
        encoding="utf-8",
    )
    size_kb = out_path.stat().st_size / 1024.0
    c = dataset["meta"]["counts"]
    print(
        f"Wrote {out_path} ({size_kb:.1f} KB) in {dataset['meta']['elapsed_sec']}s | "
        f"{c['with_price_data']} tickers ({c['stocks']} stocks, {c['reits_trusts']} REITs/trusts) | "
        f"RS NH before price: {c['rs_nh_before_price']} | Near 52W (5%): {c['near_52w_5pct']}"
    )


if __name__ == "__main__":
    main()
