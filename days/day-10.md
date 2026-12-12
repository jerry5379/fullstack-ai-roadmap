# Day 10 — Python for real work: requests, async, scraping, CLI (Typer)

> **Goal:** talk to the web from Python like a professional — timeouts, retries, concurrency with async, polite scraping — wrap it in a real CLI, and run it on a schedule in the cloud. · **Time:** ~5 hours · **You will ship:** a price-drop alert bot that runs every few hours on GitHub Actions cron and pings your phone

## Why this matters in the real world

Price trackers (Keepa, PriceHistory, BuyHatke) watch millions of Amazon and Flipkart listings. Quick-commerce
companies scrape competitors' prices; travel sites poll airline fares; ops teams run scripts that check
"is the payment gateway up?" every minute. All of them are the same small machine: **fetch → extract →
compare with last time → alert → save state → sleep → repeat**. Today you build that machine properly and
get your first taste of DevOps: code that runs on a schedule on someone else's computer, with secrets,
logs and failure alerts.

## Concepts, explained simply

### HTTP from Python: requests and httpx

`requests` is the classic, simple, synchronous HTTP library. `httpx` has a very similar API *plus* async
support and HTTP/2. Analogy: `requests` is a phone call — you wait on the line for each answer.
`httpx.AsyncClient` is WhatsApp — send ten messages, deal with replies as they arrive.

```python
import requests                                    # uv add requests
r = requests.get("https://dummyjson.com/products/1", timeout=10)
r.raise_for_status()                               # turn 4xx/5xx into an exception
print(r.json()["price"])                           # 9.99
```

**The engineer's version — four rules for every HTTP call:**
1. **Always set a timeout.** `requests` waits *forever* by default; one hung server freezes your job.
   httpx defaults to 5 seconds, but set it explicitly.
2. **Check the status.** `raise_for_status()` or check `r.status_code`; a 503 page is not a price.
3. **Reuse connections.** A `Session`/`Client` keeps TCP+TLS connections alive (Day 1's handshakes
   happen once, not per request).
4. **Retry only what's retryable**, with **exponential backoff**: network errors, 429 (Too Many
   Requests), 502/503/504. Never retry a 404 — it won't fix itself.

### Async: waiting for many things at once

Checking 20 product pages one by one at ~1 s each = 20 s, and your program spends 95% of that time
*waiting* for the network. Async lets one thread start all 20 requests and handle each reply when it
arrives. Analogy: a chef who puts rice on, then dal, then chai — not one who stares at the rice until
it's done.

```mermaid
gantt
    dateFormat  X
    axisFormat %s s
    section Sequential
    page 1 :0, 1
    page 2 :1, 2
    page 3 :2, 3
    section Async (gather)
    page 1 :0, 1
    page 2 :0, 1
    page 3 :0, 1
```

**The engineer's version:** `async def` defines a **coroutine**; `await` suspends it until the awaited
I/O is ready, handing control back to the **event loop** (`asyncio.run()` starts one), which runs
other coroutines meanwhile. `asyncio.gather(*coros)` runs many concurrently. This is *concurrency*, not
parallelism — still one thread, ideal for I/O-bound work (network, disk). CPU-bound work (image resizing,
number crunching) needs processes instead. Limit concurrency (`httpx.Limits(max_connections=5)` or an
`asyncio.Semaphore`) so you don't hammer a server. It's the same idea as JavaScript's event loop and
`Promise.all` from Day 6.

### Scraping: reading data out of HTML

When there's no API, you download the HTML and pick out the bits you need with **CSS selectors** (the
same selectors as Day 3): `p.price_color` = "the `<p>` with class `price_color`". BeautifulSoup parses
HTML into a tree you can search.

**The engineer's version — scrape responsibly:**
- **Prefer an official API** or feed. Scrapers break whenever the site's HTML changes.
- **Read the site's Terms of Service and `robots.txt`.** Many big e-commerce sites forbid automated
  access, actively block bots, and render prices with JavaScript (plain HTTP sees no price).
  Today we use **books.toscrape.com** (a site built for scraping practice) and **dummyjson.com** (a demo
  API). For a real product, look for an affiliate/product API or the store's own price alerts.
- **Be polite:** identify yourself in `User-Agent`, limit concurrency, add delays, and cache.
- **Fail loudly when the layout changes:** "selector matched nothing" must be an error, not a silent ₹0.

### CLIs with Typer

Typer builds a command-line interface from your function signatures and type hints: parameters become
arguments/options, docstrings become help text, and wrong types are rejected with a clear message.

