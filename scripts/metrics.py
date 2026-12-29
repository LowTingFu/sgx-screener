"""Pure price-action and Relative Strength (RS) computation for SGX Screener."""

from __future__ import annotations

import math
from typing import Any, Mapping, Sequence

import numpy as np
import pandas as pd

TRADING_DAYS = {
    "chg_1d": 1,
    "chg_1w": 5,
    "chg_2w": 10,
    "chg_1m": 21,
    "chg_3m": 63,
    "chg_6m": 126,
    "chg_12m": 252,
}

QUARTER_DAYS = 63
YEAR_DAYS = 252
SPARKLINE_DAYS = 60
RS_NH_THRESHOLD_PCT = -0.5
RS_NH_BEFORE_PRICE_MAX_PCT = -2.0
NEW_52W_HIGH_THRESHOLD_PCT = -0.5


def _round_opt(val: float | None, digits: int = 2) -> float | None:
    if val is None or not math.isfinite(val):
        return None
    return round(float(val), digits)


def _round_price(val: float | None) -> float | None:
    if val is None or not math.isfinite(val):
        return None
    v = float(val)
    if v >= 10:
        return round(v, 3)
    return round(v, 4)


def compute_period_return(closes: pd.Series, offset: int) -> float | None:
    """Return percentage gain over offset trading sessions: (c[-1] / c[-1-offset] - 1) * 100."""
    if len(closes) <= offset:
        return None
    c_now = float(closes.iloc[-1])
    c_prev = float(closes.iloc[-1 - offset])
    if not (math.isfinite(c_now) and math.isfinite(c_prev)) or c_prev <= 0 or c_now <= 0:
        return None
    return (c_now / c_prev - 1.0) * 100.0


def compute_ibd_12m_score(closes: pd.Series) -> float | None:
    """
    IBD-style weighted 12-month RS raw score using four 63-trading-day quarters:
        0.40 * r1 + 0.20 * r2 + 0.20 * r3 + 0.20 * r4
    where:
        r1 = most recent 63 sessions (close[-1] / close[-64] - 1)
        r2 = 63-126 sessions ago     (close[-64] / close[-127] - 1)
        r3 = 126-189 sessions ago    (close[-127] / close[-190] - 1)
        r4 = 189-252 sessions ago    (close[-190] / close[-253] - 1)
    Requires at least 253 valid closes (252 trading-day intervals).
    """
    if len(closes) < YEAR_DAYS + 1:
        return None
    c0 = float(closes.iloc[-1])
    c1 = float(closes.iloc[-1 - QUARTER_DAYS])
    c2 = float(closes.iloc[-1 - 2 * QUARTER_DAYS])
    c3 = float(closes.iloc[-1 - 3 * QUARTER_DAYS])
    c4 = float(closes.iloc[-1 - 4 * QUARTER_DAYS])
    vals = (c0, c1, c2, c3, c4)
    if any(not math.isfinite(v) or v <= 0 for v in vals):
        return None
    r1 = c0 / c1 - 1.0
    r2 = c1 / c2 - 1.0
    r3 = c2 / c3 - 1.0
    r4 = c3 / c4 - 1.0
    return 0.40 * r1 + 0.20 * r2 + 0.20 * r3 + 0.20 * r4


def percentile_rank_1_to_99(scores: Mapping[str, float | None]) -> dict[str, int | None]:
    """
    Map raw numeric scores across a universe to integer RS ratings in [1, 99].
    Missing / non-finite scores stay None. Ties receive the average rank.
    """
    valid_items = [
        (k, float(v))
        for k, v in scores.items()
        if v is not None and math.isfinite(float(v))
    ]
    out: dict[str, int | None] = {k: None for k in scores}
    n = len(valid_items)
    if n == 0:
        return out
    if n == 1:
        out[valid_items[0][0]] = 50
        return out

    s = pd.Series({k: v for k, v in valid_items})
    ranks = s.rank(method="average", ascending=True)
    for k, r in ranks.items():
        pct = (float(r) - 1.0) / (n - 1.0)
        rating = int(round(1.0 + 98.0 * pct))
        out[k] = max(1, min(99, rating))
    return out


