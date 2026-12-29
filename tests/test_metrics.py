"""Unit tests for SGX screener price-action and RS calculations."""

from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from scripts.metrics import (
    assign_universe_rs_ratings,
    compute_ibd_12m_score,
    compute_period_return,
    compute_rs_line_metrics,
    compute_atr_multiple_from_sma50,
    compute_stock_price_metrics,
    percentile_rank_1_to_99,
)


def _make_dates(n: int) -> pd.DatetimeIndex:
    return pd.bdate_range(end="2026-12-24", periods=n)


def test_compute_period_return_basic():
    s = pd.Series([1.0, 1.05, 1.10, 1.21], index=_make_dates(4))
    assert compute_period_return(s, 1) == pytest.approx(10.0, rel=1e-6)
    assert compute_period_return(s, 3) == pytest.approx(21.0, rel=1e-6)
    assert compute_period_return(s, 4) is None


def test_compute_ibd_12m_score_exact_weights():
    closes = np.full(253, 100.0)
    closes[0] = 100.0
    closes[63] = 110.0
    closes[126] = 121.0
    closes[189] = 121.0
    closes[252] = 181.5
    s = pd.Series(closes, index=_make_dates(253))
    score = compute_ibd_12m_score(s)
    expected = 0.40 * 0.50 + 0.20 * 0.0 + 0.20 * 0.10 + 0.20 * 0.10
    assert score == pytest.approx(expected, rel=1e-9)
    assert compute_ibd_12m_score(s.iloc[1:]) is None


def test_percentile_rank_1_to_99():
    scores = {
        "A": -0.5,
        "B": 0.0,
        "C": 0.5,
        "D": 1.0,
        "E": None,
    }
    ranked = percentile_rank_1_to_99(scores)
    assert ranked["A"] == 1
    assert ranked["D"] == 99
    assert ranked["B"] < ranked["C"]
    assert ranked["E"] is None

    tied = percentile_rank_1_to_99({"X": 1.0, "Y": 1.0, "Z": 2.0})
    assert tied["X"] == tied["Y"]
    assert tied["Z"] == 99


def test_rs_line_new_high_and_before_price():
    dates = _make_dates(260)
    sti_vals = np.linspace(90.0, 100.0, 260)
    sti_vals[-20:] = np.linspace(100.0, 85.0, 20)
    sti = pd.Series(sti_vals, index=dates)

    stock_vals = np.linspace(5.0, 10.0, 260)
    stock_vals[-20:] = np.linspace(10.0, 9.5, 20)
    stock = pd.Series(stock_vals, index=dates)

    res = compute_rs_line_metrics(stock, sti, pct_from_52w_high=-5.0)
    assert res["rs_pct_from_high"] == pytest.approx(0.0, abs=1e-6)
    assert res["rs_new_high"] is True
    assert res["rs_nh_before_price"] is True

    res_at_high = compute_rs_line_metrics(stock, sti, pct_from_52w_high=-0.3)
    assert res_at_high["rs_new_high"] is True
    assert res_at_high["rs_nh_before_price"] is False


def test_compute_stock_price_metrics_and_universe_rs():
    dates = _make_dates(270)
    sti = pd.Series(np.full(270, 3800.0), index=dates)

    c1 = np.linspace(1.0, 2.0, 270)
    df1 = pd.DataFrame(
        {"Open": c1, "High": c1 * 1.002, "Low": c1 * 0.995, "Close": c1, "Volume": 100_000},
        index=dates,
    )
    c2 = np.linspace(2.0, 1.5, 270)
    df2 = pd.DataFrame(
        {"Open": c2, "High": c2 * 1.01, "Low": c2 * 0.99, "Close": c2, "Volume": 50_000},
        index=dates,
    )

    m1 = compute_stock_price_metrics(df1, sti, fx_to_sgd=1.0)
    m2 = compute_stock_price_metrics(df2, sti, fx_to_sgd=1.35)
    assert m1 is not None and m2 is not None
    assert m1["new_52w_high"] is True
    assert m1["pct_from_52w_high"] >= -0.5
    assert m1["chg_1m"] > 0 and m1["chg_3m"] > 0 and m1["chg_12m"] > 0
    assert len(m1["sparkline"]) == 60
    assert m2["new_52w_high"] is False
    assert m2["pct_from_52w_high"] < -20.0
    assert m2["avg_val_20d_sgd"] > 0

    rows = [{"code": "WIN", **m1}, {"code": "LOS", **m2}]
    assign_universe_rs_ratings(rows)
    by_code = {r["code"]: r for r in rows}
    assert by_code["WIN"]["rs_12m"] == 99
    assert by_code["WIN"]["rs_3m"] == 99
    assert by_code["WIN"]["rs_1m"] == 99
    assert by_code["LOS"]["rs_12m"] == 1
    assert "_raw_rs_12m" not in by_code["WIN"]


