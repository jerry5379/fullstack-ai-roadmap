# Day 50 — System design 3: API design, rate limiting, pagination, idempotency

> **Goal:** harden an API so that one greedy client can't take it down, large lists stay fast at page 5,000, and a retried "Place order" never charges twice. · **Time:** ~5 hours · **You will ship:** the hardened ShopAssist API (token-bucket + sliding-window limits in Redis, cursor pagination, idempotency keys, RFC 9457 errors) on Render.

## Why this matters in the real world

**UPI** handles billions of transactions a month. Picture someone in a lift with one bar of signal who taps "Pay ₹500". The request reaches the bank, but the response is lost. Their app retries. If the bank processed both, they'd pay ₹1,000. NPCI and the banks prevent this with a unique transaction reference on every payment. A repeat with the same reference returns the *first* result instead of paying again. That's an **idempotency key**, and Razorpay, Stripe, and every serious payments API ask you to send one.

**Rate limiting** is why a bot can't hit IRCTC's Tatkal booking a thousand times a second, why OpenAI/Anthropic APIs return `429 Too Many Requests`, and why one buggy client script running in a `while True` loop doesn't take down a shared service for everyone else.

**Pagination** is why Flipkart's order history and Instagram's feed load instantly even though there are millions of rows behind them. The naive approach, `OFFSET 100000`, gets slower with every page.

## Concepts, explained simply

### Good API design: a contract other people build on

An API is a promise. Once a mobile app ships calling `GET /v1/orders`, you cannot change what it returns, because lakhs of phones won't update tonight.

- **Resources are nouns, methods are verbs:** `GET /orders`, `POST /orders`, `GET /orders/{id}`, `PATCH /orders/{id}`. Not `POST /getOrders`.
- **Status codes mean things:** `201` created, `202` accepted (async, Day 51), `400` malformed, `401` not logged in, `403` logged in but not allowed, `404`, `409` conflict, `422` validation failed, `429` slow down, `5xx` our fault.
- **One error shape everywhere.** RFC 9457 "Problem Details" (`application/problem+json`): `{"type", "title", "status", "detail", "instance"}`. Clients can then write one error handler.
- **Evolve compatibly:** adding a field is safe. Removing or renaming one, or changing its type, breaks clients. Breaking changes need a new version (`/v2` or a header) and a deprecation period (`Deprecation` and `Sunset` headers).
- **Be strict in what you accept** (Pydantic validation, max lengths, max `limit`) so one request can't ask for a million rows.

**The engineer's version:** design the contract first (an OpenAPI spec, which FastAPI generates for you), review it like code, and treat it as public even when it's "internal". Internal APIs become public faster than anyone expects.

### Rate limiting: four algorithms

Analogy: a toll plaza. You can't let infinite cars through per second, but you also don't want to punish a family making one trip.

| Algorithm | Idea | Burst behaviour | Memory/key |
|---|---|---|---|
| Fixed window | Count requests in each clock minute; reset at :00 | 2× burst at the boundary (100 at 0:59 + 100 at 1:00) | 1 counter |
| Sliding window log | Keep a timestamp per request; count those within the last 60 s | Exact | 1 entry per request |
| Sliding window counter | Weighted mix of this window's and the previous window's counts | Close to exact | 2 counters |
| **Token bucket** | A bucket holds *N* tokens, refilled at *r* per second; each request spends one | Allows bursts up to *N*, average rate *r* | 2 numbers |

```
Token bucket, capacity 10, refill 2/s
t=0s   [##########] 10 tokens  -> burst of 10 requests OK
t=0.1  [          ]  0         -> request 11: 429, retry after 0.5 s
t=2s   [####      ]  4         -> refilled 2/s x 2 s
```

**The engineer's version:** a limiter on many app servers must keep its state in a shared store (Redis), and *read-modify-write must be atomic*. Otherwise two servers both read "1 token left" and both allow. Redis runs a Lua script atomically, so the whole check-and-spend is one indivisible step. Use Redis's own clock (`TIME`) inside the script so app servers with drifting clocks agree.

Where do you limit? Per API key or user (fairness), per IP (anonymous abuse), and per endpoint *cost*. A `/chat` call that runs an LLM costs 100× more than `GET /products`, so it should spend more tokens. Also limit globally to protect a fragile downstream service.

