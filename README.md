# WattWatch

**Turn a home's smart-meter CSV into a measured energy-saving action list, computed entirely in your browser.**

Built for Green Shift Hacks (judged on environmental impact). Static HTML/CSS/JS, no build step, no server, no upload.

![WattWatch dashboard](docs/img/dashboard_sample_top.png)

## AI disclosure

Built with Claude Code (an AI coding agent) directed by Ferbin Richard, who chose the idea and reviewed the results. The code, tests, evaluation and this text were written by the agent during the event; every number below comes from a real run whose JSON output is in `docs/runs/`.

## Problem

Most households can download their interval electricity data (utility portal, Green Button) but nothing turns it into "do this, save that". Generic tips ("unplug things") do not say whether your house has a standby problem or whether your big loads run at the grid's busiest hours.

## Intended users

Renters and homeowners with a utility CSV download, and student housing groups comparing houses. No account, no hardware, and the data stays on the device.

## What it does

1. **Import** a CSV (`timestamp,kWh` or `timestamp,kW`, any interval of 60 minutes or finer, Green Button style split date/time columns, W/Wh headers) or the UCI household file (semicolon format, `?` missing values).
2. **Analyse**: always-on baseload, hour x weekday heatmap, peak-window share, detection of large-load runs from the total signal only.
3. **Scenarios**: "cut standby by X W" and "move peak-hour runs to off-peak", each in kWh, dollars and kg CO2 per year, with price and grid emission factor as editable inputs.
4. **Explain**: plain-language action cards and a "How this was computed" panel.

Accessibility: native form controls, labelled inputs, visible focus, skip link, text alternatives and a table view for the heatmap, high-contrast single-hue palette.

## Setup

```
git clone <this repo> && cd greenshift-wattwatch
python3 -m http.server 8000     # then open http://localhost:8000  (or just open index.html)
npm test                        # 36 unit tests, Node 20+, no dependencies
```

Click "Use the bundled sample" or choose your own CSV.

## How it works

One module, `src/wattwatch.js`, is used by both the browser and the Node evaluation script, so the code that was evaluated is the code you run.

* **Baseload**: per night, the lowest hourly mean between 00:00 and 06:00; the estimate is the median over nights. Hourly means make it independent of the file's interval.
* **Large-load runs** (two detectors, plus a naive comparison):
  * *step-edge*: a run starts at a rise of at least `onKw` above the median of the previous 3 slots and lasts while power stays above half the rise. A constant background (heater already on) is not counted.
  * *baseline-excess*: subtract a slowly varying background (10th percentile per 6 h block); a run is where the excess stays above `onKw`.
  * *naive fixed threshold* (comparison only): total power above a fixed kW.
  * The product uses, per interval, whichever of the first two had the best F1 on the dev year: step-edge at 1 min, baseline-excess at 15 min, step-edge at 60 min.
* **Scenario math**: cut: kWh = W/1000 x 8760, $ = kWh x price, CO2 = kWh x factor. Shift: energy above background of runs of 15 min or more that start in the peak window, scaled by 365/days of data; $ = kWh x (peak - off-peak price); CO2 = kWh x (peak - off-peak factor). With one factor for the whole day the shift CO2 is zero, by design: annual-average grid factors do not vary by hour, and we did not invent hourly ones.
* **Defaults**: price $0.17/kWh is a placeholder, and the peak $0.30 / off-peak $0.12 pair is illustrative (not a real tariff). Grid factor 0.373 kg CO2/kWh is the EPA eGRID2022 US average, 823.1 lb/MWh (value as given for this project; we did not re-verify it against the EPA file during the build, so check EPA for the current figure). The UCI sample house is in France, so set your own factor.

## Evaluation (real runs, ground truth from sub-meters)

Data: UCI Individual household electric power consumption, 1-minute, Dec 2006 to Nov 2010. The detector sees **only the total** (`Global_active_power`), resampled by mean to 1, 15 or 60 minutes. Ground truth comes from the three sub-meters (kitchen, laundry room, water heater + AC).

* **Truth**: a large-load episode is a sub-meter at or above 0.9 kW, gaps of up to 3 min merged, length 3 min or more.
* **Matching**: a detected run is a true positive if it overlaps a truth episode widened by 5 minutes on each side. Precision = matched detections / detections. Recall = matched truth episodes / truth episodes.
* **Two tasks**, fixed before the held-out run. *Discrete appliances* = kitchen + laundry sub-meters (what the shift card needs; **primary**). *All large loads* adds sub-meter 3, whose thermostat-cycling water heater and AC are on about 30% of the time, so almost any detection overlaps something (truth covers 39% of time vs 8 to 10% for the primary task); its numbers are inflated and shown only for completeness.
* **Dev** = 2007 (the only year used for tuning the `onKw` threshold, per detector and interval, by grid search on F1). **Held-out** = 2009, run once with frozen parameters (`eval/run_eval.js` refuses to overwrite `heldout.json`).

Primary task, discrete appliances, **held-out 2009** (1,335 truth episodes):

