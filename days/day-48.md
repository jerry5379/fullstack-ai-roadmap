# Day 48 — System design 1: scaling, load balancers, stateless servers, load testing

> **Goal:** find out, with real numbers, how much traffic ClinicQueue can take, why it breaks, and how adding a second server behind a load balancer changes the curve. · **Time:** ~5 hours · **You will ship:** a `clinicqueue-loadtest` repo on GitHub with a Docker Compose stack (Nginx + N API replicas + Redis), Locust and k6 scripts, and a README report with p50/p95/p99 before and after scaling.

## Why this matters in the real world

Every 10 a.m. IRCTC opens Tatkal booking. In the first two minutes the site gets more traffic than it sees in most hours of the day. Lakhs of people hit "Book" at the same second. In past years many of them saw spinning wheels and "Service Unavailable". The code that books a ticket was not "wrong". It just had never been tested at that load, or the team didn't know which part would give out first.

Hotstar (now JioHotstar) streamed IPL matches to more than 3 crore people at the same time. Before big matches their engineers ran *game days*: they load-tested the whole platform with synthetic users, found the component that fell over first (often not the one they expected), fixed it, and ran the test again. Swiggy and Zomato do the same before New Year's Eve, which is their biggest night.

The lesson: **you do not know your system's capacity until you have measured it.** Today you measure.

## Concepts, explained simply

### Latency, throughput, and why averages lie

*Latency* is how long one request takes. *Throughput* is how many requests you finish per second (RPS).

Picture a clinic. Latency is how long one patient waits from walking in to walking out. Throughput is how many patients the clinic sees in an hour.

Now suppose 99 patients wait 1 minute and 1 patient waits 100 minutes. The *average* wait is about 2 minutes. That sounds fine, but one person spent nearly two hours there. Averages hide the people who are suffering. So engineers use **percentiles**:

- **p50 (median):** half of the requests were faster than this. It describes the "typical" user.
- **p95:** 95% were faster. One request in 20 is slower than this.
- **p99:** one request in 100 is slower than this. Busy users make dozens of requests per page view, so most of them will hit your p99 at some point.

**The engineer's version:** latency distributions are long-tailed (queueing, GC pauses, cache misses, lock waits), so the mean is pulled around by outliers and stops describing anyone. SLOs are written on percentiles ("p95 < 300 ms over 28 days"). Percentiles **cannot be averaged**: you can't average the p99 of two servers to get the fleet's p99. You need the raw samples or a histogram (HDR histograms, Prometheus histogram buckets).

```python
# percentiles.py — run: python percentiles.py
import random, statistics

random.seed(7)
# 990 fast requests (~40 ms) + 10 slow ones (~2 s): a realistic long tail
samples = [random.gauss(40, 8) for _ in range(990)] + [random.gauss(2000, 300) for _ in range(10)]
samples.sort()

def pct(p: float) -> float:
    # nearest-rank percentile: the value below which p% of samples fall
    k = max(0, int(round(p / 100 * len(samples))) - 1)
    return samples[k]

print(f"mean = {statistics.mean(samples):7.1f} ms   <- looks 'okay'")
print(f"p50  = {pct(50):7.1f} ms")
print(f"p95  = {pct(95):7.1f} ms")
print(f"p99  = {pct(99):7.1f} ms   <- 1 in 100 users waits this long")
print(f"max  = {samples[-1]:7.1f} ms")
```

### Queues explain everything: Little's Law and the "hockey stick"

A server is a queue. Requests arrive, wait in line, get served, and leave.

**Little's Law:** `L = λ × W`. Here *L* is the number of requests inside the system, *λ* (lambda) is the arrival rate, and *W* is the time each request spends inside. If 200 requests/s arrive and each takes 0.05 s, then on average 10 requests are in flight. Little's Law tells you how many workers, connections, and threads you need.

**Utilisation and the hockey stick:** when a server is 50% busy, a new request usually finds it free. At 90% busy it usually has to queue. At 99% the queue grows without limit. For the simplest queue model (M/M/1) the time in the system is `W = 1 / (μ − λ)`, where μ is the service rate. As λ gets close to μ, W heads to infinity:

```python
# hockey_stick.py — why latency explodes near 100% utilisation
mu = 100.0  # the server can finish 100 req/s (10 ms each)
for util in [0.5, 0.7, 0.8, 0.9, 0.95, 0.99]:
    lam = util * mu
    w_ms = 1000 / (mu - lam)
    print(f"utilisation {util:>4.0%}: avg time in system {w_ms:7.1f} ms")
```

