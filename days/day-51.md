# Day 51 — System design 4: queues and background jobs

> **Goal:** move slow work (a 300-page PDF) out of the request, into a queue and a worker, with progress reporting, retries that resume instead of restarting, and a dead-letter queue for jobs that can't succeed. · **Time:** ~5 hours · **You will ship:** a FastAPI + RQ PDF-processing service (web + worker + Redis) deployed on Render as a web service plus a background worker.

## Why this matters in the real world

When you upload your Aadhaar and PAN on a loan app, the screen says "Verifying your documents, we'll notify you". The app hasn't frozen. It handed the OCR, face match, and CKYC lookups to **background workers** and gave you a ticket number. When you book on IRCTC, the confirmation SMS and e-ticket email are not sent inside your booking request. They are queued, and a separate fleet sends them. If the SMS gateway is slow, your booking still completes in a second.

Swiggy's order flow puts dozens of steps on queues: notify the restaurant, find a delivery partner, send push notifications, update analytics. Zerodha processes end-of-day contract notes for millions of traders as a batch of queued jobs.

The rule is simple: **a web request should finish in well under a second or two.** Anything slower (PDFs, emails, video, LLM pipelines, reports) goes to a queue. Platforms enforce this whether you like it or not. Proxies and serverless functions kill long requests, and users close the tab.

## Concepts, explained simply

### Request/response vs job queue

Analogy: at a busy photocopy shop, you hand over a 300-page thesis. The shopkeeper doesn't make you stand at the counter for 40 minutes. He gives you a token ("number 17"), puts your thesis in the tray, and his assistant copies it in the back room. You can ask "how far along is 17?" and come back when it's ready.

```mermaid
sequenceDiagram
  participant U as Student
  participant API as FastAPI (web)
  participant Q as Redis queue
  participant W as Worker
  U->>API: POST /documents (300 pages)
  API->>Q: enqueue job pdf-42
  API-->>U: 202 Accepted, Location: /jobs/pdf-42
  W->>Q: take next job
  loop every page
    W->>W: OCR + chunk + embed
    W->>Q: save progress 10%, 20%...
  end
  U->>API: GET /jobs/pdf-42
  API->>Q: read status + progress
  API-->>U: {"status":"started","progress":40}
```

**The engineer's version:** the web tier becomes a thin *producer* and returns `202 Accepted` with a job id. A broker (Redis, RabbitMQ, SQS) holds the work durably. *Consumers* (workers) pull jobs at their own pace. You've decoupled *accepting* work from *doing* it. You can scale workers separately from web servers, survive spikes (the queue absorbs them, which is called *load levelling*), and retry failures without the user waiting.

### Delivery guarantees, and why every job must be idempotent

Three promises a queue can make:
- **At most once:** a job might be lost, but never runs twice.
- **At least once:** a job is never lost, but might run twice. A worker crashes after doing the work and before saying "done", so the job is handed out again.
- **Exactly once:** across a network this is impossible in general. What systems actually provide is "at least once + idempotent processing" = *effectively once*.

Nearly all real queues are at-least-once, so **write every job so that running it twice is harmless.** Ways to do that: deterministic job ids (no duplicate enqueue), checkpoints (skip pages already done), upserts instead of inserts, and idempotency keys when you call payment or SMS APIs (Day 50).

### Retries, backoff, and why checkpoints matter

Some failures are *transient* (the OCR API timed out, a deadlock, a 503). Retrying after a pause usually works. Others are *permanent* (corrupt PDF, invalid input). Retrying those forever wastes money and clogs the queue.

- **Exponential backoff with jitter:** wait 2 s, 5 s, 10 s, 30 s... plus randomness, so 1,000 failed jobs don't all retry in the same second and knock over the recovering service again.
- **Retry limit:** after *N* attempts, stop.

Checkpoints change the maths. If each page has a 1% chance of a transient failure, a 300-page job with no checkpoints succeeds in one attempt with probability 0.99³⁰⁰ ≈ **4.9%**. Restarting from page 1 each time, it will almost never finish. With per-page checkpoints, each retry continues from where it stopped. You expect about 3 failures over the whole document (300 × 1%), so 6 retries are plenty.

