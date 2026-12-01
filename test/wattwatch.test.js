'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../src/wattwatch.js');

const close = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, a + ' vs ' + b);

/** Build a synthetic series: baseKw plus rectangular events [startHour, durMin, kw]. */
function synth(days, stepMin, baseKw, events, startDate) {
  const t0 = Date.UTC(2024, 0, 1);
  const n = days * 1440 / stepMin;
  const kw = new Float64Array(n).fill(baseKw);
  for (const [day, hr, dur, p] of events)
    for (let m = 0; m < dur; m++) { const i = Math.floor((day * 1440 + hr * 60 + m) / stepMin); if (i < n) kw[i] += p * (stepMin >= dur ? dur / stepMin : 1); }
  return { t0, stepMs: stepMin * 60000, stepMin, n, kw, meta: {} };
}

// ------------------------------------------------------------------ parsers
test('generic kWh CSV at 30 min converts to kW (x2)', () => {
  const s = W.parseCSV('timestamp,kWh\n2024-01-01 00:00,0.5\n2024-01-01 00:30,0.25\n2024-01-01 01:00,1\n');
  assert.equal(s.stepMin, 30);
  assert.deepEqual(Array.from(s.kw), [1, 0.5, 2]);
});

test('generic kW CSV is used as-is (unit from header)', () => {
  const s = W.parseCSV('time;power_kW\n2024-01-01 00:00;1.5\n2024-01-01 01:00;2.5\n2024-01-01 02:00;0.5\n');
  assert.equal(s.stepMin, 60);
  assert.deepEqual(Array.from(s.kw), [1.5, 2.5, 0.5]);
});

test('W and Wh headers are recognised', () => {
  assert.equal(W.unitFromHeader('Usage (Wh)'), 'wh');
  assert.equal(W.unitFromHeader('Power (W)'), 'w');
  assert.equal(W.unitFromHeader('Energy kWh'), 'kwh');
  assert.equal(W.unitFromHeader('demand_kW'), 'kw');
  assert.equal(W.unitFromHeader('Value'), null);
  const s = W.parseCSV('timestamp,Wh\n2024-01-01 00:00,500\n2024-01-01 00:15,250\n2024-01-01 00:30,0\n');
  close(s.kw[0], 2); close(s.kw[1], 1);
});

test('unit option overrides and unknown unit warns', () => {
  const s = W.parseCSV('timestamp,value\n2024-01-01 00:00,1\n2024-01-01 01:00,2\n2024-01-01 02:00,3\n');
  assert.ok(s.meta.warnings.some(w => /assumed kWh/.test(w)));
  const k = W.parseCSV('timestamp,value\n2024-01-01 00:00,1\n2024-01-01 01:00,2\n2024-01-01 02:00,3\n', { unit: 'kw' });
  assert.deepEqual(Array.from(k.kw), [1, 2, 3]);
});

test('headerless files and quoted fields work', () => {
  const s = W.parseCSV('"2024-01-01 00:00","1.0"\n"2024-01-01 00:15","2.0"\n"2024-01-01 00:30","3.0"\n');
  assert.equal(s.n, 3); assert.equal(s.stepMin, 15);
});

test('US month/day/year with AM/PM and ambiguity warning', () => {
  const s = W.parseCSV('Date,kWh\n1/2/2024 12:00 AM,1\n1/2/2024 12:30 AM,1\n1/2/2024 1:00 AM,1\n1/2/2024 1:30 PM,1\n');
  assert.equal(W.hourOf(s.t0), 0);
  assert.equal(new Date(s.t0).getUTCMonth(), 0); // January 2, not February 1
  assert.ok(s.meta.warnings.some(w => /ambiguous/.test(w)));
});

test('day/month/year is inferred when a day > 12 appears', () => {
  const s = W.parseCSV('Date,kWh\n13/02/2024 00:00,1\n13/02/2024 01:00,1\n13/02/2024 02:00,1\n');
  assert.equal(new Date(s.t0).getUTCMonth(), 1);
  assert.equal(new Date(s.t0).getUTCDate(), 13);
});

