// Zeichnet die Statistik in ein Element. Wird vom Admin-Tab und vom Einbettungs-Widget genutzt.
//   PortfolioStats.render(rootEl, { src: "/admin/api/stats", range: 30, view: "full" | "compact" })
// Alle Namen (Referrer, Ordner, Titel) kommen von außen -> nur per textContent einsetzen.
(function () {
  "use strict";

  var RANGES = [{ v: 7, l: "7 Tage" }, { v: 30, l: "30 Tage" }, { v: 90, l: "90 Tage" }, { v: 365, l: "1 Jahr" }];
  var nf = new Intl.NumberFormat("de-DE");
  var nfCompact = new Intl.NumberFormat("de-DE", { notation: "compact", maximumFractionDigits: 1 });
  var regionNames = (function () { try { return new Intl.DisplayNames(["de"], { type: "region" }); } catch (e) { return null; } })();
  var SVG = "http://www.w3.org/2000/svg";

  function fmt(n) { return n >= 10000 ? nfCompact.format(n) : nf.format(n); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function svg(tag, attrs) {
    var e = document.createElementNS(SVG, tag);
    for (var k in attrs) e.setAttribute(k, attrs[k]);
    return e;
  }
  function dateLabel(iso, withYear) {
    var p = iso.split("-");
    var d = new Date(+p[0], +p[1] - 1, +p[2]);
    return d.toLocaleDateString("de-DE", withYear ? { day: "numeric", month: "short", year: "numeric" } : { day: "numeric", month: "short" });
  }

  var KEY_LABELS = { __direct: "Direkt / unbekannt", __other: "Andere", __unknown: "Unbekannt" };
  var DEVICE_LABELS = { mobile: "Handy", desktop: "Computer", tablet: "Tablet" };

  function niceTicks(max) {
    if (max <= 0) max = 4;
    var rough = max / 4;
    var pow = Math.pow(10, Math.floor(Math.log10(rough)));
    var step = [1, 2, 5, 10].map(function (m) { return m * pow; }).find(function (s) { return s >= rough; });
    step = Math.max(1, step);
    var ticks = [];
    for (var v = 0; v <= max + step * 0.001; v += step) ticks.push(v);
    if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
    return ticks;
  }

  // ---------- Kennzahlen ----------
  function statTile(label, value, prev, range) {
    var tile = el("div", "st-tile");
    tile.appendChild(el("div", "st-tile-label", label));
    tile.appendChild(el("div", "st-tile-value", fmt(value)));
    var delta = el("div", "st-tile-delta");
    if (prev === 0 && value === 0) {
      delta.textContent = "–";
    } else if (prev === 0) {
      delta.textContent = "neu ggü. vorherigen " + range + " Tagen";
    } else {
      var pct = Math.round(((value - prev) / prev) * 100);
      var up = pct > 0, flat = pct === 0;
      delta.classList.add(flat ? "is-flat" : up ? "is-up" : "is-down");
      delta.textContent = (flat ? "± " : up ? "▲ +" : "▼ ") + pct + " % ggü. vorherigen " + range + " Tagen";
    }
    tile.appendChild(delta);
    return tile;
  }

  // ---------- Liniendiagramm ----------
  var SERIES = [
    { key: "visitors", name: "Besucher", cls: "s1" },
    { key: "views", name: "Seitenaufrufe", cls: "s2" },
  ];

  function lineChart(container, series) {
    var wrap = el("div", "st-chart");
    var tip = el("div", "st-tooltip");
    tip.setAttribute("role", "status");
    container.appendChild(wrap);

    function draw() {
      wrap.textContent = "";
      var W = Math.max(280, wrap.clientWidth || container.clientWidth || 600);
      var H = 240;
      var m = { t: 12, r: 12, b: 26, l: 40 };
      var ih = H - m.t - m.b;
      var n = series.length;
      var max = 0;
      series.forEach(function (d) { max = Math.max(max, d.views, d.visitors); });
      var ticks = niceTicks(max);
      var top = ticks[ticks.length - 1];
      var y = function (v) { return m.t + ih - (v / top) * ih; };
      // Beschriftung an den Linienenden nur, wenn sie sich nicht überlappen (sonst trägt die Legende).
      // Nur dann rechts Platz dafür reservieren.
      var last = series[n - 1];
      var showEnd = W >= 480 && Math.abs(y(last.visitors) - y(last.views)) >= 16;
      if (showEnd) m.r = 110;
      var iw = W - m.l - m.r;
      var x = function (i) { return m.l + (n === 1 ? iw / 2 : (i / (n - 1)) * iw); };
      // Die Daten enden immer mit "heute" (Zeitzone des Servers) -> der Tag ist noch nicht vorbei,
      // daher das letzte Stück gestrichelt
      var todayPartial = n > 1;

      var s = svg("svg", { width: W, height: H, viewBox: "0 0 " + W + " " + H, tabindex: "0", role: "img",
        "aria-label": "Besucher und Seitenaufrufe pro Tag. Pfeiltasten wählen einen Tag." });

      ticks.forEach(function (t, i) {
        s.appendChild(svg("line", { x1: m.l, x2: m.l + iw, y1: y(t), y2: y(t), class: i === 0 ? "st-baseline" : "st-grid" }));
        var lbl = svg("text", { x: m.l - 8, y: y(t) + 4, class: "st-axis", "text-anchor": "end" });
        lbl.textContent = fmt(t);
        s.appendChild(lbl);
      });

      var xIdx = n <= 2 ? [0, n - 1] : [0, Math.floor((n - 1) / 2), n - 1];
      xIdx.forEach(function (i, k) {
        var t = svg("text", { x: x(i), y: H - 6, class: "st-axis", "text-anchor": k === 0 ? "start" : k === xIdx.length - 1 ? "end" : "middle" });
        t.textContent = dateLabel(series[i].date);
        s.appendChild(t);
      });

      SERIES.forEach(function (ser) {
        var pt = function (i) { return x(i).toFixed(1) + " " + y(series[i][ser.key]).toFixed(1); };
        var solidEnd = todayPartial && n > 1 ? n - 2 : n - 1;
        var d = "";
        for (var i = 0; i <= solidEnd; i++) d += (i ? "L" : "M") + pt(i) + " ";
        s.appendChild(svg("path", { d: d, class: "st-line " + ser.cls }));
        if (solidEnd < n - 1) {
          s.appendChild(svg("path", { d: "M" + pt(n - 2) + " L" + pt(n - 1), class: "st-line st-line-partial " + ser.cls }));
        }
      });

      if (showEnd) {
        SERIES.forEach(function (ser) {
          var t = svg("text", { x: x(n - 1) + 8, y: y(last[ser.key]) + 4, class: "st-endlabel" });
          t.textContent = ser.name + " " + fmt(last[ser.key]);
          s.appendChild(t);
        });
      }

      // Hover-Ebene: Fadenkreuz + Punkte
      var cross = svg("line", { y1: m.t, y2: m.t + ih, class: "st-cross", visibility: "hidden" });
      s.appendChild(cross);
      var dots = SERIES.map(function (ser) {
        var c = svg("circle", { r: 4, class: "st-dot " + ser.cls, visibility: "hidden" });
        s.appendChild(c);
        return c;
      });
      var hit = svg("rect", { x: m.l, y: m.t, width: iw, height: ih, fill: "transparent" });
      s.appendChild(hit);

      var current = -1;
      function show(i) {
        current = i;
        var p = series[i], cx = x(i);
        cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
        SERIES.forEach(function (ser, k) {
          dots[k].setAttribute("cx", cx); dots[k].setAttribute("cy", y(p[ser.key])); dots[k].setAttribute("visibility", "visible");
        });
        tip.textContent = "";
        tip.appendChild(el("div", "st-tooltip-date", dateLabel(p.date, true) + (todayPartial && i === n - 1 ? " (heute, bisher)" : "")));
        SERIES.forEach(function (ser) {
          var row = el("div", "st-tooltip-row");
          row.appendChild(el("span", "st-key " + ser.cls));
          row.appendChild(el("strong", null, fmt(p[ser.key])));
          row.appendChild(el("span", "st-tooltip-name", ser.name));
          tip.appendChild(row);
        });
        tip.style.display = "block";
        var left = cx + 12;
        if (left + tip.offsetWidth > W) left = cx - 12 - tip.offsetWidth;
        tip.style.left = left + "px";
        tip.style.top = m.t + "px";
      }
      function hide() {
        current = -1;
        cross.setAttribute("visibility", "hidden");
        dots.forEach(function (d) { d.setAttribute("visibility", "hidden"); });
        tip.style.display = "none";
      }
      function idxFromEvent(ev) {
        var r = s.getBoundingClientRect();
        var px = (ev.clientX - r.left) * (W / r.width);
        return Math.max(0, Math.min(n - 1, Math.round(((px - m.l) / iw) * (n - 1))));
      }
      s.addEventListener("pointermove", function (ev) { show(idxFromEvent(ev)); });
      s.addEventListener("pointerleave", hide);
      s.addEventListener("focus", function () { show(n - 1); });
      s.addEventListener("blur", hide);
      s.addEventListener("keydown", function (ev) {
        if (ev.key === "ArrowLeft") { show(Math.max(0, (current < 0 ? n : current) - 1)); ev.preventDefault(); }
        if (ev.key === "ArrowRight") { show(Math.min(n - 1, current + 1)); ev.preventDefault(); }
      });

      wrap.appendChild(s);
      wrap.appendChild(tip);
    }

    draw();
    if (window.ResizeObserver) {
      var lastW = 0;
      new ResizeObserver(function () {
        var w = wrap.clientWidth;
        if (Math.abs(w - lastW) > 4) { lastW = w; draw(); }
      }).observe(wrap);
    }
  }

  function seriesTable(series) {
    var table = el("table", "st-table");
    var head = el("tr");
    ["Datum", "Besucher", "Seitenaufrufe"].forEach(function (h) { head.appendChild(el("th", null, h)); });
    table.appendChild(el("thead")).appendChild(head);
    var body = el("tbody");
    series.slice().reverse().forEach(function (p) {
      var tr = el("tr");
      tr.appendChild(el("td", null, dateLabel(p.date, true)));
      tr.appendChild(el("td", "num", nf.format(p.visitors)));
      tr.appendChild(el("td", "num", nf.format(p.views)));
      body.appendChild(tr);
    });
    table.appendChild(body);
    return table;
  }

  // ---------- Ranglisten (Name, Balken, Zahl – eine Farbe) ----------
  function rankedList(title, hint, items, labelFn) {
    var card = el("section", "st-card");
    var h = el("h3", "st-card-title", title);
    card.appendChild(h);
    if (hint) card.appendChild(el("p", "st-card-hint", hint));
    if (!items.length) {
      card.appendChild(el("p", "st-empty", "Noch keine Daten in diesem Zeitraum"));
      return card;
    }
    var total = items.reduce(function (s, i) { return s + i.value; }, 0);
    var max = Math.max.apply(null, items.map(function (i) { return i.value; }));
    var list = el("ol", "st-rank");
    items.forEach(function (it) {
      var li = el("li");
      var name = labelFn(it);
      var share = total ? Math.round((it.value / total) * 100) : 0;
      li.title = name + ": " + nf.format(it.value) + " (" + share + " %)";
      li.appendChild(el("span", "st-rank-name", name));
      li.appendChild(el("span", "st-rank-value", fmt(it.value)));
      var track = el("span", "st-rank-track");
      var bar = el("span", "st-rank-bar");
      bar.style.width = Math.max(2, (it.value / max) * 100) + "%";
      track.appendChild(bar);
      li.appendChild(track);
      list.appendChild(li);
    });
    card.appendChild(list);
    return card;
  }

  function labelReferrer(it) { return KEY_LABELS[it.key] || it.key; }
  function labelCountry(it) {
    if (KEY_LABELS[it.key]) return KEY_LABELS[it.key];
    // Ohne Flaggen-Emoji: Windows zeigt dafür nur die Buchstaben ("DE")
    return regionNames ? regionNames.of(it.key) : it.key;
  }
  function labelDevice(it) { return DEVICE_LABELS[it.key] || KEY_LABELS[it.key] || it.key; }
  function labelItem(it) { return KEY_LABELS[it.key] || it.label || it.key; }

  // ---------- Gesamtansicht ----------
  function render(root, opts) {
    opts = opts || {};
    var state = { range: opts.range || 30, data: null };
    root.classList.add("viz-root");

    var filters = el("div", "st-filters");
    filters.setAttribute("role", "group");
    filters.setAttribute("aria-label", "Zeitraum");
    RANGES.forEach(function (r) {
      var b = el("button", "st-range", r.l);
      b.type = "button";
      b.dataset.range = r.v;
      b.addEventListener("click", function () { state.range = r.v; load(); });
      filters.appendChild(b);
    });
    var updated = el("span", "st-updated");
    filters.appendChild(updated);
    root.appendChild(filters);

    var content = el("div", "st-content");
    root.appendChild(content);

    function paint(data) {
      content.textContent = "";
      Array.prototype.forEach.call(filters.querySelectorAll(".st-range"), function (b) {
        b.setAttribute("aria-pressed", String(+b.dataset.range === data.range));
      });
      updated.textContent = "Stand " + new Date(data.generatedAt).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });

      var kpis = el("div", "st-kpis");
      kpis.appendChild(statTile("Besucher", data.totals.visitors, data.previous.visitors, data.range));
      kpis.appendChild(statTile("Seitenaufrufe", data.totals.views, data.previous.views, data.range));
      kpis.appendChild(statTile("Fotos geöffnet", data.totals.lightbox, data.previous.lightbox, data.range));
      kpis.appendChild(statTile("YouTube gestartet", data.totals.youtube, data.previous.youtube, data.range));
      content.appendChild(kpis);

      var chartCard = el("section", "st-card st-card-wide");
      var head = el("div", "st-card-head");
      head.appendChild(el("h3", "st-card-title", "Besucher und Seitenaufrufe pro Tag"));
      var legend = el("div", "st-legend");
      SERIES.forEach(function (ser) {
        var item = el("span", "st-legend-item");
        item.appendChild(el("span", "st-key " + ser.cls));
        item.appendChild(document.createTextNode(ser.name));
        legend.appendChild(item);
      });
      head.appendChild(legend);
      var toggle = el("button", "st-toggle", "Als Tabelle");
      toggle.type = "button";
      head.appendChild(toggle);
      chartCard.appendChild(head);
      var chartHost = el("div");
      chartCard.appendChild(chartHost);
      content.appendChild(chartCard);
      lineChart(chartHost, data.series);
      var tableShown = false;
      toggle.addEventListener("click", function () {
        tableShown = !tableShown;
        chartHost.textContent = "";
        if (tableShown) { var w = el("div", "st-table-wrap"); w.appendChild(seriesTable(data.series)); chartHost.appendChild(w); }
        else lineChart(chartHost, data.series);
        toggle.textContent = tableShown ? "Als Diagramm" : "Als Tabelle";
      });
      chartCard.appendChild(el("p", "st-card-hint", "Besucher werden pro Tag gezählt (ohne Cookies) – wer an zwei Tagen kommt, zählt zweimal."));

      if (opts.view === "compact") return;

      var grid = el("div", "st-cards");
      grid.appendChild(rankedList("Herkunft", "Besucher nach verweisender Seite", data.referrers, labelReferrer));
      grid.appendChild(rankedList("Länder", null, data.countries, labelCountry));
      grid.appendChild(rankedList("Geräte", null, data.devices, labelDevice));
      grid.appendChild(rankedList("Fotos geöffnet", "Lightbox-Aufrufe nach Ordner", data.lightbox, labelItem));
      grid.appendChild(rankedList("YouTube-Videos", "Gestartete Videos", data.youtube, labelItem));
      content.appendChild(grid);
    }

    function load() {
      content.classList.add("is-loading");
      var url = opts.src + (opts.src.indexOf("?") === -1 ? "?" : "&") + "range=" + state.range;
      return fetch(url, { credentials: "same-origin", cache: "no-store" })
        .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
        .then(function (data) { state.data = data; paint(data); })
        .catch(function (err) {
          content.textContent = "";
          content.appendChild(el("p", "st-error", "Statistik konnte nicht geladen werden (" + err.message + ")"));
        })
        .then(function () { content.classList.remove("is-loading"); });
    }

    load();
    if (opts.refreshMs) setInterval(load, opts.refreshMs);
    return { reload: load };
  }

  window.PortfolioStats = { render: render };
})();