def compute_rs_line_metrics(
    stock_closes: pd.Series,
    sti_closes: pd.Series,
    pct_from_52w_high: float | None,
) -> dict[str, Any]:
    """
    Align stock daily closes with ^STI daily closes over up to 252 common sessions
    and compute RS line vs STI and RS New High flags.
    """
    empty = {
        "rs_pct_from_high": None,
        "rs_new_high": False,
        "rs_nh_before_price": False,
    }
    if stock_closes.empty or sti_closes.empty:
        return empty

    joined = pd.concat(
        [stock_closes.rename("stock"), sti_closes.rename("sti")],
        axis=1,
        join="inner",
    ).dropna()
    joined = joined[(joined["stock"] > 0) & (joined["sti"] > 0)]
    if len(joined) < 20:
        return empty

    window = joined.tail(YEAR_DAYS)
    rs_line = window["stock"] / window["sti"]
    rs_now = float(rs_line.iloc[-1])
    rs_high = float(rs_line.max())
    if not (math.isfinite(rs_now) and math.isfinite(rs_high)) or rs_high <= 0:
        return empty

    rs_pct_from_high = (rs_now / rs_high - 1.0) * 100.0
    rs_new_high = rs_pct_from_high >= RS_NH_THRESHOLD_PCT
    rs_nh_before_price = bool(
        rs_new_high
        and pct_from_52w_high is not None
        and pct_from_52w_high <= RS_NH_BEFORE_PRICE_MAX_PCT
    )
    return {
        "rs_pct_from_high": _round_opt(rs_pct_from_high, 2),
        "rs_new_high": bool(rs_new_high),
        "rs_nh_before_price": rs_nh_before_price,
    }



ATR_LENGTH = 14
SMA50_LENGTH = 50


def _finite_positive(val: float) -> bool:
    return math.isfinite(val) and val > 0


def compute_atr_multiple_from_sma50(
    highs: pd.Series,
    lows: pd.Series,
    closes: pd.Series,
) -> float | None:
    """
    Jeff Sun / Deepvue ATR% multiple from the 50-day MA:
        (close / SMA50 - 1) / (ATR14 / close)

    SMA50 is the simple average of the last 50 daily closes.
    ATR14 is Wilder's RMA of true range (TradingView ta.atr):
        TR = max(H-L, |H-prevC|, |L-prevC|)
        seed = SMA of the first 14 true ranges, then
        ATR = (prevATR * 13 + TR) / 14

    Returns None if fewer than 50 sessions, or ATR is missing, zero, or non-finite.
    Invalid highs/lows (missing, non-finite, or <= 0) are replaced with that
    session's close; a high below the close is raised to the close and a low
    above the close is lowered to the close, matching the 52-week high/low handling.
    """
    if closes is None or len(closes) < SMA50_LENGTH:
        return None

    c = closes.astype(float).to_numpy()
    h = highs.astype(float).to_numpy() if highs is not None else c.copy()
    l = lows.astype(float).to_numpy() if lows is not None else c.copy()
    n = len(c)
    if len(h) != n or len(l) != n:
        return None

    tr = np.empty(n, dtype=float)
    for i in range(n):
        close_i = float(c[i])
        if not _finite_positive(close_i):
            return None
        high_i = float(h[i])
        low_i = float(l[i])
        if not _finite_positive(high_i):
            high_i = close_i
        if not _finite_positive(low_i):
            low_i = close_i
        high_i = max(high_i, close_i)
        low_i = min(low_i, close_i)
        if i == 0:
            tr[i] = high_i - low_i
        else:
            prev_c = float(c[i - 1])
            tr[i] = max(high_i - low_i, abs(high_i - prev_c), abs(low_i - prev_c))

    if n < ATR_LENGTH or not np.isfinite(tr).all():
        return None

    atr = float(np.mean(tr[:ATR_LENGTH]))
    for i in range(ATR_LENGTH, n):
        atr = (atr * (ATR_LENGTH - 1) + float(tr[i])) / ATR_LENGTH

    sma50 = float(np.mean(c[-SMA50_LENGTH:]))
    close = float(c[-1])
    if not (math.isfinite(atr) and math.isfinite(sma50) and math.isfinite(close)):
        return None
    if atr <= 0 or sma50 <= 0 or close <= 0:
        return None

    value = (close / sma50 - 1.0) / (atr / close)
    if not math.isfinite(value):
        return None
    return float(value)


