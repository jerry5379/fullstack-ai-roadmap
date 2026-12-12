# Day 34 — DevOps 6: Observability + SRE (logs, metrics, traces, SLOs, incidents)

> **Goal:** make ClinicQueue tell you when and why it is unhealthy, break it on purpose, catch the break with dashboards and alerts, and write a blameless postmortem. · **Time:** ~6 hours · **You will ship:** ClinicQueue with JSON logs, Prometheus metrics, OpenTelemetry traces and Sentry errors; a local Prometheus + Grafana + Jaeger stack (or Grafana Cloud free tier); SLO alert rules; and a postmortem in the repo

## Why this matters in the real world

On a Sunday evening a UPI app's payment success rate drops from 99.6% to 97%. No server is "down", CPU looks normal, and yet thousands of payments fail every minute. The team that notices in 2 minutes and finds the slow bank API in 10 is the team with good **observability**. The team without it learns from Twitter an hour later. Monitoring asks "is it broken?"; observability lets you ask *new* questions you didn't plan for: "which clinic, which endpoint, which release, which database query made it slow?". **SRE** (Site Reliability Engineering, invented at Google) adds the maths for deciding how reliable is reliable enough, and the culture for learning from failures without blaming people.

## Concepts, explained simply

### The three pillars (plus errors)

A hospital patient has: a **diary** of events ("10:02 gave paracetamol"), a **monitor** with numbers over time (heart rate, BP), and a **journey map** through departments (reception → lab → doctor, with time spent at each). Software has the same:

| Signal | Answers | Cost | Tool today |
|---|---|---|---|
| **Logs**: timestamped events | "What exactly happened to request X?" | Grows with traffic; expensive to keep | JSON to stdout → Loki / Cloud Logging |
| **Metrics**: numbers aggregated over time | "How many errors per second? How slow is p95?" | Cheap, fixed size | Prometheus → Grafana |
| **Traces**: one request's path across services, with timing per step | "Where did the 3 s go?" | Sampled | OpenTelemetry → Jaeger / Tempo |
| **Errors**: grouped exceptions with stack traces | "Which bug, since which release, how many users?" | Per error | Sentry |

```mermaid
flowchart LR
  APP[ClinicQueue<br/>FastAPI] -- "JSON logs (stdout)" --> D[docker logs / Loki]
  APP -- "/metrics (pull every 5 s)" --> P[Prometheus<br/>+ alert rules]
  APP -- "OTLP spans (push)" --> J[Jaeger]
  APP -- "exceptions" --> S[Sentry]
  P --> G[Grafana dashboards]
  P -- "alerts" --> A[on-call phone / Slack]
```

**Correlation is the superpower:** every log line carries the `request_id` and `trace_id`, so from a spike on a dashboard you jump to traces of slow requests, and from a trace to its exact log lines.

### Structured logs

`print("token created for Asha")` is fine for a human reading one line. At 10,000 lines per second you need to *query* logs: "all errors for route `/tokens` in the last 15 minutes". So log **JSON**: one object per line with fixed fields (`ts`, `level`, `msg`, `request_id`, `route`, `status`, `duration_ms`). Containers log to **stdout**; the platform collects it (12-factor). Never log secrets, tokens or full patient details: logs are copied to many systems and kept for a long time.

### Metrics: counters, gauges, histograms

- **Counter**: only goes up (requests served, tokens created). You look at its **rate**.
- **Gauge**: goes up and down (requests in progress, queue length).
- **Histogram**: counts observations into buckets (how many requests took ≤ 50 ms, ≤ 100 ms...). From buckets Prometheus estimates **percentiles**.

Why percentiles and not averages? If 99 requests take 50 ms and 1 takes 10 s, the average is ~150 ms (looks fine) but 1 in 100 users waits 10 seconds. **p95/p99** show the pain. The four **golden signals** to watch for any service: **latency, traffic, errors, saturation**.

