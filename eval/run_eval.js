#!/usr/bin/env node
/*
 * WattWatch evaluation. Ground truth = the UCI sub-meters; detector input = TOTAL power only.
 *
 *   node eval/run_eval.js tune      tune onKw on the DEV year (2007), write docs/runs/dev.json
 *   node eval/run_eval.js heldout   evaluate the frozen parameters ONCE on 2009, write docs/runs/heldout.json
 *                                   (refuses to run again if the file exists)
 * Usage: node eval/run_eval.js <tune|heldout> [path/to/household_power_consumption.txt]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const W = require('../src/wattwatch.js');

const ROOT = path.join(__dirname, '..');
const RUNS = path.join(ROOT, 'docs', 'runs');
const RAW = process.argv[3] || path.join(ROOT, 'data', 'raw', 'household_power_consumption.txt');
const DEV = { name: 'dev', year: 2007 };
const HELD = { name: 'heldout', year: 2009 };
const RESOLUTIONS = [1, 15, 60];
const GRID = [0.3, 0.4, 0.5, 0.6, 0.8, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0, 4.0];
const TRUTH = { minKw: 0.9, gapMin: 3, minDurMin: 3, tolMin: 5 };
const MODES = ['excess', 'edge', 'fixed'];
const NAMES = { excess: 'baseline_excess_detector', edge: 'step_edge_detector', fixed: 'naive_fixed_threshold' };
const TUNE_BASE = {
  1: { minDurMin: 3, gapMin: 3, blockHours: 6, basePct: 0.1, preSlots: 3, frac: 0.5 },
  15: { minDurMin: 15, gapMin: 0, blockHours: 6, basePct: 0.1, preSlots: 3, frac: 0.5 },
  60: { minDurMin: 60, gapMin: 0, blockHours: 6, basePct: 0.1, preSlots: 3, frac: 0.5 }
};
const TOL = TRUTH.tolMin * 60000;
// Two evaluation tasks, both defined before any held-out run:
//  discrete_appliances: kitchen + laundry sub-meters (oven, dishwasher, washer, dryer...). This is what the
//                       product's "shift a run to off-peak" card needs, so the module defaults come from this task.
//  all_large_loads:     adds sub-meter 3 (electric water heater + air conditioner), which thermostat-cycles ~30% of the time.
const TASKS = { discrete_appliances: ['sub1_kitchen', 'sub2_laundry'], all_large_loads: ['sub1_kitchen', 'sub2_laundry', 'sub3_waterheater_ac'] };

function loadAll() { return W.parseUCI(fs.readFileSync(RAW, 'utf8')); }
function yearSlice(s, y) { return W.slice(s, Date.UTC(y, 0, 1), Date.UTC(y + 1, 0, 1)); }

/** Ground-truth large-load episodes from one sub-meter (1-min series, kW). */
function truthFor(sub, t0, stepMs) {
  const active = new Uint8Array(sub.length);
  for (let i = 0; i < sub.length; i++) active[i] = sub[i] >= TRUTH.minKw ? 1 : 0;
  return W.findRuns(active, TRUTH.gapMin).filter(([a, b]) => b - a >= TRUTH.minDurMin)
    .map(([a, b]) => ({ s: t0 + a * stepMs, e: t0 + b * stepMs }));
}
function unionIntervals(list) {
  const a = list.slice().sort((x, y) => x.s - y.s), out = [];
  for (const iv of a) {
    if (out.length && iv.s <= out[out.length - 1].e) out[out.length - 1].e = Math.max(out[out.length - 1].e, iv.e);
    else out.push({ s: iv.s, e: iv.e });
  }
  return out;
}
/** For sorted non-overlapping lists: which A intervals overlap any (B expanded by tol)? */
function matchedFlags(A, B, tolA, tolB) {
  const fa = new Uint8Array(A.length), fb = new Uint8Array(B.length);
  let j = 0;
  for (let i = 0; i < A.length; i++) {
    while (j < B.length && B[j].e + tolB <= A[i].s - tolA) j++;
    for (let k = j; k < B.length && B[k].s - tolB < A[i].e + tolA; k++) { fa[i] = 1; fb[k] = 1; }
  }
  return [fa, fb];
}
const sum = a => a.reduce((x, y) => x + y, 0);

function score(detected, truthUnion, truthPerMeter) {
  const D = detected.map(e => ({ s: e.startMs, e: e.endMs }));
  // truth intervals are expanded by TOL (documented matching window); detections are used as reported.
  const [fd, ft] = matchedFlags(D, truthUnion, 0, TOL);
  const tp = sum(fd), prec = D.length ? tp / D.length : 0;
  const rec = truthUnion.length ? sum(ft) / truthUnion.length : 0;
  const f1 = prec + rec ? 2 * prec * rec / (prec + rec) : 0;
  const perMeter = {};
  for (const [k, T] of Object.entries(truthPerMeter)) {
    const [, f] = matchedFlags(D, T, 0, TOL);
    perMeter[k] = { truthEvents: T.length, recall: T.length ? +(sum(f) / T.length).toFixed(4) : null };
  }
  return { detected: D.length, truthEvents: truthUnion.length, precision: +prec.toFixed(4), recall: +rec.toFixed(4), f1: +f1.toFixed(4), recallBySubMeter: perMeter };
}

