"""PageSpeed Insights (https://pagespeed.web.dev) on pages of one of the two sites.

    uv run --with playwright python -I scripts/measure_pagespeed.py https://viewers.benchmarks.law v/docxodus,r/docxodus 3 --out results/lighthouse.json
    uv run --with playwright python -I scripts/measure_pagespeed.py https://editors.benchmarks.law e/superdoc,e/plate 3 --out docs/lighthouse/latest.json
    ... v/docxodus,r/docxodus 3 --query "src=<docx url>" --label lorem-500 --out results/lighthouse.json   (the same pages on another document)
    ... e/superdoc 3 --query "open=lorem-500.docx" --label lorem-500 --out docs/lighthouse/latest.json     (an editor opening a Menu sample)

Google runs Lighthouse on its own machines, once emulating a phone (slow 4G,
4x CPU slowdown) and once a desktop, so the figures do not depend on the
computer that asks. The keyless API has a shared daily quota that is usually
spent, so this opens the site itself in the installed Chrome and reads the
Lighthouse result it loads. Up to PSI_PARALLEL (default 4) analyses at a time.
Each page is analysed RUNS times; every figure kept is the median. PageSpeed
answers a request made soon after another for the same address with the same
analysis: such a copy is recognised by the time Lighthouse made it, asked for
again after a pause, and never counted twice.

What Lighthouse measures is the page LOAD. A viewer page (`/v/`) loads its
document by itself; an editor page (`/e/`) opens on a blank document.

Per page and form factor: the four category scores (0-100), First Contentful
Paint, Largest Contentful Paint, Total Blocking Time, Cumulative Layout
Shift, Speed Index.
"""
import asyncio, datetime, json, os, sys, urllib.parse

from playwright.async_api import async_playwright

# These scripts are run with `python -I`, which leaves the script's folder off the import path.
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from measure_lib import chrome_args, merge_pagespeed, page_entry, page_list, pagespeed_args, remember_analyses, repeated_analysis, still_repeated, summarize, psi_refusal, with_kept

# Parsed before any browser starts.
ARGS = pagespeed_args(sys.argv[1:])
BASE = ARGS.base.rstrip("/")
PAGES = page_list(ARGS.pages)
RUNS = ARGS.runs
OUT = ARGS.out
# --query "src=<url>" is appended to every page; with --label NAME the medians go under docs.NAME
# (the same pages opening another document) and the default table is left alone.
QUERY = ARGS.query
LABEL = ARGS.label
PARALLEL = int(os.environ.get("PSI_PARALLEL", "4"))
LIMIT_S = 240
# How long to wait before asking PageSpeed again for a page it answered from its cache.
REPEAT_PAUSE_S = int(os.environ.get("PSI_REPEAT_PAUSE_S", "45"))


def reports(text: str) -> list[dict]:
    """The Lighthouse results inside one of the site's batchexecute answers."""
    found: list[dict] = []

    def walk(x):
        if isinstance(x, str):
            if "lighthouseVersion" in x[:20000] or x[:1] in "[{":
                try:
                    walk(json.loads(x))
                except ValueError:
                    pass
        elif isinstance(x, dict):
            if "lighthouseVersion" in x and "categories" in x:
                found.append(x)
            else:
                for v in x.values():
                    walk(v)
        elif isinstance(x, list):
            for v in x:
                walk(v)

    for line in text.splitlines():
        if line.startswith("[["):
            walk(line)
    return found


def address(page_path: str) -> str:
    """The page to analyse. A server render is asked for live: the samples are otherwise answered from renders made in advance."""
    query = "&".join(q for q in (QUERY, "live=1" if page_path.startswith("r/") else "") if q)
    return f"{BASE}/{page_path}" + (f"?{query}" if query else "")