**The engineer's version:** Prometheus **pulls** (scrapes) `/metrics` every few seconds and stores time series identified by name + labels: `http_requests_total{route="/tokens",status="201"}`. Every unique label combination is a separate series, so **never use unbounded values as labels** (user IDs, raw URLs with IDs, emails): this "cardinality explosion" is the #1 way to kill a Prometheus server. Use the route *template* (`/tokens/{token_id}/serve`), not the actual path.

### Traces

A **trace** is the whole journey of one request; each step is a **span** with a start, duration, and attributes (`db.statement`, `http.status_code`). Spans nest: `POST /tokens` → `INSERT tokens` → `SELECT count`. The **trace context** (a `traceparent` HTTP header) is passed between services so one trace can cover a browser, an API, a worker and a database. **OpenTelemetry (OTel)** is the vendor-neutral standard: instrument once, send to Jaeger, Tempo, Honeycomb, Datadog or Grafana Cloud by changing an env var.

### SLI, SLO, error budget

- **SLI** (indicator): a measured ratio, e.g. "fraction of `/tokens` requests that return non-5xx in under 500 ms".
- **SLO** (objective): the target, e.g. "99.9% over 30 days".
- **Error budget** = 100% − SLO = 0.1% of requests (or ≈ 43 minutes of full downtime per 30 days) that you are *allowed* to fail.