### Pagination: offset vs cursor

`OFFSET 100000 LIMIT 20` means "walk past 100,000 rows, then give me 20". The database still has to read and throw away those 100,000 rows, so page 5,000 is 5,000× more work than page 1. And if a new order arrives while you're paging, every row shifts by one, so you either see a row twice or miss one.

**Cursor (keyset) pagination** says "give me 20 rows *after* the last one I saw":
```sql
SELECT ... FROM orders
WHERE (created_at, id) < (:last_created_at, :last_id)   -- tie-breaker id makes it unique
ORDER BY created_at DESC, id DESC
LIMIT 21;                                               -- 1 extra row tells us if there's a next page
```
With an index on `(created_at, id)` this is an index seek. Page 5,000 costs the same as page 1. The cursor is opaque to clients (base64 JSON), so you can change its internals later. The trade-off: no "jump to page 37", which feeds and order histories don't need anyway.

### Idempotency keys

An operation is **idempotent** if doing it twice has the same effect as doing it once. `GET`, `PUT`, and `DELETE` are idempotent by definition. `POST` is not.

The client generates a UUID for each *intended* action and sends it as `Idempotency-Key`. The server:

```mermaid
sequenceDiagram
  participant C as Client
  participant S as API
  participant R as Redis
  C->>S: POST /orders  Idempotency-Key: k1
  S->>R: SET idem:k1 {processing, fingerprint} NX
  R-->>S: OK (first time)
  S->>S: create order, charge
  S->>R: SET idem:k1 {done, 201, body}
  S--xC: response lost (network)
  C->>S: retry POST /orders  Idempotency-Key: k1
  S->>R: SET NX fails -> GET idem:k1
  R-->>S: {done, 201, body}
  S-->>C: 201 same body (replayed, no second charge)
```

Edge cases a real implementation handles:
- The same key arrives while the first request is still running → `409 Conflict` ("retry later").
- The same key arrives with a *different* body → `422`. The client has a bug.
- The first attempt crashed → delete the key so a retry can proceed.
- Keys expire (24 h is common). Also keep a **unique constraint** in the DB as the last line of defence.

## Live example: build it with me

```bash
mkdir shopassist-hardened && cd shopassist-hardened
uv init --python 3.12 && uv add fastapi "uvicorn[standard]" redis httpx
docker run -d --name redis -p 6379:6379 redis:8-alpine
```

### 1. The rate limiters

```python
# ratelimit.py
import time
import uuid

from redis.asyncio import Redis

# Token bucket as a Lua script: Redis runs it atomically, so no two servers can
# both spend the last token. Uses Redis's own clock so app-server clock drift doesn't matter.
TOKEN_BUCKET_LUA = """
local capacity = tonumber(ARGV[1])
local rate     = tonumber(ARGV[2])          -- tokens added per second
local cost     = tonumber(ARGV[3])
local t        = redis.call('TIME')         -- {seconds, microseconds}
local now      = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)

local state  = redis.call('HMGET', KEYS[1], 'tokens', 'ts')
local tokens = tonumber(state[1]) or capacity  -- new key starts full
local ts     = tonumber(state[2]) or now

tokens = math.min(capacity, tokens + (now - ts) / 1000 * rate)  -- refill for elapsed time
local allowed, retry_ms = 0, 0
if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
else
  retry_ms = math.ceil((cost - tokens) / rate * 1000)
end
redis.call('HSET', KEYS[1], 'tokens', tokens, 'ts', now)
redis.call('PEXPIRE', KEYS[1], math.ceil(capacity / rate * 1000) + 1000)  -- idle keys vanish
return {allowed, tostring(tokens), retry_ms}  -- tostring: Redis would truncate a Lua float
"""


class TokenBucket:
    def __init__(self, redis: Redis, capacity: int, refill_per_sec: float):
        self.redis, self.capacity, self.rate = redis, capacity, refill_per_sec
        self.script = redis.register_script(TOKEN_BUCKET_LUA)  # EVALSHA under the hood

    async def hit(self, key: str, cost: int = 1) -> tuple[bool, float, int]:
        allowed, tokens, retry_ms = await self.script(
            keys=[f"tb:{key}"], args=[self.capacity, self.rate, cost])
        return bool(int(allowed)), float(tokens), int(retry_ms)


async def sliding_window_log(redis: Redis, key: str, limit: int, window_s: int) -> tuple[bool, int]:
    """Exact 'max N requests in any window_s seconds'. One sorted-set member per request."""
    now = time.time()
    member = f"{now}:{uuid.uuid4().hex[:8]}"  # unique even if two requests share a timestamp
    zkey = f"sw:{key}"
    async with redis.pipeline(transaction=True) as pipe:  # MULTI/EXEC: runs as one unit
        pipe.zremrangebyscore(zkey, 0, now - window_s)    # forget requests older than the window
        pipe.zadd(zkey, {member: now})
        pipe.zcard(zkey)
        pipe.expire(zkey, window_s)
        _, _, count, _ = await pipe.execute()
    if count > limit:
        await redis.zrem(zkey, member)  # rejected requests shouldn't eat the quota
        return False, 0
    return True, limit - count
```