function truthSets(s) {
  const per = {
    sub1_kitchen: truthFor(s.subs.sub1, s.t0, s.stepMs),
    sub2_laundry: truthFor(s.subs.sub2, s.t0, s.stepMs),
    sub3_waterheater_ac: truthFor(s.subs.sub3, s.t0, s.stepMs)
  };
  const tasks = {};
  for (const [t, names] of Object.entries(TASKS)) {
    const U = unionIntervals([].concat(...names.map(n => per[n])));
    const cov = sum(U.map(iv => Math.min(iv.e + TOL, s.t0 + s.n * s.stepMs) - Math.max(iv.s - TOL, s.t0))) / (s.n * s.stepMs);
    const pm = {}; for (const n of names) pm[n] = per[n];
    tasks[t] = { union: U, perMeter: pm, coverage: cov };
  }
  return tasks;
}

function runPeriod(all, period, best) {
  const s = yearSlice(all, period.year);
  const ts = truthSets(s);
  const res = {};
  for (const [task, T] of Object.entries(ts)) {
    res[task] = { truth_episodes: T.union.length, truth_time_coverage_with_tolerance: +T.coverage.toFixed(4), by_resolution: {} };
    for (const r of RESOLUTIONS) {
      const x = W.resample(s, r);
      const out = {};
      for (const mode of MODES) {
        const p = Object.assign({}, best[task][mode][r]);
        out[NAMES[mode]] = Object.assign({ params: p }, score(W.detectEvents(x, p), T.union, T.perMeter));
      }
      res[task].by_resolution[r + 'min'] = out;
    }
  }
  return { s, res };
}

function baseloadCheck(s) {
  const est = W.baseload(s);
  const h = W.resample(s, 60);
  const night = new Map();
  const minuteFloor = new Map();
  const remainder = new Float64Array(h.n);
  for (let i = 0; i < h.n; i++) remainder[i] = h.kw[i] - h.subs.sub1[i] - h.subs.sub2[i] - h.subs.sub3[i];
  const comp = { rem: remainder, s1: h.subs.sub1, s2: h.subs.sub2, s3: h.subs.sub3 };
  for (let i = 0; i < h.n; i++) {
    const t = h.t0 + i * h.stepMs;
    if (W.hourOf(t) >= 6) continue;
    const d = Math.floor(t / 86400000);
    const r = night.get(d) || { c: 0, rem: Infinity, s1: Infinity, s2: Infinity, s3: Infinity, tot: Infinity };
    if (![h.kw[i], remainder[i], h.subs.sub1[i], h.subs.sub2[i], h.subs.sub3[i]].every(Number.isFinite)) continue;
    r.c++; for (const k of Object.keys(comp)) r[k] = Math.min(r[k], comp[k][i]); r.tot = Math.min(r.tot, h.kw[i]);
    night.set(d, r);
  }
  const nights = [...night.values()].filter(r => r.c >= 4);
  // minute-level floor: 5th percentile of 1-min total per night
  for (let i = 0; i < s.n; i++) {
    const t = s.t0 + i * s.stepMs;
    if (W.hourOf(t) >= 6 || !Number.isFinite(s.kw[i])) continue;
    const d = Math.floor(t / 86400000);
    (minuteFloor.get(d) || minuteFloor.set(d, []).get(d)).push(s.kw[i]);
  }
  const p5 = [...minuteFloor.values()].filter(a => a.length >= 240).map(a => W.quantile(a, 0.05));
  const med = a => +W.median(a).toFixed(4);
  return {
    note: 'Sanity check, NOT ground truth. Component minima use sub-meters; the sum of per-component nightly minima is a lower bound on the true nightly minimum of the total.',
    wattwatch_baseload_kw: +est.kw.toFixed(4), nights_used: est.nights,
    minute_level_p5_total_kw_median_over_nights: med(p5),
    unmetered_remainder_min_kw: med(nights.map(r => r.rem)),
    sum_of_component_minima_kw: med(nights.map(r => r.rem + r.s1 + r.s2 + r.s3)),
    min_of_total_hourly_kw: med(nights.map(r => r.tot)),
    min_sub1_kw: med(nights.map(r => r.s1)), min_sub2_kw: med(nights.map(r => r.s2)), min_sub3_kw: med(nights.map(r => r.s3))
  };
}

