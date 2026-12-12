# Day 49 — System design 2: caching, CDNs, and cache invalidation (Redis)

> **Goal:** make a slow API 10–50× faster with Redis cache-aside, keep it correct with TTLs and invalidation, and let browsers/CDNs absorb traffic using `Cache-Control` and `ETag`. · **Time:** ~5 hours · **You will ship:** the PYQ papers API with a Redis cache on Upstash, before/after benchmark numbers in the README, deployed on Render.

## Why this matters in the real world

Exam week. Ten thousand engineering students across Maharashtra open your PYQ site at 11 p.m. to download "DBMS End-Sem 2023". Every request asks the database the same question and gets the same answer. The database melts while it computes one identical answer ten thousand times.

The same happens at much larger scale elsewhere. In an India vs Pakistan match, crores of JioHotstar viewers request the same live score and the same video segments every few seconds. If every request reached the origin servers, no data centre could cope. Most requests are answered by **CDN edge servers** in Mumbai, Chennai, and Delhi, and by **in-memory caches**. Only a tiny fraction reach the real backend. Flipkart's Big Billion Days product pages, IRCTC's train-between-stations search, and the UPI app's bank list all lean on caching in the same way.

Phil Karlton's joke says there are only two hard things in computer science: cache invalidation and naming things. Today you learn why invalidation is the hard one.

## Concepts, explained simply

### What a cache is, and the maths behind it

A cache is a small, fast store that keeps copies of answers you've computed recently.

Analogy: the canteen uncle keeps 20 cups of chai ready on the counter at 11 a.m. because he knows the break rush is coming. Serving a ready cup takes 2 seconds. Brewing a fresh one takes 3 minutes. The counter is his cache.

**The engineer's version:** with hit ratio *h*, cache latency *t_c* and DB latency *t_d*:

```
effective latency = h × t_c + (1 − h) × t_d
h = 0.0 : 0 × 1 ms + 1.0 × 150 ms = 150 ms
h = 0.9 : 0.9 × 1 + 0.1 × 150     = 15.9 ms   (~9x faster)
h = 0.99: 0.99 × 1 + 0.01 × 150   = 2.5 ms    (~60x faster)
```

