/*
 * WattWatch analysis core (MIT). One module, used by BOTH the browser (index.html)
 * and the Node evaluation script (eval/run_eval.js), so the code that was evaluated
 * is the code that runs in your browser. No dependencies.
 *
 * Time model: timestamps are treated as naive wall-clock time (no timezone
 * conversion), stored as "UTC-as-wall" milliseconds. Hour-of-day and weekday
 * therefore always mean what the meter file says, regardless of the viewer's zone.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WattWatch = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MIN = 60000;
  const HOUR = 3600000;
  const DAY = 86400000;

  // ---------------------------------------------------------------- defaults
  // Price and emission factor are placeholders the user is expected to change.
  const DEFAULT_INPUTS = {
    price: 0.17,          // flat $/kWh, placeholder (check your bill)
    peakPrice: 0.30,      // illustrative time-of-use pair, NOT a real tariff
    offpeakPrice: 0.12,
    ef: 0.373,            // kg CO2/kWh: eGRID2022 US average 823.1 lb/MWh
    efPeak: null,         // null = same as ef (no hourly data in eGRID averages)
    efOff: null,
    peakStart: 16,        // peak window [start, end) in local wall-clock hours
    peakEnd: 21,
    shiftFraction: 1,     // share of eligible peak cycles moved to off-peak
    cutW: null            // null = 25% of measured baseload
  };

  // Detector parameters per sampling interval (minutes). onKw values were chosen
  // by grid search on the DEV year only (see docs/runs/tuning.json); mode = best dev F1
  // of the two detectors on the discrete-appliance task.
  const DETECTOR_PARAMS = {
    1:  { mode: 'edge',   onKw: 1.5, minDurMin: 3,  gapMin: 3, preSlots: 3, frac: 0.5 },
    15: { mode: 'excess', onKw: 1.5, minDurMin: 15, gapMin: 0, blockHours: 6, basePct: 0.10 },
    60: { mode: 'edge',   onKw: 0.8, minDurMin: 60, gapMin: 0, preSlots: 3, frac: 0.5 }
  };

  function paramsFor(stepMin) {
    let best = null, bd = Infinity;
    for (const k of Object.keys(DETECTOR_PARAMS)) {
      const d = Math.abs(Math.log(stepMin / Number(k)));
      if (d < bd) { bd = d; best = k; }
    }
    return Object.assign({ blockHours: 6, basePct: 0.10, preSlots: 3, frac: 0.5 }, DETECTOR_PARAMS[best]);
  }

  // ---------------------------------------------------------------- helpers
  function isFiniteNum(x) { return typeof x === 'number' && isFinite(x); }

  function quantileSorted(a, q) {
    if (!a.length) return NaN;
    const pos = (a.length - 1) * q;
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return a[lo] + (a[hi] - a[lo]) * (pos - lo);
  }
  function quantile(values, q) {
    const a = Float64Array.from(Array.from(values).filter(isFiniteNum));
    a.sort();
    return quantileSorted(a, q);
  }
  function median(values) { return quantile(values, 0.5); }

  function splitLine(line, delim) {
    if (line.indexOf('"') < 0) return line.split(delim);
    const out = []; let cur = ''; let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
      else if (c === delim && !q) { out.push(cur); cur = ''; }
      else cur += c;
    }
    out.push(cur);
    return out;
  }

  function parseValue(s) {
    if (s == null) return NaN;
    s = String(s).trim().replace(/^"|"$/g, '');
    if (s === '' || s === '?' || /^(na|n\/a|nan|null|none|-)$/i.test(s)) return NaN;
    const v = Number(s.replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.'));
    return isFinite(v) ? v : NaN;
  }

  function wallMs(y, mo, d, h, mi, s) {
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 24 || mi > 59) return NaN;
    return Date.UTC(y, mo - 1, d, h, mi, s || 0);
  }

  // Returns ms, or NaN. order only matters for ambiguous a/b/yyyy dates.
  function parseTimestamp(str, order) {
    str = String(str).trim().replace(/^"|"$/g, '');
    let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(str);
    if (m) return wallMs(+m[1], +m[2], +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0));
    m = /^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})(?:[T ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AaPp][Mm])?)?/.exec(str);
    if (m) {
      let a = +m[1], b = +m[2];
      const d = order === 'dmy' ? a : b, mo = order === 'dmy' ? b : a;
      let h = +(m[4] || 0);
      if (m[7]) { const pm = /p/i.test(m[7]); if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
      return wallMs(+m[3], mo, d, h, +(m[5] || 0), +(m[6] || 0));
    }
    if (/^\d{10}$/.test(str)) return Number(str) * 1000;       // epoch seconds (wall-as-UTC)
    if (/^\d{13}$/.test(str)) return Number(str);
    return NaN;
  }

  // ---------------------------------------------------------------- grid
  /**
   * Build a regular grid from irregular rows. cols: array of Float64 arrays already in kW.
   * dup: 'sum' (energy) or 'mean' (power) for rows that land in the same slot (DST fall-back).
   */
  function toGrid(times, cols, dup, meta) {
    const n0 = times.length;
    if (n0 < 2) throw new Error('Need at least 2 data rows.');
    let sorted = true;
    for (let i = 1; i < n0; i++) if (times[i] < times[i - 1]) { sorted = false; break; }
    let order = null;
    if (!sorted) {
      order = Array.from({ length: n0 }, (_, i) => i).sort((a, b) => times[a] - times[b]);
      meta.warnings.push('Rows were not in time order; sorted them.');
    }
    const T = sorted ? times : order.map(i => times[i]);
    const C = cols.map(c => sorted ? c : order.map(i => c[i]));
    const diffs = [];
    for (let i = 1; i < n0; i++) { const d = T[i] - T[i - 1]; if (d > 0) diffs.push(d); }
    if (!diffs.length) throw new Error('All timestamps are identical.');
    let stepMs = median(diffs);
    stepMs = Math.max(MIN, Math.round(stepMs / MIN) * MIN);
    if (stepMs > HOUR) throw new Error('Interval is longer than 60 minutes (' + stepMs / MIN + ' min). Hourly or finer data is needed.');
    const t0 = Math.floor(T[0] / stepMs) * stepMs;
    const n = Math.round((T[n0 - 1] - t0) / stepMs) + 1;
    if (n > 8e6) throw new Error('Series too long to analyse in the browser (' + n + ' slots).');
    const outs = C.map(() => new Float64Array(n).fill(NaN));
    const cnt = new Uint16Array(n);
    let dups = 0, irregular = 0;
    for (let i = 0; i < n0; i++) {
      const f = (T[i] - t0) / stepMs;
      const k = Math.round(f);
      if (Math.abs(f - k) > 0.02) irregular++;
      if (k < 0 || k >= n) continue;
      for (let c = 0; c < C.length; c++) {
        const v = C[c][i];
        if (!isFiniteNum(v)) continue;
        if (cnt[k] === 0 || !isFiniteNum(outs[c][k])) outs[c][k] = v;
        else { outs[c][k] += v; }
      }
      if (cnt[k] > 0) dups++;
      cnt[k]++;
    }
    if (dup === 'mean') for (let k = 0; k < n; k++) if (cnt[k] > 1) for (const o of outs) if (isFiniteNum(o[k])) o[k] /= cnt[k];
    let missing = 0;
    for (let k = 0; k < n; k++) if (!isFiniteNum(outs[0][k])) missing++;
    if (dups) meta.warnings.push(dups + ' duplicate timestamp(s) (e.g. daylight-saving fall-back); ' + (dup === 'sum' ? 'summed their energy.' : 'averaged them.'));
    if (irregular) meta.warnings.push(irregular + ' timestamp(s) were not on the ' + stepMs / MIN + '-minute grid; snapped to the nearest slot.');
    if (missing) meta.warnings.push(missing + ' of ' + n + ' interval(s) are missing or invalid and are ignored (not treated as zero).');
    return {
      t0, stepMs, stepMin: stepMs / MIN, n, kw: outs[0], extra: outs.slice(1),
      meta: Object.assign(meta, { rows: n0, slots: n, missing, duplicates: dups, irregular, startMs: t0, endMs: t0 + n * stepMs })
    };
  }

  // ---------------------------------------------------------------- parsers
  function parseUCI(text) {
    const meta = { format: 'uci', unit: 'kW (UCI Global_active_power, 1-min)', delimiter: ';', warnings: [] };
    let i = text.indexOf('\n');
    const header = text.substring(0, i).replace(/\r$/, '').split(';');
    const col = name => header.indexOf(name);
    const iD = col('Date'), iT = col('Time'), iP = col('Global_active_power');
    const iS = ['Sub_metering_1', 'Sub_metering_2', 'Sub_metering_3'].map(col);
    if (iD < 0 || iT < 0 || iP < 0) throw new Error('UCI header must contain Date, Time and Global_active_power.');
    const times = [], p = [], s = [[], [], []];
    let lastDate = '', lastDay = 0, bad = 0;
    const n = text.length;
    i++;
    while (i < n) {
      let j = text.indexOf('\n', i); if (j < 0) j = n;
      let end = j; if (end > i && text.charCodeAt(end - 1) === 13) end--;
      if (end > i) {
        const f = text.substring(i, end).split(';');
        const ds = f[iD];
        if (ds !== lastDate) {
          const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(ds);
          lastDay = m ? Date.UTC(+m[3], +m[2] - 1, +m[1]) : NaN; lastDate = ds;
        }
        const tm = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(f[iT] || '');
        if (!isFinite(lastDay) || !tm) bad++;
        else {
          times.push(lastDay + (+tm[1]) * HOUR + (+tm[2]) * MIN + (+(tm[3] || 0)) * 1000);
          p.push(parseValue(f[iP]));
          for (let k = 0; k < 3; k++) { const v = iS[k] >= 0 ? parseValue(f[iS[k]]) : NaN; s[k].push(v * 0.06); } // Wh/min -> kW
        }
      }
      i = j + 1;
    }
    if (bad) meta.warnings.push(bad + ' row(s) had an unreadable date or time and were skipped.');
    const g = toGrid(times, [Float64Array.from(p)].concat(s.map(a => Float64Array.from(a))), 'mean', meta);
    g.subs = { sub1: g.extra[0], sub2: g.extra[1], sub3: g.extra[2] };
    delete g.extra;
    return g;
  }

  /** Detect unit from a header cell. Returns 'kwh'|'wh'|'kw'|'w'|null. */
  function unitFromHeader(h) {
    h = String(h || '');
    if (/kwh|kw-h|kw\.h|kilowatt[- ]?hour/i.test(h)) return 'kwh';
    if (/(^|[^a-z])wh([^a-z]|$)|watt[- ]?hour/i.test(h)) return 'wh';
    if (/(^|[^a-z])kw([^a-z]|$)|kilowatt/i.test(h)) return 'kw';
    if (/(^|[^a-z])w([^a-z]|$)|watt/i.test(h)) return 'w';
    return null;
  }

  function parseCSV(text, opts) {
    opts = opts || {};
    text = String(text).replace(/^﻿/, '');
    const head = text.substring(0, 400);
    if (/Global_active_power/.test(head)) return parseUCI(text);
    const lines = text.split(/\r?\n/).filter(l => l.trim() !== '');
    if (lines.length < 3) throw new Error('The file has too few rows.');
    const cand = [',', ';', '\t'];
    let delim = ',', bestN = -1;
    for (const d of cand) { const c = lines[0].split(d).length; if (c > bestN) { bestN = c; delim = d; } }
    if (bestN < 2) throw new Error('Could not find at least two columns (timestamp and value).');
    const first = splitLine(lines[0], delim).map(s => s.trim().replace(/^"|"$/g, ''));
    // Header present if the first cell is not a timestamp.
    const hasHeader = !isFinite(parseTimestamp(first[0], 'mdy'));
    const names = hasHeader ? first : first.map((_, i) => 'col' + i);
    const body = hasHeader ? lines.slice(1) : lines;
    let tCol = names.findIndex(h => /time|date|start|stamp/i.test(h));
    if (tCol < 0) tCol = 0;
    let t2 = -1;
    if (/^date$/i.test(names[tCol])) t2 = names.findIndex((h, i) => i !== tCol && /(start\s*)?time/i.test(h) && !/end/i.test(h));
    const vCol = opts.valueColumn != null ? opts.valueColumn
      : names.findIndex((h, i) => i !== tCol && i !== t2 && /kwh|kw|wh|usage|energy|power|consum|value|load|demand/i.test(h)) >= 0
        ? names.findIndex((h, i) => i !== tCol && i !== t2 && /kwh|kw|wh|usage|energy|power|consum|value|load|demand/i.test(h))
        : names.findIndex((h, i) => i !== tCol && i !== t2);
    if (vCol < 0) throw new Error('No value column found.');
    const meta = { format: 'generic', delimiter: delim === '\t' ? 'tab' : delim, warnings: [], columns: { time: names[tCol], value: names[vCol] } };
    let unit = opts.unit || unitFromHeader(names[vCol]);
    if (!unit) { unit = 'kwh'; meta.warnings.push('No unit found in the value header ("' + names[vCol] + '"); assumed kWh per interval. Choose the unit if that is wrong.'); }
    meta.unit = { kwh: 'kWh per interval', wh: 'Wh per interval', kw: 'kW (average power)', w: 'W (average power)' }[unit];

    const rows = body.map(l => splitLine(l, delim));
    const tstr = r => (t2 >= 0 ? (r[tCol] + ' ' + r[t2]) : r[tCol]);
    // Resolve a/b/yyyy ambiguity from the whole file.
    let order = opts.dateOrder || null;
    if (!order) {
      let dmy = false, mdy = false;
      for (const r of rows) {
        const m = /^\s*"?(\d{1,2})[\/.-](\d{1,2})[\/.-]\d{4}/.exec(String(r[tCol] || ''));
        if (m) { if (+m[1] > 12) dmy = true; if (+m[2] > 12) mdy = true; }
      }
      order = dmy && !mdy ? 'dmy' : 'mdy';
      if (!dmy && !mdy && rows.some(r => /^\s*"?\d{1,2}[\/.-]\d{1,2}[\/.-]\d{4}/.test(String(r[tCol] || ''))))
        meta.warnings.push('Dates like 03/04/2024 are ambiguous; assumed month/day/year.');
    }
    const times = [], vals = [];
    let bad = 0, neg = 0;
    for (const r of rows) {
      const t = parseTimestamp(tstr(r), order);
      if (!isFinite(t)) { bad++; continue; }
      let v = parseValue(r[vCol]);
      if (isFiniteNum(v) && v < 0) { neg++; v = 0; }
      times.push(t); vals.push(v);
    }
    if (bad) meta.warnings.push(bad + ' row(s) had an unreadable timestamp and were skipped.');
    if (neg) meta.warnings.push(neg + ' negative value(s) (export/net metering?) were set to 0.');
    if (times.length < 2) throw new Error('Could not read timestamps. Use ISO (2024-01-31 14:30) or month/day/year formats.');
    // Convert to kW per row (needs the step, so compute it first via a provisional grid pass).
    const diffs = [];
    for (let i = 1; i < times.length; i++) { const d = times[i] - times[i - 1]; if (d > 0) diffs.push(d); }
    const stepMin = Math.max(1, Math.round(median(diffs) / MIN));
    const k = { kwh: 60 / stepMin, wh: 0.06 / stepMin, kw: 1, w: 0.001 }[unit];
    const kw = Float64Array.from(vals, v => v * k);
    return toGrid(times, [kw], unit === 'kwh' || unit === 'wh' ? 'sum' : 'mean', meta);
  }

  // ---------------------------------------------------------------- resample
  /** Resample to a coarser interval (multiple of the current one), aligned to clock boundaries. */
  function resample(series, targetMin) {
    const tgt = targetMin * MIN;
    if (tgt === series.stepMs) return series;
    if (tgt < series.stepMs || tgt % series.stepMs !== 0) throw new Error('Can only resample to a coarser interval.');
    const newT0 = Math.floor(series.t0 / tgt) * tgt;
    const n = Math.floor((series.t0 + (series.n - 1) * series.stepMs - newT0) / tgt) + 1;
    const per = Math.round(tgt / series.stepMs);
    const mk = src => {
      const sum = new Float64Array(n), cnt = new Uint32Array(n);
      for (let i = 0; i < series.n; i++) {
        const v = src[i];
        if (!isFiniteNum(v)) continue;
        const b = Math.floor((series.t0 + i * series.stepMs - newT0) / tgt);
        sum[b] += v; cnt[b]++;
      }
      const out = new Float64Array(n);
      for (let b = 0; b < n; b++) out[b] = cnt[b] >= Math.max(1, per * 0.5) ? sum[b] / cnt[b] : NaN;
      return out;
    };
    const out = Object.assign({}, series, { t0: newT0, stepMs: tgt, stepMin: targetMin, n, kw: mk(series.kw) });
    if (series.subs) out.subs = { sub1: mk(series.subs.sub1), sub2: mk(series.subs.sub2), sub3: mk(series.subs.sub3) };
    return out;
  }

  /** Slice by wall-clock ms range [fromMs, toMs). */
  function slice(series, fromMs, toMs) {
    const a = Math.max(0, Math.ceil((fromMs - series.t0) / series.stepMs));
    const b = Math.min(series.n, Math.ceil((toMs - series.t0) / series.stepMs));
    if (b <= a) throw new Error('Empty slice.');
    const out = Object.assign({}, series, { t0: series.t0 + a * series.stepMs, n: b - a, kw: series.kw.subarray(a, b) });
    if (series.subs) out.subs = { sub1: series.subs.sub1.subarray(a, b), sub2: series.subs.sub2.subarray(a, b), sub3: series.subs.sub3.subarray(a, b) };
    return out;
  }

  /** CSV text "timestamp,kWh" for a series (used to build the bundled sample and test inputs). */
  function toCSV(series, unit) {
    const f = unit === 'kW' ? 1 : series.stepMin / 60;
    const rows = ['timestamp,' + (unit === 'kW' ? 'kW' : 'kWh')];
    for (let i = 0; i < series.n; i++) {
      const v = series.kw[i];
      const d = new Date(series.t0 + i * series.stepMs).toISOString().replace('T', ' ').substring(0, 16);
      rows.push(d + ',' + (isFiniteNum(v) ? (v * f).toFixed(4) : ''));
    }
    return rows.join('\n') + '\n';
  }

  // ---------------------------------------------------------------- time helpers
  function hourOf(ms) { return Math.floor((((ms % DAY) + DAY) % DAY) / HOUR); }
  function weekdayMon0(ms) { return (new Date(ms).getUTCDay() + 6) % 7; } // Mon=0 .. Sun=6

  // ---------------------------------------------------------------- baseload
  /**
   * Always-on baseload: for every night, the LOWEST hourly-mean power between 00:00 and 06:00;
   * the estimate is the median of those nightly minima (robust to a night with the oven on,
   * a late party, or missing data). Works on hourly means so the estimate does not depend on
   * the file's sampling interval.
   */
  function baseload(series) {
    const h = resample(series, 60);
    const perNight = new Map();
    for (let i = 0; i < h.n; i++) {
      const v = h.kw[i];
      if (!isFiniteNum(v)) continue;
      const t = h.t0 + i * h.stepMs;
      if (hourOf(t) >= 6) continue;
      const day = Math.floor(t / DAY);
      const r = perNight.get(day) || { min: Infinity, c: 0 };
      r.c++; if (v < r.min) r.min = v;
      perNight.set(day, r);
    }
    const mins = [];
    for (const r of perNight.values()) if (r.c >= 4) mins.push(r.min);
    if (mins.length < 3) return { kw: NaN, nights: mins.length, p25: NaN, perNight: mins };
    return { kw: median(mins), p25: quantile(mins, 0.25), p75: quantile(mins, 0.75), nights: mins.length, perNight: mins };
  }

  // ---------------------------------------------------------------- profiles
  function heatmap(series) {
    const h = resample(series, 60);
    const sum = Array.from({ length: 7 }, () => new Float64Array(24));
    const cnt = Array.from({ length: 7 }, () => new Uint32Array(24));
    for (let i = 0; i < h.n; i++) {
      const v = h.kw[i]; if (!isFiniteNum(v)) continue;
      const t = h.t0 + i * h.stepMs;
      const d = weekdayMon0(t), hr = hourOf(t);
      sum[d][hr] += v; cnt[d][hr]++;
    }
    return sum.map((row, d) => Array.from(row, (s, hr) => cnt[d][hr] ? s / cnt[d][hr] : NaN));
  }

  function peakShare(series, startH, endH) {
    const h = resample(series, 60);
    let tot = 0, pk = 0;
    for (let i = 0; i < h.n; i++) {
      const v = h.kw[i]; if (!isFiniteNum(v)) continue;
      const hr = hourOf(h.t0 + i * h.stepMs);
      tot += v;
      if (hr >= startH && hr < endH) pk += v;
    }
    return tot > 0 ? pk / tot : NaN;
  }

  // ---------------------------------------------------------------- events
  function findRuns(active, maxGap) {
    const runs = [];
    let s = -1, lastOn = -1;
    for (let i = 0; i < active.length; i++) {
      if (active[i]) {
        if (s < 0) s = i;
        else if (i - lastOn - 1 > maxGap) { runs.push([s, lastOn + 1]); s = i; }
        lastOn = i;
      }
    }
    if (s >= 0) runs.push([s, lastOn + 1]);
    return runs;
  }

  /** Slowly varying "everything else" level: low percentile per block, linearly interpolated. */
  function blockBaseline(kw, blockSlots, pct) {
    const n = kw.length, nb = Math.ceil(n / blockSlots);
    const vals = new Float64Array(nb);
    for (let b = 0; b < nb; b++) {
      const seg = [];
      for (let i = b * blockSlots; i < Math.min(n, (b + 1) * blockSlots); i++) if (isFiniteNum(kw[i])) seg.push(kw[i]);
      if (seg.length < blockSlots * 0.25) { vals[b] = NaN; continue; }
      const a = Float64Array.from(seg); a.sort();
      vals[b] = quantileSorted(a, pct);
    }
    // fill NaN blocks by nearest valid
    for (let b = 0; b < nb; b++) if (!isFiniteNum(vals[b])) {
      for (let d = 1; d < nb; d++) {
        if (b - d >= 0 && isFiniteNum(vals[b - d])) { vals[b] = vals[b - d]; break; }
        if (b + d < nb && isFiniteNum(vals[b + d])) { vals[b] = vals[b + d]; break; }
      }
    }
    const base = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) / blockSlots - 0.5;
      const b0 = Math.max(0, Math.floor(x)), b1 = Math.min(nb - 1, b0 + 1);
      const f = Math.min(1, Math.max(0, x - b0));
      base[i] = vals[b0] * (1 - f) + vals[b1] * f;
    }
    return base;
  }

  /**
   * Detect large-load events from the TOTAL signal only.
   * 1. base(t): 10th percentile of each 6 h block, interpolated (the "everything else" level).
   * 2. excess(t) = kw(t) - base(t); a slot is ON when excess >= onKw.
   * 3. ON slots separated by <= gapMin are merged; runs shorter than minDurMin are dropped.
   * mode 'fixed' (naive baseline): ON when total kw >= onKw, no baseline.
   */
  function detectEvents(series, overrides) {
    const p = Object.assign(paramsFor(series.stepMin), overrides || {});
    const { kw, n, stepMin, stepMs, t0 } = series;
    const stepH = stepMin / 60;
    if (p.mode === 'edge') return detectEdgeEvents(series, p);
    let ex;
    if (p.mode === 'fixed') ex = kw;
    else {
      const base = blockBaseline(kw, Math.max(4, Math.round(p.blockHours * 60 / stepMin)), p.basePct);
      ex = new Float64Array(n);
      for (let i = 0; i < n; i++) ex[i] = kw[i] - base[i];
    }
    const active = new Uint8Array(n);
    for (let i = 0; i < n; i++) active[i] = ex[i] >= p.onKw ? 1 : 0;
    const runs = findRuns(active, Math.floor(p.gapMin / stepMin));
    const events = [];
    for (const [a, b] of runs) {
      if ((b - a) * stepMin < p.minDurMin) continue;
      let peak = 0, e = 0;
      for (let i = a; i < b; i++) { const v = ex[i]; if (isFiniteNum(v)) { if (v > peak) peak = v; if (v > 0) e += v * stepH; } }
      events.push({ startMs: t0 + a * stepMs, endMs: t0 + b * stepMs, durMin: (b - a) * stepMin, peakKw: peak, energyKwh: e });
    }
    return events;
  }

  /**
   * Step-edge detector: an event starts at a rise of >= onKw above the median of the previous
   * preSlots slots, and lasts while power stays above (pre-level + frac * rise). Because the
   * reference is the level just before the rise, a steady background load (heating, fridge, a
   * water heater already on) is not counted as part of the event.
   */
  function detectEdgeEvents(series, p) {
    const { kw, n, stepMin, stepMs, t0 } = series;
    const stepH = stepMin / 60, pre = p.preSlots || 3, frac = p.frac == null ? 0.5 : p.frac;
    const gapSlots = Math.floor(p.gapMin / stepMin);
    const events = [];
    let i = pre;
    while (i < n) {
      const cur = kw[i];
      if (!isFiniteNum(cur)) { i++; continue; }
      const ref = [];
      for (let k = i - pre; k < i; k++) if (isFiniteNum(kw[k])) ref.push(kw[k]);
      if (!ref.length) { i++; continue; }
      ref.sort((a, b) => a - b);
      const L0 = ref[Math.floor(ref.length / 2)];
      const rise = cur - L0;
      if (rise < p.onKw) { i++; continue; }
      const thr = L0 + frac * rise;
      let last = i;
      for (let j = i + 1; j < n && j - last - 1 <= gapSlots; j++) if (kw[j] >= thr) last = j;
      if ((last + 1 - i) * stepMin >= p.minDurMin) {
        let peak = 0, e = 0;
        for (let k = i; k <= last; k++) { const v = kw[k] - L0; if (isFiniteNum(v)) { if (v > peak) peak = v; if (v > 0) e += v * stepH; } }
        events.push({ startMs: t0 + i * stepMs, endMs: t0 + (last + 1) * stepMs, durMin: (last + 1 - i) * stepMin, peakKw: peak, energyKwh: e });
      }
      i = last + 1;
    }
    return events;
  }

  /** Plain-language label from duration and power; deliberately generic (no appliance claims). */
  function labelEvent(ev) {
    if (ev.durMin < 15) return 'short high-power burst';
    if (ev.durMin < 90) return 'medium cycle';
    return 'long cycle';
  }

  // ---------------------------------------------------------------- analysis
  function analyze(series, inputs) {
    const inp = Object.assign({}, DEFAULT_INPUTS, inputs || {});
    const efPeak = inp.efPeak == null ? inp.ef : inp.efPeak;
    const efOff = inp.efOff == null ? inp.ef : inp.efOff;
    let valid = 0, kwhTotal = 0;
    for (let i = 0; i < series.n; i++) { const v = series.kw[i]; if (isFiniteNum(v)) { valid++; kwhTotal += v * series.stepMin / 60; } }
    if (!valid) throw new Error('No valid readings.');
    const days = valid * series.stepMin / 1440;
    const annual = 365 / days;
    const total = { kwh: kwhTotal, days, avgDailyKwh: kwhTotal / days, annualKwh: kwhTotal * annual, annualUsd: kwhTotal * annual * inp.price, annualKg: kwhTotal * annual * inp.ef };
    const bl = baseload(series);
    const blKwhYear = isFiniteNum(bl.kw) ? bl.kw * 8760 : NaN;
    const baseSummary = { kw: bl.kw, w: bl.kw * 1000, nights: bl.nights, annualKwh: blKwhYear, annualUsd: blKwhYear * inp.price, annualKg: blKwhYear * inp.ef, shareOfTotal: blKwhYear / total.annualKwh };
    const cutW = inp.cutW == null ? Math.round(baseSummary.w * 0.25 / 5) * 5 : inp.cutW;
    const cutKwh = cutW / 1000 * 8760;
    const cut = { cutW, annualKwh: isFiniteNum(cutKwh) ? cutKwh : NaN, annualUsd: cutKwh * inp.price, annualKg: cutKwh * inp.ef };

    const events = detectEvents(series);
    const inPeak = ev => { const h = hourOf(ev.startMs); return h >= inp.peakStart && h < inp.peakEnd; };
    const eligible = events.filter(ev => inPeak(ev) && ev.durMin >= 15);
    const eligKwh = eligible.reduce((s, e) => s + e.energyKwh, 0);
    const moved = eligKwh * inp.shiftFraction * annual;
    const shift = {
      eligibleCount: eligible.length, totalEvents: events.length, eventsPerWeek: events.length / (days / 7),
      annualKwhMoved: moved, annualUsd: moved * (inp.peakPrice - inp.offpeakPrice), annualKg: moved * (efPeak - efOff)
    };
    const pShare = peakShare(series, inp.peakStart, inp.peakEnd);
    const hm = heatmap(series);

    const cards = [];
    if (isFiniteNum(cut.annualKwh) && cutW > 0) cards.push({
      id: 'baseload', title: 'Cut always-on standby by ' + cutW + ' W',
      text: 'Your quietest night hours average ' + baseSummary.w.toFixed(0) + ' W, which is ' + (baseSummary.shareOfTotal * 100).toFixed(0) + '% of your yearly use. Unplug or switch off power strips for TVs, consoles, chargers and second fridges you do not need. Cutting ' + cutW + ' W saves the numbers shown.',
      kwh: cut.annualKwh, usd: cut.annualUsd, kg: cut.annualKg
    });
    if (shift.eligibleCount > 0) cards.push({
      id: 'shift', title: 'Move ' + shift.eligibleCount + ' large peak-hour run' + (shift.eligibleCount === 1 ? '' : 's') + ' to off-peak',
      text: 'We found ' + shift.eligibleCount + ' large load run(s) of 15 minutes or more that started between ' + inp.peakStart + ':00 and ' + inp.peakEnd + ':00 (possibly laundry, dishwasher or water heating; the detector only sees your total). Starting them after ' + inp.peakEnd + ':00 or before ' + inp.peakStart + ':00 moves about ' + (eligKwh * inp.shiftFraction * annual).toFixed(0) + ' kWh a year off the peak. Dollar savings need a time-of-use tariff; CO2 savings need a different off-peak emission factor (both set in the inputs).',
      kwh: shift.annualKwhMoved, usd: shift.annualUsd, kg: shift.annualKg, shiftOnly: true
    });
    if (isFiniteNum(pShare)) cards.push({
      id: 'peak', title: (pShare * 100).toFixed(0) + '% of your energy is used from ' + inp.peakStart + ':00 to ' + inp.peakEnd + ':00',
      text: 'A flat 5-hour window would hold ' + (5 / 24 * 100).toFixed(0) + '% of use. Anything above that means your habits lean on the grid at its busiest. This is information, not a saving by itself.',
      kwh: null, usd: null, kg: null
    });
    return { inputs: inp, total, baseload: baseSummary, cut, events, eligible, shift, peakShare: pShare, heatmap: hm, cards };
  }

  return {
    DEFAULT_INPUTS, DETECTOR_PARAMS, paramsFor,
    parseCSV, parseUCI, parseTimestamp, parseValue, unitFromHeader,
    resample, slice, toCSV, quantile, median,
    baseload, heatmap, peakShare, detectEvents, findRuns, blockBaseline, labelEvent, analyze,
    hourOf, weekdayMon0
  };
});