```python
from typing import Annotated
import typer
app = typer.Typer()

@app.command()
def check(dry_run: Annotated[bool, typer.Option(help="Don't alert or save")] = False) -> None:
    ...
```

`uv run main.py check --dry-run` and `uv run main.py --help` just work.

### Cron and GitHub Actions: code that runs while you sleep

**Cron** is the Unix way to say "run this at these times". Five fields: minute, hour, day-of-month,
month, day-of-week.

```
17 */6 * * *        → at minute 17 of every 6th hour (00:17, 06:17, 12:17, 18:17 UTC)
30 3 * * 1-5        → 03:30 UTC (09:00 IST) on weekdays
```

**GitHub Actions** gives you a fresh Linux VM on demand. A workflow file in `.github/workflows/` says
*when* (`on: schedule`) and *what* (steps). Facts that bite people:
- Schedules are in **UTC** by default (IST = UTC + 5:30).
- The shortest interval is **every 5 minutes**, and runs can be **delayed or dropped** under load —
  especially at the top of the hour, so pick an odd minute like `17`.
- Scheduled workflows run on the **default branch** only, and in public repos they are **disabled after
  60 days without repository activity** (re-enable in the Actions tab).
- The VM is thrown away after each run, so **state must be saved somewhere** — we commit `state.json`
  back to the repo.
- Secrets live in **Settings → Secrets and variables → Actions** and arrive as environment variables;
  GitHub masks them in logs.

```mermaid
flowchart LR
  C[cron 17 */6 * * *] --> R[GitHub runner VM]
  R --> F[checkout + uv sync]
  F --> B[uv run main.py check]
  B -->|price dropped| N[ntfy.sh -> phone]
  B --> S[commit state.json]
  S --> G[(repo)]
```

## Live example: build it with me

```bash
uv init --no-package price-bot && cd price-bot
uv add httpx beautifulsoup4 typer
```

`watchlist.json` — what to watch (one HTML page, one JSON API):

```json
[
  {
    "name": "A Light in the Attic (book)",
    "url": "https://books.toscrape.com/catalogue/a-light-in-the-attic_1000/index.html",
    "kind": "html",
    "selector": "p.price_color",
    "target": 40.0
  },
  {
    "name": "Essence Mascara (demo API)",
    "url": "https://dummyjson.com/products/1",
    "kind": "json",
    "selector": "price",
    "target": 12.0
  }
]
```

`main.py` (replace the generated one):