And just as important, the **DB load falls by the same factor**. At 99% hits the database sees 1 request in 100. Caching works because real traffic is skewed: a few items (the latest papers, today's match) get most of the requests. That's the Pareto or Zipf distribution.

### The cache layers, from the user's phone inward

```mermaid
flowchart LR
  B[Browser cache] --> C[CDN edge<br/>Mumbai PoP]
  C --> R[Reverse proxy<br/>Nginx]
  R --> A[App + Redis<br/>cache-aside]
  A --> D[(Postgres<br/>+ its own buffer cache)]
```

Each layer that answers stops the request from travelling further. The cheapest request is the one that never leaves the user's phone.

### Cache-aside (the pattern you'll use 90% of the time)

1. The app asks Redis for `key`.
2. **Hit:** return it.
3. **Miss:** query the DB, store the result in Redis with a TTL, return it.
4. **On write:** update the DB, *then delete* the cache key.

Other patterns, for comparison:

| Pattern | How | Good for | Risk |
|---|---|---|---|
| Cache-aside (lazy) | App reads cache, falls back to DB, fills cache | Most read-heavy APIs | Brief stale reads; stampedes |
| Read-through | The cache library loads from the DB itself | ORMs or CDNs with origin pull | Less control |
| Write-through | Every write goes to cache *and* DB synchronously | Data you read right after writing | Slower writes; caches cold data |
| Write-behind | Write to cache, flush to DB later | Counters, likes, view counts | Data loss if the cache dies |

**Why delete instead of update on write?** If two writers race, "update cache" can leave the *older* value in the cache permanently. Two requests write A then B to the DB, but their cache writes land in the order B, A. Deleting means the next reader reloads the truth. A small race remains: a reader that loaded the old value just before your delete can write it back. The TTL caps how long that can survive. This is why **every cache entry needs a TTL, even if you also invalidate.**

### TTL, eviction, and memory

- **TTL (time to live):** an expiry time on each key. A short TTL means fresher data and more DB load; a long TTL means the opposite. Add **jitter** (a random ±10%) so thousands of keys written together don't all expire in the same second.
- **Eviction:** when Redis is full it must delete something. Set `maxmemory-policy allkeys-lru` (evict the least recently used) or `allkeys-lfu` (least frequently used) for a pure cache. The default, `noeviction`, makes writes *fail* when memory is full. That's right for a queue and wrong for a cache.

### Cache stampede (thundering herd)

The "DBMS 2023" key expires at 11:00:00. In that second 500 requests miss together, and all 500 hit the database together. The cache was protecting the DB, and for one second it stops.

Fixes, from simplest to most powerful:
1. **TTL jitter** so popular keys don't expire together.
2. **Single-flight lock:** the first request to miss takes a short Redis lock (`SET lock:key 1 NX PX 5000`) and rebuilds the value. The others wait a few milliseconds and read the fresh value.
3. **Stale-while-revalidate:** serve the slightly stale value immediately while one background task refreshes it.
4. **Pre-warming:** before the IPL final starts, load the hot keys yourself.

### Hot keys

One key (the live score) gets 1 lakh reads per second. Redis is single-threaded per shard, so that one key can overload one node even when the cluster has spare capacity. Fixes: a small in-process cache with a 1–2 second TTL in front of Redis, or key replication (`score:1` … `score:10`, with each reader picking one at random).

### HTTP caching and CDNs

A **CDN** (Cloudflare, CloudFront, Akamai, Fastly, Vercel's edge) is a worldwide network of caches. The first user in Pune fetches the file from your server; everyone else in Pune gets the copy stored at the nearby edge.

You control browsers and CDNs with **response headers**:

| Header | Meaning |
|---|---|
| `Cache-Control: public, max-age=60` | Anyone (browser, CDN) may cache it for 60 s |
| `s-maxage=300` | Shared caches (CDNs) may keep it for 300 s; overrides max-age for them |
| `stale-while-revalidate=600` | After expiry, serve stale for up to 600 s while refetching in the background |
| `private, no-store` | Never store (bank balance, anything per-user) |
| `no-cache` | Store, but revalidate with the server *every* time before use |
| `immutable` + a versioned URL (`app.3f9a1c.js`) | Never changes; cache for a year |
| `ETag: "abc123"` | A content fingerprint. The browser sends `If-None-Match: "abc123"`; if nothing changed, the server replies `304 Not Modified` with no body |

**The engineer's version:** never put `public` on responses that depend on cookies or auth headers, or one user's data gets served to another. If a response varies by something (like `Accept-Language`), send `Vary`. Purge CDN content with the provider's API, or better, design URLs so you never need to purge (content-hashed asset names).

## Live example: build it with me

You'll build the PYQ API with a deliberately slow database, measure it, add cache-aside, and measure again.

```bash
mkdir pyq-cache && cd pyq-cache
uv init --python 3.12 && uv add fastapi "uvicorn[standard]" redis httpx
docker run -d --name redis -p 6379:6379 redis:8-alpine \
  redis-server --maxmemory 100mb --maxmemory-policy allkeys-lru
```

```python
# app.py
import asyncio
import hashlib
import json
import os
import random
import sqlite3
import time
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request, Response
from pydantic import BaseModel
from redis.asyncio import Redis

REDIS_URL = os.environ.get("REDIS_URL", "redis://localhost:6379/0")  # Upstash: rediss://...
CACHE_ENABLED = os.environ.get("CACHE_ENABLED", "1") == "1"
DB_PATH = "pyq.db"
redis = Redis.from_url(REDIS_URL, decode_responses=True)


def init_db() -> None:
    con = sqlite3.connect(DB_PATH)
    con.execute("CREATE TABLE IF NOT EXISTS papers"
                "(id INTEGER PRIMARY KEY, subject TEXT, year INT, title TEXT, url TEXT)")
    if con.execute("SELECT COUNT(*) FROM papers").fetchone()[0] == 0:
        rows = [(s, y, f"{s} End-Sem {y}", f"https://files.example.com/pyq/{s}-{y}.pdf")
                for s in ["DSA", "DBMS", "OS", "CN", "Maths-3"] for y in range(2010, 2026)]
        con.executemany("INSERT INTO papers(subject, year, title, url) VALUES (?,?,?,?)", rows)
        con.commit()
    con.close()


def db_query(sql: str, params: tuple = ()) -> list[dict]:
    time.sleep(0.15)  # simulate a busy exam-week DB: 150 ms per query
    con = sqlite3.connect(DB_PATH)
    con.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in con.execute(sql, params)]
    finally:
        con.close()


def db_exec(sql: str, params: tuple) -> None:
    con = sqlite3.connect(DB_PATH)
    with con:  # commits on success
        con.execute(sql, params)
    con.close()


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield
    await redis.aclose()

app = FastAPI(lifespan=lifespan)


async def cache_aside(key: str, ttl: int, loader: Callable[[], Awaitable]) -> tuple[object, str]:
    """Return (value, status). Status tells you what happened, for the X-Cache header."""
    if not CACHE_ENABLED:
        return await loader(), "BYPASS"
    cached = await redis.get(key)
    if cached is not None:
        return json.loads(cached), "HIT"
    # Stampede guard: only ONE request rebuilds this key; the lock expires by itself after 5 s.
    if await redis.set(f"lock:{key}", "1", nx=True, px=5000):
        try:
            value = await loader()
            ttl_with_jitter = ttl + random.randint(0, max(1, ttl // 10))
            await redis.set(key, json.dumps(value), ex=ttl_with_jitter)
            return value, "MISS"
        finally:
            await redis.delete(f"lock:{key}")
    for _ in range(50):  # losers wait up to ~1 s for the winner to fill the cache
        await asyncio.sleep(0.02)
        cached = await redis.get(key)
        if cached is not None:
            return json.loads(cached), "HIT-WAITED"
    return await loader(), "MISS-TIMEOUT"  # winner crashed or was slow: fall back to the DB


async def list_key(subject: str) -> str:
    # Versioned key: bumping ver:papers:<subject> makes every old list key unreachable at once.
    version = await redis.get(f"ver:papers:{subject}") or "0"
    return f"papers:{subject}:v{version}"


def respond(request: Request, response: Response, body: object, status: str, max_age: int):
    payload = json.dumps(body, sort_keys=True).encode()
    etag = '"' + hashlib.sha256(payload).hexdigest()[:16] + '"'
    headers = {
        "X-Cache": status,
        "ETag": etag,
        # browsers: max-age; CDNs: s-maxage; serve stale while refreshing in the background
        "Cache-Control": f"public, max-age={max_age}, s-maxage={max_age * 5}, "
                         f"stale-while-revalidate={max_age * 10}",
    }
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)  # no body: saves bandwidth
    return Response(payload, media_type="application/json", headers=headers)


@app.get("/papers")
async def papers(subject: str, request: Request, response: Response):
    key = await list_key(subject)
    body, status = await cache_aside(key, ttl=300, loader=lambda: asyncio.to_thread(
        db_query, "SELECT id, year, title FROM papers WHERE subject=? ORDER BY year DESC", (subject,)))
    return respond(request, response, body, status, max_age=60)


@app.get("/papers/{paper_id}")
async def paper(paper_id: int, request: Request, response: Response):
    async def load():
        rows = await asyncio.to_thread(db_query, "SELECT * FROM papers WHERE id=?", (paper_id,))
        return rows[0] if rows else None
    body, status = await cache_aside(f"paper:{paper_id}", ttl=600, loader=load)
    if body is None:
        raise HTTPException(404, "paper not found")
    return respond(request, response, body, status, max_age=120)


class PaperUpdate(BaseModel):
    title: str
    url: str


@app.put("/papers/{paper_id}")
async def update_paper(paper_id: int, upd: PaperUpdate):
    rows = await asyncio.to_thread(db_query, "SELECT subject FROM papers WHERE id=?", (paper_id,))
    if not rows:
        raise HTTPException(404, "paper not found")
    # 1) write the source of truth FIRST
    await asyncio.to_thread(db_exec, "UPDATE papers SET title=?, url=? WHERE id=?",
                            (upd.title, upd.url, paper_id))
    # 2) THEN invalidate: delete the item, bump the list version (old list keys just expire)
    await redis.delete(f"paper:{paper_id}")
    await redis.incr(f"ver:papers:{rows[0]['subject']}")
    return {"ok": True}
```

```python
# bench.py — run: uv run bench.py "http://localhost:8000/papers?subject=DSA"
import asyncio, sys, time
import httpx

URL = sys.argv[1]
N, CONCURRENCY = 400, 40

async def main() -> None:
    latencies: list[float] = []
    sem = asyncio.Semaphore(CONCURRENCY)  # at most 40 requests in flight
    async with httpx.AsyncClient(timeout=30) as client:
        async def one() -> None:
            async with sem:
                t = time.perf_counter()
                r = await client.get(URL)
                r.raise_for_status()
                latencies.append((time.perf_counter() - t) * 1000)
        start = time.perf_counter()
        await asyncio.gather(*(one() for _ in range(N)))
        elapsed = time.perf_counter() - start
    latencies.sort()
    q = lambda p: latencies[min(len(latencies) - 1, int(p / 100 * len(latencies)))]
    print(f"{N} req in {elapsed:.2f}s = {N / elapsed:.0f} RPS | "
          f"p50 {q(50):.0f} ms  p95 {q(95):.0f} ms  p99 {q(99):.0f} ms")

asyncio.run(main())
```

Run the experiment:

```bash
# Terminal 1 — BEFORE: cache off
CACHE_ENABLED=0 uv run uvicorn app:app --port 8000
# Terminal 2
uv run bench.py "http://localhost:8000/papers?subject=DSA"
#  400 req in 7.9s = 51 RPS | p50 760 ms  p95 900 ms  p99 920 ms     (illustrative)

# Terminal 1 — AFTER: restart with the cache on
uv run uvicorn app:app --port 8000
uv run bench.py "http://localhost:8000/papers?subject=DSA"
#  400 req in 0.35s = 1140 RPS | p50 31 ms  p95 48 ms  p99 160 ms    (illustrative)
```

Why so slow without the cache? `asyncio.to_thread` uses a pool of only a few dozen threads. With 150 ms per query, throughput is capped at roughly `threads / 0.15 s`, and every extra request queues. That is Little's Law from Day 48 again. With the cache, only the first request pays the 150 ms. The single-flight lock means that even the 40 concurrent requests at the start cause **one** DB query, not 40.

Now watch invalidation and HTTP caching:

```bash
curl -si "localhost:8000/papers/1" | grep -iE "x-cache|etag|cache-control"
#  x-cache: MISS ... then run it again -> x-cache: HIT
ETAG=$(curl -si localhost:8000/papers/1 | awk -F': ' 'tolower($1)=="etag"{print $2}' | tr -d '\r')
curl -si -H "If-None-Match: $ETAG" localhost:8000/papers/1 | head -1     # HTTP/1.1 304 Not Modified
curl -s -X PUT localhost:8000/papers/1 -H 'content-type: application/json' \
     -d '{"title":"DSA End-Sem 2010 (corrected)","url":"https://files.example.com/pyq/DSA-2010-v2.pdf"}'
curl -si localhost:8000/papers/1 | grep -i x-cache    # MISS -> fresh data after the update
docker exec redis redis-cli --scan --pattern 'papers:*'   # see the versioned list keys
```

## Today's challenge

**Problem statement:** The PYQ site from Day 20 falls over every exam week. The free-tier database hits its connection limit and students get 500 errors at midnight before the exam, which is exactly when they need it most. Papers almost never change, but when an admin fixes a wrong PDF link, students must see the fix within seconds, not hours.

**Must have:**
- Redis cache-aside on the list and detail endpoints, with TTL + jitter.
- Invalidation on update (item delete + list version bump), with a test proving fresh data after a PUT.
- `X-Cache`, `ETag`/304, and sensible `Cache-Control` headers.
- Before/after benchmark (p50/p95/p99, RPS) in the README.
- Redis hosted on Upstash. `REDIS_URL` comes from an environment variable.

**Stretch goals:**
- Report hit ratio from `INFO stats` (`keyspace_hits` / `keyspace_misses`) on a `/metrics` endpoint.
- Add a tiny in-process LRU (`cachetools.TTLCache`, 2 s TTL) in front of Redis and measure the gain for the hottest key.
- Put the site behind Cloudflare (free) and show `cf-cache-status: HIT` for the papers list.
- Write a pytest that fires 50 concurrent misses and asserts the loader ran exactly once.

## Step-by-step plan

1. Build `app.py` and `bench.py` as above and run Redis locally in Docker.
2. Benchmark with `CACHE_ENABLED=0`, save the output, then benchmark with the cache on.
3. Test invalidation with curl: GET (HIT), PUT, GET (MISS with new data).
4. Test the stampede guard: `redis-cli FLUSHALL`, then run `bench.py` and count how many `MISS` lines the server logs. Add a `print` in the loader.
5. Create a free Upstash Redis database and copy its `rediss://` URL. Run locally against it and compare latency with local Redis. Network distance matters.
6. Write tests with `fastapi.testclient` (pytest) that cover HIT/MISS/invalidation.
7. Deploy and fill in the README.

## Ship it: deploy + push to GitHub

```bash
git init && printf ".venv/\n*.db\n.env\n" > .gitignore
git add . && git commit -m "PYQ API with Redis cache-aside, ETag, Cache-Control"
gh repo create pyq-cache --public --source=. --push
```

Render: New → Web Service → pick the repo. Build command `pip install uv && uv sync`. Start command `uv run uvicorn app:app --host 0.0.0.0 --port $PORT`. Add the environment variable `REDIS_URL` = your Upstash `rediss://default:<password>@<host>:6379` URL. Never commit it. Free tiers on Render and Upstash change, so check their pricing pages.

The README needs the cache diagram, the before/after numbers table, the invalidation strategy in two sentences, and which responses are `public` and why none of them are per-user.

## How professionals do it (going deeper)

- **Decide what is allowed to be stale, and for how long.** This is a *product* decision. A paper title: 5 minutes is fine. A UPI balance: never cache. Train seat availability on IRCTC: a few seconds on the search page, then re-check at booking time. The source of truth is always the DB.
- **Cache keys must contain everything the answer depends on:** query params, user role, language, API version. A forgotten dimension leaks data between users. That is a security bug, not just a correctness bug.
- **Negative caching:** cache "not found" for a short time too, otherwise attackers can hammer random ids and miss every time.
- **Don't let the cache become a hard dependency.** If Redis is down, wrap cache calls in try/except, fall back to the DB, and rate-limit that path. A cache outage should make you slower, not dead.
- **Event-driven invalidation at scale:** big systems stream DB changes (CDC with Debezium, Day 53) to invalidate caches instead of relying on the code that writes. That way a manual SQL fix also clears the cache.
- **Measure:** hit ratio, eviction count, memory, p99 of Redis itself. A hit ratio that suddenly drops usually means a deploy changed the key format.
- **Common mistakes:** no TTL ("we'll invalidate perfectly", which never happens); caching huge blobs (Redis is RAM; keep values under ~100 KB); `KEYS *` in production (blocks Redis; use `SCAN`); `public` on authenticated responses; using the cache as the only copy of data.

## Check yourself

1. Your hit ratio is 95%, cache latency 2 ms, DB latency 200 ms. What's the effective latency, and what happens if the hit ratio drops to 80%?
<details><summary>Answer</summary>0.95×2 + 0.05×200 = 11.9 ms. At 80%: 0.8×2 + 0.2×200 = 41.6 ms, and DB load goes up 4× (5% → 20% of traffic). A small drop in hit ratio can overload the DB, which is why hit ratio is an alerting metric.</details>

2. Why does the update handler write the DB first and delete the cache second, instead of the other way round?
<details><summary>Answer</summary>If you delete first, a concurrent reader can miss, load the OLD value from the DB (not yet updated), and put it back into the cache. It then stays stale for the whole TTL. Writing first and deleting second shrinks that window to a narrow race, and the TTL caps how long it can last.</details>

3. What would happen if you served `GET /me/orders` with `Cache-Control: public, max-age=300` behind a CDN?
<details><summary>Answer</summary>The CDN would cache the first user's orders under that URL and serve them to other users for 5 minutes. That's a data leak. Per-user responses must be `private` or `no-store`.</details>

4. What's a cache stampede, and how do the lock and the jitter each help?
<details><summary>Answer</summary>Many requests miss the same expired key at once and all hit the DB. Jitter spreads expiry times so many keys don't expire together. The single-flight lock makes only one request rebuild a given key while the others wait for it.</details>

5. Why use a version number in list keys instead of deleting every `papers:DSA:*` key?
<details><summary>Answer</summary>Finding keys by pattern needs SCAN over the keyspace, which is slow and not atomic. Bumping one counter instantly makes all old keys unreachable (new reads use the new version). The orphans just expire through their TTL.</details>

6. Redis restarts and is empty. What does your system experience, and how could you soften it?
<details><summary>Answer</summary>A "cold cache": 0% hits, so every request goes to the DB and might overload it. Soften it with the stampede lock, pre-warming hot keys, rate limiting the fallback path, Redis persistence/replicas, and having enough DB headroom.</details>

## Learn more

- [Redis docs: key eviction policies](https://redis.io/docs/latest/develop/reference/eviction/) and [client-side caching](https://redis.io/docs/latest/develop/clients/client-side-caching/)
- [MDN: Cache-Control](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control) and [HTTP caching](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Caching)
- [AWS Builders' Library: Caching challenges and strategies](https://aws.amazon.com/builders-library/caching-challenges-and-strategies/)
- [Upstash Redis docs](https://upstash.com/docs/redis/overall/getstarted)
- [The System Design Primer: Cache and CDN](https://github.com/donnemartin/system-design-primer#cache)
- [ByteByteGo blog](https://blog.bytebytego.com/): caching strategies explained visually