### 2. The API: limits, cursor pagination, idempotency, problem+json

```python
# api.py
import base64
import hashlib
import json
import os
import sqlite3
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

from fastapi import Depends, FastAPI, Header, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from redis.asyncio import Redis

from ratelimit import TokenBucket, sliding_window_log

redis = Redis.from_url(os.environ.get("REDIS_URL", "redis://localhost:6379/0"), decode_responses=True)
bucket = TokenBucket(redis, capacity=10, refill_per_sec=2)  # burst 10, steady 2 req/s per key
DB = "shop.db"


class ApiError(Exception):
    def __init__(self, status: int, title: str, detail: str = "", headers: dict | None = None):
        self.status, self.title, self.detail, self.headers = status, title, detail, headers or {}


def seed() -> None:
    con = sqlite3.connect(DB)
    con.execute("CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY, created_at TEXT, "
                "customer TEXT, amount_paise INT, idem_key TEXT UNIQUE)")  # UNIQUE = last defence
    con.execute("CREATE INDEX IF NOT EXISTS ix_orders_created ON orders(created_at, id)")
    if con.execute("SELECT COUNT(*) FROM orders").fetchone()[0] == 0:
        start = datetime(2026, 1, 1, tzinfo=timezone.utc)
        rows = [(str(uuid.uuid4()), (start + timedelta(minutes=i)).isoformat(),
                 f"cust{i % 500}", 10_000 + i % 90_000, None) for i in range(200_000)]
        con.executemany("INSERT INTO orders VALUES (?,?,?,?,?)", rows)
    con.commit()
    con.close()


@asynccontextmanager
async def lifespan(app: FastAPI):
    seed()
    yield

app = FastAPI(title="ShopAssist API", version="1.0.0", lifespan=lifespan)


@app.exception_handler(ApiError)
async def problem(request: Request, exc: ApiError):
    # RFC 9457 problem details: one predictable error shape for every client
    body = {"type": "about:blank", "title": exc.title, "status": exc.status,
            "detail": exc.detail, "instance": str(request.url.path)}
    return JSONResponse(body, status_code=exc.status, headers=exc.headers,
                        media_type="application/problem+json")


def limiter(cost: int):
    async def dep(request: Request, x_api_key: str = Header(default="anonymous")):
        who = x_api_key if x_api_key != "anonymous" else request.client.host
        ok, left, retry_ms = await bucket.hit(f"{who}", cost=cost)
        request.state.rl_left = int(left)
        if not ok:
            raise ApiError(429, "Too Many Requests", f"limit is 10 burst / 2 per s, cost {cost}",
                           {"Retry-After": str(max(1, retry_ms // 1000)),
                            "X-RateLimit-Remaining": "0"})
    return dep


# ---- cursor pagination -----------------------------------------------------
def encode_cursor(created_at: str, oid: str) -> str:
    return base64.urlsafe_b64encode(json.dumps([created_at, oid]).encode()).decode()


def decode_cursor(cursor: str) -> tuple[str, str]:
    try:
        created_at, oid = json.loads(base64.urlsafe_b64decode(cursor.encode()))
        return created_at, oid
    except Exception:
        raise ApiError(400, "Bad cursor", "cursor is opaque; pass back exactly what you got")


@app.get("/v1/orders", dependencies=[Depends(limiter(cost=1))])
def list_orders(limit: int = 20, cursor: str | None = None):
    limit = max(1, min(limit, 100))  # never let a client ask for a million rows
    con = sqlite3.connect(DB)
    if cursor:
        c_at, c_id = decode_cursor(cursor)
        rows = con.execute("SELECT id, created_at, customer, amount_paise FROM orders "
                           "WHERE (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT ?",
                           (c_at, c_id, limit + 1)).fetchall()
    else:
        rows = con.execute("SELECT id, created_at, customer, amount_paise FROM orders "
                           "ORDER BY created_at DESC, id DESC LIMIT ?", (limit + 1,)).fetchall()
    con.close()
    has_more = len(rows) > limit  # we fetched one extra row to learn this cheaply
    rows = rows[:limit]
    nxt = encode_cursor(rows[-1][1], rows[-1][0]) if has_more else None
    return {"data": [dict(zip(["id", "created_at", "customer", "amount_paise"], r)) for r in rows],
            "next_cursor": nxt}


# ---- idempotent order creation --------------------------------------------
class NewOrder(BaseModel):
    customer: str = Field(min_length=1, max_length=64)
    amount_paise: int = Field(gt=0, le=10_000_000)  # money in integer paise, never float rupees


@app.post("/v1/orders", status_code=201, dependencies=[Depends(limiter(cost=2))])
async def create_order(order: NewOrder, idempotency_key: str = Header(min_length=8, max_length=64)):
    fingerprint = hashlib.sha256(order.model_dump_json().encode()).hexdigest()
    key = f"idem:{idempotency_key}"
    claimed = await redis.set(key, json.dumps({"state": "processing", "fp": fingerprint}),
                              nx=True, ex=86_400)
    if not claimed:
        saved = json.loads(await redis.get(key) or "{}")
        if saved.get("fp") != fingerprint:
            raise ApiError(422, "Idempotency key reused", "same key, different request body")
        if saved.get("state") == "processing":
            raise ApiError(409, "Request in progress", "retry after a moment",
                           {"Retry-After": "1"})
        return JSONResponse(saved["body"], status_code=saved["status"],
                            headers={"Idempotent-Replayed": "true"})
    try:
        oid = str(uuid.uuid4())
        con = sqlite3.connect(DB)
        with con:
            con.execute("INSERT INTO orders VALUES (?,?,?,?,?)",
                        (oid, datetime.now(timezone.utc).isoformat(), order.customer,
                         order.amount_paise, idempotency_key))
        con.close()
        body = {"id": oid, **order.model_dump()}
        await redis.set(key, json.dumps({"state": "done", "fp": fingerprint, "status": 201,
                                         "body": body}), ex=86_400)
        return body
    except Exception:
        await redis.delete(key)  # let the client retry a request that failed on our side
        raise


@app.get("/v1/chat-quota", dependencies=[Depends(limiter(cost=5))])  # LLM calls cost more
async def chat_quota():
    return {"ok": True}


@app.get("/v1/strict")
async def strict(request: Request):
    ok, left = await sliding_window_log(redis, f"strict:{request.client.host}", limit=5, window_s=10)
    if not ok:
        raise ApiError(429, "Too Many Requests", "max 5 per 10 s", {"Retry-After": "10"})
    return {"remaining": left}
```