You will see 20 ms at 50% and 1000 ms at 99%. **The engineer's version:** capacity planning targets 60–70% utilisation at peak, so a traffic spike or a lost node doesn't push you onto the vertical part of the curve. "Breaking point" in a load test means the *knee* of this curve, where p99 starts climbing faster than RPS.

### Vertical vs horizontal scaling

- **Vertical (scale up):** buy a bigger machine. One doctor gets faster tools. It's simple and needs no code change, but there's a ceiling, it's expensive near the top, and it is still one machine that can die.
- **Horizontal (scale out):** add more machines. You hire more doctors. In theory there's no ceiling, and one dying is survivable. The catch is that the machines must not depend on local memory, and something has to share out the work.

**The engineer's version:** Amdahl's law limits horizontal gains. If 10% of the work is serial (a single DB row lock, one global counter), the maximum speed-up is 10×, no matter how many servers you add. Scaling out the stateless tier usually just moves the bottleneck to the database. You will see this today with Redis/Postgres.

### Stateless servers

A server is **stateless** if any instance can answer any request. Anything that must survive between requests (sessions, carts, queue positions, uploaded files) lives in a shared store: Postgres, Redis, or S3.

Analogy: if each clinic receptionist keeps the token numbers in their own notebook, two receptionists will both hand out token #5. Put the token counter on one shared display and you can add as many receptionists as you like.

Things that quietly make servers stateful:
- in-memory sessions or caches (`dict` at module level)
- files written to local disk (uploads, generated PDFs)
- in-process schedulers (`while True: sleep(60)`) that run on *every* replica
- WebSocket connections (Day 26). Each one is pinned to one server, so broadcast needs Redis pub/sub.

### Load balancers

A **load balancer (LB)** is the receptionist at the hospital gate who sends each patient to a free doctor.

```mermaid
flowchart LR
  U[Users] --> LB[Nginx load balancer]
  LB -->|least_conn| A1[api replica 1]
  LB --> A2[api replica 2]
  LB --> A3[api replica 3]
  A1 & A2 & A3 --> R[(Redis: shared state)]
  A1 & A2 & A3 --> P[(Postgres)]
```

**The engineer's version:**
- **L4 vs L7:** an L4 LB (AWS NLB) forwards TCP connections and never reads the HTTP inside. An L7 LB (Nginx, Envoy, AWS ALB) parses HTTP, so it can route by path or header, retry, add headers, and terminate TLS.
- **Algorithms:** round robin, least connections (best when requests vary in cost), IP hash or consistent hash (sticky). Use sticky only when you really must, because it defeats even spreading.
- **Health checks:** take a dead replica out of rotation. OSS Nginx does *passive* checks (`max_fails`, `fail_timeout`). Cloud LBs and Kubernetes do *active* probes against `/healthz`.
- **Retries:** `proxy_next_upstream` retries a failed request on another replica. That's safe for GET. For POST, retries need idempotency keys (Day 50).
- The LB itself must not be a single point of failure. Cloud LBs are managed and redundant. On your own machines you'd run two LBs with a floating IP (keepalived) or DNS failover.

## Live example: build it with me

You will build ClinicQueue's two hottest endpoints, put them behind Nginx, measure, scale, and measure again. You need Docker (Compose v2) and `uv`.

### 1. The API

```bash
mkdir clinicqueue-loadtest && cd clinicqueue-loadtest
mkdir app
```

```python
# app/main.py
import asyncio
import hashlib
import os
import socket
import time

from fastapi import FastAPI, Request
from redis.asyncio import Redis

app = FastAPI(title="ClinicQueue (load-test edition)")
redis = Redis.from_url(os.environ.get("REDIS_URL", "redis://localhost:6379/0"), decode_responses=True)
HOST = socket.gethostname()  # container id: shows WHICH replica answered

# BAD on purpose: state in process memory. Two replicas = two different counters.
local_counter = 0


@app.middleware("http")
async def tag_response(request: Request, call_next):
    start = time.perf_counter()
    response = await call_next(request)
    response.headers["X-Served-By"] = HOST  # so you can see the LB spreading load
    response.headers["Server-Timing"] = f"app;dur={(time.perf_counter() - start) * 1000:.1f}"
    return response


@app.get("/healthz")
async def healthz():
    await redis.ping()  # healthy = can reach its dependencies
    return {"ok": True, "host": HOST}


@app.get("/slots")
async def slots():
    # I/O-bound: pretend a 30 ms DB query. await = the worker serves others while waiting.
    await asyncio.sleep(0.03)
    return {"doctor": "Dr. Rao", "free": ["10:00", "10:15", "10:45"]}


@app.post("/book-local")
async def book_local():
    global local_counter
    local_counter += 1  # each replica has its OWN copy -> duplicate token numbers
    return {"token": local_counter, "host": HOST}


@app.post("/book")
async def book():
    # CPU-bound: ~20 ms of hashing, like signing a receipt. It BLOCKS this worker's event loop,
    # so one replica can only do roughly (CPU cores / 0.02 s) of these per second.
    digest = hashlib.pbkdf2_hmac("sha256", b"patient-42", b"clinic-salt", 20_000).hex()
    token = await redis.incr("queue:dr-rao")  # shared, atomic counter: stateless server
    return {"token": token, "receipt": digest[:10], "host": HOST}
```