def compute_stock_price_metrics(
    df: pd.DataFrame,
    sti_closes: pd.Series,
    fx_to_sgd: float = 1.0,
) -> dict[str, Any] | None:
    """
    Compute per-stock price-action metrics from a single-ticker OHLCV DataFrame
    (columns: Open, High, Low, Close, Volume; DatetimeIndex).
    Returns None if there are no valid positive closes.
    """
    if df is None or df.empty or "Close" not in df.columns:
        return None

    clean = df.copy()
    clean = clean[clean["Close"].notna() & (clean["Close"] > 0)]
    if clean.empty:
        return None

    clean = clean.sort_index()
    closes = clean["Close"].astype(float)
    highs = clean["High"].astype(float) if "High" in clean.columns else closes
    lows = clean["Low"].astype(float) if "Low" in clean.columns else closes
    vols = (
        clean["Volume"].fillna(0.0).astype(float)
        if "Volume" in clean.columns
        else pd.Series(0.0, index=clean.index)
    )

    latest_close = float(closes.iloc[-1])
    last_date = clean.index[-1]
    last_date_str = (
        last_date.strftime("%Y-%m-%d")
        if hasattr(last_date, "strftime")
        else str(last_date)[:10]
    )

    # 52-week high/low over last 252 sessions
    win_c = closes.tail(YEAR_DAYS)
    win_h = highs.tail(YEAR_DAYS).combine(win_c, max)
    valid_l = lows.tail(YEAR_DAYS).where(lows.tail(YEAR_DAYS) > 0, win_c)
    win_l = valid_l.combine(win_c, min)

    high_52w = float(win_h.max())
    low_52w = float(win_l.min())
    pct_from_52w_high = (latest_close / high_52w - 1.0) * 100.0 if high_52w > 0 else None
    new_52w_high = bool(
        pct_from_52w_high is not None and pct_from_52w_high >= NEW_52W_HIGH_THRESHOLD_PCT
    )

    # Multi-timeframe % gains
    changes: dict[str, float | None] = {}
    for key, offset in TRADING_DAYS.items():
        changes[key] = _round_opt(compute_period_return(closes, offset), 2)

    # Raw 12M IBD score (ranked across universe later)
    raw_rs_12m = compute_ibd_12m_score(closes)

    # RS line vs STI
    rs_line = compute_rs_line_metrics(closes, sti_closes, pct_from_52w_high)

    # 20-day liquidity
    tail20_v = vols.tail(20)
    tail20_c = closes.tail(20)
    avg_vol_20d = float(tail20_v.mean()) if len(tail20_v) > 0 else 0.0
    avg_val_20d_local = float((tail20_c * tail20_v).mean()) if len(tail20_v) > 0 else 0.0
    avg_val_20d_sgd = avg_val_20d_local * fx_to_sgd

    atr_mult_50ma = compute_atr_multiple_from_sma50(highs, lows, closes)

    # 60-trading-day sparkline
    spark = [_round_price(float(v)) for v in closes.tail(SPARKLINE_DAYS).tolist()]

    return {
        "last_date": last_date_str,
        "sessions": int(len(closes)),
        "close": _round_price(latest_close),
        "high_52w": _round_price(high_52w),
        "low_52w": _round_price(low_52w),
        "pct_from_52w_high": _round_opt(pct_from_52w_high, 2),
        "atr_mult_50ma": _round_opt(atr_mult_50ma, 2),
        "new_52w_high": new_52w_high,
        **changes,
        "_raw_rs_12m": raw_rs_12m,
        **rs_line,
        "avg_vol_20d": int(round(avg_vol_20d)),
        "avg_val_20d_sgd": int(round(avg_val_20d_sgd)),
        "sparkline": spark,
    }


def assign_universe_rs_ratings(rows: Sequence[dict[str, Any]]) -> None:
    """
    In-place assign integer 1-99 rs_12m, rs_3m, and rs_1m across all rows
    and strip temporary _raw_rs_12m.
    """
    raw_12m = {r["code"]: r.get("_raw_rs_12m") for r in rows}
    raw_3m = {r["code"]: r.get("chg_3m") for r in rows}
    raw_1m = {r["code"]: r.get("chg_1m") for r in rows}

    rs_12m_map = percentile_rank_1_to_99(raw_12m)
    rs_3m_map = percentile_rank_1_to_99(raw_3m)
    rs_1m_map = percentile_rank_1_to_99(raw_1m)

    for r in rows:
        code = r["code"]
        r["rs_12m"] = rs_12m_map.get(code)
        r["rs_3m"] = rs_3m_map.get(code)
        r["rs_1m"] = rs_1m_map.get(code)
        r.pop("_raw_rs_12m", None)


def compute_benchmark_summary(sti_closes: pd.Series) -> dict[str, Any]:
    """Compute summary stats for ^STI benchmark."""
    clean = sti_closes.dropna()
    clean = clean[clean > 0].sort_index()
    if clean.empty:
        return {"symbol": "^STI", "close": None}
    last_dt = clean.index[-1]
    as_of = last_dt.strftime("%Y-%m-%d") if hasattr(last_dt, "strftime") else str(last_dt)[:10]
    return {
        "symbol": "^STI",
        "as_of_date": as_of,
        "close": _round_opt(float(clean.iloc[-1]), 2),
        "chg_1d": _round_opt(compute_period_return(clean, 1), 2),
        "chg_1w": _round_opt(compute_period_return(clean, 5), 2),
        "chg_2w": _round_opt(compute_period_return(clean, 10), 2),
        "chg_1m": _round_opt(compute_period_return(clean, 21), 2),
        "chg_3m": _round_opt(compute_period_return(clean, 63), 2),
        "chg_12m": _round_opt(compute_period_return(clean, 252), 2),
    }