### 3. Try it

```bash
uv run uvicorn api:app --port 8000      # first start seeds 200,000 orders (~5 s)

# Rate limit: burst of 10 allowed, then 429s, then ~2/s
for i in $(seq 1 14); do curl -s -o /dev/null -w "%{http_code} " -H "X-API-Key: shop-42" localhost:8000/v1/orders; done; echo
# 200 200 200 200 200 200 200 200 200 200 429 429 429 429
curl -si -H "X-API-Key: shop-42" localhost:8000/v1/orders | sed -n '1p;/retry-after/Ip;/^{/p'
# HTTP/1.1 429 ... retry-after: 1 ... {"type":"about:blank","title":"Too Many Requests",...}

# Idempotency: same key twice = one order, second response is replayed
K=$(uuidgen)
for i in 1 2; do curl -si -X POST localhost:8000/v1/orders -H "X-API-Key: k-$i" \
  -H "Idempotency-Key: $K" -H 'content-type: application/json' \
  -d '{"customer":"ravi","amount_paise":49900}' | grep -iE "^HTTP|replayed|\"id\""; done
# same body with a different amount and the same key -> 422
```

```python
# paging_bench.py — offset vs cursor at deep pages: uv run paging_bench.py
import sqlite3, time
con = sqlite3.connect("shop.db")
q_off = ("SELECT id FROM orders ORDER BY created_at DESC, id DESC LIMIT 20 OFFSET ?")
q_cur = ("SELECT id FROM orders WHERE (created_at, id) < (?, ?) "
         "ORDER BY created_at DESC, id DESC LIMIT 20")
anchor = con.execute("SELECT created_at, id FROM orders ORDER BY created_at DESC, id DESC "
                     "LIMIT 1 OFFSET 180000").fetchone()
for name, sql, args in [("offset 180000", q_off, (180_000,)), ("cursor same page", q_cur, anchor)]:
    t = time.perf_counter()
    for _ in range(20):
        con.execute(sql, args).fetchall()
    print(f"{name:18s} {(time.perf_counter() - t) / 20 * 1000:7.2f} ms/query")
print(con.execute("EXPLAIN QUERY PLAN " + q_cur, anchor).fetchall())  # shows index use
```