```python
"""price-bot: check product prices and alert when they drop.

Run:  uv run main.py check          (fetch all prices, alert, save state)
      uv run main.py check --dry-run
      uv run main.py list
      uv run main.py add "Name" URL --kind html --selector "p.price" --target 499
"""

from __future__ import annotations

import asyncio
import json
import os
import re
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated

import httpx
import typer
from bs4 import BeautifulSoup

app = typer.Typer(help="Watch product prices and alert on drops.", no_args_is_help=True)

WATCHLIST = Path("watchlist.json")  # what to watch (you edit this)
STATE = Path("state.json")  # what we saw last time (the bot edits this)
HEADERS = {"User-Agent": "price-bot/1.0 (student project; +https://github.com/YOUR_USER/price-bot)"}
RETRYABLE = {429, 500, 502, 503, 504}  # worth trying again; a 404 is not


@dataclass
class Item:
    name: str
    url: str
    kind: str  # "html" -> CSS selector, "json" -> dotted key path like "data.price"
    selector: str
    target: float | None = None  # alert when price <= target (optional)


@dataclass
class Result:
    item: Item
    price: float | None = None
    error: str | None = None


def load_watchlist() -> list[Item]:
    rows = json.loads(WATCHLIST.read_text(encoding="utf-8"))
    return [Item(**row) for row in rows]


def load_state() -> dict[str, dict]:
    if not STATE.exists():
        return {}
    return json.loads(STATE.read_text(encoding="utf-8"))


def save_json(path: Path, data: object) -> None:
    # Write to a temp file then rename: a crash mid-write never leaves half a file (Day 9).
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(path)


def parse_price(text: str) -> float:
    """'£51.77' -> 51.77, 'Rs. 1,299.00' -> 1299.0, '₹ 899' -> 899.0"""
    match = re.search(r"\d[\d,]*(?:\.\d+)?", text)        # first number, commas allowed
    if match is None:
        raise ValueError(f"no number in {text!r}")
    return float(match.group().replace(",", ""))


def extract_price(item: Item, body: str) -> float:
    if item.kind == "json":
        data = json.loads(body)
        for key in item.selector.split("."):  # walk "a.b.0.c"
            data = data[int(key)] if isinstance(data, list) else data[key]
        return float(data)
    soup = BeautifulSoup(body, "html.parser")
    node = soup.select_one(item.selector)
    if node is None:
        raise ValueError(f"selector {item.selector!r} matched nothing (page layout changed?)")
    return parse_price(node.get_text(strip=True))


async def fetch_price(client: httpx.AsyncClient, item: Item, retries: int = 3) -> Result:
    for attempt in range(1, retries + 1):
        try:
            response = await client.get(item.url)
            if response.status_code in RETRYABLE and attempt < retries:
                raise httpx.HTTPStatusError("retryable", request=response.request, response=response)
            response.raise_for_status()  # 4xx/5xx -> exception
            return Result(item, price=extract_price(item, response.text))
        except (httpx.TransportError, httpx.HTTPStatusError) as exc:
            if attempt == retries:
                return Result(item, error=f"{type(exc).__name__}: {exc}")
            await asyncio.sleep(2**attempt)  # back off: 2s, 4s, ...
        except (ValueError, KeyError, IndexError) as exc:
            return Result(item, error=f"parse error: {exc}")  # retrying won't fix this
    return Result(item, error="unreachable")


async def fetch_all(items: list[Item]) -> list[Result]:
    limits = httpx.Limits(max_connections=5)  # be polite: at most 5 at once
    async with httpx.AsyncClient(headers=HEADERS, timeout=15, follow_redirects=True, limits=limits) as client:
        return await asyncio.gather(*(fetch_price(client, it) for it in items))


def notify(message: str) -> None:
    """Send to ntfy.sh if NTFY_TOPIC is set, else just print."""
    topic = os.environ.get("NTFY_TOPIC")
    print(f"ALERT: {message}")
    if topic:
        httpx.post(f"https://ntfy.sh/{topic}", content=message.encode("utf-8"), timeout=10)


def decide(item: Item, price: float, previous: dict | None) -> str | None:
    """Pure function: given old + new data, return an alert message or None."""
    if previous is not None and price < previous["last"]:
        drop = previous["last"] - price
        return f"{item.name} dropped by {drop:.2f} to {price:.2f} -> {item.url}"
    if item.target is not None and price <= item.target and (previous is None or previous["last"] > item.target):
        return f"{item.name} is at {price:.2f} (target {item.target:.2f}) -> {item.url}"
    return None


@app.command()
def check(
    dry_run: Annotated[bool, typer.Option(help="Fetch and print, but do not alert or save.")] = False,
) -> None:
    """Fetch every price once, alert on drops, save state."""
    items = load_watchlist()
    state = load_state()
    results = asyncio.run(fetch_all(items))
    now = datetime.now(UTC).isoformat(timespec="seconds")
    failures = 0
    for r in results:
        if r.error:
            failures += 1
            typer.secho(f"FAIL  {r.item.name}: {r.error}", fg=typer.colors.RED, err=True)
            continue
        assert r.price is not None
        previous = state.get(r.item.url)
        typer.echo(f"OK    {r.item.name}: {r.price:.2f}")
        message = decide(r.item, r.price, previous)
        if message and not dry_run:
            notify(message)
        lowest = min(r.price, previous["lowest"]) if previous else r.price
        state[r.item.url] = {"name": r.item.name, "last": r.price, "lowest": lowest, "checked_at": now}
    if not dry_run:
        save_json(STATE, state)
    if failures == len(results):
        raise typer.Exit(code=1)  # everything failed: make the CI run go red


@app.command("list")
def list_items() -> None:
    """Show the watchlist with last-seen prices."""
    state = load_state()
    for item in load_watchlist():
        seen = state.get(item.url)
        last = f"{seen['last']:.2f}" if seen else "never checked"
        typer.echo(f"- {item.name}: last={last} target={item.target}")


@app.command()
def add(
    name: str,
    url: str,
    kind: Annotated[str, typer.Option(help="html or json")] = "html",
    selector: Annotated[str, typer.Option(help="CSS selector or dotted JSON path")] = "",
    target: Annotated[float | None, typer.Option(help="Alert at or below this price")] = None,
) -> None:
    """Add a product to the watchlist."""
    if kind not in {"html", "json"}:
        raise typer.BadParameter("kind must be 'html' or 'json'")
    items = load_watchlist() if WATCHLIST.exists() else []
    items.append(Item(name=name, url=url, kind=kind, selector=selector, target=target))
    save_json(WATCHLIST, [asdict(i) for i in items])
    typer.echo(f"Added {name}. Watching {len(items)} item(s).")


if __name__ == "__main__":
    app()
```

Run it:

```bash
uv run main.py check --dry-run
# OK    A Light in the Attic (book): 51.77
# OK    Essence Mascara (demo API): 9.99
uv run main.py check
# OK    A Light in the Attic (book): 51.77
# OK    Essence Mascara (demo API): 9.99
# ALERT: Essence Mascara (demo API) is at 9.99 (target 12.00) -> https://dummyjson.com/products/1
uv run main.py check          # second run: same prices, no alert (we only alert on change)
uv run main.py list
uv run main.py --help         # Typer-generated help with all three commands
```

Simulate a price drop: edit `state.json` and set `"last": 60.0` for the book, then run `check` again —
you get "dropped by 8.23". Simulate a layout change: set the selector to `p.cost` — you get a red
`FAIL ... matched nothing` line instead of a wrong price.

**Phone alerts with ntfy:** install the ntfy app (Android/iOS), subscribe to a long random topic name
(anyone who knows the topic can read it, so treat it like a password), then:

```bash
export NTFY_TOPIC="pricebot-$(openssl rand -hex 8)"   # note it down, subscribe to it in the app
uv run main.py check                                   # edit state.json first to force an alert
```

## Today's challenge

**Problem statement:** your friend runs a small online store and wants to know when a competitor or
supplier changes a price; you want to know when the course book you need gets cheaper. Checking manually
every day is boring and easy to forget. Build a bot that checks automatically, remembers history, and
only bothers you when something actually changed.

**Must have:**
- Watchlist of at least 4 items (HTML and JSON sources) from scraping-friendly sites/APIs.
- Async fetching with timeouts, limited concurrency, and retry with backoff on retryable errors only.
- Alerts only on a drop or on crossing the target; state saved atomically with last/lowest price.
- Typer CLI with `check`, `list`, `add`; non-zero exit code when everything fails.
- Runs on GitHub Actions every few hours; secret topic in Actions secrets; state committed back.

**Stretch goals:**
- Keep a price **history** (append to `history.csv`) and plot it with matplotlib in a weekly job.
- Respect `robots.txt` automatically with `urllib.robotparser` before fetching a URL.
- Send a weekly summary even with no drops, so silence never hides a broken bot.
- Open a GitHub issue automatically when a selector breaks (`gh issue create` in the workflow).
- Write `decide()` tests now; you'll wire them into CI on Day 14.

## Step-by-step plan

1. Fetch one page with `requests` in the REPL; then the same with `httpx`; compare.
2. Find a selector with DevTools (right-click the price → Inspect → note tag + class); test with
   `soup.select_one(...)` in the REPL.
3. Write `parse_price` and `extract_price`; feed them weird strings (`"Rs. 1,299.00"`, `""`).
4. Write `fetch_price` with retries; point one item at `https://httpbin.org/status/503` to watch the backoff.
5. Write `decide()` as a pure function and check its cases in the REPL.
6. Wrap everything in Typer; run locally until it's boring.
7. Add the workflow (below), push, trigger it manually, then wait for the schedule.

## Ship it: deploy + push to GitHub

`.github/workflows/price-check.yml`:

```yaml
name: price-check

on:
  schedule:
    - cron: "17 */6 * * *"        # 00:17, 06:17, 12:17, 18:17 UTC (05:47, 11:47, 17:47, 23:47 IST)
  workflow_dispatch:              # adds a "Run workflow" button for manual runs

permissions:
  contents: write                 # needed to commit state.json back

concurrency:
  group: price-check              # never run two checks at once (they'd fight over state.json)
  cancel-in-progress: false

jobs:
  check:
    runs-on: ubuntu-latest
    timeout-minutes: 10           # a hung job can't burn your minutes forever
    steps:
      - uses: actions/checkout@v7

      - name: Install uv
        uses: astral-sh/setup-uv@v10.4.2   # this action publishes exact tags only, so pin the full version

      - name: Install dependencies
        run: uv sync --locked              # fail if uv.lock is out of date

      - name: Check prices
        run: uv run main.py check
        env:
          NTFY_TOPIC: ${{ secrets.NTFY_TOPIC }}

      - name: Commit updated state
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
          git add state.json
          git diff --staged --quiet || (git commit -m "chore: update price state" && git push)
```

```bash
git add -A && git commit -m "Price-drop bot: async httpx, Typer CLI, Actions cron"
gh repo create price-bot --public --source=. --remote=origin --push
gh secret set NTFY_TOPIC                      # paste your topic when prompted (never in the YAML!)
gh workflow run price-check.yml               # trigger once by hand
gh run watch                                  # follow the logs live
git pull                                      # fetch the bot's state.json commit
```