test('Green Button style split Date + Start Time columns', () => {
  const s = W.parseCSV('Date,Start Time,End Time,Usage (kWh)\n2024-03-01,00:00,00:59,0.4\n2024-03-01,01:00,01:59,0.6\n2024-03-01,02:00,02:59,0.5\n');
  assert.equal(s.stepMin, 60); close(s.kw[1], 0.6);
});

test('UCI format: semicolons, ? missing values, Wh sub-meters', () => {
  const txt = 'Date;Time;Global_active_power;Global_reactive_power;Voltage;Global_intensity;Sub_metering_1;Sub_metering_2;Sub_metering_3\n' +
    '16/12/2006;17:24:00;4.216;0.418;234.840;18.400;0.000;1.000;17.000\n' +
    '16/12/2006;17:25:00;?;?;?;?;?;?;?\n' +
    '16/12/2006;17:26:00;5.374;0.498;233.290;23.000;0.000;2.000;17.000\n';
  const s = W.parseCSV(txt);
  assert.equal(s.meta.format, 'uci'); assert.equal(s.stepMin, 1); assert.equal(s.n, 3);
  close(s.kw[0], 4.216); assert.ok(Number.isNaN(s.kw[1])); close(s.kw[2], 5.374);
  close(s.subs.sub3[0], 17 * 0.06); assert.ok(Number.isNaN(s.subs.sub2[1]));
  assert.equal(s.meta.missing, 1);
  assert.equal(W.hourOf(s.t0), 17); // wall clock preserved
});

test('missing values are ignored, never counted as zero', () => {
  const s = W.parseCSV('timestamp,kW\n2024-01-01 00:00,1\n2024-01-01 01:00,\n2024-01-01 02:00,3\n');
  const a = W.analyze(s);
  close(a.total.kwh, 4); close(a.total.days, 2 / 24);
});

test('gaps (spring-forward missing hour) become NaN slots', () => {
  const s = W.parseCSV('timestamp,kWh\n2024-03-10 00:00,1\n2024-03-10 01:00,1\n2024-03-10 03:00,1\n2024-03-10 04:00,1\n');
  assert.equal(s.n, 5); assert.ok(Number.isNaN(s.kw[2])); assert.equal(s.meta.missing, 1);
});

test('duplicate timestamps (fall-back) sum energy and warn', () => {
  const s = W.parseCSV('timestamp,kWh\n2024-11-03 00:00,1\n2024-11-03 01:00,1\n2024-11-03 01:00,2\n2024-11-03 02:00,1\n');
  assert.equal(s.n, 3); close(s.kw[1], 3); assert.ok(s.meta.warnings.some(w => /duplicate/.test(w)));
});

test('duplicate timestamps for kW are averaged', () => {
  const s = W.parseCSV('timestamp,kW\n2024-11-03 00:00,1\n2024-11-03 01:00,1\n2024-11-03 01:00,3\n2024-11-03 02:00,1\n');
  close(s.kw[1], 2);
});

test('unsorted rows are sorted, irregular timestamps snapped', () => {
  const s = W.parseCSV('timestamp,kW\n2024-01-01 00:30,2\n2024-01-01 00:00,1\n2024-01-01 01:01,3\n2024-01-01 01:30,4\n');
  assert.equal(s.stepMin, 30); assert.deepEqual(Array.from(s.kw), [1, 2, 3, 4]);
  assert.ok(s.meta.warnings.some(w => /order/.test(w)) && s.meta.warnings.some(w => /grid/.test(w)));
});

test('negative values (solar export) are clamped to zero with a warning', () => {
  const s = W.parseCSV('timestamp,kW\n2024-01-01 00:00,1\n2024-01-01 01:00,-2\n2024-01-01 02:00,1\n');
  assert.equal(s.kw[1], 0); assert.ok(s.meta.warnings.some(w => /negative/.test(w)));
});

test('bad input throws clear errors', () => {
  assert.throws(() => W.parseCSV('a,b\n1,2\n'), /few rows/);
  assert.throws(() => W.parseCSV('timestamp,kWh\nfoo,1\nbar,2\nbaz,3\n'), /timestamps/);
  assert.throws(() => W.parseCSV('timestamp,kWh\n2024-01-01,1\n2024-01-02,1\n2024-01-03,1\n'), /longer than 60/);
});