On a laptop SSD, one run gave `offset 180000  2.14 ms/query` vs `cursor same page  0.01 ms/query`, about 200× faster. The plan line reads `SEARCH orders USING COVERING INDEX ix_orders_created ((created_at,id)<(?,?))`: an index seek straight to the right spot. The gap grows with table size and gets much bigger once rows don't fit in memory. On Postgres with millions of rows, deep OFFSET pages take seconds.

## Today's challenge

**Problem statement:** ShopAssist (Day 47) is going to 200 kirana and D2C shops. One shop's developer wrote a script that calls `/chat` in a loop and burned ₹8,000 of LLM credit overnight. The mobile app double-creates orders on flaky 4G. The order-history screen takes 6 seconds for big shops.

**Must have:**
- A per-API-key token bucket in Redis (atomic Lua), with heavier costs for LLM endpoints, `429` + `Retry-After`.
- Cursor pagination on every list endpoint, with a maximum `limit`.
- `Idempotency-Key` required on `POST /orders`, handling replay/409/422, plus a DB unique constraint.
- RFC 9457 error bodies everywhere (including validation errors. Override FastAPI's `RequestValidationError` handler).
- A pytest suite: limiter allows exactly *capacity* in a burst; idempotent retry creates one row; cursor paging visits every row exactly once even while new rows are inserted.

**Stretch goals:**
- A monthly *quota* (e.g. 10,000 chat calls per shop) on top of the per-second limit.
- Sliding-window *counter* (two fixed windows, weighted) and a comparison of its accuracy with the log version.
- Emit the IETF draft `RateLimit-Policy` / `RateLimit` headers.
- Use `schemathesis` to fuzz your OpenAPI spec and fix whatever it breaks.

## Step-by-step plan

1. Run Redis and build `ratelimit.py`. Test the bucket in a Python REPL: 10 quick calls pass and the 11th fails.
2. Build `api.py` and seed the data. Hit the endpoints with curl as shown.
3. Run `paging_bench.py` and record the offset vs cursor numbers.
4. Write the idempotency tests, including two *concurrent* requests with the same key (use `asyncio.gather` with httpx). Exactly one should create an order.
5. Add the `RequestValidationError` handler so 422s are problem+json too.
6. Add an LLM-cost limit to the real ShopAssist `/chat` route.
7. Deploy and write the README.

## Ship it: deploy + push to GitHub

```bash
printf ".venv/\n*.db\n.env\n" > .gitignore
git init && git add . && git commit -m "ShopAssist API: rate limits, cursor pagination, idempotency"
gh repo create shopassist-hardened --public --source=. --push
```

On Render, create a Web Service with start command `uv run uvicorn api:app --host 0.0.0.0 --port $PORT` and environment variable `REDIS_URL` (Render Key Value or Upstash). Behind Render's proxy, `request.client.host` is the proxy's address. Start uvicorn with `--proxy-headers --forwarded-allow-ips="*"` so the real client IP from `X-Forwarded-For` is used, and only trust that header from your own proxy. The README should document each limit, the cursor format promise ("opaque"), and the idempotency contract (key lifetime, the 409/422 meanings).

## How professionals do it (going deeper)

- **Layer your limits:** the CDN/WAF (Cloudflare) absorbs floods by IP, the API gateway applies per-key limits, and the service limits expensive operations. Plus *concurrency* limits ("max 5 in-flight LLM calls per shop"), which protect better than rate limits when requests are slow.
- **Fail open or fail closed?** If Redis is down, should the limiter allow everything (stay available) or deny everything (protect the backend)? Usually fail open with an in-memory local fallback for public APIs. Fail closed for login and OTP endpoints, where abuse means brute force.
- **Retry etiquette for clients:** exponential backoff with jitter, honour `Retry-After`, and cap the number of retries. Retries without idempotency keys are how double charges happen.
- **Idempotency is end-to-end.** The key should travel to your payment provider too (Razorpay and Stripe both accept one) and into your queue messages (Day 51), so every hop can dedupe.
- **Pagination gotchas:** sort keys must be unique (add `id` as a tie-breaker); index exactly the sort order; never expose raw SQL values you might change (keep cursors opaque); `total_count` on huge tables is expensive, so return it only if you really need it, or estimate it.
- **Common mistakes:** a limiter with separate `GET` then `SET` (a race); rate limiting by IP alone (a whole college shares one NAT IP); storing money as float; letting `limit=1000000` through; treating `429` as an error to retry immediately.

## Check yourself

1. Why must the token bucket's read-refill-spend happen in a Lua script rather than as separate `HGET` and `HSET` calls from Python?
<details><summary>Answer</summary>Two app servers could both read "1 token", both decide "allowed", and both write "0". That allows 2 requests when only 1 should pass. A Lua script runs atomically inside Redis, so no other command interleaves between the read and the write.</details>

2. Fixed window of 100/minute: how many requests can a client get through in 2 seconds, and why?
<details><summary>Answer</summary>Up to 200: 100 at 10:00:59 and 100 at 10:01:00, because the counter resets on the clock boundary. Sliding windows and the token bucket prevent this.</details>

3. A user is on page 3 of order history (offset pagination) when 5 new orders arrive. What do they see on page 4, and how does a cursor fix it?
<details><summary>Answer</summary>Everything shifted down by 5, so the first 5 items of "page 4" are the last 5 they already saw on page 3 (duplicates). A cursor anchors on the last row seen (created_at, id), so new rows at the top don't affect what comes after it.</details>

4. The first request with an idempotency key crashes halfway. What should happen to the key, and what would go wrong if you left it as "processing" for 24 h?
<details><summary>Answer</summary>Delete it (or mark it failed) so the client's retry can run. Left as "processing", every retry would get 409 for 24 hours and the customer could never place that order.</details>

5. Why does the server compare a fingerprint of the request body when the key already exists?
<details><summary>Answer</summary>To catch client bugs where one key is reused for a different action, such as a different amount. Replaying the old response for a different request would silently lose the new order, so the server rejects it with 422 instead.</details>

6. Your whole college hostel gets 429s from your API even though each student made only a few requests. Why?
<details><summary>Answer</summary>The limit is keyed by IP, and the hostel shares one public IP through NAT (or you're seeing the proxy's IP because proxy headers aren't trusted). Key by user or API key where possible, and read the real client IP from your own trusted proxy.</details>

## Learn more

- [RFC 9457: Problem Details for HTTP APIs](https://www.rfc-editor.org/rfc/rfc9457)
- [IETF draft: The Idempotency-Key HTTP header](https://datatracker.ietf.org/doc/draft-ietf-httpapi-idempotency-key-header/) and [RateLimit header fields](https://datatracker.ietf.org/doc/draft-ietf-httpapi-ratelimit-headers/)
- [Stripe: Designing robust and predictable APIs with idempotency](https://stripe.com/blog/idempotency)
- [Redis: rate limiter patterns](https://redis.io/glossary/rate-limiting/) and [Lua scripting](https://redis.io/docs/latest/develop/programmability/eval-intro/)
- [Use The Index, Luke: paging through results (keyset/seek method)](https://use-the-index-luke.com/no-offset)
- [ByteByteGo: design a rate limiter](https://bytebytego.com/courses/system-design-interview/design-a-rate-limiter)