def _wilder_atr_reference(highs, lows, closes, length=14):
    trs = []
    for i in range(len(closes)):
        h, l, c = highs[i], lows[i], closes[i]
        if i == 0:
            trs.append(h - l)
        else:
            pc = closes[i - 1]
            trs.append(max(h - l, abs(h - pc), abs(l - pc)))
    atr = sum(trs[:length]) / length
    for tr in trs[length:]:
        atr = (atr * (length - 1) + tr) / length
    return atr


def test_atr_multiple_from_sma50_matches_formula():
    n = 80
    dates = _make_dates(n)
    closes = np.linspace(10.0, 14.0, n)
    highs = closes + 0.4
    lows = closes - 0.3
    got = compute_atr_multiple_from_sma50(
        pd.Series(highs, index=dates),
        pd.Series(lows, index=dates),
        pd.Series(closes, index=dates),
    )
    sma50 = float(np.mean(closes[-50:]))
    atr = _wilder_atr_reference(highs.tolist(), lows.tolist(), closes.tolist())
    expected = (closes[-1] / sma50 - 1.0) / (atr / closes[-1])
    assert got == pytest.approx(expected, rel=1e-9)


def test_atr_multiple_null_when_short_history_or_zero_atr():
    dates = _make_dates(49)
    closes = pd.Series(np.linspace(5.0, 6.0, 49), index=dates)
    assert compute_atr_multiple_from_sma50(closes + 0.1, closes - 0.1, closes) is None

    dates = _make_dates(60)
    flat = pd.Series(np.full(60, 8.0), index=dates)
    assert compute_atr_multiple_from_sma50(flat, flat, flat) is None


def test_atr_multiple_replaces_bad_high_low_with_close():
    n = 70
    dates = _make_dates(n)
    closes = np.linspace(20.0, 24.0, n)
    highs = closes + 0.5
    lows = closes - 0.4
    bad_h = highs.copy()
    bad_l = lows.copy()
    bad_h[10] = np.nan
    bad_l[11] = 0.0
    bad_h[12] = -1.0
    bad_l[13] = np.inf

    fixed_h = highs.copy()
    fixed_l = lows.copy()
    fixed_h[10] = closes[10]
    fixed_l[11] = closes[11]
    fixed_h[12] = closes[12]
    fixed_l[13] = closes[13]

    got = compute_atr_multiple_from_sma50(
        pd.Series(bad_h, index=dates),
        pd.Series(bad_l, index=dates),
        pd.Series(closes, index=dates),
    )
    expected = compute_atr_multiple_from_sma50(
        pd.Series(fixed_h, index=dates),
        pd.Series(fixed_l, index=dates),
        pd.Series(closes, index=dates),
    )
    assert got is not None and expected is not None
    assert got == pytest.approx(expected, rel=1e-9)


def test_stock_metrics_include_atr_multiple():
    dates = _make_dates(80)
    sti = pd.Series(np.full(80, 3800.0), index=dates)
    closes = np.linspace(3.0, 4.0, 80)
    df = pd.DataFrame(
        {"Open": closes, "High": closes + 0.05, "Low": closes - 0.04, "Close": closes, "Volume": 10_000},
        index=dates,
    )
    m = compute_stock_price_metrics(df, sti)
    assert m is not None
    assert m["atr_mult_50ma"] is not None
    assert m["atr_mult_50ma"] > 0

    short = df.iloc[-40:]
    m_short = compute_stock_price_metrics(short, sti)
    assert m_short is not None
    assert m_short["atr_mult_50ma"] is None