function stamp(extra) {
  return Object.assign({
    generated: new Date().toISOString(), node: process.version,
    dataset: 'UCI Individual household electric power consumption (Hebrail & Berard, CC BY 4.0), 1-min',
    truth_definition: { rule: 'Large-load episode = sub-meter power >= ' + TRUTH.minKw + ' kW, gaps <= ' + TRUTH.gapMin + ' min merged, duration >= ' + TRUTH.minDurMin + ' min; episodes from the 3 sub-meters are unioned.', matching: 'A detected event counts as a true positive if it overlaps a truth episode expanded by +/- ' + TRUTH.tolMin + ' min. Precision = matched detections / detections. Recall = matched truth episodes / truth episodes.', detector_input: 'total Global_active_power only, resampled by mean to the stated interval' }
  }, extra);
}

// The product detector at each resolution = the mode with the best DEV F1 on the discrete_appliances task
// among the two detectors (the naive threshold is only a comparison, never the product).
function modeChoice(tuning, r) {
  const rows = ['excess', 'edge'].map(m => ({ m, f1: Math.max(...tuning.results['discrete_appliances_' + m + '_' + r + 'min'].map(x => x.f1)) }));
  return rows.reduce((a, c) => c.f1 > a.f1 ? c : a).m;
}
const mode = process.argv[2];
if (mode === 'tune') {
  const all = loadAll();
  const s = yearSlice(all, DEV.year);
  const ts = truthSets(s);
  const grid = {}, best = {};
  for (const [task, T] of Object.entries(ts)) {
    best[task] = { excess: {}, edge: {}, fixed: {} };
    for (const r of RESOLUTIONS) {
      const x = W.resample(s, r);
      for (const m of MODES) {
        const rows = [];
        for (const onKw of GRID) {
          const p = Object.assign({}, TUNE_BASE[r], { mode: m, onKw });
          const sc = score(W.detectEvents(x, p), T.union, T.perMeter);
          rows.push({ onKw, precision: sc.precision, recall: sc.recall, f1: sc.f1, detected: sc.detected });
        }
        grid[task + '_' + m + '_' + r + 'min'] = rows;
        const bst = rows.reduce((a, c) => c.f1 > a.f1 ? c : a);
        best[task][m][r] = Object.assign({}, TUNE_BASE[r], { mode: m, onKw: bst.onKw });
      }
    }
  }
  fs.mkdirSync(RUNS, { recursive: true });
  fs.writeFileSync(path.join(RUNS, 'tuning.json'), JSON.stringify(stamp({ period: DEV, grid: GRID, results: grid, best }), null, 2));
  const d = runPeriod(all, DEV, best);
  fs.writeFileSync(path.join(RUNS, 'dev.json'), JSON.stringify(stamp({ period: DEV, results: d.res, baseload_check: baseloadCheck(d.s) }), null, 2));
  for (const [task, T] of Object.entries(d.res)) { console.log(task, 'truth', T.truth_episodes, 'coverage', T.truth_time_coverage_with_tolerance);
    for (const [k, v] of Object.entries(T.by_resolution)) for (const [n, m] of Object.entries(v)) console.log(' dev', k, n.padEnd(22), 'onKw', m.params.onKw, 'P', m.precision, 'R', m.recall, 'F1', m.f1, 'det', m.detected); }
} else if (mode === 'heldout') {
  const out = path.join(RUNS, 'heldout.json');
  if (fs.existsSync(out) && !process.argv.includes('--force')) { console.error('heldout.json already exists. The held-out year is evaluated ONCE. Refusing.'); process.exit(2); }
  const tuning = JSON.parse(fs.readFileSync(path.join(RUNS, 'tuning.json'), 'utf8'));
  for (const r of RESOLUTIONS) if (W.DETECTOR_PARAMS[r].onKw !== tuning.best.discrete_appliances[W.DETECTOR_PARAMS[r].mode][r].onKw || W.DETECTOR_PARAMS[r].mode !== modeChoice(tuning, r)) { console.error('Module DETECTOR_PARAMS[' + r + '] does not match tuning.json'); process.exit(3); }
  const all = loadAll();
  const d = runPeriod(all, HELD, tuning.best);
  fs.writeFileSync(out, JSON.stringify(stamp({ period: HELD, note: 'Parameters frozen from dev tuning; this file was produced by a single run.', results: d.res, baseload_check: baseloadCheck(d.s) }), null, 2));
  for (const [task, T] of Object.entries(d.res)) { console.log(task, 'truth', T.truth_episodes, 'coverage', T.truth_time_coverage_with_tolerance);
    for (const [k, v] of Object.entries(T.by_resolution)) for (const [n, m] of Object.entries(v)) console.log(' heldout', k, n.padEnd(22), 'P', m.precision, 'R', m.recall, 'F1', m.f1, 'det', m.detected); }
} else { console.error('usage: node eval/run_eval.js <tune|heldout> [data file]'); process.exit(1); }
