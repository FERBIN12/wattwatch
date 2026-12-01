/* Tiny hand-written SVG charts (no library). Exposes window.WWCharts. */
(function () {
  'use strict';
  var NS = 'http://www.w3.org/2000/svg';
  var DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function hr(h) { return (h < 10 ? '0' : '') + h + ':00'; }
  function lerp(a, b, t) { return Math.round(a + (b - a) * t); }
  // single-hue sequential ramp: light mint to deep green
  function ramp(t) {
    t = Math.max(0, Math.min(1, t));
    var c0 = [236, 246, 240], c1 = [11, 93, 59];
    return 'rgb(' + lerp(c0[0], c1[0], t) + ',' + lerp(c0[1], c1[1], t) + ',' + lerp(c0[2], c1[2], t) + ')';
  }

  function heatmap(hm, label) {
    var vals = [].concat.apply([], hm).filter(isFinite).sort(function (a, b) { return a - b; });
    var lo = vals[0], hi = vals[Math.floor(vals.length * 0.98)] || vals[vals.length - 1];
    var cw = 34, ch = 26, left = 44, top = 24, W = left + 24 * cw + 10, H = top + 7 * ch + 56;
    var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="' + esc(label) + '">';
    for (var h = 0; h < 24; h += 3) s += '<text x="' + (left + h * cw + cw / 2) + '" y="' + (top - 8) + '" font-size="11" text-anchor="middle" fill="#14211b">' + hr(h) + '</text>';
    for (var d = 0; d < 7; d++) {
      s += '<text x="' + (left - 6) + '" y="' + (top + d * ch + ch / 2 + 4) + '" font-size="12" text-anchor="end" fill="#14211b">' + DAYS[d] + '</text>';
      for (h = 0; h < 24; h++) {
        var v = hm[d][h];
        var fill = isFinite(v) ? ramp((v - lo) / (hi - lo || 1)) : '#e5e5e5';
        s += '<rect x="' + (left + h * cw) + '" y="' + (top + d * ch) + '" width="' + (cw - 1) + '" height="' + (ch - 1) + '" fill="' + fill + '"><title>' + DAYS[d] + ' ' + hr(h) + ': ' + (isFinite(v) ? v.toFixed(2) + ' kW' : 'no data') + '</title></rect>';
      }
    }
    var ly = top + 7 * ch + 18;
    s += '<defs><linearGradient id="hg"><stop offset="0" stop-color="' + ramp(0) + '"/><stop offset="1" stop-color="' + ramp(1) + '"/></linearGradient></defs>';
    s += '<rect x="' + left + '" y="' + ly + '" width="200" height="12" fill="url(#hg)" stroke="#7b8c83"/>';
    s += '<text x="' + left + '" y="' + (ly + 28) + '" font-size="11" fill="#14211b">' + lo.toFixed(2) + ' kW</text>';
    s += '<text x="' + (left + 200) + '" y="' + (ly + 28) + '" font-size="11" text-anchor="end" fill="#14211b">' + hi.toFixed(2) + ' kW or more</text>';
    return s + '</svg>';
  }

  function heatTable(hm) {
    var t = '<table class="heat-table"><thead><tr><th scope="col">Hour</th>';
    DAYS.forEach(function (d) { t += '<th scope="col">' + d + '</th>'; });
    t += '</tr></thead><tbody>';
    for (var h = 0; h < 24; h++) {
      t += '<tr><th scope="row">' + hr(h) + '</th>';
      for (var d = 0; d < 7; d++) t += '<td>' + (isFinite(hm[d][h]) ? hm[d][h].toFixed(2) : '') + '</td>';
      t += '</tr>';
    }
    return t + '</tbody></table>';
  }

  function axes(W, H, m, ymax, ylabel, yfmt) {
    var s = '', plotW = W - m.l - m.r, plotH = H - m.t - m.b;
    for (var i = 0; i <= 4; i++) {
      var v = ymax * i / 4, y = m.t + plotH - plotH * i / 4;
      s += '<line x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + y + '" y2="' + y + '" stroke="#e1e9e4"/>';
      s += '<text x="' + (m.l - 6) + '" y="' + (y + 4) + '" font-size="11" text-anchor="end" fill="#14211b">' + yfmt(v) + '</text>';
    }
    for (var h = 0; h <= 24; h += 6) {
      var x = m.l + plotW * h / 24;
      s += '<text x="' + x + '" y="' + (H - m.b + 16) + '" font-size="11" text-anchor="middle" fill="#14211b">' + hr(h % 24 === 0 && h === 24 ? 0 : h).replace(':00', 'h') + '</text>';
    }
    s += '<text x="12" y="' + (m.t + plotH / 2) + '" font-size="11" fill="#4a5a52" transform="rotate(-90 12 ' + (m.t + plotH / 2) + ')" text-anchor="middle">' + esc(ylabel) + '</text>';
    return s;
  }

  function dayProfile(hm, baseKw, peakStart, peakEnd) {
    var wd = [], we = [];
    for (var h = 0; h < 24; h++) {
      var a = 0, n = 0; for (var d = 0; d < 5; d++) if (isFinite(hm[d][h])) { a += hm[d][h]; n++; }
      wd.push(n ? a / n : NaN);
      a = 0; n = 0; for (d = 5; d < 7; d++) if (isFinite(hm[d][h])) { a += hm[d][h]; n++; }
      we.push(n ? a / n : NaN);
    }
    var all = wd.concat(we).filter(isFinite), ymax = Math.max.apply(null, all.concat([baseKw || 0])) * 1.15;
    var W = 520, H = 260, m = { l: 48, r: 14, t: 14, b: 30 }, pw = W - m.l - m.r, ph = H - m.t - m.b;
    var X = function (h) { return m.l + pw * (h + 0.5) / 24; }, Y = function (v) { return m.t + ph - ph * v / ymax; };
    var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Typical weekday and weekend load by hour">';
    s += '<rect x="' + (m.l + pw * peakStart / 24) + '" y="' + m.t + '" width="' + (pw * (peakEnd - peakStart) / 24) + '" height="' + ph + '" fill="#fde9c9"/>';
    s += '<text x="' + (m.l + pw * (peakStart + peakEnd) / 48) + '" y="' + (m.t + 12) + '" font-size="11" text-anchor="middle" fill="#7a3a00">peak window</text>';
    s += axes(W, H, m, ymax, 'average kW', function (v) { return v.toFixed(2); });
    function line(arr, color, dash) {
      var p = ''; arr.forEach(function (v, h) { if (isFinite(v)) p += (p ? 'L' : 'M') + X(h).toFixed(1) + ' ' + Y(v).toFixed(1); });
      return '<path d="' + p + '" fill="none" stroke="' + color + '" stroke-width="2.5"' + (dash ? ' stroke-dasharray="7 4"' : '') + '/>';
    }
    s += line(wd, '#0b5d3b', false) + line(we, '#9a4a00', true);
    if (isFinite(baseKw)) {
      s += '<line x1="' + m.l + '" x2="' + (W - m.r) + '" y1="' + Y(baseKw) + '" y2="' + Y(baseKw) + '" stroke="#4a5a52" stroke-width="1.5" stroke-dasharray="2 3"/>';
      s += '<text x="' + (W - m.r - 2) + '" y="' + (Y(baseKw) - 5) + '" font-size="11" text-anchor="end" fill="#14211b">always-on baseload ' + (baseKw * 1000).toFixed(0) + ' W</text>';
    }
    s += '<g font-size="12"><line x1="' + (m.l + 8) + '" x2="' + (m.l + 32) + '" y1="' + (m.t + 28) + '" y2="' + (m.t + 28) + '" stroke="#0b5d3b" stroke-width="2.5"/><text x="' + (m.l + 38) + '" y="' + (m.t + 32) + '" fill="#14211b">weekdays</text>';
    s += '<line x1="' + (m.l + 110) + '" x2="' + (m.l + 134) + '" y1="' + (m.t + 28) + '" y2="' + (m.t + 28) + '" stroke="#9a4a00" stroke-width="2.5" stroke-dasharray="7 4"/><text x="' + (m.l + 140) + '" y="' + (m.t + 32) + '" fill="#14211b">weekends</text></g>';
    return s + '</svg>';
  }

  function eventHist(counts, peakStart, peakEnd) {
    var ymax = Math.max(1, Math.max.apply(null, counts));
    var W = 520, H = 260, m = { l: 48, r: 14, t: 14, b: 30 }, pw = W - m.l - m.r, ph = H - m.t - m.b, bw = pw / 24;
    var s = '<svg viewBox="0 0 ' + W + ' ' + H + '" width="100%" role="img" aria-label="Number of detected large-load runs by start hour">';
    s += '<rect x="' + (m.l + pw * peakStart / 24) + '" y="' + m.t + '" width="' + (pw * (peakEnd - peakStart) / 24) + '" height="' + ph + '" fill="#fde9c9"/>';
    s += axes(W, H, m, ymax, 'runs started', function (v) { return Math.round(v); });
    counts.forEach(function (c, h) {
      var bh = ph * c / ymax;
      s += '<rect x="' + (m.l + h * bw + 2) + '" y="' + (m.t + ph - bh) + '" width="' + (bw - 4) + '" height="' + bh + '" fill="#1f8a5b"><title>' + hr(h) + ': ' + c + ' run(s)</title></rect>';
    });
    return s + '</svg>';
  }

  window.WWCharts = { heatmap: heatmap, heatTable: heatTable, dayProfile: dayProfile, eventHist: eventHist, esc: esc };
})();