### Dead-letter queue (DLQ)

A job that has used up all its retries goes to a **dead-letter queue**, a "failed, needs a human" pile, instead of disappearing or retrying forever. Engineers get alerted, inspect the error, fix the bug or the data, and **replay** the job.

Analogy: undeliverable India Post letters go to the Returned Letter Office. They aren't burned, and they aren't delivered to random houses either.

### Timeouts, visibility, poison messages, backpressure

- **Job timeout:** kill a job that runs too long. Otherwise a stuck PDF holds a worker hostage forever.
- **Visibility timeout / heartbeat:** if a worker dies mid-job, the broker must notice and hand the job to someone else. In SQS that's the visibility timeout; in RQ the worker's heartbeat expires and the job is moved to the failed registry.
- **Poison message:** a job that crashes the worker every time. Without a retry limit and a DLQ it cycles forever.
- **Backpressure:** if producers outpace workers, the queue grows without limit. Monitor queue depth and the *age of the oldest job*. Respond by autoscaling workers, rejecting new work (`429`/`503`), or prioritising (a separate high-priority queue for paying users).

### Choosing a tool (December 2026)

| Tool | What it is | When |
|---|---|---|
| **RQ** (3.x) | Simple Redis-backed queue for Python; plain functions | Small-to-medium apps, easy to learn. **We use it today.** |
| **Celery** (5.x) | The heavyweight: Redis/RabbitMQ brokers, chords, beat scheduler | Large Python shops, complex workflows |
| **Dramatiq** | Simpler than Celery, good defaults, RabbitMQ/Redis | A middle ground |
| **Arq** | asyncio-native Redis queue | The project README says it is in *maintenance-only mode*, so avoid it for new projects |
| **Inngest / Temporal / Vercel Queues** | *Durable execution*: steps are checkpointed by the platform, with retries and sleeps for days | Multi-step workflows, serverless apps |
| **SQS / Pub/Sub / RabbitMQ** | Managed or standalone brokers, language-agnostic | Cross-service messaging (Day 53) |

## Live example: build it with me

```bash
mkdir pdf-jobs && cd pdf-jobs
uv init --python 3.12 && uv add fastapi "uvicorn[standard]" "rq>=3" redis
docker run -d --name redis -p 6379:6379 redis:8-alpine
```

### 1. The job (runs in the worker process)

```python
# tasks.py
import json
import random
import time
from datetime import datetime, timezone

from rq import get_current_job


def process_pdf(doc_id: str, pages: int, fail_rate: float = 0.0) -> dict:
    """Pretend-OCR a PDF page by page. Idempotent and resumable via a checkpoint set."""
    job = get_current_job()          # the RQ Job running this function
    r = job.connection               # the same Redis connection RQ uses
    done_key = f"pdf:{doc_id}:done"  # checkpoint: page numbers already finished
    for page in range(1, pages + 1):
        if r.sismember(done_key, page):
            continue                 # a retry skips finished pages instead of redoing them
        time.sleep(0.05)             # pretend: OCR + chunk + embed one page (~15 s for 300)
        if random.random() < fail_rate:
            raise ConnectionError(f"OCR API timed out on page {page}")  # transient failure
        r.hset(f"pdf:{doc_id}:text", page, f"text of page {page}")      # the page's output
        r.sadd(done_key, page)       # mark done only AFTER the output is saved
        if page % 10 == 0 or page == pages:
            job.meta.update(progress=round(page / pages * 100), page=page)
            job.save_meta()          # writes only .meta, so it's cheap enough to call often
    r.expire(done_key, 86_400)
    return {"doc_id": doc_id, "pages": pages}


def to_dead_letter(job, connection, exc_type, exc_value, traceback):
    """RQ calls this on EVERY failed attempt. Only dead-letter when no retries are left."""
    if job.retries_left:             # > 0 means RQ is about to retry it
        return
    connection.lpush("dead_letter:pdf", json.dumps({
        "job_id": job.id, "args": list(job.args), "error": repr(exc_value),
        "failed_at": datetime.now(timezone.utc).isoformat()}))
    # in production: also alert (Slack/PagerDuty) here
```

