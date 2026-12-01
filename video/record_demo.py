"""Record the REAL live WattWatch site (Playwright video) + caption timings.
Usage: record_demo.py URL OUTDIR CSV60 -> OUTDIR/raw.webm, captions.json, cuts.json, live.json, shot*.png
Headless Chromium, muted. Numbers in captions are read from the page."""
import json, sys, time
from pathlib import Path
from playwright.sync_api import sync_playwright
url, out, csv60 = sys.argv[1], Path(sys.argv[2]), sys.argv[3]; out.mkdir(parents=True, exist_ok=True)
REPO = "https://github.com/FERBIN12/wattwatch"
caps, live = [], {}; t0 = None
now = lambda: time.monotonic() - t0
def cap(text):
    if caps and caps[-1][1] is None: caps[-1][1] = now()
    caps.append([now(), None, text])
def to(pg, sel, off=70):
    pg.evaluate(f"window.scrollTo({{top: document.querySelector({json.dumps(sel)}).getBoundingClientRect().top + scrollY - {off}, behavior: 'smooth'}})"); pg.wait_for_timeout(1000)
def to_loc(pg, loc, off=70):
    loc.evaluate(f"(e) => window.scrollTo({{top: e.getBoundingClientRect().top + scrollY - {off}, behavior: 'smooth'}})"); pg.wait_for_timeout(1000)
txt = lambda pg, s: " ".join(pg.inner_text(s).split())
with sync_playwright() as p:
    br = p.chromium.launch(headless=True, args=["--mute-audio"])
    ctx = br.new_context(viewport={"width": 1440, "height": 810}, record_video_dir=str(out), record_video_size={"width": 1440, "height": 810})
    pg = ctx.new_page(); errs = []; pg.on("pageerror", lambda e: errs.append(str(e)))
    t0 = time.monotonic()
    pg.goto(url, wait_until="networkidle")
    cap("WattWatch, the live site on GitHub Pages. It reads a smart-meter CSV and turns it into an energy-saving action list. Nothing is uploaded.")
    pg.wait_for_timeout(6500); pg.screenshot(path=str(out / "shot1.png"))
    cap("Click \"Use the bundled sample\": 8 winter weeks of one real house (UCI dataset, France) at 15-minute intervals, like a utility download.")
    pg.wait_for_timeout(3500); pg.click("#btn-sample"); pg.wait_for_timeout(1500)
    live["status"] = txt(pg, "#status")
    to(pg, "#h-results", 10)
    live["kpis"] = txt(pg, "#kpis")
    cap("Results appear in under a second. Top row: yearly use, always-on baseload, peak-hour share, all scaled from the 56 days in the file.")
    pg.wait_for_timeout(8000); pg.screenshot(path=str(out / "shot2.png"))
    to(pg, "#cards", 20)
    live["cards"] = txt(pg, "#cards")
    cap("Actions ranked by what was measured: each card gives kWh, dollars and kg CO2 per year, using the price and grid factor typed above.")
    pg.wait_for_timeout(9000); pg.screenshot(path=str(out / "shot3.png"))
    to(pg, "#h-inputs", 10)
    cap("Change an input and everything recomputes. Standby cut to test: 150 W instead of the default (25% of baseload).")
    pg.wait_for_timeout(2500); pg.fill("#in-cutW", "150"); pg.dispatch_event("#in-cutW", "input"); pg.dispatch_event("#in-cutW", "change"); pg.wait_for_timeout(1500)
    to(pg, "#cards", 20); live["cards150"] = txt(pg, "#cards")
    pg.wait_for_timeout(6000); pg.screenshot(path=str(out / "shot4.png"))
    to(pg, "#chart-heat", 60)
    cap("Heatmap of average power by hour and weekday: the dark night band is the always-on load; evening peaks are cooking and laundry.")
    pg.wait_for_timeout(8000); pg.screenshot(path=str(out / "shot5.png"))
    to(pg, "#chart-events", 60)
    cap("Large appliance runs detected from the total meter signal only, with start time, length, peak kW and energy.")
    pg.wait_for_timeout(8000); pg.screenshot(path=str(out / "shot6.png"))
    to(pg, "#h-load", 10)
    cap("Now a coarser file: the same house resampled to 60-minute readings, loaded with \"Choose a CSV file\".")
    pg.wait_for_timeout(2500); pg.set_input_files("#file", csv60); pg.wait_for_timeout(2000)
    live["status60"] = txt(pg, "#status"); to(pg, "#h-results", 10); live["kpis60"] = txt(pg, "#kpis")
    pg.wait_for_timeout(7000); pg.screenshot(path=str(out / "shot7.png"))
    to(pg, "#how", 20)
    cap("\"How this was computed\" spells out every formula, so a result can be checked by hand.")
    pg.wait_for_timeout(8000)
    cap("The repo README documents a real evaluation, with ground truth from the house's sub-meters.")
    pg.goto(REPO, wait_until="domcontentloaded"); pg.wait_for_timeout(3000)
    art = pg.locator("article.markdown-body").first
    to_loc(pg, art.locator("h2", has_text="Evaluation").first, 80)
    pg.wait_for_timeout(4000)
    cap("Held-out year 2009, run once: at 1-minute data the detector scores F1 0.82 vs 0.70 for a fixed threshold. At 15 and 60 minutes it only ties or loses. We say so.")
    to_loc(pg, art.locator("table").first, 120); pg.wait_for_timeout(11000); pg.screenshot(path=str(out / "shot8.png"))
    to_loc(pg, art.locator("h2", has_text="Limitations").first, 80)
    cap("Limitations are listed too: placeholder prices, a winter sample scaled to a year, and a US grid factor that you should replace with your own.")
    pg.wait_for_timeout(9000)
    to_loc(pg, art.locator("h2", has_text="AI disclosure").first, 80)
    cap("AI disclosure: built with Claude Code (AI coding agent), directed by Ferbin Richard. UCI dataset credited (CC BY 4.0).")
    pg.wait_for_timeout(7000); caps[-1][1] = now()
    live["errors"] = errs
    vid = pg.video; pg.close(); ctx.close(); br.close(); Path(vid.path()).rename(out / "raw.webm")
json.dump(caps, open(out / "captions.json", "w"), indent=1); json.dump([], open(out / "cuts.json", "w"))
json.dump(live, open(out / "live.json", "w"), indent=1); print(json.dumps(live, indent=1)[:3000])
