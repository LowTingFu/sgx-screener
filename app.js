(function () {
  "use strict";

  var DATA_URL = "data/sgx_screener.json";
  var DEFAULT_MCAP_M = 200;

  var state = {
    meta: null,
    stocks: [],
    preset: "all",           // all | near52w | momentum | rsnh
    near52wPct: 5,           // 5 | 10
    momentumTf: "chg_1m",    // chg_1d | chg_1w | chg_2w | chg_1m
    rsnhMode: "before_price",// before_price | all_rs_nh
    assetType: "all",        // all | stock | reit_trust
    minMcapM: DEFAULT_MCAP_M,// in SGD millions
    minRs12m: null,
    minRs3m: null,
    minRs1m: null,
    minAvgVal: 0,            // in SGD
    board: "all",
    sector: "all",
    search: "",
    sortKey: "rs_12m",
    sortDir: "desc",
    filtered: []
  };

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    if (str == null) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function fmtPrice(val, ccy) {
    if (val == null || !isFinite(val)) return "--";
    var prefix = ccy && ccy !== "SGD" ? ccy + " " : "S$";
    var dec = val >= 10 ? 2 : (val >= 1 ? 3 : 3);
    if (val < 0.2) dec = 4;
    return prefix + Number(val).toFixed(dec);
  }

  function fmtPct(val, showPlus) {
    if (val == null || !isFinite(val)) return "--";
    var sign = showPlus && val > 0 ? "+" : "";
    return sign + Number(val).toFixed(2) + "%";
  }

  function fmtMoneySgd(val) {
    if (val == null || !isFinite(val) || val <= 0) return "--";
    if (val >= 1e9) return "S$" + (val / 1e9).toFixed(2) + "B";
    if (val >= 1e6) return "S$" + (val / 1e6).toFixed(val >= 1e8 ? 0 : 1) + "M";
    if (val >= 1e3) return "S$" + (val / 1e3).toFixed(0) + "K";
    return "S$" + Math.round(val);
  }

  function rsClass(val) {
    if (val == null) return "rs-low";
    if (val >= 90) return "rs-90";
    if (val >= 80) return "rs-80";
    if (val >= 70) return "rs-70";
    if (val >= 50) return "rs-50";
    return "rs-low";
  }

  function pctHeatClass(val, strongThresh) {
    if (val == null || !isFinite(val) || val === 0) return "flat";
    var t = strongThresh || 5;
    if (val >= t) return "heat-pos-strong";
    if (val > 0) return "heat-pos-mild";
    if (val <= -t) return "heat-neg-strong";
    return "heat-neg-mild";
  }

  function renderSparkline(pts) {
    if (!pts || pts.length < 2) return '<span class="flat">--</span>';
    var w = 84;
    var h = 24;
    var pad = 2;
    var min = pts[0];
    var max = pts[0];
    for (var i = 1; i < pts.length; i++) {
      if (pts[i] < min) min = pts[i];
      if (pts[i] > max) max = pts[i];
    }
    var range = max - min || 1;
    var coords = [];
    for (var j = 0; j < pts.length; j++) {
      var x = pad + (j / (pts.length - 1)) * (w - pad * 2);
      var y = h - pad - ((pts[j] - min) / range) * (h - pad * 2);
      coords.push(x.toFixed(1) + "," + y.toFixed(1));
    }
    var up = pts[pts.length - 1] >= pts[0];
    var stroke = up ? "#34d399" : "#f87171";
    var last = coords[coords.length - 1].split(",");
    return (
      '<svg class="spark-svg" width="' + w + '" height="' + h + '" viewBox="0 0 ' + w + " " + h + '">' +
      '<polyline fill="none" stroke="' + stroke + '" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" points="' + coords.join(" ") + '" />' +
      '<circle cx="' + last[0] + '" cy="' + last[1] + '" r="2" fill="' + stroke + '" />' +
      "</svg>"
    );
  }

  function renderSignals(s) {
    var badges = [];
    if (s.rs_nh_before_price) {
      badges.push('<span class="sig-badge sig-rs-bp" title="RS line at 52W high while price is >2% below 52W high">RS NH Pre-BO</span>');
    } else if (s.rs_new_high) {
      badges.push('<span class="sig-badge sig-rs-nh" title="RS line vs STI at 52W high">RS NH</span>');
    }
    if (s.new_52w_high) {
      badges.push('<span class="sig-badge sig-52w" title="Within 0.5% of 52W high">52W High</span>');
    }
    return badges.length ? '<div class="signals-wrap">' + badges.join("") + "</div>" : '<span class="flat">--</span>';
  }

  function renderHeader() {
    var m = state.meta;
    if (!m) return;
    $("meta-subtitle").textContent =
      "As of " + m.as_of_date + " · Updated " + m.updated_at_sgt + " · " +
      m.counts.with_price_data + " active SGX names (" + m.counts.stocks + " stocks, " + m.counts.reits_trusts + " REITs/trusts)";

    var sti = m.sti || {};
    var stiHtml = '<span class="sti-label">^STI</span>';
    stiHtml += '<span class="sti-close">' + (sti.close != null ? Number(sti.close).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "--") + "</span>";
    var chips = [
      ["1D", sti.chg_1d],
      ["1M", sti.chg_1m],
      ["3M", sti.chg_3m]
    ];
    for (var i = 0; i < chips.length; i++) {
      var val = chips[i][1];
      var cls = val > 0 ? "pos" : (val < 0 ? "neg" : "flat");
      stiHtml += '<span class="sti-chip">' + chips[i][0] + ' <strong class="' + cls + '">' + fmtPct(val, true) + "</strong></span>";
    }
    $("sti-pill").innerHTML = stiHtml;

    // Populate sector dropdown
    var sel = $("sector-select");
    var sectors = m.sectors || [];
    for (var k = 0; k < sectors.length; k++) {
      var opt = document.createElement("option");
      opt.value = sectors[k];
      opt.textContent = sectors[k];
      sel.appendChild(opt);
    }

    // Tab counts at the default >=S$200M market cap floor
    var defaultMcapSgd = DEFAULT_MCAP_M * 1e6;
    $("tab-count-all").textContent = state.stocks.filter(function (s) {
      return (s.market_cap_sgd || 0) >= defaultMcapSgd;
    }).length;
    $("tab-count-near52w").textContent = state.stocks.filter(function (s) {
      return (s.market_cap_sgd || 0) >= defaultMcapSgd && s.pct_from_52w_high != null && s.pct_from_52w_high >= -5;
    }).length;
    $("tab-count-momentum").textContent = state.stocks.filter(function (s) {
      return (s.market_cap_sgd || 0) >= defaultMcapSgd && (s.avg_val_20d_sgd || 0) >= 50000;
    }).length;
    $("tab-count-rsnh").textContent = state.stocks.filter(function (s) {
      return (s.market_cap_sgd || 0) >= defaultMcapSgd && s.rs_new_high;
    }).length;
  }

  function renderSubcontrols() {
    var box = $("preset-subcontrols");
    if (state.preset === "near52w") {
      box.innerHTML =
        '<span class="sub-label">Distance from 52W High:</span>' +
        '<div class="segmented">' +
        '<button type="button" class="seg-btn ' + (state.near52wPct === 5 ? "active" : "") + '" data-near="5">≤ 5%</button>' +
        '<button type="button" class="seg-btn ' + (state.near52wPct === 10 ? "active" : "") + '" data-near="10">≤ 10%</button>' +
        "</div>";
      box.querySelectorAll("[data-near]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.near52wPct = Number(btn.getAttribute("data-near"));
          renderSubcontrols();
          applyAndRender();
        });
      });
    } else if (state.preset === "momentum") {
      var tfs = [
        ["chg_1d", "1D"],
        ["chg_1w", "1W"],
        ["chg_2w", "2W"],
        ["chg_1m", "1M"]
      ];
      var html = '<span class="sub-label">Rank by:</span><div class="segmented">';
      for (var i = 0; i < tfs.length; i++) {
        html += '<button type="button" class="seg-btn ' + (state.momentumTf === tfs[i][0] ? "active" : "") + '" data-tf="' + tfs[i][0] + '">' + tfs[i][1] + "</button>";
      }
      html += "</div>";
      box.innerHTML = html;
      box.querySelectorAll("[data-tf]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.momentumTf = btn.getAttribute("data-tf");
          state.sortKey = state.momentumTf;
          state.sortDir = "desc";
          renderSubcontrols();
          applyAndRender();
        });
      });
    } else if (state.preset === "rsnh") {
      box.innerHTML =
        '<span class="sub-label">RS Signal:</span>' +
        '<div class="segmented">' +
        '<button type="button" class="seg-btn ' + (state.rsnhMode === "before_price" ? "active" : "") + '" data-rsmode="before_price">RS NH Before Price</button>' +
        '<button type="button" class="seg-btn ' + (state.rsnhMode === "all_rs_nh" ? "active" : "") + '" data-rsmode="all_rs_nh">All RS NH</button>' +
        "</div>";
      box.querySelectorAll("[data-rsmode]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          state.rsnhMode = btn.getAttribute("data-rsmode");
          renderSubcontrols();
          applyAndRender();
        });
      });
    } else {
      box.innerHTML = "";
    }
  }

  function syncFilterControls() {
    document.querySelectorAll("#type-toggle .seg-btn").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-type") === state.assetType);
    });
    var matchedPill = false;
    document.querySelectorAll("#mcap-pills .pill-btn").forEach(function (b) {
      var v = Number(b.getAttribute("data-mcap"));
      var isAct = v === state.minMcapM;
      if (isAct) matchedPill = true;
      b.classList.toggle("active", isAct);
    });
    $("custom-mcap").value = matchedPill ? "" : (state.minMcapM > 0 ? String(state.minMcapM) : "");

    document.querySelectorAll("#val-pills .pill-btn").forEach(function (b) {
      b.classList.toggle("active", Number(b.getAttribute("data-val")) === state.minAvgVal);
    });

    $("min-rs-12m").value = state.minRs12m != null ? String(state.minRs12m) : "";
    $("min-rs-3m").value = state.minRs3m != null ? String(state.minRs3m) : "";
    $("min-rs-1m").value = state.minRs1m != null ? String(state.minRs1m) : "";
    $("board-select").value = state.board;
    $("sector-select").value = state.sector;
    $("search-input").value = state.search;
  }

  function selectPreset(preset) {
    state.preset = preset;
    document.querySelectorAll(".preset-tab").forEach(function (t) {
      var active = t.getAttribute("data-preset") === preset;
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", active ? "true" : "false");
    });

    if (preset === "all") {
      state.minMcapM = DEFAULT_MCAP_M;
      state.minAvgVal = 0;
      state.sortKey = "rs_12m";
      state.sortDir = "desc";
    } else if (preset === "near52w") {
      state.minMcapM = DEFAULT_MCAP_M;
      state.minAvgVal = 0;
      state.sortKey = "rs_12m";
      state.sortDir = "desc";
    } else if (preset === "momentum") {
      state.minMcapM = DEFAULT_MCAP_M;
      state.minAvgVal = 50000;
      state.sortKey = state.momentumTf;
      state.sortDir = "desc";
    } else if (preset === "rsnh") {
      state.minMcapM = DEFAULT_MCAP_M;
      state.minAvgVal = 0;
      state.sortKey = "rs_12m";
      state.sortDir = "desc";
    }

    syncFilterControls();
    renderSubcontrols();
    applyAndRender();
  }

  function fmtMcapLabel(m) {
    if (m >= 1000) {
      var b = m / 1000;
      return "S$" + (b % 1 === 0 ? b.toFixed(0) : b.toFixed(1)) + "B";
    }
    return "S$" + m + "M";
  }

  function renderResultsBar(shown, total) {
    $("results-count-num").textContent = String(shown);
    $("results-count-label").textContent = shown === 1 ? "stock left" : "stocks left";
    $("results-count-total").textContent = "of " + total;

    var chips = [];
    if (state.preset === "near52w") {
      chips.push({ label: "≤" + state.near52wPct + "% of 52W H", preset: true });
    } else if (state.preset === "momentum") {
      var tfNames = { chg_1d: "1D", chg_1w: "1W", chg_2w: "2W", chg_1m: "1M" };
      chips.push({ label: "Momentum: " + (tfNames[state.momentumTf] || "1M"), preset: true });
    } else if (state.preset === "rsnh") {
      chips.push({ label: state.rsnhMode === "before_price" ? "RS NH Pre-BO" : "All RS NH", preset: true });
    }

    if (state.assetType === "stock") {
      chips.push({ label: "Stocks only", clearKey: "assetType" });
    } else if (state.assetType === "reit_trust") {
      chips.push({ label: "REITs & Trusts", clearKey: "assetType" });
    }

    if (state.minMcapM > 0) {
      chips.push({ label: "Mkt Cap ≥ " + fmtMcapLabel(state.minMcapM), clearKey: "minMcapM" });
    }
    if (state.minRs12m != null) {
      chips.push({ label: "12M RS ≥ " + state.minRs12m, clearKey: "minRs12m" });
    }
    if (state.minRs3m != null) {
      chips.push({ label: "3M RS ≥ " + state.minRs3m, clearKey: "minRs3m" });
    }
    if (state.minRs1m != null) {
      chips.push({ label: "1M RS ≥ " + state.minRs1m, clearKey: "minRs1m" });
    }
    if (state.minAvgVal > 0) {
      chips.push({ label: "Avg Val ≥ " + fmtMoneySgd(state.minAvgVal), clearKey: "minAvgVal" });
    }
    if (state.board !== "all") {
      chips.push({ label: state.board, clearKey: "board" });
    }
    if (state.sector !== "all") {
      chips.push({ label: state.sector, clearKey: "sector" });
    }
    if (state.search.trim()) {
      chips.push({ label: '"' + state.search.trim() + '"', clearKey: "search" });
    }

    var box = $("active-filters");
    if (!chips.length) {
      box.innerHTML = '<span class="no-filters-hint">No filters active</span>';
      return;
    }

    var html = "";
    for (var i = 0; i < chips.length; i++) {
      var c = chips[i];
      if (c.preset) {
        html += '<span class="filter-chip filter-chip-preset">' + escapeHtml(c.label) + "</span>";
      } else {
        html +=
          '<span class="filter-chip">' +
          escapeHtml(c.label) +
          '<button type="button" class="filter-chip-x" data-clear="' + c.clearKey + '" aria-label="Remove ' + escapeHtml(c.label) + '">×</button>' +
          "</span>";
      }
    }
    box.innerHTML = html;

    box.querySelectorAll("[data-clear]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var k = btn.getAttribute("data-clear");
        if (k === "assetType") state.assetType = "all";
        else if (k === "minMcapM") state.minMcapM = 0;
        else if (k === "minRs12m") state.minRs12m = null;
        else if (k === "minRs3m") state.minRs3m = null;
        else if (k === "minRs1m") state.minRs1m = null;
        else if (k === "minAvgVal") state.minAvgVal = 0;
        else if (k === "board") state.board = "all";
        else if (k === "sector") state.sector = "all";
        else if (k === "search") state.search = "";
        syncFilterControls();
        applyAndRender();
      });
    });
  }

  function applyAndRender() {
    var q = state.search.trim().toLowerCase();
    var minMcapSgd = state.minMcapM * 1e6;

    var out = state.stocks.filter(function (s) {
      // Preset gate
      if (state.preset === "near52w") {
        if (s.pct_from_52w_high == null || s.pct_from_52w_high < -state.near52wPct) return false;
      } else if (state.preset === "rsnh") {
        if (state.rsnhMode === "before_price") {
          if (!s.rs_nh_before_price) return false;
        } else {
          if (!s.rs_new_high) return false;
        }
      }

      if (state.assetType !== "all" && s.asset_class !== state.assetType) return false;
      if (minMcapSgd > 0 && (s.market_cap_sgd == null || s.market_cap_sgd < minMcapSgd)) return false;
      if (state.minAvgVal > 0 && (s.avg_val_20d_sgd == null || s.avg_val_20d_sgd < state.minAvgVal)) return false;
      if (state.minRs12m != null && (s.rs_12m == null || s.rs_12m < state.minRs12m)) return false;
      if (state.minRs3m != null && (s.rs_3m == null || s.rs_3m < state.minRs3m)) return false;
      if (state.minRs1m != null && (s.rs_1m == null || s.rs_1m < state.minRs1m)) return false;
      if (state.board !== "all" && s.board !== state.board) return false;
      if (state.sector !== "all" && s.sector !== state.sector) return false;
      if (q) {
        var hay = (s.code + " " + s.name + " " + (s.sgx_name || "") + " " + (s.sector || "")).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    var key = state.sortKey;
    var dir = state.sortDir === "asc" ? 1 : -1;
    out.sort(function (a, b) {
      var av = a[key];
      var bv = b[key];
      var aNull = av == null || av === "";
      var bNull = bv == null || bv === "";
      if (aNull && bNull) return 0;
      if (aNull) return 1;
      if (bNull) return -1;
      if (typeof av === "string") {
        return av.localeCompare(bv) * dir;
      }
      return (av - bv) * dir;
    });

    state.filtered = out;
    renderResultsBar(out.length, state.stocks.length);

    // Update sort arrows
    document.querySelectorAll(".screener-table thead th.sortable").forEach(function (th) {
      th.classList.remove("sort-asc", "sort-desc");
      if (th.getAttribute("data-sort") === key) {
        th.classList.add(state.sortDir === "asc" ? "sort-asc" : "sort-desc");
      }
    });

    var tbody = $("table-body");
    var empty = $("empty-state");

    if (out.length === 0) {
      tbody.innerHTML = "";
      empty.classList.remove("hidden");
      var extraBtns = "";
      if (state.minMcapM > 0) {
        extraBtns += '<button type="button" class="btn btn-secondary" id="relax-mcap-btn">Set Market Cap to All</button>';
      }
      if (state.preset === "rsnh" && state.rsnhMode === "before_price") {
        extraBtns += '<button type="button" class="btn btn-secondary" id="show-all-rsnh-btn">Show All RS NH</button>';
      }
      extraBtns += '<button type="button" class="btn btn-ghost" id="empty-reset-btn">Reset Filters</button>';
      empty.innerHTML =
        "<p>No SGX tickers match the current preset and filters.</p>" +
        '<div class="empty-actions">' + extraBtns + "</div>";

      var relaxBtn = $("relax-mcap-btn");
      if (relaxBtn) {
        relaxBtn.addEventListener("click", function () {
          state.minMcapM = 0;
          syncFilterControls();
          applyAndRender();
        });
      }
      var allRsBtn = $("show-all-rsnh-btn");
      if (allRsBtn) {
        allRsBtn.addEventListener("click", function () {
          state.rsnhMode = "all_rs_nh";
          renderSubcontrols();
          applyAndRender();
        });
      }
      var resetBtn = $("empty-reset-btn");
      if (resetBtn) {
        resetBtn.addEventListener("click", resetAll);
      }
      return;
    }

    empty.classList.add("hidden");
    var html = [];
    for (var i = 0; i < out.length; i++) {
      var s = out[i];
      var tvUrl = "https://www.tradingview.com/chart/?symbol=SGX:" + encodeURIComponent(s.code);
      var badges = "";
      if (s.subtype === "reit") badges += '<span class="tag tag-reit">REIT</span>';
      else if (s.subtype === "businesstrust") badges += '<span class="tag tag-trust">TRUST</span>';
      if (s.currency && s.currency !== "SGD") {
        badges += '<span class="tag tag-ccy">' + escapeHtml(s.currency) + "</span>";
      }

      var subLine = [s.sector || "Unclassified", s.board].filter(Boolean).join(" · ");
      var pct52Class = s.pct_from_52w_high != null && s.pct_from_52w_high >= -5 ? "pos" : (s.pct_from_52w_high != null && s.pct_from_52w_high <= -25 ? "neg" : "flat");

      html.push(
        "<tr>" +
          '<td class="col-ticker sticky-col"><div class="ticker-wrap">' +
            '<a class="ticker-link" href="' + tvUrl + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(s.code) + "</a>" +
            badges +
          "</div></td>" +
          '<td class="col-name">' +
            '<div class="name-main" title="' + escapeHtml(s.name) + '">' + escapeHtml(s.name) + "</div>" +
            '<div class="name-sub">' + escapeHtml(subLine) + "</div>" +
          "</td>" +
          '<td class="col-num">' + fmtPrice(s.close, s.currency) + "</td>" +
          '<td class="col-rs"><span class="rs-pill ' + rsClass(s.rs_12m) + '">' + (s.rs_12m != null ? s.rs_12m : "--") + "</span></td>" +
          '<td class="col-rs"><span class="rs-pill ' + rsClass(s.rs_3m) + '">' + (s.rs_3m != null ? s.rs_3m : "--") + "</span></td>" +
          '<td class="col-rs"><span class="rs-pill ' + rsClass(s.rs_1m) + '">' + (s.rs_1m != null ? s.rs_1m : "--") + "</span></td>" +
          '<td class="col-signals">' + renderSignals(s) + "</td>" +
          '<td class="col-num ' + pct52Class + '">' + fmtPct(s.pct_from_52w_high, false) +
            '<span class="sub-val">H: ' + fmtPrice(s.high_52w, s.currency) + "</span></td>" +
          '<td class="col-num ' + pctHeatClass(s.chg_1d, 3) + '">' + fmtPct(s.chg_1d, true) + "</td>" +
          '<td class="col-num ' + pctHeatClass(s.chg_1w, 5) + '">' + fmtPct(s.chg_1w, true) + "</td>" +
          '<td class="col-num ' + pctHeatClass(s.chg_2w, 8) + '">' + fmtPct(s.chg_2w, true) + "</td>" +
          '<td class="col-num ' + pctHeatClass(s.chg_1m, 10) + '">' + fmtPct(s.chg_1m, true) + "</td>" +
          '<td class="col-num ' + pctHeatClass(s.chg_3m, 15) + '">' + fmtPct(s.chg_3m, true) + "</td>" +
          '<td class="col-num">' + fmtMoneySgd(s.market_cap_sgd) + "</td>" +
          '<td class="col-num">' + fmtMoneySgd(s.avg_val_20d_sgd) + "</td>" +
          '<td class="col-spark">' + renderSparkline(s.sparkline) + "</td>" +
        "</tr>"
      );
    }
    tbody.innerHTML = html.join("");
  }

  function resetAll() {
    state.assetType = "all";
    state.minMcapM = DEFAULT_MCAP_M;
    state.minRs12m = null;
    state.minRs3m = null;
    state.minRs1m = null;
    state.minAvgVal = 0;
    state.board = "all";
    state.sector = "all";
    state.search = "";
    selectPreset("all");
  }

  function exportCsv() {
    var cols = [
      "code", "name", "asset_class", "subtype", "board", "currency", "sector",
      "close", "rs_12m", "rs_3m", "rs_1m", "rs_new_high", "rs_nh_before_price",
      "high_52w", "pct_from_52w_high", "new_52w_high",
      "chg_1d", "chg_1w", "chg_2w", "chg_1m", "chg_3m", "chg_6m", "chg_12m",
      "market_cap_sgd", "avg_val_20d_sgd"
    ];
    var lines = [cols.join(",")];
    for (var i = 0; i < state.filtered.length; i++) {
      var s = state.filtered[i];
      var row = cols.map(function (c) {
        var v = s[c];
        if (v == null) return "";
        var str = String(v);
        if (str.indexOf(",") !== -1 || str.indexOf('"') !== -1 || str.indexOf("\n") !== -1) {
          return '"' + str.replace(/"/g, '""') + '"';
        }
        return str;
      });
      lines.push(row.join(","));
    }
    var blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    a.href = url;
    var dateTag = state.meta && state.meta.as_of_date ? state.meta.as_of_date : "latest";
    a.download = "sgx_screener_" + state.preset + "_" + dateTag + ".csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  function bindEvents() {
    document.querySelectorAll(".preset-tab").forEach(function (tab) {
      tab.addEventListener("click", function () {
        selectPreset(tab.getAttribute("data-preset"));
      });
    });

    document.querySelectorAll("#type-toggle .seg-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.assetType = btn.getAttribute("data-type");
        syncFilterControls();
        applyAndRender();
      });
    });

    document.querySelectorAll("#mcap-pills .pill-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.minMcapM = Number(btn.getAttribute("data-mcap"));
        syncFilterControls();
        applyAndRender();
      });
    });

    $("custom-mcap").addEventListener("input", function (e) {
      var val = parseFloat(e.target.value);
      state.minMcapM = isFinite(val) && val > 0 ? val : 0;
      document.querySelectorAll("#mcap-pills .pill-btn").forEach(function (b) {
        b.classList.toggle("active", Number(b.getAttribute("data-mcap")) === state.minMcapM);
      });
      applyAndRender();
    });

    document.querySelectorAll("#val-pills .pill-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        state.minAvgVal = Number(btn.getAttribute("data-val"));
        syncFilterControls();
        applyAndRender();
      });
    });

    function bindMinRs(id, field) {
      $(id).addEventListener("input", function (e) {
        var v = parseInt(e.target.value, 10);
        state[field] = isFinite(v) ? v : null;
        applyAndRender();
      });
    }
    bindMinRs("min-rs-12m", "minRs12m");
    bindMinRs("min-rs-3m", "minRs3m");
    bindMinRs("min-rs-1m", "minRs1m");

    $("board-select").addEventListener("change", function (e) {
      state.board = e.target.value;
      applyAndRender();
    });

    $("sector-select").addEventListener("change", function (e) {
      state.sector = e.target.value;
      applyAndRender();
    });

    $("search-input").addEventListener("input", function (e) {
      state.search = e.target.value;
      applyAndRender();
    });

    $("reset-btn").addEventListener("click", resetAll);
    $("export-csv-btn").addEventListener("click", exportCsv);

    document.querySelectorAll(".screener-table thead th.sortable").forEach(function (th) {
      th.addEventListener("click", function () {
        var key = th.getAttribute("data-sort");
        if (state.sortKey === key) {
          state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
        } else {
          state.sortKey = key;
          state.sortDir = (key === "code" || key === "name") ? "asc" : "desc";
        }
        applyAndRender();
      });
    });
  }

  function init() {
    bindEvents();
    fetch(DATA_URL + "?t=" + Date.now())
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (data) {
        state.meta = data.meta;
        state.stocks = data.stocks || [];
        renderHeader();
        syncFilterControls();
        renderSubcontrols();
        applyAndRender();
      })
      .catch(function (err) {
        $("table-body").innerHTML =
          '<tr><td colspan="16" class="loading-cell neg">Failed to load SGX data: ' +
          escapeHtml(err.message) + "</td></tr>";
      });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