| Input interval | Detector | Precision | Recall | F1 |
|---|---|---|---|---|
| 1 min | **WattWatch (step-edge)** | 0.711 | 0.974 | **0.822** |
| 1 min | naive fixed threshold | 0.603 | 0.840 | 0.702 |
| 15 min | **WattWatch (baseline-excess)** | 0.599 | 0.868 | **0.709** |
| 15 min | naive fixed threshold | 0.579 | 0.890 | 0.702 |
| 60 min | **WattWatch (step-edge)** | 0.578 | 0.790 | 0.667 |
| 60 min | naive fixed threshold | 0.559 | 0.885 | **0.685** |

Same task, **dev 2007** (1,592 truth episodes): 1 min F1 0.777 (WattWatch) vs 0.710 (naive); 15 min 0.750 vs 0.741; 60 min 0.736 vs 0.760. The all-large-loads task and per-sub-meter recall are in `docs/runs/dev.json` and `docs/runs/heldout.json`; the tuning grid is `docs/runs/tuning.json`.

**Honest reading**
* At minute resolution the step-edge detector clearly beats a tuned fixed threshold (held-out F1 0.82 vs 0.70).
* At the 15 and 60 minute resolutions utilities actually provide, **it does not meaningfully beat** a tuned fixed threshold (15 min: a tie; 60 min: the naive threshold is ahead on both dev and held-out). Precision is about 0.6, so roughly 4 in 10 flagged runs are not kitchen/laundry appliances. Some of those are real large loads we cannot see in the ground truth (unmetered heating, lighting), which count as false positives here.
* Absolute accuracy drops from F1 0.82 to 0.67 as the data gets coarser. The event cards are estimates, not appliance identification, and are worded that way.
* The fixed-threshold comparison was given its own dev-tuned threshold per interval, so the comparison is fair, but it also means "a good fixed threshold" is a hard baseline for this one house.
* One house in France, four years: results may not transfer to other homes.

**Baseload sanity check** (a check, not ground truth; `baseload_check` in the run files). Held-out 2009: WattWatch baseload 0.301 kW (362 nights). The unmetered remainder (total minus the 3 sub-meters) overnight is 0.250 kW, and the sum of per-component nightly minima, which is a lower bound on the true floor, is 0.285 kW. The estimate sits just above that lower bound, as it should. Dev 2007: 0.267 kW against a lower bound of 0.259 kW. The minute-level 5th percentile of the total is lower (0.214 and 0.228 kW), because hourly means include the fridge cycling; our number is the hourly floor, by design.

Reproduce: place `household_power_consumption.txt` (from the UCI zip) in `data/raw/`, then `node eval/run_eval.js tune` (dev) and, once, `node eval/run_eval.js heldout`. `node eval/make_sample.js` rebuilds `sample/`.

## Expected environmental benefit (one house, not a promise)

For the bundled sample house (8 winter weeks in France, scaled to a year, so seasonal bias applies):

* Baseload 285 W is 22% of its use. Cutting 70 W (the default 25% test) is 613 kWh/year, which is 229 kg CO2 at the US-average factor 0.373 (a French grid is much cleaner, so use your own factor) and $104 at the placeholder $0.17/kWh.
* The shift card finds 74 peak-hour runs of 15 min or more in those 8 weeks (about 1,760 kWh/year moved off 16:00 to 21:00 if all were moved). That is a load-shifting benefit: dollars appear only with a time-of-use tariff, and CO2 only with an off-peak factor you supply. We make no CO2 claim for it by default.

These are what the tool computes for that file. Your savings depend on your house, rates and grid.

## Limitations

* Detection uses only the whole-house total: it cannot name appliances. Precision is about 0.6 to 0.7 on the evaluated house.
* Annualising a few weeks ignores seasons.
* Naive wall-clock time: daylight-saving days have a missing or duplicated hour (missing intervals are ignored, duplicates are summed for kWh files and averaged for kW files).
* Intervals longer than 60 minutes are rejected; negative values (solar export) are set to 0.
* Prices and the peak/off-peak pair are placeholders; the emission factor is an annual average and no hourly or marginal factors are included.
* Evaluated on one house only (UCI, France, 2007 and 2009).
* Not an energy audit.

## Repository layout

```
index.html, css/, js/        dashboard (own SVG charts, no libraries)
src/wattwatch.js             analysis core (browser + Node)
test/                        node --test unit tests
eval/                        run_eval.js (tune / heldout), make_sample.js
sample/                      8-week UCI sample (CSV + embedded JS)
docs/runs/                   real evaluation outputs (JSON), docs/img/ screenshots
PLAN.md, STATE.md, video/    hackathon plan, status, Devpost story
```

## Credits

* Dataset: Hebrail, G. & Berard, A. (2006). *Individual household electric power consumption.* UCI Machine Learning Repository. https://doi.org/10.24432/C58K54. CC BY 4.0. The bundled sample is a resampled 8-week excerpt (15-minute kWh). The full file is not redistributed here.
* Emission factor: US EPA eGRID (2022 US average, as noted above).
* No third-party code libraries; charts are hand-written SVG.

## License

MIT, copyright 2026 Ferbin Richard. See `LICENSE`.
