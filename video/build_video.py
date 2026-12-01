"""Compose the WattWatch demo: problem card + captioned live recording (waits cut) + closing card.
Usage: build_video.py RECDIR OUTDIR  (RECDIR has raw.webm, captions.json, cuts.json from record_demo.py).
1440x900 (810 px recording + 90 px caption band), captions burned in, silent audio track."""
import json, os, subprocess, sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

rec, d = Path(sys.argv[1]), Path(sys.argv[2]); d.mkdir(parents=True, exist_ok=True)
W, H, VH = 1440, 900, 810
F = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"; FB = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"
BG, INK, ACC, OK, BAD, MUT = (24, 22, 18), (240, 234, 220), (242, 196, 48), (96, 196, 128), (236, 100, 90), (160, 152, 136)
f = lambda path, s: ImageFont.truetype(path, s)


def card(name, title, lines, size=31):
    im = Image.new("RGB", (W, H), BG); g = ImageDraw.Draw(im)
    g.rectangle((0, 0, W, 12), fill=ACC)
    g.text((100, 80), title, font=f(FB, 56), fill=ACC); y = 190
    for ln in lines:
        if not ln: y += 20; continue
        font, col = f(F, size), INK
        if ln[0] == "*": font, ln = f(FB, size), ln[1:]
        elif ln[0] == "!": font, col, ln = f(FB, size), BAD, ln[1:]
        elif ln[0] == "+": font, col, ln = f(FB, size), OK, ln[1:]
        elif ln[0] == "~": font, col, ln = f(F, size - 6), MUT, ln[1:]
        cur = ""
        for w in ln.split(" "):
            if cur and g.textlength(cur + " " + w, font=font) > W - 200:
                g.text((100, y), cur, font=font, fill=col); y += int(size * 1.45); cur = w
            else:
                cur = (cur + " " + w) if cur else w
        g.text((100, y), cur, font=font, fill=col); y += int(size * 1.6)
    im.save(d / f"{name}.png")


card("c0", "WattWatch", [
    "*Homes waste energy they cannot see: always-on standby loads run 24/7,",
    "and big appliance runs pile up at the grid's busiest evening hours.",
    "",
    "!Most utilities let you download your smart-meter data as a CSV,",
    "!but a spreadsheet of numbers tells nobody what to change.",
    "",
    "+WattWatch reads that file in your browser (nothing is uploaded) and turns it",
    "+into a ranked action list with kWh, dollars and kg CO2 per year.",
    "",
    "~Captions only, no voice. Everything after this card is the live site, recorded.",
], size=31)
card("c2", "Try it", [
    "*Live:  ferbin12.github.io/wattwatch",
    "*Code:  github.com/FERBIN12/wattwatch   (MIT license)",
    "",
    "Sample house: UCI Individual household electric power consumption (Hebrail & Berard, CC BY 4.0).",
    "Held-out 2009, 1-min data: appliance-run F1 0.82 vs 0.70 fixed threshold; at 15/60 min only a tie or worse.",
    "Sample house: cutting 70 W of standby = 613 kWh, $104, 229 kg CO2 per year (US grid factor).",
    "",
    "*Built with Claude Code (AI coding agent), directed by Ferbin Richard.",
    "",
    "~Green Shift Hacks, Dec 2026. Captions only, no voice.",
], size=27)

# captions: fix wording, then remap times across the cuts
caps = json.load(open(rec / "captions.json")); cuts = json.load(open(rec / "cuts.json"))
FIX = {"Download finished in": None}
for c in caps:
    t = c[2].replace("..", ".").replace("Results appear in under a second. ", "Results. ")
    c[2] = t


def remap(t):
    shift = 0
    for a, b in cuts:
        if t >= b: shift += b - a
        elif t > a: return a - shift
    return t - shift


def ts(s): return f"{int(s // 3600)}:{int(s % 3600 // 60):02d}:{s % 60:05.2f}"


ass = ["[Script Info]", f"PlayResX: {W}", f"PlayResY: {H}", "WrapStyle: 0", "", "[V4+ Styles]",
       "Format: Name, Fontname, Fontsize, PrimaryColour, OutlineColour, BackColour, Bold, Alignment, MarginL, MarginR, MarginV, BorderStyle, Outline, Shadow",
       "Style: C,DejaVu Sans,25,&H00FFFFFF,&H00000000,&H00000000,0,2,30,30,12,1,0,0", "", "[Events]",
       "Format: Layer, Start, End, Style, Text"]
ass += [f"Dialogue: 0,{ts(remap(a))},{ts(remap(b))},C,{t.replace(chr(10), ' ')}" for a, b, t in caps]
(d / "caps.ass").write_text("\n".join(ass) + "\n")
json.dump(caps, open(d / "captions_final.json", "w"), indent=1)

heavy = os.path.expanduser("~/bin/heavy")
run = lambda *a: subprocess.run(([heavy] if os.path.exists(heavy) else []) + ["ffmpeg", "-v", "error", "-y", *a], check=True)
enc = ["-c:v", "libx264", "-pix_fmt", "yuv420p", "-r", "30", "-crf", "20"]
for c, sec in (("c0", 10), ("c2", 10)):
    run("-loop", "1", "-t", str(sec), "-i", str(d / f"{c}.png"), "-vf", "fade=in:0:12", *enc, str(d / f"{c}.mp4"))
# keep intervals = complement of cuts
keep, last = [], 0.0
for a, b in cuts: keep.append((last, a)); last = b
keep.append((last, None))
parts = []
for i, (a, b) in enumerate(keep):
    tr = f"trim=start={a}" + (f":end={b}" if b is not None else "")
    parts.append(f"[0:v]{tr},setpts=PTS-STARTPTS[v{i}]")
fc = ";".join(parts) + ";" + "".join(f"[v{i}]" for i in range(len(keep))) + f"concat=n={len(keep)}:v=1:a=0,fps=30,scale={W}:{VH},pad={W}:{H}:0:0:color=0x181612,ass={d / 'caps.ass'}[out]"
run("-i", str(rec / "raw.webm"), "-filter_complex", fc, "-map", "[out]", *enc, str(d / "live.mp4"))
(d / "list.txt").write_text("".join(f"file '{n}.mp4'\n" for n in ("c0", "live", "c2")))
run("-f", "concat", "-safe", "0", "-i", str(d / "list.txt"), "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
    "-shortest", *enc, "-c:a", "aac", "-movflags", "+faststart", str(d / "wattwatch_demo.mp4"))
print("ok", d / "wattwatch_demo.mp4")
