# Day 59 — Capstone 4: Production-ready (CI/CD, evals, monitoring, load test)

> **Goal:** turn CampusOS from "works on my laptop" into a service you would trust with real students: containers, a CI/CD pipeline with an eval gate, infrastructure as code, monitoring, load testing — then put it in front of 5 real users. · **Time:** ~5 hours · **You will ship:** CampusOS on Cloud Run (or Render) via GitHub Actions + Terraform, with Sentry + Grafana dashboards, and your first 5 users.

## Why this matters in the real world

When IRCTC's Tatkal window opens at 10 am, traffic jumps 50× in a second. When a hospital's appointment system goes down, patients queue at the counter. "Production-ready" means: you find out about problems before users tell you, a bad change cannot reach users without a test catching it, you can roll back in one command, and you know how much load you survive. For AI products there is one more rule: **a prompt change is a code change** — it must pass evals before it ships, or you will silently make answers worse.

Today reuses Docker (Day 30), the CI pipeline (Day 31), Terraform (Day 32), observability + SLOs (Day 34), evals (Day 45), AI observability (Day 46), load testing (Day 48), caching (Day 49) and rate limits (Day 50).

## Concepts, explained simply

### The pipeline as a series of gates

Think of airport security: ID check, bag scan, body scan, boarding-pass scan. Each gate is cheap and catches a different problem; you never reach the plane without passing all of them.

```mermaid
flowchart LR
  PR[Pull request] --> L[lint + types] --> T[unit + API tests with real Postgres/Redis] --> E[evals: answer quality ≥ threshold]
  E --> B[build images, push to GHCR] --> D[deploy to staging] --> S[smoke test] --> P[promote to prod]
  P -.->|error rate spike| R[rollback to previous revision]
```

**The engineer's version:** fast, cheap checks run first so failures are quick. Tests run against real Postgres and Redis as CI service containers (mocking the database hides real bugs like constraint errors). Evals run when AI-related paths change. Images are tagged with the Git SHA, so "what is running in prod?" always has an exact answer and rollback means redeploying the previous SHA.

### Evals as a regression gate

Unit tests check "does `chunk_page` split correctly?". Evals check "does the assistant still answer 'When is the DBMS mini-project due?' correctly, with the right citation?". You keep a **golden set** of 30–60 real questions with expected facts and expected source pages. Each PR computes a score; if it drops below the threshold (or below main by more than a margin), the PR fails. Two kinds of graders (Day 45): cheap deterministic checks (did it cite page 4? did it say "couldn't find" for an out-of-syllabus question?) and an LLM-as-judge for "is this answer correct and complete?".

### The four golden signals + SLOs

Google's SRE book says watch four things for every service: **latency, traffic, errors, saturation**. For an AI service add **cost per answer** and **grounded rate** (share of answers with valid citations). An SLO turns this into a promise: "99% of `/ask` requests get a first token within 3 s over 28 days". The 1% you are allowed to miss is your **error budget** — when it is used up, you stop shipping features and fix reliability (Day 34).

### Load testing: find the cliff before your users do

A system usually does not degrade smoothly; it hits a cliff — DB connection pool exhausted, LLM provider rate limit, worker queue growing forever. You load test to find which cliff comes first and at what number (Day 48). For CampusOS, the read path (course page, doubt list) gets hammered in exam week, while `/ask` is limited mostly by the LLM provider's rate limits and your token budget.

### Real users are the final test

No dashboard tells you that the "Ask" box is hidden below the fold on phones, or that students want answers in Hinglish. Five real users who use it twice beat 500 who sign up once. Your job this week is to watch them, listen, and change the product.

## Live example: build it with me

### 1. A production Dockerfile (`apps/api/Dockerfile`)

```dockerfile
# ---- build stage: install deps with uv into a virtualenv ----
FROM python:3.12-slim AS build
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project        # deps layer: cached until lockfile changes
COPY src ./src
RUN uv sync --frozen --no-dev
# Bake the embedding model into the image: no 90 MB download on every cold start.
RUN .venv/bin/python -c "from sentence_transformers import SentenceTransformer as S; S('sentence-transformers/all-MiniLM-L6-v2')"

# ---- runtime stage: no compilers, no uv, non-root ----
FROM python:3.12-slim
RUN useradd --create-home app
WORKDIR /app
COPY --from=build --chown=app /app /app
COPY --from=build --chown=app /root/.cache/huggingface /home/app/.cache/huggingface
USER app
ENV PATH="/app/.venv/bin:$PATH" PORT=8080
CMD ["sh", "-c", "fastapi run src/campusos/main.py --host 0.0.0.0 --port ${PORT}"]
```