```text
# app/requirements.txt
fastapi>=0.115
uvicorn[standard]>=0.30
redis>=5.0
```

```dockerfile
# app/Dockerfile
FROM python:3.13-slim
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY main.py .
# 1 worker per container: we scale by adding containers, which is easier to reason about
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
```

### 2. Nginx as the load balancer

```nginx
# nginx.conf
resolver 127.0.0.11 valid=5s ipv6=off;   # Docker's internal DNS; re-resolve every 5 s

upstream clinic {
    zone clinic 64k;                       # shared memory, needed for 'resolve'
    least_conn;                            # send to the replica with fewest open requests
    server api:8000 resolve max_fails=3 fail_timeout=10s;  # 'api' resolves to EVERY replica
    keepalive 64;                          # reuse TCP connections to the replicas
}

server {
    listen 80;
    location / {
        proxy_pass http://clinic;
        proxy_http_version 1.1;
        proxy_set_header Connection "";    # required for upstream keepalive
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_connect_timeout 2s;
        proxy_read_timeout 10s;
        proxy_next_upstream error timeout http_502 http_503;  # retry on another replica
    }
}
```

The `resolve` flag on an upstream server is available in open-source Nginx since 1.27.3. On an older image, run `docker compose restart nginx` after scaling so it picks up the new replicas.

### 3. Compose: small "VMs" so the limits show up on a laptop

```yaml
# compose.yaml
services:
  api:
    build: ./app
    environment:
      REDIS_URL: redis://redis:6379/0
    deploy:
      resources:
        limits:
          cpus: "0.5"        # each replica = half a CPU, like a small cloud instance
          memory: 256M
    depends_on: [redis]
  redis:
    image: redis:8-alpine
  nginx:
    image: nginx:stable-alpine
    ports: ["8080:80"]
    volumes: ["./nginx.conf:/etc/nginx/conf.d/default.conf:ro"]
    depends_on: [api]
```

```bash
docker compose up -d --build --scale api=1
curl -i localhost:8080/slots          # look for X-Served-By
```

### 4. Prove that state in memory breaks scaling

```bash
docker compose up -d --scale api=2
for i in $(seq 1 6); do curl -s -X POST localhost:8080/book-local; echo; done
# {"token":1,"host":"a1b2..."}  {"token":1,"host":"c3d4..."}  {"token":2,...}  <- duplicate tokens!
for i in $(seq 1 6); do curl -s -X POST localhost:8080/book; echo; done
# tokens 1,2,3,4,5,6 from both hosts: Redis is the single source of truth
```

### 5. Load test with Locust (Python)

```python
# locustfile.py
from locust import HttpUser, between, task


class Patient(HttpUser):
    wait_time = between(0.5, 1.5)  # think time: real users pause between clicks

    @task(5)  # weight: viewing slots is 5x more common than booking
    def view_slots(self):
        self.client.get("/slots")

    @task(1)
    def book(self):
        # name= groups the stats; catch_response lets us decide what counts as failure
        with self.client.post("/book", name="/book", catch_response=True) as r:
            if r.status_code != 200 or "token" not in r.text:
                r.failure(f"bad booking: {r.status_code}")
```

```bash
docker compose up -d --scale api=1
uvx locust -f locustfile.py --headless -u 300 -r 20 -t 2m -H http://localhost:8080 --csv one_replica
# opens no UI; prints a table every few seconds and writes one_replica_stats.csv
```

Drop `--headless` and open http://localhost:8089 to watch live charts of RPS and percentiles while you ramp up.

### 6. Load test with k6 (JavaScript, single binary)

