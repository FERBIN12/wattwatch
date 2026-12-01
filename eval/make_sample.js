// Builds sample/ files from the UCI download: 8 weeks (2008-01-07..2008-03-02), 2008 is not used by dev/held-out.
const fs = require('fs'), path = require('path');
const W = require('../src/wattwatch.js');
const root = path.join(__dirname, '..');
const all = W.parseUCI(fs.readFileSync(path.join(root, 'data/raw/household_power_consumption.txt'), 'utf8'));
const part = W.slice(all, Date.UTC(2008, 0, 7), Date.UTC(2008, 2, 3));
const s15 = W.resample(part, 15), s60 = W.resample(part, 60);
fs.mkdirSync(path.join(root, 'sample'), { recursive: true });
fs.writeFileSync(path.join(root, 'sample/uci_sample_15min.csv'), W.toCSV(s15, 'kWh'));
fs.writeFileSync(path.join(root, 'sample/uci_sample_60min.csv'), W.toCSV(s60, 'kWh'));
fs.writeFileSync(path.join(root, 'sample/sample_data.js'),
  '// Bundled sample: 8 weeks of the UCI household (France), 15-min kWh. CC BY 4.0, Hebrail & Berard.\nwindow.WATTWATCH_SAMPLE = ' + JSON.stringify(W.toCSV(s15, 'kWh')) + ';\n');
console.log(s15.n, s60.n);