The same image runs the worker with a different command (`arq campusos.worker.WorkerSettings`). One image, many roles = fewer things to build and scan. (In production pin `uv` to a version tag instead of `latest`.)

### 2. Metrics + error tracking (`src/campusos/observability.py`)

```python
import os
import time

import sentry_sdk                      # uv add "sentry-sdk[fastapi]" prometheus-client
from fastapi import FastAPI, Request
from prometheus_client import Counter, Histogram, make_asgi_app

REQUESTS = Histogram("http_request_seconds", "Request latency", ["route", "method", "status"])
ASK_TTFT = Histogram("ask_time_to_first_token_seconds", "Time to first streamed token",
                     buckets=(0.25, 0.5, 1, 1.5, 2, 3, 5, 8))
LLM_TOKENS = Counter("llm_tokens_total", "LLM tokens used", ["kind"])          # kind=input|output
ANSWERS = Counter("ask_answers_total", "Answers by grounding", ["grounded"])   # grounded rate = SLI


def setup(app: FastAPI) -> None:
    if dsn := os.environ.get("SENTRY_DSN"):
        sentry_sdk.init(
            dsn=dsn,
            environment=os.environ.get("APP_ENV", "dev"),
            release=os.environ.get("GIT_SHA"),       # links errors to the exact deploy
            traces_sample_rate=0.1,                  # 10% of requests traced: enough signal, low cost
            send_default_pii=False,                  # never ship student emails to a third party
        )
    app.mount("/metrics", make_asgi_app())           # Prometheus scrapes this (protect it in prod!)

    @app.middleware("http")
    async def timing(request: Request, call_next):
        start = time.perf_counter()
        response = await call_next(request)
        route = request.scope.get("route")
        # Use the route TEMPLATE (/doubts/{doubt_id}/vote), never the raw path: raw paths
        # create one time-series per doubt id and blow up your metrics bill ("cardinality").
        REQUESTS.labels(getattr(route, "path", "unmatched"), request.method,
                        response.status_code).observe(time.perf_counter() - start)
        return response
```

In `answer()` from Day 58, record `ASK_TTFT.observe(...)` when the first text chunk arrives, `LLM_TOKENS.labels("input").inc(...)` after each call and `ANSWERS.labels(str(bool(cited))).inc()` at the end. Point Grafana Cloud's Prometheus scraper (or Grafana Alloy) at `/metrics`, and build one dashboard with: p50/p95 latency by route, 5xx rate, `/ask` TTFT p95, tokens per hour, grounded rate, and ingest queue length (`arq` stores the queue in Redis — export `ZCARD arq:queue` as a gauge). Send LLM traces to Langfuse as on Day 46.

Alerts (only ones that need a human): 5xx rate > 2% for 5 min; `/ask` TTFT p95 > 3 s for 10 min; grounded rate < 70% for 1 h; worker queue > 50 for 15 min.

### 3. Cache the hot read path (`src/campusos/cache.py`)

```python
import json
from collections.abc import Awaitable, Callable

from redis.asyncio import Redis


async def cached(r: Redis, key: str, ttl_s: int, load: Callable[[], Awaitable[object]]) -> object:
    """Cache-aside (Day 49). Deadlines change rarely; exam-week traffic reads them constantly."""
    if (hit := await r.get(key)) is not None:
        return json.loads(hit)
    value = await load()
    await r.set(key, json.dumps(value, default=str), ex=ttl_s)
    return value

# In the deadlines route:   return await cached(r, f"deadlines:{course_id}", 300, lambda: load_deadlines(db, course_id))
# On create/update:         await r.delete(f"deadlines:{course_id}")   # invalidate on write
```

### 4. The evaluation gate (`evals/run_evals.py`)

`evals/golden.jsonl` — one line per case, written from real questions your classmates asked:

```json
{"id": "dbms-01", "course": "<uuid>", "q": "When is the DBMS mini-project due?", "must_include": ["14 March"], "pages": [3]}
{"id": "os-07", "course": "<uuid>", "q": "Is the Banker's algorithm in unit 3?", "must_include": ["unit 3"], "pages": [2]}
{"id": "oos-01", "course": "<uuid>", "q": "Who won the IPL in 2019?", "expect_refusal": true}
```