```js
// load.js — run: k6 run load.js   (install: brew install k6, or use the grafana/k6 Docker image)
import http from "k6/http";
import { check, sleep } from "k6";

const BASE = __ENV.BASE || "http://localhost:8080";

export const options = {
  stages: [
    { duration: "30s", target: 50 },   // warm up
    { duration: "1m", target: 200 },   // normal peak
    { duration: "1m", target: 500 },   // push past the knee
    { duration: "30s", target: 0 },    // recover
  ],
  thresholds: {
    http_req_failed: ["rate<0.01"],                    // < 1% errors
    http_req_duration: ["p(95)<300", "p(99)<800"],     // the SLO; k6 exits non-zero if broken
  },
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
};

export default function () {
  const r = http.get(`${BASE}/slots`);
  check(r, { "slots 200": (res) => res.status === 200 });
  if (Math.random() < 0.2) {
    const b = http.post(`${BASE}/book`);
    check(b, { "booked": (res) => res.status === 200 });
  }
  sleep(1);
}
```

```bash
k6 run load.js
# or with Docker on Mac/Windows:
docker run --rm -i -e BASE=http://host.docker.internal:8080 grafana/k6 run - < load.js
```

### 7. Scale out and compare

```bash
docker compose up -d --scale api=3
k6 run load.js
```

Here is the *shape* of result to expect (illustrative numbers; yours depend on your machine, and the shape is the point):

| Replicas | Peak RPS before errors | p50 | p95 | p99 | First thing to saturate |
|---|---|---|---|---|---|
| 1 | ~110 | 45 ms | 900 ms | 2.1 s | replica CPU (`/book` hashing) |
| 3 | ~320 | 38 ms | 160 ms | 420 ms | your laptop's real cores / the load generator |

Run `docker stats` in another terminal during the test. With one replica you'll see it pinned at 50% (its 0.5 CPU limit) while p99 climbs. That is the hockey stick from the theory section.

## Today's challenge

**Problem statement:** A clinic chain in Pune wants to put ClinicQueue in all 40 branches. Every morning at 9:00, when booking opens, about 2,000 patients try to book within five minutes. The owner asks: "Will it hold? How many servers do I need?" Guessing isn't an answer. You need a measured capacity number and a scaling plan.

**Must have:**
- Compose stack with Nginx + `api` scaled to 1, 2, and 3 replicas + Redis.
- Locust *and* k6 scripts. The k6 script enforces thresholds (p95 < 300 ms, errors < 1%).
- A results table (replicas vs max RPS at SLO, p50/p95/p99) in the README.
- A demonstration that `/book-local` gives duplicate tokens and `/book` doesn't.
- A one-paragraph "what broke first and why" analysis.

**Stretch goals:**
- Kill one replica mid-test (`docker kill <id>`) and report the error spike and how fast Nginx routed around it.
- Move the hashing to `run_in_threadpool` or `uvicorn --workers 2` and measure the difference.
- Add a real Postgres query to `/slots` and find the point where the DB, not the API, is the bottleneck.
- Export k6 results to JSON (`--summary-export`) and plot latency vs RPS with matplotlib.

## Step-by-step plan

1. Create the repo layout from the live example and run `docker compose up -d --build`.
2. `curl` each endpoint through port 8080. Confirm `X-Served-By` changes when there are 2+ replicas.
3. Run the `/book-local` vs `/book` experiment and paste the output into the README.
4. With 1 replica, run the k6 ramp. Write down the stage where p95 crosses 300 ms. That's your knee.
5. Repeat with 2 and 3 replicas. Watch `docker stats` and note which container is hottest.
6. Run Locust headless with `--csv` for each configuration and keep the CSV files in `results/`.
7. Use Little's Law to estimate how many concurrent requests the 9 a.m. rush creates, then pick a replica count that keeps utilisation under 70%.
8. Write up the results and push.

## Ship it: deploy + push to GitHub

```bash
git init && git add . && git commit -m "ClinicQueue load test: nginx LB + replicas + k6/locust"
gh repo create clinicqueue-loadtest --public --source=. --push
```

README must contain: the architecture diagram (Mermaid), how to run (`docker compose up`, the k6/Locust commands), the results table, your bottleneck analysis, and your capacity recommendation for the clinic chain.

Optional CI: add a GitHub Actions job that runs `docker compose up -d` and then a *short* k6 smoke test (10 VUs, 20 s) with thresholds, so a pull request that makes `/slots` 10× slower fails the build. Use the official `grafana/setup-k6-action` and `grafana/run-k6-action` actions. **Never** load test a system you don't own, and never point a big test at a shared free-tier service.

