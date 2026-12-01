# WattWatch

## Inspiration
Most people can download their electricity data but nothing tells them what to do with it. We wanted a tool that turns a plain utility CSV into a short, measured list of actions, without sending private data anywhere.

## What it does
WattWatch reads a smart-meter CSV (kWh or kW, 60 minutes or finer, or the UCI household format) and shows: your always-on baseload, an hour-by-weekday heatmap, your share of energy used in the peak window, and large-load runs detected from the total. It then prices two scenarios in kWh, dollars and kg CO2 per year: cut standby by X watts, and move peak-hour runs to off-peak. Prices and the grid emission factor are editable. Everything runs in the browser.

On the bundled sample house (8 winter weeks, France): baseload 285 W, 22% of its use; a 70 W cut is 613 kWh a year (229 kg CO2 at the US-average factor 0.373, which is not the right factor for France, shown only as an illustration).

## Intended users
Renters and homeowners who can download a CSV from their utility portal or Green Button, and student housing groups comparing houses. No account, no hardware, and the data stays on the device.

## Expected environmental benefit
The always-on load is the easiest saving: it runs every hour of the year. On the one sample house, cutting 70 W of standby is 613 kWh a year, which is 229 kg CO2 at the US-average grid factor (eGRID2022, 0.373 kg/kWh). That is one house, not a promise; each user sees their own number. Shifting peak-hour runs mainly helps the grid at its busiest time; WattWatch shows no CO2 saving for it unless the user enters separate peak and off-peak emission factors, because one annual-average factor makes the two equal.

## Links
- Live app: https://ferbin12.github.io/wattwatch/
- Source code (MIT): https://github.com/FERBIN12/wattwatch
- Demo video: https://youtu.be/kEFlFydqvFs

## How we built it
Plain HTML, CSS and JavaScript with hand-written SVG charts and no libraries. One analysis module is shared by the browser and a Node evaluation script, so the evaluated code is the shipped code. We tested it with 36 unit tests (parsers, DST and irregular timestamps, unit handling, baseload, event detection, scenario math) and evaluated the event detector against sub-meter ground truth from the UCI dataset (Hebrail & Berard, CC BY 4.0): tuned on 2007, evaluated once on 2009.

## Challenges we ran into
Honest evaluation was the hard part. Our first truth set included a water heater that cycles about 30% of the time, which made almost any detector look great, so we added a stricter discrete-appliance task and report both. On the realistic 15 and 60 minute data a tuned fixed threshold is about as good as our detector: held-out F1 at 15 min is 0.709 vs 0.702, and at 60 min the naive threshold is ahead (0.685 vs 0.667). Only at 1-minute data does our step-edge detector clearly win (0.822 vs 0.702). We report this as it is.

## Accomplishments that we're proud of
A private, installation-free tool with a reproducible evaluation: precision 0.71 and recall 0.97 at 1 minute, F1 0.67 even on hourly data (held-out year, appliance task), a baseload estimate that matches its sub-meter lower bound (0.301 vs 0.285 kW), and a held-out run the evaluation script refuses to repeat.

## What we learned
Choose the ground truth before the model, check whether a metric is trivially high, and compare against a baseline that was tuned as carefully as your own method. Coarse utility data hides short appliance cycles, which limits what can be claimed from it.

## What's next
Evaluate on more houses, add hourly or marginal emission factors so shifting loads can show real CO2 benefit, add seasonal correction for short files, and read common utility export formats directly.

## Tools used
HTML, CSS, JavaScript (SVG), Node.js test runner, Playwright (screenshots), Claude Code.

## Limitations
Detection uses only the whole-house total and cannot name appliances (precision about 0.6 to 0.7); results come from one house in France; annualising a few weeks ignores seasons; default prices are placeholders and the emission factor is an annual average; not an energy audit.

## Credits
UCI Individual household electric power consumption (Hebrail & Berard, 2006), https://doi.org/10.24432/C58K54, CC BY 4.0. US EPA eGRID2022 average emission factor (823.1 lb/MWh = 0.373 kg/kWh, value as given for this project, not re-verified during the build). No third-party code libraries.

## AI disclosure
Built with Claude Code (an AI coding agent) directed by Ferbin Richard, who chose the idea and reviewed the results.