```python
"""Run: uv run python evals/run_evals.py --threshold 0.85   (exit code 1 = gate fails)"""
import argparse
import asyncio
import json
import os
import sys

import anthropic
from sqlalchemy.ext.asyncio import create_async_engine

from campusos.ai.assistant import answer

judge = anthropic.AsyncAnthropic()
JUDGE_MODEL = os.environ.get("JUDGE_MODEL", "claude-opus-5-5")


async def run_case(engine, case: dict) -> dict:
    text, pages = "", []
    async with engine.connect() as conn:
        async for ev in answer(conn, case["course"], case["q"]):
            if ev["type"] == "text":
                text += ev["text"]
            elif ev["type"] == "citations":
                pages = [c["page"] for c in ev["items"]]
    if case.get("expect_refusal"):
        ok = "couldn't find" in text.lower()
        return {"id": case["id"], "pass": ok, "why": "refusal" if ok else "answered out-of-scope"}
    # Deterministic checks first: cheap, exact, never flaky.
    facts_ok = all(f.lower() in text.lower() for f in case["must_include"])
    cite_ok = any(p in pages for p in case["pages"])
    # LLM-as-judge for overall correctness (Day 45). Ask for a single word to keep it parseable.
    verdict = await judge.messages.create(
        model=JUDGE_MODEL, max_tokens=2000, output_config={"effort": "low"},   # grading is a simple task
        messages=[{"role": "user", "content":
                   f"Question: {case['q']}\nRequired facts: {case['must_include']}\nAnswer: {text}\n\n"
                   "Is the answer correct, consistent with the required facts, and free of invented details? "
                   "Reply with exactly PASS or FAIL."}])
    judged = next((b.text for b in verdict.content if b.type == "text"), "").strip().upper().startswith("PASS")
    return {"id": case["id"], "pass": facts_ok and cite_ok and judged,
            "why": f"facts={facts_ok} cite={cite_ok} judge={judged}"}


async def main(threshold: float) -> int:
    engine = create_async_engine(os.environ["DATABASE_URL"])
    cases = [json.loads(line) for line in open("evals/golden.jsonl") if line.strip()]
    sem = asyncio.Semaphore(4)                        # bounded parallelism: respect provider rate limits

    async def guarded(c):
        async with sem:
            return await run_case(engine, c)

    results = await asyncio.gather(*(guarded(c) for c in cases))
    score = sum(r["pass"] for r in results) / len(results)
    for r in results:
        if not r["pass"]:
            print(f"FAIL {r['id']}: {r['why']}")
    print(f"score={score:.2%} ({sum(r['pass'] for r in results)}/{len(results)}) threshold={threshold:.0%}")
    json.dump({"score": score, "results": results}, open("eval-report.json", "w"), indent=2)
    return 0 if score >= threshold else 1


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--threshold", type=float, default=0.85)
    sys.exit(asyncio.run(main(ap.parse_args().threshold)))
```

Evals need data: CI runs them against a dedicated **eval database** (a Neon branch with the course PDFs already ingested), never production.

### 5. CI/CD (`.github/workflows/ci.yml`)

