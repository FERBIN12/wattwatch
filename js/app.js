/* WattWatch UI. All analysis lives in src/wattwatch.js (the same file the Node evaluation uses). */
(function () {
  'use strict';
  var W = window.WattWatch, C = window.WWCharts;
  var $ = function (id) { return document.getElementById(id); };
  var state = { series: null, name: '' };

  function num(id) { var v = $(id).value; return v === '' ? null : Number(v); }
  function inputs() {
    var o = {
      price: num('in-price'), peakPrice: num('in-peakPrice'), offpeakPrice: num('in-offpeakPrice'), ef: num('in-ef'),
      peakStart: num('in-peakStart'), peakEnd: num('in-peakEnd'), cutW: num('in-cutW'),
      shiftFraction: (num('in-shift') == null ? 100 : num('in-shift')) / 100, efPeak: num('in-efPeak'), efOff: num('in-efOff')
    };
    Object.keys(o).forEach(function (k) { if (o[k] == null && (k !== 'cutW' && k !== 'efPeak' && k !== 'efOff')) o[k] = W.DEFAULT_INPUTS[k]; });
    if (o.peakEnd <= o.peakStart) { o.peakStart = W.DEFAULT_INPUTS.peakStart; o.peakEnd = W.DEFAULT_INPUTS.peakEnd; }
    return o;
  }
  function setStatus(msg, err) { var s = $('status'); s.textContent = msg; s.className = 'status' + (err ? ' err' : ''); }
  function money(v) { return isFinite(v) ? '$' + Math.round(v).toLocaleString('en-US') : 'n/a'; }
  function n0(v) { return isFinite(v) ? Math.round(v).toLocaleString('en-US') : 'n/a'; }
  function ts(ms) { return new Date(ms).toISOString().replace('T', ' ').substring(0, 16); }

  function load(text, name) {
    try {
      var s = W.parseCSV(text, { unit: $('unit').value || undefined });
      state.series = s; state.name = name;
      var ul = $('warnings'); ul.innerHTML = '';
      s.meta.warnings.forEach(function (w) { var li = document.createElement('li'); li.textContent = w; ul.appendChild(li); });
      render();
    } catch (e) {
      state.series = null; $('results').hidden = true;
      setStatus('Could not read that file: ' + e.message, true);
    }
  }

  function render() {
    if (!state.series) return;
    var s = state.series, a;
    try { a = W.analyze(s, inputs()); } catch (e) { setStatus('Could not analyse: ' + e.message, true); return; }
    var days = a.total.days, inp = a.inputs;
    setStatus('Loaded ' + state.name + ': ' + s.meta.rows.toLocaleString('en-US') + ' rows, ' + s.stepMin + '-minute interval, ' + ts(s.meta.startMs).substring(0, 10) + ' to ' + ts(s.meta.endMs - s.stepMs).substring(0, 10) + '.');
    $('results').hidden = false;
    $('data-summary').textContent = 'Based on ' + days.toFixed(0) + ' days of readings, scaled to a year. Short files miss the seasons, so treat yearly numbers as estimates.';

    var k = [
      [n0(a.total.annualKwh) + ' kWh', 'estimated per year (' + money(a.total.annualUsd) + ', ' + n0(a.total.annualKg) + ' kg CO2)'],
      [isFinite(a.baseload.w) ? n0(a.baseload.w) + ' W' : 'n/a', 'always-on baseload (' + (isFinite(a.baseload.shareOfTotal) ? (a.baseload.shareOfTotal * 100).toFixed(0) + '% of use' : 'not enough nights') + ')'],
      [isFinite(a.peakShare) ? (a.peakShare * 100).toFixed(0) + '%' : 'n/a', 'of energy used ' + inp.peakStart + ':00 to ' + inp.peakEnd + ':00'],
      [a.shift.eventsPerWeek.toFixed(1), 'large-load runs per week detected']
    ];
    $('kpis').innerHTML = k.map(function (x) { return '<div class="kpi"><div class="v">' + C.esc(x[0]) + '</div><div class="l">' + C.esc(x[1]) + '</div></div>'; }).join('');

    var cards = a.cards.filter(function (c) { return c.id !== 'peak'; }).concat(a.cards.filter(function (c) { return c.id === 'peak'; }));
    $('cards').innerHTML = cards.length ? cards.map(function (c) {
      var nums = c.kwh == null ? '' : '<div class="nums"><div><b>' + n0(c.kwh) + '</b><span>kWh per year</span></div><div><b>' + (c.shiftOnly && c.usd === 0 ? '$0' : money(c.usd)) + '</b><span>per year' + (c.shiftOnly ? ' (needs time-of-use rates)' : '') + '</span></div><div><b>' + n0(c.kg) + '</b><span>kg CO2 per year' + (c.shiftOnly && c.kg === 0 ? ' (same factor all day)' : '') + '</span></div></div>';
      return '<article class="card"><h3>' + C.esc(c.title) + '</h3><p>' + C.esc(c.text) + '</p>' + nums + '</article>';
    }).join('') : '<p>No actions found in this data. Try a longer file.</p>';

    $('chart-heat').innerHTML = C.heatmap(a.heatmap, 'Heatmap of average power by hour of day and weekday');
    $('heat-table').innerHTML = C.heatTable(a.heatmap);
    $('chart-day').innerHTML = C.dayProfile(a.heatmap, a.baseload.kw, inp.peakStart, inp.peakEnd);
    var counts = new Array(24).fill(0);
    a.events.forEach(function (e) { counts[W.hourOf(e.startMs)]++; });
    $('chart-events').innerHTML = C.eventHist(counts, inp.peakStart, inp.peakEnd);

    var top = a.events.slice().sort(function (x, y) { return y.energyKwh - x.energyKwh; }).slice(0, 10);
    $('events-table').querySelector('tbody').innerHTML = top.map(function (e) {
      var h = W.hourOf(e.startMs), inPk = h >= inp.peakStart && h < inp.peakEnd;
      return '<tr><td>' + ts(e.startMs) + '</td><td>' + Math.round(e.durMin) + ' min</td><td>' + e.peakKw.toFixed(2) + ' kW</td><td>' + e.energyKwh.toFixed(2) + ' kWh</td><td>' + W.labelEvent(e) + '</td><td>' + (inPk ? 'yes' : 'no') + '</td></tr>';
    }).join('');

    var p = W.paramsFor(s.stepMin);
    $('how').innerHTML =
      '<ol>' +
      '<li><b>Reading:</b> timestamps are treated as local wall-clock time. Energy per interval (kWh) is converted to average kW; missing readings are ignored, never counted as zero.</li>' +
      '<li><b>Baseload:</b> for each night, the lowest hourly average between 00:00 and 06:00. The estimate is the median of those nightly minimums (' + a.baseload.nights + ' nights here), so one night with the oven on does not distort it. Yearly kWh = watts x 8760 h.</li>' +
      '<li><b>Large-load runs:</b> detector "' + p.mode + '" with a ' + p.onKw + ' kW threshold, tuned for ' + s.stepMin + '-minute data. ' + (p.mode === 'edge' ? 'A run starts at a rise of at least that size over the level just before it and lasts while power stays above half of the rise.' : 'The slowly changing background (10th percentile of each 6 hour block) is subtracted; a run is where the excess stays above the threshold.') + ' Only your total is used, so runs are guesses at appliances. In our tests on one house the detector was right about 6 in 10 times (see README for the measured numbers).</li>' +
      '<li><b>Shift to off-peak:</b> runs of 15 minutes or more that start inside the peak window. Energy moved = their energy above the background x (share you would move) x (365 / days of data). Dollars = kWh x (peak price - off-peak price). CO2 = kWh x (peak factor - off-peak factor); with one factor for the whole day this is zero, because annual-average grid factors do not vary by hour.</li>' +
      '<li><b>Cut baseload:</b> kWh = watts / 1000 x 8760; dollars = kWh x price; CO2 = kWh x grid factor.</li>' +
      '<li><b>Defaults:</b> price $' + inp.price + '/kWh is a placeholder. Grid factor ' + inp.ef + ' kg CO2/kWh = eGRID2022 US average 823.1 lb/MWh (as stated in this project; check EPA for the current value). Set your own, especially outside the US.</li>' +
      '</ol>';
  }

  $('btn-sample').addEventListener('click', function () { load(window.WATTWATCH_SAMPLE, 'bundled sample (UCI house, France, 15-min)'); });
  $('file').addEventListener('change', function (ev) {
    var f = ev.target.files[0]; if (!f) return;
    setStatus('Reading ' + f.name + ' ...');
    var r = new FileReader();
    r.onload = function () { load(String(r.result), f.name); };
    r.onerror = function () { setStatus('Could not read the file.', true); };
    r.readAsText(f);
  });
  $('unit').addEventListener('change', function () { /* reload requires the file again; re-parse sample only */ if (state.name.indexOf('bundled') === 0) load(window.WATTWATCH_SAMPLE, state.name); });
  ['in-price', 'in-peakPrice', 'in-offpeakPrice', 'in-ef', 'in-peakStart', 'in-peakEnd', 'in-cutW', 'in-shift', 'in-efPeak', 'in-efOff'].forEach(function (id) { $(id).addEventListener('input', render); });
})();
