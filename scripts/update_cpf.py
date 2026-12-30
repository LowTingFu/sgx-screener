"""Fetch the SGX CPF Investment Scheme (CPFIS) eligible list and flag screener rows.

The SGX page https://www.sgx.com/securities/stocks-under-cpf-investment-scheme is a
JavaScript app. Its table is fed by a plain JSON endpoint listed in
https://www.sgx.com/config/appconfig.json as V1_SECURITIES_CPFIS_LIST_URL:

    https://api3.sgx.com/infofeed/Apps?A=COW_App_DB&B=StocksNameByInitial&R_C=A&C_T=-1

That feed has full security names but no stock codes, so names are mapped to SGX
stock codes with SGX's daily ISIN code file (V1_ISIN_LIST_URL / V1_ISIN_DATA_URL),
which lists NAME, ISIN, CODE and trading counter name.

Usage:
    python scripts/update_cpf.py            # refresh data/cpf_stocks.json, then flag data/sgx_screener.json
    python scripts/update_cpf.py --apply-only   # only re-apply the saved list to data/sgx_screener.json
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote

import requests

ROOT = Path(__file__).resolve().parent.parent
CPF_PATH = ROOT / "data" / "cpf_stocks.json"
SCREENER_PATH = ROOT / "data" / "sgx_screener.json"

SGT = timezone(timedelta(hours=8))

SOURCE_PAGE = "https://www.sgx.com/securities/stocks-under-cpf-investment-scheme"
CPF_LIST_URL = "https://api3.sgx.com/infofeed/Apps?A=COW_App_DB&B=StocksNameByInitial&R_C=A&C_T=-1"
ISIN_LIST_URL = "https://api3.sgx.com/infofeed/Apps?A=COW_App_DB&B=isincodedownload&C_T=20"
ISIN_DATA_URL = "https://links.sgx.com/1.0.0/isin"

# Reject a refreshed list that is implausibly small, or that shrank sharply versus the saved list.
MIN_ELIGIBLE = 150
MIN_RATIO_VS_PREVIOUS = 0.7

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/124.0 Safari/537.36"
    ),
    "Referer": SOURCE_PAGE,
}

# Fixed-width columns of the ISIN file (the header labels are not aligned with the data).
ISIN_COL_NAME = (0, 50)
ISIN_COL_STATUS = (50, 60)
ISIN_COL_ISIN = (60, 80)
ISIN_COL_CODE = (80, 90)
ISIN_COL_COUNTER = (90, None)
ISIN_RE = re.compile(r"^[A-Z]{2}[A-Z0-9]{9}[0-9]$")


def _get(url: str, timeout: int = 45) -> requests.Response:
    resp = requests.get(url, headers=HEADERS, timeout=timeout)
    resp.raise_for_status()
    return resp


def _drop_trailing_blank(items: list[Any]) -> list[Any]:
    items = list(items or [])
    if items and isinstance(items[-1], dict) and not items[-1]:
        items.pop()
    return items


def parse_cpf_feed(payload: dict[str, Any]) -> list[dict[str, str]]:
    """Return CPFIS == 'Y' entries from the SGX CPF feed, as {name, market, sector}."""
    out: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in _drop_trailing_blank(payload.get("items", [])):
        if not isinstance(item, dict) or str(item.get("CPFIS", "")).strip().upper() != "Y":
            continue
        name = re.sub(r"\s+", " ", str(item.get("Full Name") or "")).strip()
        if not name or name in seen:
            continue
        seen.add(name)
        out.append(
            {
                "name": name,
                "market": str(item.get("Market") or "").strip(),
                "sector": str(item.get("Sector (SSIC Standard)") or "").strip(),
            }
        )
    return out


def parse_isin_file(text: str) -> list[dict[str, str]]:
    """Parse SGX's fixed-width ISIN code file into {name, isin, code, counter} rows."""
    rows: list[dict[str, str]] = []
    for line in text.splitlines()[1:]:
        if not line.strip():
            continue
        isin = line[slice(*ISIN_COL_ISIN)].strip()
        code = line[slice(*ISIN_COL_CODE)].strip()
        if not code or not ISIN_RE.match(isin):
            continue
        rows.append(
            {
                "name": re.sub(r"\s+", " ", line[slice(*ISIN_COL_NAME)]).strip(),
                "status": line[slice(*ISIN_COL_STATUS)].strip(),
                "isin": isin,
                "code": code,
                "counter": line[ISIN_COL_COUNTER[0] :].strip(),
            }
        )
    return rows