### 2. The API (producer + status)

```python
# api.py
import json
import os

from fastapi import FastAPI, HTTPException, Response
from pydantic import BaseModel, Field
from redis import Redis
from rq import Callback, Queue, Retry
from rq.exceptions import DuplicateJobError, NoSuchJobError
from rq.job import Job
from rq.registry import FailedJobRegistry

from tasks import process_pdf, to_dead_letter

redis = Redis.from_url(os.environ.get("REDIS_URL", "redis://localhost:6379/0"))
queue = Queue("pdf", connection=redis)
app = FastAPI(title="PDF jobs")


class DocIn(BaseModel):
    doc_id: str = Field(pattern=r"^[a-z0-9-]{3,40}$")
    pages: int = Field(gt=0, le=2000)
    fail_rate: float = Field(default=0.0, ge=0, le=1)  # demo knob: simulate a flaky OCR API


@app.post("/documents", status_code=202)
def submit(doc: DocIn, response: Response):
    job_id = f"pdf-{doc.doc_id}"  # deterministic id: double-clicking "Upload" can't enqueue twice
    try:
        job = queue.enqueue(
            process_pdf, doc.doc_id, doc.pages, doc.fail_rate,
            job_id=job_id, unique=True,                     # raises DuplicateJobError if it exists
            retry=Retry(max=6, interval=[1, 2, 5, 10, 20, 30]),  # backoff between attempts
            on_failure=Callback(to_dead_letter),
            job_timeout=600,                                # kill if a single attempt > 10 min
            result_ttl=3600, failure_ttl=7 * 86_400)        # keep failures a week for debugging
    except DuplicateJobError:
        job = Job.fetch(job_id, connection=redis)
    response.headers["Location"] = f"/jobs/{job.id}"
    return {"job_id": job.id, "status": job.get_status()}


@app.get("/jobs/{job_id}")
def status(job_id: str):
    try:
        job = Job.fetch(job_id, connection=redis)
    except NoSuchJobError:
        raise HTTPException(404, "no such job (or its result expired)")
    body = {"job_id": job.id, "status": job.get_status(), "progress": job.meta.get("progress", 0),
            "retries_left": job.retries_left}
    if body["status"] == "finished":
        body["result"] = job.return_value()
    elif body["status"] == "failed":
        body["error"] = job.latest_result().exc_string.strip().splitlines()[-1]
    return body


@app.get("/dead-letter")
def dead_letter():
    return [json.loads(x) for x in redis.lrange("dead_letter:pdf", 0, 49)]


@app.post("/dead-letter/{job_id}/replay", status_code=202)
def replay(job_id: str):
    registry = FailedJobRegistry(queue=queue)   # RQ's own record of failed jobs
    if job_id not in registry.get_job_ids():
        raise HTTPException(404, "job is not in the failed registry")
    registry.requeue(job_id)                    # back on the queue; checkpoints mean it resumes
    return {"requeued": job_id}
```

### 3. Run it: one web process, two workers

```bash
# Terminal 1: API
uv run uvicorn api:app --port 8000
# Terminals 2 and 3: workers (--with-scheduler is needed for Retry intervals)
uv run rq worker pdf --with-scheduler --url redis://localhost:6379/0
# macOS tip: if a worker crashes with an "objc ... fork()" error, run
#   export OBJC_DISABLE_INITIALIZE_FORK_SAFETY=YES   (or add  -w rq.worker.SimpleWorker)
```