Analogy: a monthly mobile-data pack. 100% reliability is impossible and absurdly expensive (users' own Wi-Fi is less reliable than that). The budget is something you **spend**: on risky releases, experiments, migrations. Budget left → ship faster. Budget gone → freeze features, work on reliability. This turns "dev vs ops" arguments into arithmetic.

| SLO | Allowed downtime per 30 days | per year |
|---|---|---|
| 99% | 7 h 12 min | 3.65 days |
| 99.9% | 43.2 min | 8.76 h |
| 99.99% | 4.32 min | 52.6 min |

**Burn rate** = how fast you are spending the budget relative to "exactly on budget". Burn rate 1 uses the whole 30-day budget in 30 days; burn rate 14.4 uses 2% of it in one hour (14.4 × 1 h / 720 h = 2%). Google's SRE workbook recommends **multi-window, multi-burn-rate alerts**: page when burn > 14.4 over both the last 1 h and the last 5 min (fast, serious burn that is still happening); open a ticket for slower burns (e.g. 6× over 6 h, 1× over 3 days).

### On-call and incidents

Good alerts are about **symptoms users feel** (error rate, latency SLO burn), not causes (CPU 80%: maybe fine). Every page must be **urgent, actionable and real**; otherwise people learn to ignore pages. Each alert links to a **runbook**. During an incident: one **incident commander** coordinates, someone communicates status, others investigate; **mitigate first** (rollback, scale up, turn off the feature), find root cause later. Afterwards, a **blameless postmortem**: assume everyone acted reasonably with what they knew; fix the system that made the mistake easy.

## Live example: build it with me

Start from the Day 30/31 `clinicqueue` repo.

```bash
uv add prometheus-client sentry-sdk \
  opentelemetry-distro opentelemetry-exporter-otlp \
  opentelemetry-instrumentation-fastapi opentelemetry-instrumentation-psycopg \
  opentelemetry-instrumentation-redis
```

### Step 1: `app/observability.py`

```python
"""Logs, metrics, errors and chaos for ClinicQueue. Traces come from OTel auto-instrumentation."""
import asyncio
import json
import logging
import os
import random
import secrets
import sys
import time
import uuid
from contextvars import ContextVar
from datetime import datetime, timezone

import sentry_sdk
from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from opentelemetry import trace
from prometheus_client import CONTENT_TYPE_LATEST, Counter, Gauge, Histogram, generate_latest
from starlette.routing import Match

request_id_var: ContextVar[str] = ContextVar("request_id", default="-")

# ---------- 1. Structured JSON logging ----------
class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        entry = {"ts": datetime.fromtimestamp(record.created, timezone.utc).isoformat(),
                 "level": record.levelname, "logger": record.name,
                 "msg": record.getMessage(), "request_id": request_id_var.get()}
        ctx = trace.get_current_span().get_span_context()
        if ctx.is_valid:                                  # link logs <-> traces
            entry["trace_id"] = format(ctx.trace_id, "032x")
        entry.update(getattr(record, "fields", {}))       # logger.info(..., extra={"fields": {...}})
        if record.exc_info:
            entry["exc"] = self.formatException(record.exc_info)
        return json.dumps(entry, default=str)


def setup_logging() -> None:
    handler = logging.StreamHandler(sys.stdout)           # containers log to stdout
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers[:] = [handler]
    root.setLevel(os.environ.get("LOG_LEVEL", "INFO"))
    logging.getLogger("uvicorn.access").disabled = True   # we log requests ourselves


log = logging.getLogger("clinicqueue")

# ---------- 2. Prometheus metrics ----------
REQUESTS = Counter("http_requests", "HTTP requests", ["method", "route", "status"])  # exported as http_requests_total
LATENCY = Histogram("http_request_duration_seconds", "Request latency", ["method", "route"],
                    buckets=(0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5))
IN_FLIGHT = Gauge("http_requests_in_progress", "Requests being served right now")
TOKENS_CREATED = Counter("clinic_tokens_created", "Queue tokens issued")              # business metric


def route_template(request: Request) -> str:
    """'/tokens/{token_id}/serve', never '/tokens/123/serve' (keeps label cardinality bounded)."""
    for route in request.app.routes:
        match, _ = route.matches(request.scope)
        if match == Match.FULL:
            return getattr(route, "path", "other")
    return "unmatched"


# ---------- 3. Chaos switch (for today's game day) ----------
CHAOS = {"error_rate": 0.0, "latency_ms": 0}
ADMIN_TOKEN = os.environ.get("ADMIN_TOKEN", "")


def setup_observability(app: FastAPI, version: str) -> None:
    setup_logging()
    # Sentry: errors only here (traces go to OTel). No DSN = SDK does nothing.
    sentry_sdk.init(dsn=os.environ.get("SENTRY_DSN"), release=version, send_default_pii=False,
                    environment=os.environ.get("ENVIRONMENT", "local"), traces_sample_rate=0.0)

    @app.middleware("http")
    async def observe(request: Request, call_next):
        rid = request.headers.get("x-request-id") or uuid.uuid4().hex[:16]
        request_id_var.set(rid)
        route = route_template(request)
        start = time.perf_counter()
        IN_FLIGHT.inc()
        status = 500
        try:
            if route.startswith("/tokens") or route == "/queue":       # chaos only on business routes
                if CHAOS["latency_ms"]:
                    await asyncio.sleep(CHAOS["latency_ms"] / 1000)
                if random.random() < CHAOS["error_rate"]:       # status stays 500
                    log.error("chaos: injected failure", extra={"fields": {"route": route}})
                    return JSONResponse({"detail": "injected failure"}, status_code=500)
            response = await call_next(request)
            status = response.status_code
            response.headers["x-request-id"] = rid      # let clients quote it in bug reports
            return response
        finally:                                        # runs for success, errors and chaos
            elapsed = time.perf_counter() - start
            IN_FLIGHT.dec()
            REQUESTS.labels(request.method, route, str(status)).inc()
            LATENCY.labels(request.method, route).observe(elapsed)
            if route not in ("/metrics", "/healthz", "/readyz"):   # skip noisy probe logs
                log.info("request", extra={"fields": {
                    "method": request.method, "route": route, "status": status,
                    "duration_ms": round(elapsed * 1000, 1)}})

    @app.get("/metrics", include_in_schema=False)
    def metrics() -> Response:
        return Response(generate_latest(), media_type=CONTENT_TYPE_LATEST)

    @app.post("/debug/chaos", include_in_schema=False)
    def set_chaos(error_rate: float = 0.0, latency_ms: int = 0,
                  x_admin_token: str = Header(default="")) -> dict:
        if not ADMIN_TOKEN or not secrets.compare_digest(x_admin_token, ADMIN_TOKEN):
            raise HTTPException(403, "forbidden")
        CHAOS.update(error_rate=max(0.0, min(error_rate, 1.0)), latency_ms=max(0, latency_ms))
        log.warning("chaos settings changed", extra={"fields": CHAOS})
        return CHAOS

    @app.get("/debug/boom", include_in_schema=False)
    def boom() -> None:
        1 / 0          # a real unhandled exception: shows up in Sentry with a stack trace
```

### Step 2: wire it into `app/main.py` (three small changes to the Day 30 file)

```python
from opentelemetry import trace
from app.observability import TOKENS_CREATED, log, setup_observability

app = FastAPI(title="ClinicQueue", version=APP_VERSION, lifespan=lifespan)
setup_observability(app, APP_VERSION)          # right after creating the app
tracer = trace.get_tracer("clinicqueue")

# inside take_token(), after computing `ahead`:
        with tracer.start_as_current_span("queue.position") as span:   # a custom span
            span.set_attribute("clinic.people_ahead", ahead)
    TOKENS_CREATED.inc()
    log.info("token issued", extra={"fields": {"token": token_id, "people_ahead": ahead}})
    # ^ the token number, NOT the patient's name: personal data stays out of logs.
```

### Step 3: the observability stack with Compose

`compose.observability.yaml` (layered on top of Day 30's `compose.yaml`):

```yaml
services:
  api:
    # Auto-instrumentation wraps uvicorn: FastAPI, psycopg and redis calls become spans.
    command: ["opentelemetry-instrument", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
    environment:
      OTEL_SERVICE_NAME: clinicqueue
      OTEL_TRACES_EXPORTER: otlp
      OTEL_METRICS_EXPORTER: none          # metrics go via Prometheus instead
      OTEL_LOGS_EXPORTER: none
      OTEL_EXPORTER_OTLP_ENDPOINT: http://jaeger:4318
      OTEL_EXPORTER_OTLP_PROTOCOL: http/protobuf
      ADMIN_TOKEN: ${ADMIN_TOKEN:?set ADMIN_TOKEN in .env}
      SENTRY_DSN: ${SENTRY_DSN:-}          # optional
      ENVIRONMENT: local

  prometheus:
    image: prom/prometheus:v3.17.0
    volumes:
      - ./ops/prometheus.yml:/etc/prometheus/prometheus.yml:ro
      - ./ops/alerts.yml:/etc/prometheus/alerts.yml:ro
    ports: ["9090:9090"]

  grafana:
    image: grafana/grafana:13.4.0
    environment:
      GF_AUTH_ANONYMOUS_ENABLED: "true"    # local only! never in production
      GF_AUTH_ANONYMOUS_ORG_ROLE: Admin
    volumes:
      - ./ops/grafana/provisioning:/etc/grafana/provisioning:ro
      - ./ops/grafana/dashboards:/var/lib/grafana/dashboards:ro
    ports: ["3000:3000"]

  jaeger:
    image: jaegertracing/jaeger:2.23.0
    ports: ["16686:16686"]                 # UI; the api sends OTLP to jaeger:4318 inside the network
```

`ops/prometheus.yml`:

```yaml
global:
  scrape_interval: 5s          # short for the demo; 15-60 s is typical
  evaluation_interval: 5s
rule_files: [/etc/prometheus/alerts.yml]
scrape_configs:
  - job_name: clinicqueue
    static_configs:
      - targets: ["api:8000"]  # Compose service name
```

`ops/grafana/provisioning/datasources/prometheus.yml`:

```yaml
apiVersion: 1
datasources:
  - { name: Prometheus, uid: prom, type: prometheus, access: proxy, url: "http://prometheus:9090", isDefault: true }
```

`ops/grafana/provisioning/dashboards/default.yml`:

```yaml
apiVersion: 1
providers:
  - { name: files, type: file, options: { path: /var/lib/grafana/dashboards } }
```

### Step 4: generate the dashboard from Python

Dashboards as code: reviewable, reproducible. `ops/make_dashboard.py`:

```python
"""Write a Grafana dashboard JSON for ClinicQueue's golden signals."""
import json
from pathlib import Path

PANELS = [  # (title, PromQL, unit)
    ("Traffic: requests/s by route",
     'sum by (route) (rate(http_requests_total{route!~"/metrics|/healthz|/readyz"}[1m]))', "reqps"),
    ("Errors: 5xx ratio",
     'sum(rate(http_requests_total{status=~"5.."}[1m])) / sum(rate(http_requests_total[1m]))', "percentunit"),
    ("Latency: p50 / p95 / p99",
     'histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket[1m])))', "s"),
    ("Saturation: in-flight requests", "sum(http_requests_in_progress)", "short"),
    ("Business: tokens issued per minute", "sum(rate(clinic_tokens_created_total[1m])) * 60", "short"),
    ("Error budget burn rate (SLO 99.9%)",
     '(sum(rate(http_requests_total{status=~"5.."}[5m])) / sum(rate(http_requests_total[5m]))) / 0.001', "short"),
]


def panel(i: int, title: str, expr: str, unit: str) -> dict:
    targets = [{"refId": "A", "expr": expr, "legendFormat": "{{route}}"}]
    if title.startswith("Latency"):  # three quantiles on one chart
        targets = [{"refId": chr(65 + n), "legendFormat": f"p{int(q * 100)}",
                    "expr": expr.replace("0.95", str(q))} for n, q in enumerate((0.5, 0.95, 0.99))]
    return {
        "id": i + 1, "type": "timeseries", "title": title,
        "datasource": {"type": "prometheus", "uid": "prom"},
        "gridPos": {"x": (i % 2) * 12, "y": (i // 2) * 8, "w": 12, "h": 8},
        "fieldConfig": {"defaults": {"unit": unit}, "overrides": []},
        "targets": targets,
    }


dashboard = {
    "uid": "clinicqueue", "title": "ClinicQueue golden signals",
    "schemaVersion": 39, "refresh": "5s", "time": {"from": "now-30m", "to": "now"},
    "panels": [panel(i, *p) for i, p in enumerate(PANELS)],
}
out = Path(__file__).parent / "grafana/dashboards/clinicqueue.json"
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(dashboard, indent=2))
print(f"wrote {out}")
```

### Step 5: SLO alert rules

`ops/alerts.yml`, the multi-window burn-rate alert for a 99.9% availability SLO, plus a latency alert:

```yaml
groups:
  - name: clinicqueue-slo
    rules:
      - record: job:http_error_ratio:rate5m
        expr: sum(rate(http_requests_total{status=~"5.."}[5m])) / sum(rate(http_requests_total[5m]))
      - record: job:http_error_ratio:rate1h
        expr: sum(rate(http_requests_total{status=~"5.."}[1h])) / sum(rate(http_requests_total[1h]))
      - alert: ErrorBudgetFastBurn
        # 14.4x burn on BOTH windows: serious AND still happening. Spends 2% of 30-day budget per hour.
        expr: job:http_error_ratio:rate1h > (14.4 * 0.001) and job:http_error_ratio:rate5m > (14.4 * 0.001)
        for: 1m
        labels: { severity: page }
        annotations:
          summary: "ClinicQueue is burning its error budget fast"   # runbook link below
          runbook: "https://github.com/<you>/clinicqueue/blob/main/ops/runbook.md#error-budget-fast-burn"

      - alert: LatencyP95High
        expr: histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{route=~"/tokens.*|/queue"}[5m]))) > 0.5
        for: 5m
        labels: { severity: ticket }
        annotations: { summary: "p95 latency above 500 ms for 5 minutes" }
```

### Step 6: run it

```bash
echo "ADMIN_TOKEN=$(python3 -c 'import secrets; print(secrets.token_hex(16))')" >> .env
uv run ops/make_dashboard.py
docker compose -f compose.yaml -f compose.observability.yaml up --build -d
curl -s localhost:8000/metrics | grep -E '^http_requests_total' | head
docker compose logs api --tail=5        # one JSON object per line, with request_id and trace_id
```

Open: Grafana `localhost:3000` (dashboard "ClinicQueue golden signals"), Prometheus `localhost:9090` (Alerts tab), Jaeger `localhost:16686` (service `clinicqueue` → a `POST /tokens` trace shows the INSERT and SELECT spans and your `queue.position` span).

```bash
# Steady traffic in another terminal (or reuse Day 33's load.py):
while true; do curl -s -X POST localhost:8000/tokens -H 'content-type: application/json' -d '{"patient":"x"}' >/dev/null; curl -s localhost:8000/queue >/dev/null; sleep 0.1; done
```

### Step 7: game day: break production on purpose

```bash
source .env   # Incident 1: 20% of requests fail.
curl -s -X POST "localhost:8000/debug/chaos?error_rate=0.2" -H "x-admin-token: $ADMIN_TOKEN"
```

Watch: the error panel jumps to ~20%, the burn-rate panel to ~200; in Prometheus → Alerts, `ErrorBudgetFastBurn` goes **pending** then **firing** once the 1-hour ratio also crosses 1.44% (a few minutes at 20% errors). Find the evidence in logs with `docker compose logs api | grep '"level": "ERROR"' | head -3`.

```bash
# Incident 2: slow, not broken.
curl -s -X POST "localhost:8000/debug/chaos?error_rate=0&latency_ms=800" -H "x-admin-token: $ADMIN_TOKEN"
```

Now errors are zero but the p95 line climbs to ~0.8 s and `LatencyP95High` fires after 5 minutes; in Jaeger the trace shows a long root span with fast DB spans inside (the time went somewhere *other* than the database: a powerful clue). Reset with `error_rate=0&latency_ms=0`.

Sentry (optional, free developer plan; check the pricing page): create a Python project, put the DSN in `.env` as `SENTRY_DSN`, restart, `curl localhost:8000/debug/boom`, and see the grouped `ZeroDivisionError` with stack trace, release (Git SHA) and environment.

### Step 8: SLO maths in Python

`ops/slo.py`:

```python
"""Error budget calculator. Usage: python ops/slo.py 99.9 0.02"""
import sys

slo = float(sys.argv[1]) / 100          # e.g. 0.999
error_rate = float(sys.argv[2])         # current observed error ratio, e.g. 0.02 = 2%
WINDOW_H = 30 * 24                      # 30-day rolling window = 720 hours

budget = 1 - slo                        # allowed error ratio
print(f"SLO {slo:.3%}: error budget = {budget:.3%} of requests "
      f"= {budget * WINDOW_H * 60:.1f} min of full outage per 30 days")

burn = error_rate / budget
print(f"current error rate {error_rate:.2%} -> burn rate {burn:.1f}x")
if burn > 0:
    hours_left = WINDOW_H / burn
    print(f"at this rate the whole 30-day budget is gone in {hours_left:.1f} h")

print("\nalert policy (Google SRE workbook):")
for rate, window_h, action in [(14.4, 1, "page"), (6, 6, "page"), (1, 72, "ticket")]:
    spent = rate * window_h / WINDOW_H
    print(f"  burn > {rate:>4}x over {window_h:>2} h -> {action:6} ({spent:.0%} of budget spent)")
```

`python ops/slo.py 99.9 0.2` prints a 43.2-minute budget, a 200x burn rate, and "budget gone in 3.6 h".

### Step 9: a sample blameless postmortem

Save as `ops/postmortems/2026-12-12-token-errors.md` and adapt it to what you saw:

```markdown
# Postmortem: 20% of token requests failed for 14 minutes

**Date:** 2026-12-12 · **Severity:** SEV-2 · **Status:** resolved · **Author:** <you> · **Blameless**

## Summary
From 11:02 to 11:16 IST about 1 in 5 POST /tokens and GET /queue requests returned HTTP 500.
Patients saw "something went wrong" and some took duplicate tokens by retrying.

## Impact
- ~1,900 failed requests out of ~9,500 (20%); 41 duplicate tokens created by retries.
- 30-day error budget (99.9%): 0.1% x ~2.1M monthly requests ≈ 2,100 failures allowed; this incident used ~90% of it.

## Timeline (IST)
- 11:02 Fault introduced (game day: chaos error_rate=0.2). 11:08 ErrorBudgetFastBurn firing; ack 11:09.
- 11:11 Dashboard: errors on /tokens and /queue only, latency normal, DB spans healthy in Jaeger.
- 11:13 Logs show "chaos: injected failure". 11:16 Chaos disabled; errors back to 0. Mitigated.

## Root cause
Trigger: chaos endpoint enabled. System cause: the admin endpoint is reachable in production
with only a shared token, and nothing warned that chaos was active.

## Went well / badly / lucky
- Well: alert fired 6 min after impact; request_id/trace_id made logs easy to correlate.
- Badly: no idempotency key, so retries created duplicate tokens.
- Lucky: single process; with 3 replicas it would have been harder to spot.

## Action items
| Action | Type | Owner | Due |
|---|---|---|---|
| Disable /debug/* unless ENVIRONMENT != production | prevent | <you> | 2026-12-15 |
| Add `chaos_active` gauge + alert when > 0 | detect | <you> | 2026-12-15 |
| Idempotency-Key header on POST /tokens (Day 27 pattern) | mitigate | <you> | 2026-12-20 |
| Runbook section for ErrorBudgetFastBurn | process | <you> | 2026-12-13 |
```

## Today's challenge

**Problem statement:** The hospital chain's IT head asks: "How will we know ClinicQueue is broken before patients complain at the reception desk? How reliable is it actually? And when it breaks, how do we make sure it doesn't happen again?"

**Must have:**
- JSON logs with `request_id` and `trace_id`; no personal data in logs.
- `/metrics` with request counter, latency histogram (route templates as labels), in-flight gauge, one business metric.
- Prometheus + Grafana (provisioned datasource + dashboard generated by `make_dashboard.py`) + Jaeger via Compose (or Grafana Cloud free tier; check its pricing page).
- A written SLO (SLI definition + target + window) and the burn-rate alert rules; both alerts seen firing (screenshots).
- Game day with both incidents; postmortem committed.

**Stretch goals:**
- Loki + Grafana Alloy for logs in Grafana (jump from a log line to its trace); Alertmanager routing `severity: page` to a Telegram/Slack webhook.
- Add a `chaos_active` gauge and alert (the postmortem's action item).
- Instrument the Kubernetes deployment from Day 33 with `kube-prometheus-stack` via Helm and a `ServiceMonitor`.

## Step-by-step plan

1. Add packages; write `observability.py`; wire it into `main.py`; Day 31 tests still pass.
2. Write `prometheus.yml`, Grafana provisioning, `alerts.yml`; generate the dashboard.
3. Bring up the stack; Prometheus → Status → Targets shows `api:8000` UP; alerts inactive.
4. Start traffic; explore all six panels, JSON logs, and a trace in Jaeger.
5. Game day: incident 1, incident 2; note timestamps as you go.
6. Write the SLO doc, runbook entry and postmortem.

## Ship it: deploy + push to GitHub

```bash
git add app ops compose.observability.yaml && git commit -m "Observability: JSON logs, metrics, traces, SLO alerts, postmortem"
git push      # Day 31 pipeline deploys; set SENTRY_DSN and ENVIRONMENT=production in the platform's env vars
```

For the deployed app, the free-tier route is **Grafana Cloud** (hosted Prometheus/Loki/Tempo; point Alloy or an OTLP exporter at it) and **Sentry**; put DSNs/keys only in platform environment variables. Make sure `/debug/*` is disabled in production (`ADMIN_TOKEN` unset means the chaos endpoint always returns 403). README must contain: the SLO, dashboard screenshot, alert screenshots, link to the postmortem and runbook, and how to run the stack locally.

## How professionals do it (going deeper)

- **Alert on SLOs, dashboard everything else.** CPU, memory and queue depth belong on dashboards for diagnosis, not on pagers.
- **Sampling and the OTel Collector:** at scale you can't keep every trace. Head sampling (decide at the start, e.g. 10%) is cheap; tail sampling (keep all errors and slow traces) is smarter and runs in the OpenTelemetry Collector, a local agent that batches, samples, strips PII and exports to any backend, so changing vendors becomes a config change.
- **Multiple workers:** `prometheus_client` keeps metrics per process. With `uvicorn --workers 4` each scrape hits a random worker; use its multiprocess mode or one worker per container (what we do, scaling with replicas).
- **Log levels and cost:** DEBUG off in prod, sample noisy INFO logs, set retention. Logging every request body at scale can cost more than the servers.
- **Incident roles and comms:** incident commander, communications lead, status page updates every 30 minutes even if "no news". Practise with game days, like today.
- **Common mistakes:** unbounded labels (user IDs in labels), averages instead of percentiles, alerts without runbooks, postmortems that name a person as the root cause, and action items without owners or due dates.

## Check yourself

1. Why is `http_requests_total{path="/tokens/12345/serve"}` a bad metric design? What do we do instead?
<details><summary>Answer</summary>Every token ID creates a new time series (unbounded cardinality), which explodes Prometheus memory and makes queries slow and aggregation meaningless. Use the route template /tokens/{token_id}/serve as the label; put specific IDs in logs and traces, not metric labels.</details>

2. Average latency is 120 ms but users complain the app is slow. How can both be true, and which number should you look at?
<details><summary>Answer</summary>Averages hide the tail: most requests are fast but a few percent take seconds. Look at p95/p99 from the histogram (histogram_quantile), and slice by route to find which endpoint has the slow tail.</details>

3. Your SLO is 99.9% and the current error rate is 1%. What is the burn rate and how long until the 30-day budget is gone?
<details><summary>Answer</summary>Burn rate = 0.01 / 0.001 = 10x. The 30-day (720 h) budget lasts 720 / 10 = 72 hours, so it is gone in 3 days. This would trigger the 6x/6h page in the multi-window policy.</details>

4. Why does the fast-burn alert require BOTH the 1-hour and the 5-minute window to be above the threshold?
<details><summary>Answer</summary>The 1-hour window ensures the burn is significant (not a 30-second blip). The 5-minute window ensures it is still happening right now, so the alert stops quickly after the problem is fixed instead of firing for up to an hour on stale data. Together: high precision and fast reset.</details>

5. During incident 2 errors were 0% but the latency alert fired. Jaeger showed DB spans of 3 ms inside a 800 ms request. What does that tell you?
<details><summary>Answer</summary>The time is spent outside the database: in the app itself (here the injected sleep), in waiting for a connection from the pool, or in another un-instrumented dependency. Traces let you rule out the DB quickly and focus the search; adding custom spans around suspicious code narrows it further.</details>

6. Why should a postmortem not say "Root cause: Ravi ran the wrong command"?
<details><summary>Answer</summary>Blaming a person teaches people to hide mistakes and doesn't prevent recurrence: anyone could make that error. Ask why the system allowed it (no confirmation, no guard, confusing tooling, missing alert) and fix those; that is what reduces future incidents.</details>

## Learn more

- [OpenTelemetry Python: getting started](https://opentelemetry.io/docs/languages/python/getting-started/)
- [Prometheus Python client](https://prometheus.github.io/client_python/) and [metric naming best practices](https://prometheus.io/docs/practices/naming/)
- [Grafana provisioning (datasources and dashboards as files)](https://grafana.com/docs/grafana/latest/administration/provisioning/)
- [Sentry for FastAPI](https://docs.sentry.io/platforms/python/integrations/fastapi/)
- [Google SRE workbook: alerting on SLOs](https://sre.google/workbook/alerting-on-slos/) and [postmortem culture](https://sre.google/sre-book/postmortem-culture/)
- [Jaeger getting started](https://www.jaegertracing.io/docs/latest/getting-started/)