```yaml
name: ci
on:
  pull_request:
  push: { branches: [main] }
concurrency: { group: ci-${{ github.ref }}, cancel-in-progress: true }   # stop stale runs

jobs:
  api:
    runs-on: ubuntu-latest
    services:                                         # real dependencies, not mocks
      postgres:
        image: pgvector/pgvector:pg17
        env: { POSTGRES_PASSWORD: ci, POSTGRES_DB: campusos }
        ports: ["5432:5432"]
        options: --health-cmd "pg_isready -U postgres" --health-interval 5s --health-retries 10
      redis: { image: "redis:7", ports: ["6379:6379"] }
    defaults: { run: { working-directory: apps/api } }
    env:
      DATABASE_URL: postgresql+asyncpg://postgres:ci@localhost:5432/campusos
      REDIS_URL: redis://localhost:6379
      API_JWT_SECRET: ci-only-secret
    steps:
      - uses: actions/checkout@v6
      - uses: astral-sh/setup-uv@v7
        with: { enable-cache: true }
      - run: uv sync --frozen
      - run: uv run ruff check . && uv run ruff format --check .
      - run: uv run alembic upgrade head
      - run: uv run pytest -q

  web:
    runs-on: ubuntu-latest
    defaults: { run: { working-directory: apps/web } }
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v5
        with: { node-version: 22, cache: npm, cache-dependency-path: apps/web/package-lock.json }
      - run: npm ci && npm run lint && npm run build

  evals:                                              # the AI quality gate
    if: github.event_name == 'pull_request'
    needs: api
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: dorny/paths-filter@v3                   # only when AI code, prompts or evals change
        id: f
        with: { filters: "ai: ['apps/api/src/campusos/ai/**', 'evals/**']" }
      - uses: astral-sh/setup-uv@v7
        if: steps.f.outputs.ai == 'true'
      - if: steps.f.outputs.ai == 'true'
        env:
          DATABASE_URL: ${{ secrets.EVAL_DATABASE_URL }}
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
        run: uv run --project apps/api python evals/run_evals.py --threshold 0.85   # from repo root

  deploy:
    if: github.ref == 'refs/heads/main'
    needs: [api, web]
    runs-on: ubuntu-latest
    environment: production                          # required reviewers / secrets scoped here (Day 31)
    permissions: { contents: read, packages: write, id-token: write }
    steps:
      - uses: actions/checkout@v6
      - uses: google-github-actions/auth@v3          # keyless OIDC login (no JSON key in secrets)
        with:
          workload_identity_provider: ${{ secrets.GCP_WIF_PROVIDER }}
          service_account: ${{ secrets.GCP_DEPLOY_SA }}
      - run: gcloud auth configure-docker asia-south1-docker.pkg.dev --quiet
      - run: |
          IMAGE=asia-south1-docker.pkg.dev/${{ vars.GCP_PROJECT }}/campusos/api:${{ github.sha }}
          docker build -t "$IMAGE" apps/api && docker push "$IMAGE"
          gcloud run deploy campusos-api --image "$IMAGE" --region asia-south1 \
            --update-env-vars GIT_SHA=${{ github.sha }}
      - run: curl --fail --retry 5 --retry-delay 5 https://${{ vars.API_HOST }}/readyz   # smoke test
```

Action major versions move — check each action's releases page when you copy this. Dev tools must be in the lockfile: `uv add --dev ruff pytest anyio`.

Rollback: `gcloud run services update-traffic campusos-api --to-revisions=<previous-revision>=100 --region asia-south1`. Practise it once *before* you need it.

### 6. Infrastructure as code (`infra/terraform/main.tf`, excerpt)

```hcl
resource "google_secret_manager_secret" "db_url" {
  secret_id = "campusos-database-url"
  replication { auto {} }
}

resource "google_cloud_run_v2_service" "api" {
  name     = "campusos-api"
  location = "asia-south1"                      # Mumbai: low latency for Indian students
  deletion_protection = false

  template {
    service_account = google_service_account.api.email
    scaling {
      min_instance_count = 0
      max_instance_count = 5                  # cap = cost ceiling
    }
    containers {
      image = var.api_image                     # CI passes the SHA-tagged image
      resources { limits = { cpu = "1", memory = "1Gi" } }
      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.db_url.secret_id
            version = "latest"
          }
        }
      }
    }
  }
  lifecycle { ignore_changes = [template[0].containers[0].image] }   # CI owns the image tag
}

resource "google_cloud_run_v2_service_iam_member" "public" {
  name     = google_cloud_run_v2_service.api.name
  location = google_cloud_run_v2_service.api.location
  role     = "roles/run.invoker"
  member   = "allUsers"                         # public API; auth is enforced inside the app
}
```

The worker runs as a second Cloud Run service with `min_instance_count = 1` (it must stay up to poll Redis) — or keep it on Render if you want to stay inside free tiers. Check the pricing pages; free quotas change.

### 7. Load test (`loadtest/locustfile.py`)

```python
import os

from locust import HttpUser, between, task

TOKEN = os.environ["LOADTEST_TOKEN"]     # a JWT for a test user, minted by a script (never a real student)
COURSE = os.environ["LOADTEST_COURSE"]


class Student(HttpUser):
    wait_time = between(1, 4)            # think time between actions, like a real student

    def on_start(self):
        self.client.headers["Authorization"] = f"Bearer {TOKEN}"

    @task(10)
    def browse_doubts(self):             # the hot exam-week read path
        self.client.get(f"/courses/{COURSE}/doubts", name="/courses/{id}/doubts")

    @task(3)
    def deadlines(self):
        self.client.get(f"/courses/{COURSE}/deadlines", name="/courses/{id}/deadlines")
```