def _name_key(name: str) -> str:
    return re.sub(r"\s+", " ", (name or "")).strip().upper()


def map_cpf_to_codes(
    cpf_entries: list[dict[str, str]],
    isin_rows: list[dict[str, str]],
    screener_stocks: list[dict[str, Any]],
) -> dict[str, Any]:
    """Map CPF entries to screener stock codes.

    Primary: CPF full name -> ISIN file name -> stock code(s) -> screener rows.
    Fallback (only if the name is absent from the ISIN file): exact normalised match
    against the screener's full name or SGX short name.
    Non-SGD counters are not flagged: SGX notes that, excluding ETFs, counters with a
    non-Singapore-dollar trading currency are not CPF eligible.
    """
    by_isin_name: dict[str, list[dict[str, str]]] = {}
    for r in isin_rows:
        by_isin_name.setdefault(_name_key(r["name"]), []).append(r)

    screener_by_code = {s["code"]: s for s in screener_stocks if s.get("code")}
    by_screener_name: dict[str, list[str]] = {}
    for s in screener_stocks:
        for nm in {s.get("name"), s.get("sgx_name")}:
            if nm:
                by_screener_name.setdefault(_name_key(nm), []).append(s["code"])

    entries: list[dict[str, Any]] = []
    codes: set[str] = set()
    unmatched: list[dict[str, Any]] = []
    excluded_non_sgd: list[dict[str, str]] = []

    for e in cpf_entries:
        key = _name_key(e["name"])
        method = "isin"
        candidates = [r["code"] for r in by_isin_name.get(key, [])]
        if not candidates:
            method = "name"
            candidates = list(dict.fromkeys(by_screener_name.get(key, [])))
        in_screener = [c for c in dict.fromkeys(candidates) if c in screener_by_code]
        eligible: list[str] = []
        for c in in_screener:
            ccy = (screener_by_code[c].get("currency") or "SGD").upper()
            if ccy == "SGD":
                eligible.append(c)
            else:
                excluded_non_sgd.append({"name": e["name"], "code": c, "currency": ccy})
        rec = {
            "name": e["name"],
            "market": e["market"],
            "sector": e["sector"],
            "codes": eligible,
            "match": method if candidates else None,
        }
        entries.append(rec)
        if eligible:
            codes.update(eligible)
        else:
            reason = (
                "not in screener universe"
                if candidates
                else "no stock code found"
            )
            if in_screener and not eligible:
                reason = "only non-SGD counters in screener"
            unmatched.append(
                {
                    "name": e["name"],
                    "market": e["market"],
                    "codes": list(dict.fromkeys(candidates)),
                    "reason": reason,
                }
            )

    return {
        "entries": entries,
        "codes": sorted(codes),
        "unmatched": unmatched,
        "excluded_non_sgd": excluded_non_sgd,
    }


def fetch_cpf_entries() -> list[dict[str, str]]:
    return parse_cpf_feed(_get(CPF_LIST_URL).json())


def fetch_isin_rows() -> tuple[list[dict[str, str]], str]:
    listing = _drop_trailing_blank(_get(ISIN_LIST_URL).json().get("items", []))
    if not listing:
        raise RuntimeError("SGX ISIN listing is empty")
    latest = listing[-1]
    key = str(latest.get("key") or "").strip()
    fname = str(latest.get("ISIN Code File") or "").strip()
    url = f"{ISIN_DATA_URL}/{quote(key)}/{quote(fname)}"
    resp = _get(url, timeout=90)
    text = resp.content.decode("utf-8", errors="replace")
    rows = parse_isin_file(text)
    if len(rows) < 1000:
        raise RuntimeError(f"SGX ISIN file looks too small ({len(rows)} rows) from {url}")
    return rows, url