```bash
# A healthy 300-page job
curl -s -X POST localhost:8000/documents -H 'content-type: application/json' \
     -d '{"doc_id":"dbms-notes","pages":300}'
# {"job_id":"pdf-dbms-notes","status":"queued"}
watch -n1 'curl -s localhost:8000/jobs/pdf-dbms-notes'   # progress 10 -> 20 -> ... -> finished

# A flaky OCR API: 1% failure per page. Retries RESUME, so it still finishes.
curl -s -X POST localhost:8000/documents -H 'content-type: application/json' \
     -d '{"doc_id":"os-notes","pages":300,"fail_rate":0.01}'
# worker log: "OCR API timed out on page 87" ... retry in 1s ... continues at page 87 ... finished

# A broken document: always fails -> 6 retries (~70 s of backoff) -> dead letter
curl -s -X POST localhost:8000/documents -H 'content-type: application/json' \
     -d '{"doc_id":"corrupt-scan","pages":50,"fail_rate":1.0}'
sleep 90; curl -s localhost:8000/dead-letter
# [{"job_id":"pdf-corrupt-scan","args":["corrupt-scan",50,1.0],"error":"ConnectionError(...)",...}]

# Kill a worker with Ctrl+C in the middle of a job and watch the other one carry on with new jobs.
uv run rq info --url redis://localhost:6379/0     # queue depth, workers, failed count
```

Try the checkpoint experiment: remove the `sismember` check and the `os-notes` job will usually burn all 7 attempts and land in the dead-letter queue (each attempt succeeds with only ~5% probability, so 7 attempts give ~30%). With checkpoints you expect ~3 failures in total, well within 6 retries. Write both outcomes in your README.

## Today's challenge

**Problem statement:** The "Chat with your syllabus PDF" bot (Day 40) times out when a professor uploads a 300-page scanned textbook. The request has to OCR, chunk, and embed everything before it returns. Render's proxy and the browser give up, the professor retries, and now two half-finished copies are being processed. Make uploads instant, processing reliable, and progress visible.

**Must have:**
- `POST /documents` returns `202` + job id in under 200 ms, regardless of PDF size.
- A worker processes pages with checkpoints. Retrying resumes rather than restarting.
- Retries with backoff for transient errors. Permanent errors (e.g. `ValueError("not a PDF")`) should fail fast. Hint: catch them and don't re-raise into a retry.
- A dead-letter list + replay endpoint, and a progress bar in a tiny HTML page polling `/jobs/{id}`.
- Duplicate uploads of the same file (hash its bytes for the `doc_id`) don't create a second job.

**Stretch goals:**
- Real PDFs: use `pypdf` to extract text per page, and push the original file to object storage (Day 25) instead of Redis.
- Push progress over SSE (Day 26) instead of polling.
- Two queues, `pdf-high` and `pdf-low`, with workers started as `rq worker pdf-high pdf-low` (strict priority order).
- Rebuild the same flow in Celery or Inngest and write half a page on the differences.

## Step-by-step plan

1. Start Redis, write `tasks.py`, and call `process_pdf` once from a REPL via `queue.enqueue` to see it in `rq info`.
2. Add `api.py` and run the three curl scenarios. Watch the worker logs.
3. Prove resumption: kill the worker (Ctrl+C twice) at 40%, restart it, and check that the job continues. RQ moves abandoned jobs to the failed registry, so you may need to replay it. Note what you observe.
4. Write pytest tests using `SimpleWorker(...).work(burst=True)` with `fakeredis[lua]`, so the tests don't need a real Redis: one happy path, one retry-then-success, one dead-letter.
5. Build the HTML progress page (plain `fetch` every second).
6. Add permanent vs transient error handling.
7. Deploy: web service + background worker sharing one Redis.

## Ship it: deploy + push to GitHub

```bash
printf ".venv/\n.env\n" > .gitignore
git init && git add . && git commit -m "PDF jobs: FastAPI + RQ, retries, checkpoints, DLQ"
gh repo create pdf-jobs --public --source=. --push
```

On Render: create a **Key Value** (Redis-compatible) instance or use Upstash, and copy its URL. Create a **Web Service** with start command `uv run uvicorn api:app --host 0.0.0.0 --port $PORT` and a **Background Worker** with start command `uv run rq worker pdf --with-scheduler --url $REDIS_URL`. Set `REDIS_URL` on both from the dashboard (never commit it). Check Render's pricing page for whether background workers are available on your plan. A `render.yaml` blueprint in the repo makes this reproducible. The README should include the sequence diagram, the three scenarios with real output, the retry/DLQ policy, and the checkpoint experiment results.

## How professionals do it (going deeper)