```bash
uv run locust -f loadtest/locustfile.py --host https://staging-api... --headless -u 300 -r 20 -t 3m
```

Run against **staging**, not production. Leave `/ask` out of high-volume tests (you would pay the LLM bill and trip provider limits); test it separately at 5–10 concurrent users. Record: max RPS before p95 > 500 ms, and what broke first (DB pool? CPU? Redis connections?). Put the numbers in your README.

## The production-readiness checklist

Copy into `docs/production-readiness.md` and tick honestly.

- [ ] **Security:** secrets only in Secret Manager/env; `.env` in `.gitignore`; dependency scan (Dependabot) on; `/metrics` not public; CORS allows only your domain; DB user is least-privilege; JWT secret ≥ 32 random bytes.
- [ ] **Auth:** every course-scoped route checks enrollment (test exists); rate limits on posting and `/ask`.
- [ ] **Data:** migrations run in CI; automated backups on (Neon point-in-time restore) and a restore *tested* once (Day 54).
- [ ] **AI:** evals ≥ threshold in CI; per-user token budget; tool loop capped; prompt-injection test case in the golden set; prompt version logged.
- [ ] **Reliability:** `/healthz` vs `/readyz` correct; worker retries with idempotent jobs; timeouts on every outbound call (LLM, storage).
- [ ] **Observability:** Sentry receiving errors with release = SHA; dashboard with golden signals + cost + grounded rate; 4 alerts routed to your phone.
- [ ] **Delivery:** SHA-tagged images; one-command rollback practised; README has runbook ("if X, do Y").
- [ ] **Load:** tested at 10× expected exam-week traffic; numbers recorded.
- [ ] **Privacy:** privacy note on the site (what you store, how to delete); no PII in logs.

## Getting 5 real users — and acting on what they tell you

1. **Pick one course, one class.** Ask the CR and one faculty member to upload the syllabus and two notes PDFs. A tool that works perfectly for one class beats one that half-works for ten.
2. **Recruit in person.** Sit with 5 classmates, hand them your phone/laptop, and say "ask it anything about CS301". Do not help. Watch where they hesitate; write it down verbatim.
3. **Instrument feedback:** a 👍/👎 on every answer stored in a `feedback(message_id, user_id, rating, comment)` table. Every 👎 is a candidate eval case.
4. **Close the loop weekly:** sort issues by (users affected × severity). Fix the top 3. Add each fixed bad answer to `golden.jsonl` so it can never silently regress. Tell the users "you asked, we fixed" — that is how 5 users become 50.
5. **Measure the one number that matters:** weekly active askers who came back. Not sign-ups.

## Today's challenge

**Problem statement:** Your CampusOS works, but a single bad prompt edit could quietly make answers wrong, an exam-night spike could take it down, and you would not know until a classmate complains on WhatsApp. Make it safe to change and safe to depend on — then prove it with real users.

**Must have:**
- Dockerfile (multi-stage, non-root, model baked in); images tagged with Git SHA.
- CI: lint, tests with Postgres/Redis services, web build, eval gate on AI changes, deploy on main, smoke test.
- Terraform for the Cloud Run service + secrets (or a documented Render blueprint if you stay on Render).
- Sentry + Prometheus metrics + a Grafana dashboard with at least 6 panels and 2 alerts.
- Golden set ≥ 30 cases, gate ≥ 85%.
- Locust results in the README. The checklist above, ticked honestly.
- 5 real users, their feedback logged in `docs/feedback.md`, and at least 2 changes shipped because of it.

**Stretch goals:**
- Preview environments per PR (Vercel does the web; add a Neon branch + Cloud Run tag for the API).
- Compare eval score against `main` and comment the diff on the PR.
- Canary deploys: send 10% of traffic to the new revision for 15 minutes before 100%.

## Step-by-step plan