// ------------------------------------------------------------------ resample
test('resample means and aligns to the clock', () => {
  const s = synth(1, 15, 1, []);
  s.kw[0] = 3;
  const h = W.resample(s, 60);
  close(h.kw[0], 1.5); close(h.kw[1], 1); assert.equal(h.n, 24);
});

test('resample: bin with < half the samples is NaN', () => {
  const s = synth(1, 15, 1, []);
  s.kw[8] = NaN; s.kw[9] = NaN; s.kw[10] = NaN;
  const h = W.resample(s, 60);
  assert.ok(Number.isNaN(h.kw[2]));
});

// ------------------------------------------------------------------ baseload
test('baseload recovers a constant standby level and ignores a night with the oven on', () => {
  const ev = [[3, 2, 180, 3]]; // one night with 3 kW from 02:00-05:00
  const s = synth(30, 15, 0.12, ev.concat([[5, 18, 60, 2]]));
  const b = W.baseload(s);
  close(b.kw, 0.12, 1e-9); assert.ok(b.nights >= 29);
});

test('baseload needs enough nights', () => {
  const b = W.baseload(synth(2, 60, 0.2, []));
  assert.ok(Number.isNaN(b.kw));
});

test('baseload is independent of the sampling interval (hourly means)', () => {
  const base = synth(20, 1, 0.2, [[2, 3, 30, 1]]);
  const a = W.baseload(base).kw, b = W.baseload(W.resample(base, 15)).kw, c = W.baseload(W.resample(base, 60)).kw;
  close(a, b, 1e-9); close(a, c, 1e-9);
});

// ------------------------------------------------------------------ events
test('edge and excess detectors find synthetic 2 kW runs at 1 min', () => {
  const ev = [[1, 10, 45, 2], [2, 19, 30, 2.5], [3, 7, 60, 2]];
  const s = synth(5, 1, 0.3, ev);
  for (const mode of ['edge', 'excess']) {
    const d = W.detectEvents(s, { mode, onKw: 1.0 });
    assert.equal(d.length, 3, mode);
    close(d[0].durMin, 45, 1); close(d[1].durMin, 30, 1);
    close(d[1].peakKw, 2.5, 0.01);
    close(d[0].energyKwh, 2 * 45 / 60, 0.05);
  }
});

test('detectors ignore a steady background and a tiny load', () => {
  const s = synth(3, 1, 1.0, [[1, 10, 60, 0.4]]);
  assert.equal(W.detectEvents(s, { mode: 'edge', onKw: 1.5 }).length, 0);
  assert.equal(W.detectEvents(s, { mode: 'excess', onKw: 1.5 }).length, 0);
});

test('edge detector does not count a constant 1 kW heater already on as part of an event', () => {
  const s = synth(2, 1, 0.2, [[0, 0, 2880, 1.0], [1, 12, 40, 2]]);
  const d = W.detectEvents(s, { mode: 'edge', onKw: 1.5 });
  assert.equal(d.length, 1); close(d[0].durMin, 40, 1);
});

test('short runs below minDurMin are dropped, small gaps are merged', () => {
  const s = synth(2, 1, 0.2, [[0, 8, 2, 3], [0, 12, 10, 3], [0, 12, 10, 3]]);
  const t = W.detectEvents(s, { mode: 'excess', onKw: 1, minDurMin: 3, gapMin: 3 });
  assert.equal(t.length, 1);
  const s2 = synth(2, 1, 0.2, [[0, 12, 10, 3], [0, 12, 12, 3]]);
  s2.kw[12 * 60 + 11] = 0.2; // 1-min dip
  assert.equal(W.detectEvents(s2, { mode: 'excess', onKw: 1, minDurMin: 3, gapMin: 3 }).length, 1);
});

test('naive fixed threshold flags high total power and misses the same run on a busy background', () => {
  const s = synth(2, 1, 2.5, [[1, 10, 30, 2]]); // 4.5 kW total vs 2.5 background
  assert.equal(W.detectEvents(s, { mode: 'fixed', onKw: 3, gapMin: 0, minDurMin: 3 }).length, 1);
  assert.equal(W.detectEvents(s, { mode: 'fixed', onKw: 6, gapMin: 0, minDurMin: 3 }).length, 0);
});

test('hourly data still shows a 2 h run', () => {
  const s = synth(5, 60, 0.3, [[2, 18, 120, 2]]);
  const d = W.detectEvents(s);
  assert.equal(d.length, 1); close(d[0].durMin, 120);
});