- **Queue depth and oldest-job age are your key metrics.** Alert when the oldest job is older than your promise ("documents ready in 10 minutes"). Autoscale workers on queue depth (KEDA does this on Kubernetes).
- **Separate queues by workload.** Fast jobs (emails) must not wait behind 20-minute PDFs. Use different queues and worker pools, possibly on different machine sizes (GPU workers for embeddings).
- **Small payloads:** enqueue *ids and URLs*, not 50 MB of PDF bytes. The worker fetches the data. Redis is RAM.
- **Transactional enqueue:** if you write a DB row and then enqueue, a crash in between loses the job. If you enqueue first, the worker may run before the row exists. The robust fix is the outbox pattern (Day 53).
- **Graceful shutdown:** on deploy, workers get SIGTERM. RQ finishes the current job (warm shutdown) unless you kill it again. Set your platform's shutdown grace period longer than a typical job, or make jobs short and resumable.
- **Scheduling:** periodic jobs (nightly reports) use a single scheduler (RQ's `--with-scheduler`, Celery beat, or platform cron). Never put `while True: sleep` in every web replica, or you get N copies of the job.
- **Common mistakes:** jobs that aren't idempotent (double emails); unlimited retries; no job timeout; catching all exceptions inside the job so failures look like successes; storing results forever (Redis fills up, so set `result_ttl`); importing heavy ML models per job instead of once per worker process.

## Check yourself

1. Why return `202 Accepted` instead of `200 OK` from `POST /documents`?
<details><summary>Answer</summary>202 means "I've accepted your request but haven't finished it". The work will happen asynchronously. Together with a `Location` header pointing at the job status, it tells the client to poll (or subscribe) for the outcome. A 200 would wrongly suggest the processing is complete.</details>

2. A worker sends the "your PDF is ready" email and then crashes before RQ marks the job finished. What happens next, and how do you avoid a duplicate email?
<details><summary>Answer</summary>The job counts as abandoned or failed, and a retry or replay runs it again (at-least-once delivery), so the email goes twice. Store "email sent for doc X" (a Redis SET NX or a DB unique row) before or atomically with sending, or pass an idempotency key to the email provider, and skip if it's already done.</details>

3. Each page has a 2% transient failure rate. Roughly what's the chance a 300-page job finishes in one attempt without checkpoints? With checkpoints?
<details><summary>Answer</summary>0.98³⁰⁰ ≈ 0.23%. Without checkpoints it will almost never finish within a handful of retries. With checkpoints each attempt keeps its progress, so you expect about 6 failures in total (300 × 0.02). Allow 10 or more retries, or the job will still sometimes run out.</details>

4. What's a poison message, and which two features stop it from hurting the system?
<details><summary>Answer</summary>A job that fails (or crashes the worker) every time it runs. A retry limit stops it from cycling forever, and a dead-letter queue parks it for a human to inspect and replay after a fix.</details>

5. What would happen if you ran the scheduler inside every one of 5 web replicas?
<details><summary>Answer</summary>Every periodic job would run 5 times (5 nightly reports, 5 reminder SMS per patient). Scheduling needs exactly one leader: a single scheduler process, a distributed lock, or platform cron.</details>

6. Your queue depth keeps growing all day even though no jobs fail. What are your options?
<details><summary>Answer</summary>Producers outpace consumers. Add workers (autoscale on depth), make jobs faster (batching, caching, better code), split slow and fast work into separate queues, shed or delay low-priority work, or apply backpressure (reject or slow new submissions with 429/503 and a clear message).</details>

## Learn more

- [RQ documentation](https://python-rq.org/docs/), including [jobs](https://python-rq.org/docs/jobs/) and [exceptions and retries](https://python-rq.org/docs/exceptions/)
- [Celery documentation](https://docs.celeryq.dev/en/stable/)
- [Inngest docs: durable functions](https://www.inngest.com/docs)
- [AWS Builders' Library: Timeouts, retries, and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)
- [Render: Background workers](https://render.com/docs/background-workers)
- [The System Design Primer: Asynchronism](https://github.com/donnemartin/system-design-primer#asynchronism)