async def one(browser, page_path: str) -> dict:
    out: dict = {"page": page_path}
    got: dict[str, dict] = {}
    ctx = None

    async def body(r):
        if "batchexecute" not in r.url:
            return
        try:
            for l in reports(await r.text()):
                got[l.get("configSettings", {}).get("formFactor", "?")] = summarize(l)
        except Exception:
            pass

    try:
        # Inside the handler: a Chrome that died between jobs fails here, and that must be this
        # job's error record, not an exception that loses every finished job's results.
        ctx = await browser.new_context(viewport={"width": 1300, "height": 900}, locale="en-US")
        page = await ctx.new_page()
        page.on("response", lambda r: asyncio.ensure_future(body(r)))
        await page.goto("https://pagespeed.web.dev/analysis?url=" + urllib.parse.quote(address(page_path), safe=""), timeout=60000)
        refused = seen = None
        for i in range(LIMIT_S):
            await page.wait_for_timeout(1000)
            if "mobile" in got and "desktop" in got:
                break
            if i % 5 == 4 and not got:
                try:
                    now = psi_refusal(await asyncio.wait_for(page.inner_text("body"), 10))
                except Exception:
                    now = None
                # Believed only when two checks five seconds apart both show it: a message that
                # PageSpeed shows and then replaces with a result must not end the wait.
                if now and seen:
                    refused = now
                    break
                seen = now
        if refused and not ("mobile" in got and "desktop" in got):
            out["error"] = refused  # also the reason for a form factor that is missing
        elif not got:
            out["error"] = f"PageSpeed gave no result within {LIMIT_S} s: the page never finished loading for it"
        out.update(got)
    except Exception as e:
        out["error"] = f"{type(e).__name__}: {e}"[:200]
    finally:
        if ctx:
            try:
                # Bounded: a context that never closes would hold this job, and with it the whole run.
                await asyncio.wait_for(ctx.close(), 20)
            except Exception as e:
                # The browser is gone or stuck; the other jobs go on. Kept in the raw file: a context
                # that would not close explains a later job that found no browser.
                out["cleanupError"] = f"{type(e).__name__}: {e}"[:200]
    return out


async def main():
    raw: list[dict] = []
    sem = asyncio.Semaphore(PARALLEL)
    async with async_playwright() as pw:
        browser = await pw.chromium.launch(channel="chrome", headless=False, args=chrome_args())

        seen: dict = {}  # (page, form factor) → the times of the analyses already counted

        async def job(p):
            async with sem:
                # PageSpeed answers a request made soon after another with the same analysis
                # (measure_lib.repeated_analysis). Asked again after a pause, up to three times; a
                # form factor that came fresh in any attempt is kept (still_repeated), and one that
                # is still a copy at the end is left out of this analysis and said so. Only what is
                # published is remembered as counted.
                kept: dict = {}
                missing: list[str] = []
                for attempt in range(4):
                    x = await one(browser, p)
                    missing = still_repeated(kept, x, repeated_analysis(x, seen, remember=False), missing)
                    if not missing or attempt == 3:
                        break
                    print(json.dumps({"page": p, "repeat": missing, "attempt": attempt + 1}), file=sys.stderr, flush=True)
                    await asyncio.sleep(REPEAT_PAUSE_S)
                x = with_kept(x, kept, missing)
                remember_analyses(x, seen)
                raw.append(x)
                print(json.dumps(x), file=sys.stderr, flush=True)

        for _ in range(RUNS):  # one run of every page, then the next: the runs of a page are spread in time
            await asyncio.gather(*(job(p) for p in PAGES))
        await browser.close()
    try:
        result = json.load(open(OUT)) if OUT else {}
    except (OSError, ValueError):
        result = {}
    version = next((x[f]["version"] for x in raw for f in ("desktop", "mobile") if f in x and x[f].get("version")), "")
    meta = {
        "measuredAt": datetime.date.today().isoformat(),
        "environment": f"PageSpeed Insights (pagespeed.web.dev), Lighthouse {version} on Google's servers, {RUNS} analyses per page and form factor, median of those that gave a result",
        "base": BASE,
    }
    # A rejected report has no numbers (summarize), each form factor has its own error (page_entry),
    # and a --label run is dated on its own, not under the default table's date (merge_pagespeed).
    entries = {p: page_entry([x for x in raw if x["page"] == p], LIMIT_S) for p in PAGES}
    merge_pagespeed(result, entries, LABEL, meta)
    if ARGS.raw:
        # Every analysis, beside the medians: a page whose analyses disagree can be read run by run.
        os.makedirs(os.path.dirname(ARGS.raw) or ".", exist_ok=True)
        with open(ARGS.raw, "w") as f:
            f.write(json.dumps({**meta, "query": QUERY, "raw": raw}, indent=1) + "\n")
    text = json.dumps(result, indent=1) + "\n"
    if OUT:
        os.makedirs(os.path.dirname(OUT) or ".", exist_ok=True)
        open(OUT, "w").write(text)
    else:
        print(text)


asyncio.run(main())
