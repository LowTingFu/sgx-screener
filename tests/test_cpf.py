"""Tests for CPF Investment Scheme list parsing and stock-code matching."""

from __future__ import annotations

from scripts.update_cpf import (
    apply_cpf_flags,
    map_cpf_to_codes,
    parse_cpf_feed,
    parse_isin_file,
    validate_refresh,
)

ISIN_HEADER = "NAME                                              STATUS    ISIN CODE           CODE      TRADING COUNTER NAME"


def _isin_line(name: str, isin: str, code: str, counter: str, status: str = "") -> str:
    return f"{name:<50}{status:<10}{isin:<20}{code:<10}{counter}"


ISIN_TEXT = "\n".join(
    [
        ISIN_HEADER,
        _isin_line("DBS GROUP HOLDINGS LTD", "SG1L01001701", "D05", "DBS"),
        _isin_line("AEM HOLDINGS LTD", "SG1BA1000003", "AWX", "AEM SGD"),
        _isin_line("AEM HOLDINGS LTD", "SG1BA1000003", "XWA", "AEM USD"),
        _isin_line("SINGTEL", "SG1T75931496", "Z74", "Singtel"),
        _isin_line("SINGTEL", "SG1T75931496", "Z77", "Singtel 10"),
        _isin_line("ABF SPORE BOND INDEX FUND ETF", "SG1S08926457", "A35", "ABF SG BOND ETF"),
        _isin_line("MDR  LIMITED", "SG1I52882764", "Y3D", "MDR Limited"),
        "",
    ]
)

CPF_FEED = {
    "SHARES": 6,
    "items": [
        {"Full Name": "DBS GROUP HOLDINGS LTD", "Market": "MAINBOARD", "CPFIS": "Y", "Sector (SSIC Standard)": "Finance"},
        {"Full Name": "AEM HOLDINGS LTD", "Market": "MAINBOARD", "CPFIS": "Y"},
        {"Full Name": "SINGTEL", "Market": "MAINBOARD", "CPFIS": "Y"},
        {"Full Name": "ABF SPORE BOND INDEX FUND ETF", "Market": "MAINBOARD", "CPFIS": "Y"},
        {"Full Name": "MDR  LIMITED", "Market": "MAINBOARD", "CPFIS": "Y"},
        {"Full Name": "17LIVE GROUP  LIMITED", "Market": "MAINBOARD", "CPFIS": "N"},
        {"Full Name": "SOME DELISTED CO", "Market": "CATALIST", "CPFIS": "Y"},
        {},
    ],
}

SCREENER = [
    {"code": "D05", "name": "DBS Group Holdings Ltd", "sgx_name": "DBS", "currency": "SGD"},
    {"code": "AWX", "name": "AEM Holdings Ltd", "sgx_name": "AEM SGD", "currency": "SGD"},
    {"code": "XWA", "name": "AEM USD", "sgx_name": "AEM USD", "currency": "USD"},
    {"code": "Z74", "name": "Singapore Telecommunications Limited", "sgx_name": "Singtel", "currency": "SGD"},
    {"code": "Z77", "name": "Singapore Telecommunications Limited", "sgx_name": "Singtel 10", "currency": "SGD"},
    {"code": "Y3D", "name": "MDR Limited", "sgx_name": "MDR Limited", "currency": "SGD"},
    {"code": "O39", "name": "Oversea-Chinese Banking Corporation Limited", "sgx_name": "OCBC Bank", "currency": "SGD"},
]


def test_parse_cpf_feed_keeps_only_eligible_and_collapses_spaces():
    entries = parse_cpf_feed(CPF_FEED)
    names = [e["name"] for e in entries]
    assert names == [
        "DBS GROUP HOLDINGS LTD",
        "AEM HOLDINGS LTD",
        "SINGTEL",
        "ABF SPORE BOND INDEX FUND ETF",
        "MDR LIMITED",
        "SOME DELISTED CO",
    ]
    assert entries[0]["sector"] == "Finance"


def test_parse_cpf_feed_empty_payload():
    assert parse_cpf_feed({}) == []
    assert parse_cpf_feed({"items": [{}]}) == []


def test_parse_isin_file_fixed_width_columns():
    rows = parse_isin_file(ISIN_TEXT)
    assert len(rows) == 7
    assert rows[0] == {
        "name": "DBS GROUP HOLDINGS LTD",
        "status": "",
        "isin": "SG1L01001701",
        "code": "D05",
        "counter": "DBS",
    }
    aem = [r["code"] for r in rows if r["name"] == "AEM HOLDINGS LTD"]
    assert aem == ["AWX", "XWA"]


def test_map_cpf_to_codes_by_isin_name():
    entries = parse_cpf_feed(CPF_FEED)
    result = map_cpf_to_codes(entries, parse_isin_file(ISIN_TEXT), SCREENER)
    # Dual counters: SGD AEM flagged, USD AEM skipped; both SGD Singtel counters flagged.
    assert result["codes"] == ["AWX", "D05", "Y3D", "Z74", "Z77"]
    assert result["excluded_non_sgd"] == [{"name": "AEM HOLDINGS LTD", "code": "XWA", "currency": "USD"}]
    unmatched = {u["name"]: u for u in result["unmatched"]}
    assert set(unmatched) == {"ABF SPORE BOND INDEX FUND ETF", "SOME DELISTED CO"}
    assert unmatched["ABF SPORE BOND INDEX FUND ETF"]["codes"] == ["A35"]
    assert unmatched["ABF SPORE BOND INDEX FUND ETF"]["reason"] == "not in screener universe"
    assert unmatched["SOME DELISTED CO"]["reason"] == "no stock code found"
    assert all(e["match"] == "isin" for e in result["entries"] if e["name"] != "SOME DELISTED CO")


def test_map_falls_back_to_screener_name_when_isin_missing():
    entries = [{"name": "Oversea-Chinese Banking Corporation Limited", "market": "MAINBOARD", "sector": ""}]
    result = map_cpf_to_codes(entries, [], SCREENER)
    assert result["codes"] == ["O39"]
    assert result["entries"][0]["match"] == "name"


def test_apply_cpf_flags_sets_boolean_and_count():
    screener = {"meta": {"counts": {}}, "stocks": [dict(s) for s in SCREENER]}
    n = apply_cpf_flags(screener, {"codes": ["D05", "Z74"], "fetched_at_sgt": "2026-12-30 14:01 SGT"})
    assert n == 2
    flags = {s["code"]: s["cpf"] for s in screener["stocks"]}
    assert flags["D05"] is True and flags["Z74"] is True
    assert flags["O39"] is False and flags["XWA"] is False
    assert screener["meta"]["counts"]["cpf"] == 2


def test_apply_cpf_flags_without_saved_list_is_false():
    screener = {"stocks": [dict(s) for s in SCREENER]}
    assert apply_cpf_flags(screener, None) == 0
    assert not any(s["cpf"] for s in screener["stocks"])


def test_validate_refresh_rejects_small_or_shrunken_lists():
    assert validate_refresh(318, None) is None
    assert validate_refresh(0, None) is not None
    assert validate_refresh(100, None) is not None
    previous = {"entries": [{}] * 318}
    assert validate_refresh(300, previous) is None
    assert validate_refresh(200, previous) is not None