Pushes made with the built-in `GITHUB_TOKEN` don't trigger other workflows, so the bot's own commit
can't start an infinite loop. Actions minutes are free for public repos and limited for private ones —
check GitHub's billing page. If the schedule stops after two months of no commits, re-enable it from the
Actions tab (the bot's state commits normally count as activity, but don't rely on it).

**README must contain:** what it watches and why those sites (scraping-friendly), how alerts work, the
schedule in both UTC and IST, how to add an item, how to set the secret, and a screenshot of a phone
notification and of a green Actions run.

## How professionals do it (going deeper)

- **State belongs in a store, not in Git** at scale — a database, Redis, or object storage. Committing
  state is a neat trick for a hobby bot; with hundreds of items you'd get noisy history and merge races.
- **Scheduled jobs in production** run on cron in Kubernetes (CronJob), cloud schedulers (Cloud
  Scheduler, EventBridge), or workflow engines (Airflow, Temporal, Inngest — Day 51). They add retries,
  alerting, and backfills.
- **Monitor the monitor.** A bot that silently dies is worse than none. Use "dead man's switch"
  services (healthchecks.io-style pings) that alert when a job *doesn't* report in.
- **Idempotency:** running the job twice should be harmless. Our `decide()` alerts on *change*, so a
  retry doesn't double-alert — design every scheduled job this way.
- **Anti-bot reality:** big stores use JavaScript rendering, CAPTCHAs and IP blocking. Headless browsers
  (Playwright) can render JS but are slow and may violate terms. The professional answer is usually an
  official API or a licensed data provider.
- **Secrets hygiene:** secrets in Actions are not passed to workflows triggered from forks; never
  `echo` them; rotate if leaked; use environment-level secrets with required reviewers for production.
- **Debugging Actions:** read the failing step's log; reproduce locally with the exact command
  (`uv sync --locked && uv run main.py check`); re-run failed jobs with debug logging enabled.

## Check yourself

1. You remove `timeout=` from your HTTP client and one shop's server accepts the connection but never responds. What happens to your scheduled job?
<details><summary>Answer</summary>With `requests` it would wait forever (no default timeout) until the job's `timeout-minutes` kills it, and none of the other items get saved. With httpx there's a 5 s default, but relying on defaults is fragile — set timeouts explicitly.</details>

2. Why do we retry on 503 but not on 404?
<details><summary>Answer</summary>503 (Service Unavailable) is usually temporary — overload or deploy in progress — so waiting and retrying can succeed. 404 means the page doesn't exist; retrying just wastes time and load on the server.</details>

3. Twenty pages take ~1 s each. Roughly how long does `check` take sequentially vs with `gather` and `max_connections=5`?
<details><summary>Answer</summary>Sequential ≈ 20 s. With 5 concurrent connections ≈ 20 / 5 = about 4 s. Unlimited concurrency might be ~1 s, but that's rude to the server and more likely to get you rate-limited.</details>

4. Your cron is `0 9 * * *` and you expect 9 am alerts, but they arrive at 2:30 pm. Why?
<details><summary>Answer</summary>GitHub schedules use UTC by default. 09:00 UTC is 14:30 IST. For 9 am IST use `30 3 * * *` (or the workflow's timezone option).</details>

5. Why must `state.json` be committed back (or stored elsewhere) instead of just written to disk?
<details><summary>Answer</summary>Each Actions run gets a brand-new VM that's destroyed afterwards. A file written to its disk disappears, so the next run would have no memory of the previous price and could never detect a drop.</details>

6. The shop redesigns its page and the price is now in `<span class="final-price">`. What does our bot do, and why is that better than returning 0?
<details><summary>Answer</summary>`select_one` returns `None`, we raise "selector matched nothing", and the item shows as FAIL (and if every item fails, the run goes red). Returning 0 would look like a 100% price drop and fire a false alert — silent wrong data is the worst failure mode.</details>

7. What could go wrong without the `concurrency:` block if you click "Run workflow" while a scheduled run is in progress?
<details><summary>Answer</summary>Two runs could fetch the same old state and both try to commit `state.json`; one push would be rejected (non-fast-forward) or one run's updates would be lost. The concurrency group queues the second run instead.</details>

## Learn more

- [HTTPX documentation (async client, timeouts, limits)](https://www.python-httpx.org/async/)
- [Python docs: asyncio — coroutines and tasks](https://docs.python.org/3/library/asyncio-task.html)
- [Beautiful Soup documentation](https://www.crummy.com/software/BeautifulSoup/bs4/doc/)
- [Typer documentation](https://typer.tiangolo.com/)
- [GitHub Docs: Events that trigger workflows — schedule](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)
- [uv: Using uv in GitHub Actions](https://docs.astral.sh/uv/guides/integration/github/)