def load_json(path: Path) -> Any:
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def validate_refresh(new_count: int, previous: dict[str, Any] | None) -> str | None:
    """Return a rejection reason, or None if the refreshed list looks sane."""
    if new_count < MIN_ELIGIBLE:
        return f"only {new_count} CPF-eligible entries (minimum {MIN_ELIGIBLE})"
    prev_count = len((previous or {}).get("entries") or [])
    if prev_count and new_count < prev_count * MIN_RATIO_VS_PREVIOUS:
        return f"{new_count} CPF-eligible entries vs {prev_count} previously saved"
    return None


def apply_cpf_flags(screener: dict[str, Any], cpf: dict[str, Any] | None) -> int:
    codes = set((cpf or {}).get("codes") or [])
    n = 0
    for s in screener.get("stocks", []):
        flag = s.get("code") in codes
        s["cpf"] = flag
        n += int(flag)
    meta = screener.setdefault("meta", {})
    meta.setdefault("counts", {})["cpf"] = n
    meta["cpf_list_fetched_at_sgt"] = (cpf or {}).get("fetched_at_sgt")
    return n


def write_json_compact(path: Path, data: Any) -> None:
    path.write_text(json.dumps(data, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


def apply_saved_list() -> None:
    cpf = load_json(CPF_PATH)
    screener = load_json(SCREENER_PATH)
    if screener is None:
        print(f"[warn] {SCREENER_PATH} missing; nothing to flag", file=sys.stderr)
        return
    n = apply_cpf_flags(screener, cpf)
    write_json_compact(SCREENER_PATH, screener)
    print(f"Flagged {n} screener rows as CPF eligible")


def refresh() -> bool:
    """Fetch and save the CPF list. Returns True if a new list was saved."""
    previous = load_json(CPF_PATH)
    try:
        entries = fetch_cpf_entries()
        reason = validate_refresh(len(entries), previous)
        if reason:
            raise RuntimeError(f"refreshed CPF list rejected: {reason}")
        isin_rows, isin_url = fetch_isin_rows()
        screener = load_json(SCREENER_PATH) or {"stocks": []}
        mapped = map_cpf_to_codes(entries, isin_rows, screener.get("stocks", []))
        if not mapped["codes"]:
            raise RuntimeError("no CPF entries matched screener stock codes")
    except Exception as exc:  # keep the previous list on any failure
        if previous:
            print(f"[warn] CPF refresh failed, keeping previous list: {exc}", file=sys.stderr)
            return False
        raise

    now = datetime.now(SGT)
    changed = previous is None or any(
        previous.get(k) != mapped[k] for k in ("entries", "codes", "unmatched", "excluded_non_sgd")
    )
    data = {
        "source_page": SOURCE_PAGE,
        "source_url": CPF_LIST_URL,
        "isin_source_url": isin_url,
        "fetched_at_sgt": now.strftime("%Y-%m-%d %H:%M SGT") if changed or not previous else previous.get("fetched_at_sgt"),
        "eligible_count": len(entries),
        "matched_entries": sum(1 for e in mapped["entries"] if e["codes"]),
        "matched_codes": len(mapped["codes"]),
        **mapped,
    }
    if not changed and previous:
        # Keep the file byte-identical when the list has not changed.
        data["fetched_at_sgt"] = previous.get("fetched_at_sgt")
        data["isin_source_url"] = previous.get("isin_source_url", isin_url)
    CPF_PATH.parent.mkdir(parents=True, exist_ok=True)
    CPF_PATH.write_text(json.dumps(data, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(
        f"CPF list: {len(entries)} eligible entries | matched {data['matched_entries']} entries "
        f"({len(mapped['codes'])} screener codes) | not in screener: {len(mapped['unmatched'])} | "
        f"non-SGD counters skipped: {len(mapped['excluded_non_sgd'])} | changed: {changed}"
    )
    for u in mapped["unmatched"]:
        print(f"  unmatched: {u['name']} [{u['market']}] {u['codes']} - {u['reason']}")
    return True


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--apply-only", action="store_true", help="only apply the saved CPF list to the screener data")
    args = ap.parse_args()
    if not args.apply_only:
        refresh()
    apply_saved_list()


if __name__ == "__main__":
    main()