test('findRuns merges gaps', () => {
  assert.deepEqual(W.findRuns([1, 1, 0, 1, 0, 0, 0, 1], 1), [[0, 4], [7, 8]]);
  assert.deepEqual(W.findRuns([0, 0], 1), []);
});

// ------------------------------------------------------------------ profile + scenarios
test('heatmap puts a Monday 18:00 load in cell [0][18]', () => {
  // 2024-01-01 is a Monday
  const s = synth(14, 60, 0.2, []);
  for (let d = 0; d < 14; d += 7) s.kw[d * 24 + 18] = 2.2;
  const h = W.heatmap(s);
  close(h[0][18], 2.2); close(h[1][18], 0.2); close(h[6][3], 0.2);
});

test('peak share is the fraction of energy inside the window', () => {
  const s = synth(7, 60, 1, []);
  close(W.peakShare(s, 16, 21), 5 / 24, 1e-9);
});

test('analysis scenario math: baseload cut kWh, $ and CO2', () => {
  const s = synth(28, 15, 0.1, []);
  const a = W.analyze(s, { price: 0.2, ef: 0.4, cutW: 50 });
  close(a.baseload.w, 100, 1e-6);
  close(a.cut.annualKwh, 0.05 * 8760, 1e-6);
  close(a.cut.annualUsd, 0.05 * 8760 * 0.2, 1e-6);
  close(a.cut.annualKg, 0.05 * 8760 * 0.4, 1e-6);
  close(a.total.annualKwh, 0.1 * 8760, 1e-3);
  close(a.baseload.shareOfTotal, 1, 1e-6);
});

test('analysis default cut is 25% of baseload rounded to 5 W', () => {
  const a = W.analyze(synth(28, 60, 0.14, []));
  assert.equal(a.cut.cutW, 35);
});

test('shift scenario counts only peak-start runs >= 15 min and scales to a year', () => {
  // 28 days; each day a 60 min 2 kW run at 18:00 (peak) and one at 09:00 (off-peak)
  const ev = [];
  for (let d = 0; d < 28; d++) { ev.push([d, 18, 60, 2]); ev.push([d, 9, 60, 2]); }
  const s = synth(28, 1, 0.2, ev);
  const a = W.analyze(s, { peakPrice: 0.30, offpeakPrice: 0.10, ef: 0.4, efPeak: 0.5, efOff: 0.3 });
  assert.equal(a.shift.eligibleCount, 28); assert.equal(a.shift.totalEvents, 56);
  const perYear = 28 * 2 * (365 / 28);
  close(a.shift.annualKwhMoved, perYear, perYear * 0.05);
  close(a.shift.annualUsd, a.shift.annualKwhMoved * 0.20, 1e-6);
  close(a.shift.annualKg, a.shift.annualKwhMoved * 0.20, 1e-6);
});

test('shift CO2 is zero by default (no hourly emission data) and shiftFraction scales', () => {
  const ev = []; for (let d = 0; d < 14; d++) ev.push([d, 18, 60, 2]);
  const s = synth(14, 1, 0.2, ev);
  const full = W.analyze(s), half = W.analyze(s, { shiftFraction: 0.5 });
  assert.equal(full.shift.annualKg, 0);
  close(half.shift.annualKwhMoved, full.shift.annualKwhMoved / 2, 1e-9);
});

test('toCSV round trips through parseCSV', () => {
  const s = synth(2, 15, 0.3, [[0, 10, 30, 1]]);
  const r = W.parseCSV(W.toCSV(s, 'kWh'));
  assert.equal(r.n, s.n); close(r.kw[10], s.kw[10], 1e-3);
  const k = W.parseCSV(W.toCSV(s, 'kW'));
  close(k.kw[42], s.kw[42], 1e-3);
});

test('bundled sample parses and analyses', () => {
  const fs = require('fs'), path = require('path');
  const csv = fs.readFileSync(path.join(__dirname, '../sample/uci_sample_15min.csv'), 'utf8');
  const a = W.analyze(W.parseCSV(csv));
  assert.ok(a.baseload.w > 50 && a.baseload.w < 600);
  assert.ok(a.events.length > 20);
});