## How professionals do it (going deeper)

- **Test types:** *smoke* (tiny, checks the script works), *load* (expected peak), *stress* (beyond peak, to find the knee), *spike* (Tatkal: 0 → max in seconds), *soak* (hours at normal load, which finds memory leaks and connection-pool exhaustion).
- **Open vs closed models:** Locust and basic k6 VUs are *closed*: a slow server slows the users down, which hides overload (this is called "coordinated omission"). Real traffic is *open*: users keep arriving whether or not you're slow. In k6 use the `constant-arrival-rate` / `ramping-arrival-rate` executors for honest numbers.
- **The load generator can be the bottleneck.** If the machine running k6 is at 100% CPU, your numbers describe the laptop, not the server. Professionals run generators on separate machines or use k6 Cloud / distributed Locust (`--master` / `--worker`).
- **Measure the right thing:** test with production-like data sizes, warm caches *and* cold caches, and the real mix of endpoints. Get that mix from your access logs.
- **Connection pools are the hidden ceiling.** 10 replicas × 20 DB connections = 200 Postgres connections, and Postgres may top out well before that. This is why PgBouncer exists (Day 52).
- **Autoscaling** (Kubernetes HPA, Cloud Run, ECS) reacts in tens of seconds to minutes. A Tatkal-style spike is over before new pods are ready, so for known events you *pre-scale*, and for unknown ones you shed load (rate limit, queue, return a "try again" page) instead of falling over.
- **Graceful degradation:** during IPL, Hotstar turned off non-essential features (recommendations, some personalisation) to protect the video stream. Decide in advance which features you'd switch off.
- **Common mistakes:** testing from the same laptop that runs the app; only reporting the average; forgetting think time (`sleep`); load testing `localhost` without the LB/TLS; reusing one user account, so every request hits the same cache entry.

## Check yourself

1. Your API's mean latency is 80 ms but users complain it's slow. What would you look at, and why?
<details><summary>Answer</summary>The p95/p99. The mean hides the tail. If p99 is 3 s, every user who makes 50 requests per session will very likely see at least one 3-second wait. Then find what's in the tail: GC pauses, cold cache misses, lock waits, or one slow dependency.</details>

2. Why did adding replicas with `/book-local` produce duplicate tokens?
<details><summary>Answer</summary>Each process has its own `local_counter` in memory. The LB spreads requests across replicas, so each counter increments independently. State that must be shared has to live in a shared store with atomic operations (Redis `INCR`, a DB sequence).</details>

3. With 1 replica the CPU sits at 50% (its limit) and p99 explodes. You add 9 more replicas but RPS only doubles. What's going on?
<details><summary>Answer</summary>The bottleneck moved. It's probably the real CPU cores on the host (or the load generator), Redis/Postgres, or a serial section (Amdahl's law). Check `docker stats` and dependency latency to find the new limit.</details>

4. 400 requests/s arrive and each spends 0.25 s in the system. How many are in flight, and what does that mean for your DB pool?
<details><summary>Answer</summary>Little's Law: L = 400 × 0.25 = 100 in flight. If each holds a DB connection the whole time, you need around 100 connections across the fleet (plus headroom), or you must shorten the time connections are held.</details>

5. Why is it risky to let Nginx retry a failed `POST /book` on another replica?
<details><summary>Answer</summary>The first replica may have booked successfully and then timed out before replying. A retry would book twice. POST isn't idempotent unless you add idempotency keys. That's why Nginx by default doesn't retry non-idempotent methods after the request has been sent.</details>

6. What would happen in a closed-model load test if the server slowed down to 5 s per request?
<details><summary>Answer</summary>Each virtual user waits for the response before sending again, so the arrival rate drops on its own. The test then reports fewer, slower requests and hides how bad real overload would be. An open (arrival-rate) model keeps sending at the target rate and shows the queue growing.</details>

## Learn more

- [k6 documentation (Grafana)](https://grafana.com/docs/k6/latest/), including executors and thresholds
- [Locust documentation](https://docs.locust.io/en/stable/)
- [NGINX: HTTP load balancing](https://nginx.org/en/docs/http/load_balancing.html)
- [The System Design Primer (GitHub)](https://github.com/donnemartin/system-design-primer), sections on scalability and load balancers
- [ByteByteGo blog](https://blog.bytebytego.com/): visual explainers on scaling and load balancing
- [Designing Data-Intensive Applications (Kleppmann)](https://dataintensive.net/), chapter 1 on describing load and performance
