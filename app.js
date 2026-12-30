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
    cpfOnly: false,
    watchlistOnly: false,
    sortKey: "rs_12m",
    sortDir: "desc",
    filtered: [],
    activeSavedId: null
  };

  // The preview copy is served under /preview/ on the same origin as the live site, so it
  // shares localStorage. It keeps its own saved screens under preview_-prefixed keys.
  var IS_PREVIEW = /(^|\/)preview(\/|$)/.test(window.location.pathname);
  var LIVE_SAVED_KEY = "sgx_screener_saved_screens_v1";
  var LIVE_DEFAULT_KEY = "sgx_screener_default_screen_v1";
  var SAVED_KEY = (IS_PREVIEW ? "preview_" : "") + LIVE_SAVED_KEY;
  var DEFAULT_KEY = (IS_PREVIEW ? "preview_" : "") + LIVE_DEFAULT_KEY;
  var savedScreens = [];
  var defaultScreenId = null;
  var modalMode = "save"; // save | rename
  var renameTargetId = null;
  var pendingDeleteId = null;

  var SCREEN_FIELDS = [
    "preset", "near52wPct", "momentumTf", "rsnhMode",
    "assetType", "minMcapM", "minRs12m", "minRs3m", "minRs1m",
    "minAvgVal", "board", "sector", "search", "cpfOnly", "sortKey", "sortDir"
  ];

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

  function fmtAtrMult(val) {
    if (val == null || !isFinite(val)) return "--";
    var sign = val > 0 ? "+" : "";
    return sign + Number(val).toFixed(1);
  }

  function atrMultClass(val) {
    if (val == null || !isFinite(val)) return "flat";
    if (val >= 0 && val <= 4) return "atr-ok";
    if (val >= 7 && val < 10) return "atr-warn";
    if (val >= 10) return "atr-hot";
    return "";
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
    appendSavedManage(box);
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
    var cpfBtn = $("cpf-only-btn");
    cpfBtn.classList.toggle("active", !!state.cpfOnly);
    cpfBtn.setAttribute("aria-pressed", state.cpfOnly ? "true" : "false");
  }

  function selectPreset(preset) {
    state.watchlistOnly = false;
    state.activeSavedId = null;
    pendingDeleteId = null;
    state.preset = preset;
    updateTabActiveStates();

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
    if (state.cpfOnly) {
      chips.push({ label: "CPF only", clearKey: "cpfOnly" });
    }
    if (state.watchlistOnly) {
      chips.push({ label: "★ Watchlist", preset: true });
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
        else if (k === "cpfOnly") state.cpfOnly = false;
        syncFilterControls();
        applyAndRender();
      });
    });
  }

  function applyAndRender() {
    var out = state.stocks.filter(function (s) {
      return stockMatches(s, state);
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
    refreshSavedTabChrome();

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
      syncChartWithRows();
      if (state.watchlistOnly && watchlistCount() === 0) {
        empty.innerHTML =
          '<p class="empty-title">Your watchlist is empty</p>' +
          "<p>Click the ☆ star beside any ticker to add it to your watchlist. Stars are saved in this browser.</p>" +
          '<div class="empty-actions"><button type="button" class="btn btn-secondary" id="empty-all-btn">Show All SGX</button></div>';
        $("empty-all-btn").addEventListener("click", function () { selectPreset("all"); });
        return;
      }
      var extraBtns = "";
      if (state.minMcapM > 0) {
        extraBtns += '<button type="button" class="btn btn-secondary" id="relax-mcap-btn">Set Market Cap to All</button>';
      }
      if (state.preset === "rsnh" && state.rsnhMode === "before_price") {
        extraBtns += '<button type="button" class="btn btn-secondary" id="show-all-rsnh-btn">Show All RS NH</button>';
      }
      extraBtns += '<button type="button" class="btn btn-ghost" id="empty-reset-btn">Reset Filters</button>';
      empty.innerHTML =
        "<p>" + (state.watchlistOnly
          ? "None of your watchlist stocks match the current preset and filters."
          : "No SGX tickers match the current preset and filters.") + "</p>" +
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

      var cpfBadge = s.cpf ? '<span class="tag tag-cpf" title="Eligible for the CPF Investment Scheme">CPF</span>' : "";
      var subLine = [s.sector || "Unclassified", s.board].filter(Boolean).join(" · ");
      var pct52Class = s.pct_from_52w_high != null && s.pct_from_52w_high >= -5 ? "pos" : (s.pct_from_52w_high != null && s.pct_from_52w_high <= -25 ? "neg" : "flat");

      html.push(
        '<tr class="stock-row" data-code="' + escapeHtml(s.code) + '">' +
          '<td class="col-star sticky-col">' + starButtonHtml(s.code) + "</td>" +
          '<td class="col-ticker sticky-col-2"><div class="ticker-wrap">' +
            '<a class="ticker-link" href="' + tvUrl + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(s.code) + "</a>" +
            badges +
          "</div></td>" +
          '<td class="col-name">' +
            '<div class="name-line"><span class="name-main" title="' + escapeHtml(s.name) + '">' + escapeHtml(s.name) + "</span>" + cpfBadge + "</div>" +
            '<div class="name-sub">' + escapeHtml(subLine) + "</div>" +
          "</td>" +
          '<td class="col-num">' + fmtPrice(s.close, s.currency) + "</td>" +
          '<td class="col-rs"><span class="rs-pill ' + rsClass(s.rs_12m) + '">' + (s.rs_12m != null ? s.rs_12m : "--") + "</span></td>" +
          '<td class="col-rs"><span class="rs-pill ' + rsClass(s.rs_3m) + '">' + (s.rs_3m != null ? s.rs_3m : "--") + "</span></td>" +
          '<td class="col-rs"><span class="rs-pill ' + rsClass(s.rs_1m) + '">' + (s.rs_1m != null ? s.rs_1m : "--") + "</span></td>" +
          '<td class="col-signals">' + renderSignals(s) + "</td>" +
          '<td class="col-num ' + pct52Class + '">' + fmtPct(s.pct_from_52w_high, false) +
            '<span class="sub-val">H: ' + fmtPrice(s.high_52w, s.currency) + "</span></td>" +
          '<td class="col-num ' + atrMultClass(s.atr_mult_50ma) + '">' + fmtAtrMult(s.atr_mult_50ma) + "</td>" +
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
    syncChartWithRows();
  }

  function resetAll() {
    state.watchlistOnly = false;
    state.assetType = "all";
    state.minMcapM = DEFAULT_MCAP_M;
    state.minRs12m = null;
    state.minRs3m = null;
    state.minRs1m = null;
    state.minAvgVal = 0;
    state.board = "all";
    state.sector = "all";
    state.search = "";
    state.cpfOnly = false;
    selectPreset("all");
  }

  function exportCsv() {
    var cols = [
      "code", "name", "asset_class", "subtype", "board", "currency", "sector",
      "close", "rs_12m", "rs_3m", "rs_1m", "rs_new_high", "rs_nh_before_price",
      "high_52w", "pct_from_52w_high", "atr_mult_50ma", "new_52w_high",
      "chg_1d", "chg_1w", "chg_2w", "chg_1m", "chg_3m", "chg_6m", "chg_12m",
      "market_cap_sgd", "avg_val_20d_sgd", "cpf"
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


  function stockMatches(s, cfg) {
    var q = (cfg.search || "").trim().toLowerCase();
    var minMcapSgd = (cfg.minMcapM || 0) * 1e6;

    if (cfg.preset === "near52w") {
      if (s.pct_from_52w_high == null || s.pct_from_52w_high < -cfg.near52wPct) return false;
    } else if (cfg.preset === "rsnh") {
      if (cfg.rsnhMode === "before_price") {
        if (!s.rs_nh_before_price) return false;
      } else {
        if (!s.rs_new_high) return false;
      }
    }

    if (cfg.assetType !== "all" && s.asset_class !== cfg.assetType) return false;
    if (minMcapSgd > 0 && (s.market_cap_sgd == null || s.market_cap_sgd < minMcapSgd)) return false;
    if (cfg.minAvgVal > 0 && (s.avg_val_20d_sgd == null || s.avg_val_20d_sgd < cfg.minAvgVal)) return false;
    if (cfg.minRs12m != null && (s.rs_12m == null || s.rs_12m < cfg.minRs12m)) return false;
    if (cfg.minRs3m != null && (s.rs_3m == null || s.rs_3m < cfg.minRs3m)) return false;
    if (cfg.minRs1m != null && (s.rs_1m == null || s.rs_1m < cfg.minRs1m)) return false;
    if (cfg.board !== "all" && s.board !== cfg.board) return false;
    if (cfg.sector !== "all" && s.sector !== cfg.sector) return false;
    if (cfg.cpfOnly && !s.cpf) return false;
    if (cfg.watchlistOnly && !watchlist[s.code]) return false;
    if (q) {
      var hay = (s.code + " " + s.name + " " + (s.sgx_name || "") + " " + (s.sector || "")).toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  }

  function countForScreen(screen) {
    var n = 0;
    for (var i = 0; i < state.stocks.length; i++) {
      if (stockMatches(state.stocks[i], screen)) n++;
    }
    return n;
  }

  function captureScreenState() {
    var snap = {};
    for (var i = 0; i < SCREEN_FIELDS.length; i++) {
      snap[SCREEN_FIELDS[i]] = state[SCREEN_FIELDS[i]];
    }
    return snap;
  }

  function sameValue(a, b) {
    if (a == null && b == null) return true;
    return a === b;
  }

  function screenMatchesState(screen) {
    for (var i = 0; i < SCREEN_FIELDS.length; i++) {
      var k = SCREEN_FIELDS[i];
      if (!sameValue(screen[k], state[k])) return false;
    }
    return true;
  }

  function findSaved(id) {
    for (var i = 0; i < savedScreens.length; i++) {
      if (savedScreens[i].id === id) return savedScreens[i];
    }
    return null;
  }

  function storageGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function storageSet(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* private mode */ }
  }

  function storageRemove(key) {
    try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
  }

  function normalizeScreen(raw) {
    if (!raw || typeof raw !== "object" || !raw.id || !raw.name) return null;
    var presets = { all: 1, near52w: 1, momentum: 1, rsnh: 1 };
    var screen = {
      id: String(raw.id),
      name: String(raw.name).trim().slice(0, 40),
      preset: presets[raw.preset] ? raw.preset : "all",
      near52wPct: raw.near52wPct === 10 ? 10 : 5,
      momentumTf: ["chg_1d", "chg_1w", "chg_2w", "chg_1m"].indexOf(raw.momentumTf) !== -1 ? raw.momentumTf : "chg_1m",
      rsnhMode: raw.rsnhMode === "all_rs_nh" ? "all_rs_nh" : "before_price",
      assetType: ["all", "stock", "reit_trust"].indexOf(raw.assetType) !== -1 ? raw.assetType : "all",
      minMcapM: isFinite(Number(raw.minMcapM)) ? Number(raw.minMcapM) : DEFAULT_MCAP_M,
      minRs12m: raw.minRs12m == null || raw.minRs12m === "" ? null : Number(raw.minRs12m),
      minRs3m: raw.minRs3m == null || raw.minRs3m === "" ? null : Number(raw.minRs3m),
      minRs1m: raw.minRs1m == null || raw.minRs1m === "" ? null : Number(raw.minRs1m),
      minAvgVal: isFinite(Number(raw.minAvgVal)) ? Number(raw.minAvgVal) : 0,
      board: raw.board || "all",
      sector: raw.sector || "all",
      search: raw.search == null ? "" : String(raw.search),
      cpfOnly: raw.cpfOnly === true,
      sortKey: raw.sortKey || "rs_12m",
      sortDir: raw.sortDir === "asc" ? "asc" : "desc"
    };
    if (!screen.name) return null;
    if (screen.minRs12m != null && !isFinite(screen.minRs12m)) screen.minRs12m = null;
    if (screen.minRs3m != null && !isFinite(screen.minRs3m)) screen.minRs3m = null;
    if (screen.minRs1m != null && !isFinite(screen.minRs1m)) screen.minRs1m = null;
    return screen;
  }

  // First preview visit: start from a copy of the live saved screens and default screen.
  // The marker records that the copy happened, so later live changes never overwrite
  // preview experiments, and deleting every preview screen does not re-copy them.
  function seedPreviewStorage() {
    if (!IS_PREVIEW) return;
    var marker = "preview_sgx_screener_seeded_v1";
    if (storageGet(marker) !== null || storageGet(SAVED_KEY) !== null) return;
    var liveSaved = storageGet(LIVE_SAVED_KEY);
    var liveDefault = storageGet(LIVE_DEFAULT_KEY);
    if (liveSaved !== null) storageSet(SAVED_KEY, liveSaved);
    if (liveDefault !== null) storageSet(DEFAULT_KEY, liveDefault);
    storageSet(marker, "1");
  }

  function addPreviewBadge() {
    if (!IS_PREVIEW) return;
    var row = document.querySelector(".brand-title-row");
    if (!row || document.getElementById("preview-badge")) return;
    var badge = document.createElement("span");
    badge.id = "preview-badge";
    badge.className = "preview-badge";
    badge.textContent = "PREVIEW";
    badge.title = "Preview version for testing changes. Saved screens here are kept separate from the live screener.";
    row.appendChild(badge);
    document.title = "PREVIEW · " + document.title;
  }

  function loadSavedScreens() {
    savedScreens = [];
    defaultScreenId = null;
    seedPreviewStorage();
    try {
      var parsed = JSON.parse(storageGet(SAVED_KEY) || "[]");
      if (Array.isArray(parsed)) {
        for (var i = 0; i < parsed.length; i++) {
          var n = normalizeScreen(parsed[i]);
          if (n) savedScreens.push(n);
        }
      }
    } catch (e) {
      savedScreens = [];
    }
    var def = storageGet(DEFAULT_KEY);
    if (def && findSaved(def)) defaultScreenId = def;
    else if (def) storageRemove(DEFAULT_KEY);
  }

  function persistSavedScreens() {
    storageSet(SAVED_KEY, JSON.stringify(savedScreens));
    if (defaultScreenId && findSaved(defaultScreenId)) storageSet(DEFAULT_KEY, defaultScreenId);
    else {
      defaultScreenId = null;
      storageRemove(DEFAULT_KEY);
    }
  }

  function updateTabActiveStates() {
    document.querySelectorAll(".preset-tab").forEach(function (t) {
      var savedId = t.getAttribute("data-saved-id");
      var presetName = t.getAttribute("data-preset");
      var active;
      if (presetName === "watchlist") {
        active = !!state.watchlistOnly;
      } else if (savedId) {
        active = !state.watchlistOnly && savedId === state.activeSavedId;
      } else {
        active = !state.watchlistOnly && !state.activeSavedId && presetName === state.preset;
      }
      t.classList.toggle("active", active);
      t.setAttribute("aria-selected", active ? "true" : "false");
    });
  }

  function renderSavedTabs() {
    var list = document.querySelector(".preset-tabs");
    list.querySelectorAll(".saved-tab").forEach(function (el) { el.remove(); });
    for (var i = 0; i < savedScreens.length; i++) {
      var sc = savedScreens[i];
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "preset-tab saved-tab";
      btn.setAttribute("role", "tab");
      btn.setAttribute("data-saved-id", sc.id);
      btn.setAttribute("aria-selected", "false");
      btn.title = sc.name;
      var star = sc.id === defaultScreenId
        ? '<span class="tab-star" title="Default on page load" aria-label="Default on page load"><svg class="pin-icon" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M16 3a1 1 0 0 1 .7 1.7L15 6.4v4.2l2.7 2.7a1 1 0 0 1-.7 1.7h-4v6l-1 1-1-1v-6H7a1 1 0 0 1-.7-1.7L9 10.6V6.4L7.3 4.7A1 1 0 0 1 8 3h8z"/></svg></span>'
        : "";
      btn.innerHTML =
        star +
        '<span class="tab-name">' + escapeHtml(sc.name) + "</span>" +
        '<span class="tab-count">' + (state.stocks.length ? String(countForScreen(sc)) : "--") + "</span>";
      list.appendChild(btn);
    }
    updateTabActiveStates();
    refreshSavedTabChrome();
  }

  function refreshSavedTabChrome() {
    var active = state.activeSavedId ? findSaved(state.activeSavedId) : null;
    document.querySelectorAll(".saved-tab").forEach(function (tab) {
      var id = tab.getAttribute("data-saved-id");
      var sc = findSaved(id);
      var countEl = tab.querySelector(".tab-count");
      if (sc && countEl && state.stocks.length) countEl.textContent = String(countForScreen(sc));
      var modified = !!(active && sc && id === active.id && !screenMatchesState(sc));
      tab.classList.toggle("modified", modified);
      var edited = tab.querySelector(".tab-edited");
      if (modified && !edited) {
        var mark = document.createElement("span");
        mark.className = "tab-edited";
        mark.textContent = "edited";
        var count = tab.querySelector(".tab-count");
        tab.insertBefore(mark, count);
      } else if (!modified && edited) {
        edited.remove();
      }
    });
    updateTabActiveStates();
    // Keep management controls in sync with modified state without rebuilding preset subcontrols
    // on every keystroke unless the manage bar is present.
    var manage = document.querySelector(".saved-manage");
    if (active && manage) {
      var modifiedNow = !screenMatchesState(active);
      var updateBtn = manage.querySelector("[data-saved-action='update']");
      if (updateBtn) updateBtn.classList.toggle("needs-update", modifiedNow);
      var note = manage.querySelector(".saved-modified-note");
      if (modifiedNow && !note) {
        var n = document.createElement("span");
        n.className = "saved-modified-note";
        n.textContent = "Modified";
        manage.insertBefore(n, manage.querySelector(".saved-manage-actions") || null);
      } else if (!modifiedNow && note) {
        note.remove();
      }
    }
  }

  function appendSavedManage(box) {
    var existing = box.querySelector(".saved-manage");
    if (existing) existing.remove();
    var divider = box.querySelector(".sub-divider");
    if (divider) divider.remove();
    var screen = state.activeSavedId ? findSaved(state.activeSavedId) : null;
    if (!screen) return;

    if (box.childNodes.length) {
      var d = document.createElement("span");
      d.className = "sub-divider";
      d.setAttribute("aria-hidden", "true");
      box.appendChild(d);
    }

    var modified = !screenMatchesState(screen);
    var isDefault = defaultScreenId === screen.id;
    var wrap = document.createElement("div");
    wrap.className = "saved-manage";

    if (pendingDeleteId === screen.id) {
      wrap.innerHTML =
        '<span class="saved-manage-label">Delete <strong>' + escapeHtml(screen.name) + "</strong>?</span>" +
        '<span class="saved-manage-actions">' +
          '<button type="button" class="btn btn-danger btn-sm" data-saved-action="confirm-delete">Delete</button> ' +
          '<button type="button" class="btn btn-ghost btn-sm" data-saved-action="cancel-delete">Cancel</button>' +
        "</span>";
    } else {
      wrap.innerHTML =
        '<span class="saved-manage-label">Saved: <strong>' + escapeHtml(screen.name) + "</strong></span>" +
        (modified ? '<span class="saved-modified-note">Modified</span>' : "") +
        '<span class="saved-manage-actions">' +
          '<button type="button" class="btn btn-ghost btn-sm' + (isDefault ? " is-default" : "") + '" data-saved-action="toggle-default">' +
            (isDefault ? '<svg class="pin-icon" viewBox="0 0 24 24" width="12" height="12" aria-hidden="true"><path fill="currentColor" d="M16 3a1 1 0 0 1 .7 1.7L15 6.4v4.2l2.7 2.7a1 1 0 0 1-.7 1.7h-4v6l-1 1-1-1v-6H7a1 1 0 0 1-.7-1.7L9 10.6V6.4L7.3 4.7A1 1 0 0 1 8 3h8z"/></svg> Default' : "Set as default") +
          "</button> " +
          '<button type="button" class="btn btn-ghost btn-sm' + (modified ? " needs-update" : "") + '" data-saved-action="update">Update</button> ' +
          '<button type="button" class="btn btn-ghost btn-sm" data-saved-action="rename">Rename</button> ' +
          '<button type="button" class="btn btn-ghost btn-sm" data-saved-action="delete">Delete</button>' +
        "</span>";
    }
    box.appendChild(wrap);
  }

  function applySavedScreen(screen) {
    state.watchlistOnly = false;
    pendingDeleteId = null;
    state.activeSavedId = screen.id;
    for (var i = 0; i < SCREEN_FIELDS.length; i++) {
      state[SCREEN_FIELDS[i]] = screen[SCREEN_FIELDS[i]];
    }
    syncFilterControls();
    renderSubcontrols();
    applyAndRender();
  }

  function sortLabel(key) {
    var labels = {
      code: "Ticker",
      name: "Name",
      close: "Price",
      rs_12m: "12M RS",
      rs_3m: "3M RS",
      rs_1m: "1M RS",
      pct_from_52w_high: "% from 52W H",
      atr_mult_50ma: "ATR x 50MA",
      chg_1d: "1D %",
      chg_1w: "1W %",
      chg_2w: "2W %",
      chg_1m: "1M %",
      chg_3m: "3M %",
      market_cap_sgd: "Mkt Cap",
      avg_val_20d_sgd: "Avg Val 20D"
    };
    return labels[key] || key;
  }

  function describeScreen(cfg) {
    var parts = [];
    if (cfg.preset === "near52w") parts.push("Near 52W High ≤" + cfg.near52wPct + "%");
    else if (cfg.preset === "momentum") {
      var tfNames = { chg_1d: "1D", chg_1w: "1W", chg_2w: "2W", chg_1m: "1M" };
      parts.push("Momentum Leaders (" + (tfNames[cfg.momentumTf] || "1M") + ")");
    } else if (cfg.preset === "rsnh") {
      parts.push(cfg.rsnhMode === "before_price" ? "RS NH Before Price" : "All RS NH");
    } else parts.push("All SGX");

    if (cfg.assetType === "stock") parts.push("Stocks only");
    else if (cfg.assetType === "reit_trust") parts.push("REITs & Trusts");
    if (cfg.minMcapM > 0) parts.push("Mkt Cap ≥ " + fmtMcapLabel(cfg.minMcapM));
    if (cfg.minRs12m != null) parts.push("12M RS ≥ " + cfg.minRs12m);
    if (cfg.minRs3m != null) parts.push("3M RS ≥ " + cfg.minRs3m);
    if (cfg.minRs1m != null) parts.push("1M RS ≥ " + cfg.minRs1m);
    if (cfg.minAvgVal > 0) parts.push("Avg Val ≥ " + fmtMoneySgd(cfg.minAvgVal));
    if (cfg.board && cfg.board !== "all") parts.push(cfg.board);
    if (cfg.sector && cfg.sector !== "all") parts.push(cfg.sector);
    if (cfg.search && String(cfg.search).trim()) parts.push('"' + String(cfg.search).trim() + '"');
    if (cfg.cpfOnly) parts.push("CPF only");
    parts.push("Sort: " + sortLabel(cfg.sortKey) + (cfg.sortDir === "asc" ? " ▲" : " ▼"));
    return parts.join(" · ");
  }

  function openScreenModal(mode, targetId) {
    modalMode = mode;
    renameTargetId = targetId || null;
    var overlay = $("screen-modal");
    var input = $("screen-name-input");
    var title = $("screen-modal-title");
    var saveBtn = $("screen-modal-save");
    $("screen-name-error").classList.add("hidden");
    input.classList.remove("invalid");

    if (mode === "rename") {
      var target = findSaved(targetId);
      title.textContent = "Rename screen";
      saveBtn.textContent = "Rename";
      input.value = target ? target.name : "";
      $("screen-preview-wrap").classList.add("hidden");
      $("screen-default-wrap").classList.add("hidden");
    } else {
      title.textContent = "Save current filters";
      saveBtn.textContent = "Save Screen";
      input.value = "";
      $("screen-preview-wrap").classList.remove("hidden");
      $("screen-default-wrap").classList.remove("hidden");
      $("screen-preview").textContent = describeScreen(captureScreenState());
      $("screen-default-check").checked = false;
    }

    overlay.classList.remove("hidden");
    setTimeout(function () {
      input.focus();
      input.select();
    }, 0);
  }

  function closeScreenModal() {
    $("screen-modal").classList.add("hidden");
    renameTargetId = null;
  }

  function submitScreenModal() {
    var input = $("screen-name-input");
    var name = input.value.trim();
    if (!name) {
      $("screen-name-error").classList.remove("hidden");
      input.classList.add("invalid");
      input.focus();
      return;
    }
    name = name.slice(0, 40);

    if (modalMode === "rename") {
      var target = findSaved(renameTargetId);
      if (target) {
        target.name = name;
        persistSavedScreens();
        renderSavedTabs();
        renderSubcontrols();
      }
      closeScreenModal();
      return;
    }

    var screen = captureScreenState();
    screen.id = "s_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
    screen.name = name;
    savedScreens.push(screen);
    if ($("screen-default-check").checked) defaultScreenId = screen.id;
    persistSavedScreens();
    state.activeSavedId = screen.id;
    pendingDeleteId = null;
    renderSavedTabs();
    renderSubcontrols();
    applyAndRender();
    closeScreenModal();
  }

  function onSavedManageClick(e) {
    var btn = e.target.closest("[data-saved-action]");
    if (!btn) return;
    var action = btn.getAttribute("data-saved-action");
    var screen = state.activeSavedId ? findSaved(state.activeSavedId) : null;
    if (!screen) return;

    if (action === "toggle-default") {
      defaultScreenId = defaultScreenId === screen.id ? null : screen.id;
      persistSavedScreens();
      renderSavedTabs();
      renderSubcontrols();
    } else if (action === "update") {
      var snap = captureScreenState();
      for (var i = 0; i < SCREEN_FIELDS.length; i++) {
        screen[SCREEN_FIELDS[i]] = snap[SCREEN_FIELDS[i]];
      }
      persistSavedScreens();
      renderSavedTabs();
      renderSubcontrols();
      applyAndRender();
    } else if (action === "rename") {
      openScreenModal("rename", screen.id);
    } else if (action === "delete") {
      pendingDeleteId = screen.id;
      renderSubcontrols();
    } else if (action === "cancel-delete") {
      pendingDeleteId = null;
      renderSubcontrols();
    } else if (action === "confirm-delete") {
      savedScreens = savedScreens.filter(function (sc) { return sc.id !== screen.id; });
      if (defaultScreenId === screen.id) defaultScreenId = null;
      state.activeSavedId = null;
      pendingDeleteId = null;
      persistSavedScreens();
      renderSavedTabs();
      renderSubcontrols();
      applyAndRender();
    }
  }


  function bindEvents() {
    bindChartAndWatchlist();
    document.querySelector(".preset-tabs").addEventListener("click", function (e) {
      var tab = e.target.closest(".preset-tab");
      if (!tab) return;
      var savedId = tab.getAttribute("data-saved-id");
      if (tab.getAttribute("data-preset") === "watchlist") {
        showWatchlist();
        return;
      }
      if (savedId) {
        var screen = findSaved(savedId);
        if (screen) applySavedScreen(screen);
        return;
      }
      selectPreset(tab.getAttribute("data-preset"));
    });

    $("save-screen-btn").addEventListener("click", function () {
      openScreenModal("save");
    });
    $("screen-modal-cancel").addEventListener("click", closeScreenModal);
    $("screen-modal").addEventListener("click", function (e) {
      if (e.target === $("screen-modal")) closeScreenModal();
    });
    $("screen-form").addEventListener("submit", function (e) {
      e.preventDefault();
      submitScreenModal();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && !$("screen-modal").classList.contains("hidden")) {
        closeScreenModal();
      }
    });
    $("preset-subcontrols").addEventListener("click", onSavedManageClick);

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

    $("cpf-only-btn").addEventListener("click", function () {
      state.cpfOnly = !state.cpfOnly;
      syncFilterControls();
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
    addPreviewBadge();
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
        loadWatchlist();
        updateWatchlistCount();
        loadSavedScreens();
        renderSavedTabs();
        var startup = defaultScreenId ? findSaved(defaultScreenId) : null;
        if (startup) {
          applySavedScreen(startup);
        } else {
          syncFilterControls();
          renderSubcontrols();
          applyAndRender();
        }
      })
      .catch(function (err) {
        $("table-body").innerHTML =
          '<tr><td colspan="18" class="loading-cell neg">Failed to load SGX data: ' +
          escapeHtml(err.message) + "</td></tr>";
        showChartMessage("Chart unavailable: SGX data failed to load.");
      });
  }


  // ---------------------------------------------------------------------------
  // Watchlist (one list, saved in this browser only)
  // ---------------------------------------------------------------------------
  var watchlist = {}; // code -> true

  function storagePrefix() {
    return IS_PREVIEW ? "preview_" : "";
  }

  function watchlistKey() {
    return storagePrefix() + "sgx_screener_watchlist_v1";
  }

  function splitKey() {
    return storagePrefix() + "sgx_screener_chart_split_v1";
  }

  // First preview visit: start from a copy of the live watchlist (same idea as saved screens).
  function seedPreviewWatchlist() {
    if (!IS_PREVIEW) return;
    var marker = "preview_sgx_screener_watchlist_seeded_v1";
    if (storageGet(marker) !== null || storageGet(watchlistKey()) !== null) return;
    var live = storageGet("sgx_screener_watchlist_v1");
    if (live !== null) storageSet(watchlistKey(), live);
    storageSet(marker, "1");
  }

  function loadWatchlist() {
    watchlist = {};
    seedPreviewWatchlist();
    try {
      var parsed = JSON.parse(storageGet(watchlistKey()) || "[]");
      if (Array.isArray(parsed)) {
        for (var i = 0; i < parsed.length; i++) {
          if (typeof parsed[i] === "string" && parsed[i]) watchlist[parsed[i]] = true;
        }
      }
    } catch (e) {
      watchlist = {};
    }
  }

  function persistWatchlist() {
    storageSet(watchlistKey(), JSON.stringify(Object.keys(watchlist).sort()));
  }

  function watchlistCount() {
    var n = 0;
    for (var i = 0; i < state.stocks.length; i++) {
      if (watchlist[state.stocks[i].code]) n++;
    }
    return n;
  }

  function updateWatchlistCount() {
    var el = $("tab-count-watchlist");
    if (el) el.textContent = String(state.stocks.length ? watchlistCount() : Object.keys(watchlist).length);
  }

  function starButtonHtml(code) {
    var on = !!watchlist[code];
    var label = (on ? "Remove " : "Add ") + code + (on ? " from" : " to") + " watchlist";
    return (
      '<button type="button" class="star-btn' + (on ? " on" : "") + '" data-star="' + escapeHtml(code) +
      '" aria-pressed="' + (on ? "true" : "false") + '" aria-label="' + escapeHtml(label) + '" title="' + escapeHtml(label) + '">' +
      (on ? "★" : "☆") + "</button>"
    );
  }

  function toggleWatchlist(code) {
    if (watchlist[code]) delete watchlist[code];
    else watchlist[code] = true;
    persistWatchlist();
    updateWatchlistCount();
    if (state.watchlistOnly) {
      applyAndRender();
      return;
    }
    var btn = document.querySelector('.star-btn[data-star="' + cssEscape(code) + '"]');
    if (btn) {
      var tmp = document.createElement("tbody");
      tmp.innerHTML = "<tr><td>" + starButtonHtml(code) + "</td></tr>";
      btn.replaceWith(tmp.querySelector(".star-btn"));
    }
    var badge = $("chart-watch-btn");
    if (badge && chartState.code === code) syncChartWatchButton();
  }

  function cssEscape(s) {
    return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, "\\$&");
  }

  function showWatchlist() {
    state.watchlistOnly = true;
    state.activeSavedId = null;
    pendingDeleteId = null;
    updateTabActiveStates();
    renderSubcontrols();
    applyAndRender();
  }

  // ---------------------------------------------------------------------------
  // Split between the stocks card and the chart card
  // ---------------------------------------------------------------------------
  var DEFAULT_SPLIT = 60; // % of the row given to the stocks card
  var MIN_TABLE_PX = 440;
  var MIN_CHART_PX = 320;

  function isSideBySide() {
    return window.matchMedia("(min-width: 769px) and (min-height: 500px)").matches;
  }

  function clampSplit(pct) {
    var row = $("cards-row");
    var width = row ? row.getBoundingClientRect().width : 0;
    if (!width) return pct;
    var divider = 10;
    var minPct = (MIN_TABLE_PX / width) * 100;
    var maxPct = 100 - ((MIN_CHART_PX + divider) / width) * 100;
    if (minPct > maxPct) return Math.max(30, Math.min(70, pct));
    return Math.max(minPct, Math.min(maxPct, pct));
  }

  function applySplit(pct) {
    $("cards-row").style.setProperty("--split", pct.toFixed(2) + "%");
  }

  var currentSplit = DEFAULT_SPLIT;

  function loadSplit() {
    var raw = parseFloat(storageGet(splitKey()));
    currentSplit = isFinite(raw) && raw > 5 && raw < 95 ? raw : DEFAULT_SPLIT;
    applySplit(clampSplit(currentSplit));
  }

  function saveSplit() {
    storageSet(splitKey(), String(Math.round(currentSplit * 100) / 100));
  }

  function bindSplit() {
    var divider = $("split-divider");
    var dragging = false;

    function setFromClientX(clientX) {
      var rect = $("cards-row").getBoundingClientRect();
      if (!rect.width) return;
      var pct = ((clientX - rect.left) / rect.width) * 100;
      currentSplit = clampSplit(pct);
      applySplit(currentSplit);
    }

    divider.addEventListener("pointerdown", function (e) {
      if (!isSideBySide() || e.button !== 0) return;
      dragging = true;
      divider.setPointerCapture(e.pointerId);
      document.body.classList.add("is-splitting");
      e.preventDefault();
    });
    divider.addEventListener("pointermove", function (e) {
      if (!dragging) return;
      setFromClientX(e.clientX);
    });
    function endDrag(e) {
      if (!dragging) return;
      dragging = false;
      document.body.classList.remove("is-splitting");
      try { divider.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      saveSplit();
    }
    divider.addEventListener("pointerup", endDrag);
    divider.addEventListener("pointercancel", endDrag);
    divider.addEventListener("dblclick", function () {
      currentSplit = DEFAULT_SPLIT;
      applySplit(clampSplit(currentSplit));
      storageRemove(splitKey());
    });
    divider.addEventListener("keydown", function (e) {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      currentSplit = clampSplit(currentSplit + (e.key === "ArrowLeft" ? -2 : 2));
      applySplit(currentSplit);
      saveSplit();
    });
    window.addEventListener("resize", function () {
      applySplit(clampSplit(currentSplit));
      resizeChart();
    });
  }

  // ---------------------------------------------------------------------------
  // Chart card (Lightweight Charts, drawn from history/<CODE>.json)
  // ---------------------------------------------------------------------------
  var chartState = {
    chart: null,
    candles: null,
    volume: null,
    lines: {},
    code: null,
    stock: null,
    data: null,
    requestId: 0,
    cache: {}
  };

  var CHART_COLORS = {
    bg: "#111822",
    text: "#8b9bb0",
    grid: "rgba(30, 42, 58, 0.75)",
    border: "#1e2a3a",
    up: "#34d399",
    down: "#f87171",
    ema10: "#38bdf8",
    ema21: "#fbbf24",
    sma50: "#a78bfa",
    sma200: "#f472b6"
  };

  function sma(values, n) {
    var out = new Array(values.length).fill(null);
    var sum = 0;
    for (var i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= n) sum -= values[i - n];
      if (i >= n - 1) out[i] = sum / n;
    }
    return out;
  }

  function ema(values, n) {
    var out = new Array(values.length).fill(null);
    if (values.length < n) return out;
    var k = 2 / (n + 1);
    var sum = 0;
    for (var i = 0; i < n; i++) sum += values[i];
    var prev = sum / n;
    out[n - 1] = prev;
    for (var j = n; j < values.length; j++) {
      prev = values[j] * k + prev * (1 - k);
      out[j] = prev;
    }
    return out;
  }

  function lineData(dates, vals) {
    var out = [];
    for (var i = 0; i < dates.length; i++) {
      if (vals[i] != null && isFinite(vals[i])) out.push({ time: dates[i], value: vals[i] });
    }
    return out;
  }

  function fmtVol(v) {
    if (v == null || !isFinite(v)) return "--";
    if (v >= 1e9) return (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return (v / 1e6).toFixed(2) + "M";
    if (v >= 1e3) return (v / 1e3).toFixed(1) + "K";
    return String(Math.round(v));
  }

  function fmtChartPrice(v) {
    if (v == null || !isFinite(v)) return "--";
    return Number(v).toFixed(v >= 10 ? 2 : v >= 1 ? 3 : 3);
  }

  function ensureChart() {
    if (chartState.chart || !window.LightweightCharts) return !!chartState.chart;
    var LWC = window.LightweightCharts;
    var host = $("chart-host");
    var chart = LWC.createChart(host, {
      autoSize: true,
      layout: {
        background: { type: "solid", color: CHART_COLORS.bg },
        textColor: CHART_COLORS.text,
        fontFamily: "Inter, -apple-system, sans-serif",
        fontSize: 11,
        attributionLogo: true
      },
      grid: {
        vertLines: { color: CHART_COLORS.grid },
        horzLines: { color: CHART_COLORS.grid }
      },
      rightPriceScale: { borderColor: CHART_COLORS.border, scaleMargins: { top: 0.08, bottom: 0.24 } },
      timeScale: { borderColor: CHART_COLORS.border, rightOffset: 3, barSpacing: 6 },
      crosshair: { mode: 0 },
      localization: { locale: "en-SG" }
    });
    chartState.chart = chart;
    chartState.candles = chart.addSeries(LWC.CandlestickSeries, {
      upColor: CHART_COLORS.up,
      downColor: CHART_COLORS.down,
      borderUpColor: CHART_COLORS.up,
      borderDownColor: CHART_COLORS.down,
      wickUpColor: CHART_COLORS.up,
      wickDownColor: CHART_COLORS.down,
      priceLineVisible: true
    });
    chartState.volume = chart.addSeries(LWC.HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "volume",
      lastValueVisible: false,
      priceLineVisible: false
    });
    chart.priceScale("volume").applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });

    var defs = [
      ["ema10", CHART_COLORS.ema10],
      ["ema21", CHART_COLORS.ema21],
      ["sma50", CHART_COLORS.sma50],
      ["sma200", CHART_COLORS.sma200]
    ];
    for (var i = 0; i < defs.length; i++) {
      chartState.lines[defs[i][0]] = chart.addSeries(LWC.LineSeries, {
        color: defs[i][1],
        lineWidth: defs[i][0] === "sma200" ? 2 : 1,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false
      });
    }

    chart.subscribeCrosshairMove(function (param) {
      updateLegend(param && param.time ? param : null);
    });
    return true;
  }

  function setLegend(key, text) {
    var el = document.querySelector('[data-legend="' + key + '"]');
    if (el) el.textContent = text;
  }

  function updateLegend(param) {
    var d = chartState.data;
    if (!d) {
      ["ema10", "ema21", "sma50", "sma200", "vol"].forEach(function (k) { setLegend(k, "--"); });
      return;
    }
    var idx = d.d.length - 1;
    if (param && param.seriesData) {
      var t = param.time;
      var found = d.d.indexOf(typeof t === "string" ? t : "");
      if (found !== -1) idx = found;
    }
    setLegend("ema10", fmtChartPrice(d.ema10[idx]));
    setLegend("ema21", fmtChartPrice(d.ema21[idx]));
    setLegend("sma50", fmtChartPrice(d.sma50[idx]));
    setLegend("sma200", fmtChartPrice(d.sma200[idx]));
    setLegend("vol", fmtVol(d.v[idx]));
  }

  function showChartMessage(text) {
    var msg = $("chart-message");
    msg.textContent = text || "";
    msg.classList.toggle("hidden", !text);
  }

  function renderChartHeader(stock) {
    var codeEl = $("chart-code");
    if (!stock) {
      codeEl.textContent = "--";
      codeEl.removeAttribute("href");
      $("chart-name").textContent = "";
      $("chart-badges").innerHTML = "";
      $("chart-price").textContent = "--";
      $("chart-chg").textContent = "";
      return;
    }
    codeEl.textContent = stock.code;
    codeEl.href = "https://www.tradingview.com/chart/?symbol=SGX:" + encodeURIComponent(stock.code);
    $("chart-name").textContent = stock.name || "";
    var badges = "";
    if (stock.subtype === "reit") badges += '<span class="tag tag-reit">REIT</span>';
    else if (stock.subtype === "businesstrust") badges += '<span class="tag tag-trust">TRUST</span>';
    if (stock.cpf) badges += '<span class="tag tag-cpf">CPF</span>';
    $("chart-badges").innerHTML = badges;
    $("chart-price").textContent = fmtPrice(stock.close, stock.currency);
    var chg = stock.chg_1d;
    var chgEl = $("chart-chg");
    chgEl.textContent = chg == null ? "" : fmtPct(chg, true) + " 1D";
    chgEl.className = "chart-chg " + (chg > 0 ? "pos" : chg < 0 ? "neg" : "flat");
  }

  function oneYearStartIndex(dates) {
    if (!dates.length) return 0;
    var last = new Date(dates[dates.length - 1] + "T00:00:00Z");
    var cutoff = new Date(last.getTime());
    cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
    var cut = cutoff.toISOString().slice(0, 10);
    for (var i = 0; i < dates.length; i++) {
      if (dates[i] > cut) return i;
    }
    return 0;
  }

  function drawChart(payload) {
    if (!ensureChart()) {
      showChartMessage("Chart library failed to load.");
      return;
    }
    var dates = payload.d || [];
    if (!dates.length) {
      showChartMessage("No price history available for " + payload.code + ".");
      return;
    }
    var candles = [];
    var vols = [];
    for (var i = 0; i < dates.length; i++) {
      candles.push({ time: dates[i], open: payload.o[i], high: payload.h[i], low: payload.l[i], close: payload.c[i] });
      var up = payload.c[i] >= payload.o[i];
      vols.push({ time: dates[i], value: payload.v[i] || 0, color: up ? "rgba(52, 211, 153, 0.45)" : "rgba(248, 113, 113, 0.45)" });
    }
    var closes = payload.c;
    var data = {
      d: dates,
      v: payload.v,
      ema10: ema(closes, 10),
      ema21: ema(closes, 21),
      sma50: sma(closes, 50),
      sma200: sma(closes, 200)
    };
    chartState.data = data;
    chartState.candles.setData(candles);
    chartState.volume.setData(vols);
    chartState.lines.ema10.setData(lineData(dates, data.ema10));
    chartState.lines.ema21.setData(lineData(dates, data.ema21));
    chartState.lines.sma50.setData(lineData(dates, data.sma50));
    chartState.lines.sma200.setData(lineData(dates, data.sma200));

    var from = oneYearStartIndex(dates);
    chartState.chart.timeScale().setVisibleLogicalRange({ from: from - 0.5, to: dates.length - 1 + 3 });
    showChartMessage("");
    updateLegend(null);
  }

  function clearChartSeries() {
    chartState.data = null;
    if (!chartState.chart) return;
    chartState.candles.setData([]);
    chartState.volume.setData([]);
    ["ema10", "ema21", "sma50", "sma200"].forEach(function (k) { chartState.lines[k].setData([]); });
    updateLegend(null);
  }

  function loadChart(stock) {
    if (!stock) {
      chartState.code = null;
      chartState.stock = null;
      chartState.requestId++;
      renderChartHeader(null);
      clearChartSeries();
      showChartMessage(state.watchlistOnly && !watchlistCount()
        ? "Your watchlist is empty."
        : "No stock to chart.");
      return;
    }
    if (chartState.code === stock.code && chartState.data) {
      chartState.stock = stock;
      renderChartHeader(stock);
      return;
    }
    chartState.code = stock.code;
    chartState.stock = stock;
    renderChartHeader(stock);
    var reqId = ++chartState.requestId;
    var code = stock.code;

    function use(payload) {
      if (reqId !== chartState.requestId) return;
      drawChart(payload);
    }

    if (chartState.cache[code]) {
      use(chartState.cache[code]);
      return;
    }
    showChartMessage("Loading " + code + " chart...");
    var safe = code.replace(/[^A-Za-z0-9\-_]/g, "");
    fetch("history/" + encodeURIComponent(safe) + ".json")
      .then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status);
        return r.json();
      })
      .then(function (payload) {
        chartState.cache[code] = payload;
        use(payload);
      })
      .catch(function (err) {
        if (reqId !== chartState.requestId) return;
        clearChartSeries();
        showChartMessage("Could not load price history for " + code + " (" + err.message + ").");
      });
  }

  function resizeChart() {
    // autoSize handles it; kept for resize hook
  }

  function markSelectedRow() {
    document.querySelectorAll("#table-body tr[data-code]").forEach(function (tr) {
      var sel = tr.getAttribute("data-code") === chartState.code;
      tr.classList.toggle("selected", sel);
      tr.setAttribute("aria-selected", sel ? "true" : "false");
    });
  }

  // After each table render: keep the selected stock if it is still shown, otherwise chart the first row.
  function syncChartWithRows() {
    var rows = state.filtered;
    if (!rows.length) {
      loadChart(null);
      markSelectedRow();
      return;
    }
    var keep = null;
    if (chartState.code) {
      for (var i = 0; i < rows.length; i++) {
        if (rows[i].code === chartState.code) { keep = rows[i]; break; }
      }
    }
    loadChart(keep || rows[0]);
    markSelectedRow();
  }

  function syncChartWatchButton() {}

  function bindChartAndWatchlist() {
    $("table-body").addEventListener("click", function (e) {
      var star = e.target.closest(".star-btn");
      if (star) {
        e.preventDefault();
        e.stopPropagation();
        toggleWatchlist(star.getAttribute("data-star"));
        return;
      }
      var tr = e.target.closest("tr[data-code]");
      if (!tr) return;
      var link = e.target.closest("a");
      if (link && (e.metaKey || e.ctrlKey || e.shiftKey || e.button === 1)) return;
      if (link) e.preventDefault();
      var code = tr.getAttribute("data-code");
      for (var i = 0; i < state.filtered.length; i++) {
        if (state.filtered[i].code === code) {
          loadChart(state.filtered[i]);
          markSelectedRow();
          break;
        }
      }
    });

    loadSplit();
    bindSplit();
  }

  document.addEventListener("DOMContentLoaded", init);
})();