1. Build the Docker image locally; run it with compose; hit `/readyz`.
2. Add `observability.py`; trigger a test error (`1/0` route in dev) and see it in Sentry.
3. Write 30 golden cases from real questions; run evals locally; fix the worst failures.
4. Write `ci.yml`; push a branch; get it green. Then break a test on purpose and watch it block the PR.
5. `terraform init && terraform plan && terraform apply` for the service and secrets; set up Workload Identity Federation for GitHub (Day 32).
6. Merge to main; watch the deploy; run the rollback command once.
7. Build the Grafana dashboard and alerts; run Locust against staging; record numbers.
8. Recruit 5 users; observe; log feedback; ship 2 fixes before tomorrow.

## Ship it: deploy + push to GitHub

Secrets go in GitHub **environment** secrets (`production`) and GCP Secret Manager — never in the repo. Required: `GCP_WIF_PROVIDER`, `GCP_DEPLOY_SA`, `EVAL_DATABASE_URL`, `ANTHROPIC_API_KEY`; variables `GCP_PROJECT`, `API_HOST`. On Cloud Run set `SENTRY_DSN`, `APP_ENV=production`, plus everything from Days 56–58. Update the web app's `API_URL`/`API_WS_URL` on Vercel to the Cloud Run URL. README additions: CI badge, architecture diagram, SLOs, load-test numbers, eval score, runbook, link to the readiness checklist.

## How professionals do it (going deeper)

- **Deploys are boring on purpose.** Small PRs, auto-deploy on merge, fast rollback. Big-bang releases are where outages live.
- **Evals drift too.** As the syllabus changes, update golden answers. Keep a held-out set you never tune prompts against, or you will overfit to your own test.
- **Cardinality kills metrics budgets.** Labels like `user_id` or raw paths create millions of series. Use route templates and bounded label values.
- **Alert on symptoms, not causes.** "Users get errors" (5xx rate) is page-worthy; "CPU 80%" is a dashboard panel.
- **Common failures:** migrations that lock a big table during deploy (add columns nullable first, backfill, then constrain); cold starts loading the embedding model (bake it, or set min instances to 1 during exam week); CI evals flaking because of model randomness (deterministic checks first, judge second, threshold with margin).

## Check yourself

1. Why tag images with the Git SHA rather than `latest`?
<details><summary>Answer</summary>A SHA identifies exactly which code is running, makes rollback a redeploy of a known tag, and links Sentry errors to the commit. `latest` is mutable — two deploys of "latest" can be different code, and you cannot tell which is live.</details>

2. What would happen if evals ran against the production database?
<details><summary>Answer</summary>They would add test conversations to real data, compete with real users for connections and budget, and give unstable results as real data changes. A dedicated eval DB/branch with fixed documents makes scores reproducible.</details>

3. Why use the route template instead of the raw URL path as a metrics label?
<details><summary>Answer</summary>Raw paths contain IDs, creating one time-series per doubt/course — unbounded cardinality that slows queries and inflates cost. Templates keep a small fixed set of series.</details>

4. Your eval score drops from 90% to 82% after a prompt tweak that "reads better". What do you do?
<details><summary>Answer</summary>The gate blocks the merge. Read the newly failing cases, find what the change broke (often citations or refusals), fix the prompt or revert. Never lower the threshold to make a PR pass without a written reason.</details>

5. Why does the worker need min instances = 1 while the API can scale to zero?
<details><summary>Answer</summary>The API wakes when an HTTP request arrives. The worker polls Redis and receives no HTTP traffic, so at zero instances nothing would ever wake it and jobs would sit in the queue forever.</details>

6. Why recruit 5 users in person instead of posting a link to 500?
<details><summary>Answer</summary>Watching real use reveals confusion that analytics cannot (where they hesitate, what they expected). Five engaged users give deep, actionable feedback quickly; 500 drive-by sign-ups give vanity numbers and little insight.</details>

## Learn more

- [Sentry — FastAPI integration](https://docs.sentry.io/platforms/python/integrations/fastapi/)
- [Google SRE book — Monitoring distributed systems (four golden signals)](https://sre.google/sre-book/monitoring-distributed-systems/)
- [Terraform — google_cloud_run_v2_service](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/cloud_run_v2_service)
- [google-github-actions/auth (keyless OIDC)](https://github.com/google-github-actions/auth)
- [Locust documentation](https://docs.locust.io/en/stable/)
- [uv — Using uv in Docker](https://docs.astral.sh/uv/guides/integration/docker/)
