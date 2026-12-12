# Day 35 — DevOps project: ClinicQueue, production-grade

> **Goal:** combine everything from Days 29–34 into one system that a real clinic could trust: containerised, tested, deployed by a pipeline, described as code, monitored against an SLO, and able to roll itself back. · **Time:** ~6–8 hours · **You will ship:** ClinicQueue on Google Cloud Run (or Render), deployed from GitHub Actions with Terraform/OpenTofu, watched by Grafana Cloud + Sentry, with an automatic rollback gate, a runbook, and a recorded rollback + restore drill

## Why this matters in the real world

A hospital doesn't care that you know Docker, Kubernetes or Terraform. It cares that the token screen works at 9 am on Monday, that a bad update is undone before the queue at reception grows, and that no patient data leaks. Interviewers for DevOps, SRE and backend roles ask the same question in different words: *"Walk me through how your code gets to production and what happens when it breaks."* After today you can answer with a live system, a pipeline history and a postmortem, not just definitions. That is what separates a portfolio project from a tutorial.

## Concepts, explained simply

### What "production-grade" actually means

Not "uses many tools". It means you can answer **yes** to five questions:

1. **Reproducible:** can a new teammate rebuild the whole thing from the repo? (Docker, IaC, lockfiles)
2. **Safe to change:** does every change get tested, reviewed and deployed the same way? (CI/CD, rulesets, environments)
3. **Observable:** will we know it's broken before users tell us, and can we find out why? (SLOs, metrics, logs, traces, errors)
4. **Recoverable:** can we undo a bad release in minutes and restore data after a disaster? (immutable images, rollback, backups, drills)
5. **Secure by default:** least privilege, no secrets in Git/images/state, patched dependencies. (IAM, Secret Manager, non-root, scanning)

### The architecture

```mermaid
flowchart TB
  subgraph Dev [Developer loop]
    D[git push / PR] --> GH[GitHub repo<br/>ruleset on main]
  end
  subgraph CI [GitHub Actions]
    GH --> L[lint: ruff] --> T[test: pytest + Postgres/Redis services]
    T --> B[build image: uv multi-stage<br/>tag = git SHA]
    B --> AR[(Artifact Registry)]
    B --> AP{{environment: production<br/>required reviewer}}
    AP --> TF[OpenTofu apply<br/>image = SHA, via OIDC]
    TF --> SM[smoke test]
    SM --> G[release gate:<br/>Prometheus error ratio]
    G -- fail --> RB[auto-rollback<br/>apply previous image]
  end
  subgraph GCP [Google Cloud, asia-south1]
    CR[Cloud Run: clinicqueue<br/>0-3 instances, own service account]
    SEC[(Secret Manager<br/>DATABASE_URL)]
    ST[(GCS bucket<br/>Terraform state)]
  end
  TF --> CR
  TF -.-> ST
  AR --> CR
  SEC --> CR
  U[Patients / reception screen] -- HTTPS --> CR
  CR --> NEON[(Neon Postgres<br/>branching + PITR)]
  CR --> UP[(Upstash Redis<br/>optional cache)]
  CR -- OTLP + metrics --> GC[Grafana Cloud<br/>dashboards, SLO alerts]
  CR -- exceptions --> SEN[Sentry]
  GC -- page --> ON[On-call phone]
```

**The engineer's version:** this is a classic **stateless compute + managed state** design. Cloud Run instances hold no data, so they can be replaced, scaled to zero, or rolled back freely; all state lives in managed services with their own backups (Neon) or is disposable (Redis cache). The pipeline is the **only** path to production, and every production change is traceable to a commit, a reviewer and a plan.

### Release safety in three layers

1. **Before deploy:** tests, lint, plan guard (no surprise deletes), human approval.
2. **During deploy:** startup probe; Cloud Run only shifts traffic to a revision that started healthy.
3. **After deploy:** smoke test (does it work at all?) and a **release gate** watching real traffic for a few minutes (is it *worse* than before?). Either failing triggers automatic rollback to the previous image. This is a simplified version of **canary analysis** used at Netflix and Google.

## Live example: build it with me

### Step 1: repository layout

```text
clinicqueue/
├── app/                      # Day 30 + 34: FastAPI, observability.py
├── tests/                    # Day 31
├── Dockerfile  .dockerignore compose.yaml  compose.observability.yaml
├── infra/                    # Day 32: OpenTofu (Cloud Run, registry, SA, secret)
├── k8s/  chart/              # Day 33: optional second target
├── ops/
│   ├── prometheus.yml alerts.yml make_dashboard.py slo.py
│   ├── release_gate.py       # NEW today
│   ├── runbook.md            # NEW today
│   └── postmortems/
├── scripts/smoke.py          # Day 31
├── plan_guard.py             # Day 32
├── Makefile                  # NEW today: one entry point for humans
└── .github/workflows/  ci-cd.yml  rollback.yml
```

### Step 2: a Makefile so nobody has to remember commands

```makefile
.PHONY: dev test lint up obs down image plan
dev:            ## run the API locally with reload (needs `make up` for DB/Redis)
	uv run uvicorn app.main:app --reload
lint:
	uv run ruff check . && uv run ruff format --check .
test:           ## needs DATABASE_URL pointing at a throwaway DB
	uv run pytest -q
up:             ## full stack: api + postgres + redis
	docker compose up --build -d
obs:            ## + prometheus, grafana, jaeger
	docker compose -f compose.yaml -f compose.observability.yaml up --build -d
down:
	docker compose -f compose.yaml -f compose.observability.yaml down
image:
	docker build -t clinicqueue:$$(git rev-parse --short HEAD) --build-arg APP_VERSION=$$(git rev-parse HEAD) .
plan:
	cd infra && tofu plan -var project_id=$$GCP_PROJECT -var image=$$IMAGE -out plan.bin && \
	tofu show -json plan.bin > plan.json && python ../plan_guard.py plan.json
```

(Makefile recipes must be indented with a real Tab character.)

### Step 3: the release gate (Python)

After a deploy, watch the new version's real error ratio in Prometheus (Grafana Cloud exposes a Prometheus-compatible query API). `ops/release_gate.py`:

```python
"""Fail the pipeline if the new release is unhealthy under real traffic.

Env: PROM_URL (e.g. https://prometheus-xxx.grafana.net/api/prom), PROM_USER, PROM_TOKEN
Usage: python ops/release_gate.py <git-sha> [minutes=5] [max_error_ratio=0.01]
"""
import base64
import json
import os
import sys
import time
import urllib.parse
import urllib.request

sha = sys.argv[1]
minutes = int(sys.argv[2]) if len(sys.argv) > 2 else 5
max_ratio = float(sys.argv[3]) if len(sys.argv) > 3 else 0.01

PROM = os.environ["PROM_URL"].rstrip("/")
auth = base64.b64encode(f"{os.environ['PROM_USER']}:{os.environ['PROM_TOKEN']}".encode()).decode()

# Error ratio of business routes over the last 2 minutes, only for pods/instances of this version.
QUERY = (
    f'sum(rate(http_requests_total{{status=~"5..",version="{sha}",route!~"/metrics|/healthz|/readyz"}}[2m]))'
    f' / sum(rate(http_requests_total{{version="{sha}",route!~"/metrics|/healthz|/readyz"}}[2m]))'
)


def error_ratio() -> float | None:
    url = f"{PROM}/api/v1/query?" + urllib.parse.urlencode({"query": QUERY})
    req = urllib.request.Request(url, headers={"Authorization": f"Basic {auth}"})
    with urllib.request.urlopen(req, timeout=10) as r:
        result = json.load(r)["data"]["result"]
    return float(result[0]["value"][1]) if result else None   # None = no traffic yet


deadline = time.monotonic() + minutes * 60
worst = 0.0
while time.monotonic() < deadline:
    ratio = error_ratio()
    if ratio is None:
        print("no traffic for this version yet")
    else:
        worst = max(worst, ratio)
        print(f"error ratio {ratio:.3%} (limit {max_ratio:.1%})")
        if ratio > max_ratio:
            sys.exit(f"GATE FAILED: {ratio:.2%} errors on release {sha[:7]}")
    time.sleep(30)

print(f"gate passed: worst error ratio {worst:.3%} over {minutes} min")
```

For the `version` label to exist, add it to the metrics: in `observability.py` add `"version"` to the `REQUESTS` label list and pass `APP_VERSION` when incrementing (one value per release, so cardinality stays bounded). Note: with low traffic, ratios are noisy; real systems also require a minimum number of requests before judging.

### Step 4: the production deploy job with automatic rollback

Replace the Render `deploy` job from Day 31 with this Cloud Run version (build pushes to Artifact Registry instead of GHCR; same pattern):

```yaml
  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: production
      url: ${{ vars.APP_URL }}
    permissions:
      contents: read
      id-token: write                         # OIDC -> Google, no stored keys
    env:
      IMAGE: ${{ vars.REGISTRY }}/api:${{ github.sha }}
      TF_VARS: -var project_id=${{ vars.GCP_PROJECT }} -var app_version=${{ github.sha }}
    steps:
      - uses: actions/checkout@v7
      - uses: google-github-actions/auth@v3
        with:
          workload_identity_provider: ${{ vars.GCP_WIF_PROVIDER }}
          service_account: ${{ vars.GCP_DEPLOY_SA }}
      - uses: google-github-actions/setup-gcloud@v3
      - uses: opentofu/setup-opentofu@v2

      - name: Remember what is running now (rollback target)
        id: prev
        run: |
          prev=$(gcloud run services describe clinicqueue --region asia-south1 \
                 --format='value(spec.template.spec.containers[0].image)')
          echo "image=$prev" >> "$GITHUB_OUTPUT"
          echo "Previous image: $prev"

      - name: Plan + guard + apply new image
        working-directory: infra
        run: |
          tofu init -backend-config="bucket=${{ vars.TF_STATE_BUCKET }}"
          tofu plan $TF_VARS -var image=$IMAGE -out plan.bin
          tofu show -json plan.bin > plan.json && python ../plan_guard.py plan.json
          tofu apply plan.bin

      - name: Smoke test
        run: python3 scripts/smoke.py "${{ vars.APP_URL }}" "${{ github.sha }}"

      - name: Release gate (real traffic, 5 min)
        env:
          PROM_URL: ${{ vars.PROM_URL }}
          PROM_USER: ${{ vars.PROM_USER }}
          PROM_TOKEN: ${{ secrets.PROM_TOKEN }}
        run: python3 ops/release_gate.py "${{ github.sha }}" 5 0.01

      - name: Automatic rollback
        if: failure() && steps.prev.outputs.image != ''
        working-directory: infra
        run: |
          echo "::error::Release failed checks, rolling back to ${{ steps.prev.outputs.image }}"
          # Roll back to the previous image (the pipeline itself is the rollback tool):
          tofu apply -auto-approve $TF_VARS -var image=${{ steps.prev.outputs.image }}
```

Note `app_version` stays the new SHA in the rollback step's `TF_VARS`; a cleaner version parses the old SHA from the previous image tag. Make that fix part of today's challenge.

Action versions (`auth@v3`, `setup-gcloud@v3`, `setup-opentofu@v2`) are the current majors as of December 2026; Dependabot will tell you when they move.

### Step 5: the runbook

`ops/runbook.md`, the page your alert links to, written for a sleepy person at 3 am:

```markdown
# ClinicQueue runbook

Service: Cloud Run `clinicqueue` (asia-south1) · DB: Neon `clinicqueue-prod` · Dashboards: Grafana "ClinicQueue golden signals"
SLO: 99.9% of /tokens and /queue requests succeed (non-5xx) over 30 days. Owner: <you>.

## Error budget fast burn
1. Open the dashboard. Errors on all routes or one? Started at a deploy? (Annotations / Actions history)
2. If it started within 30 min of a deploy: ROLL BACK FIRST, investigate later:
   `gh workflow run rollback -f sha=<previous good sha>` (find it: `gh run list -w ci-cd -s success`)
3. If not deploy-related: check `/readyz` -> db/cache status; Neon status page; Sentry for new error groups.
4. DB connection errors: check Neon connection limits; Cloud Run max instances x pool size must stay below it.
5. Communicate: post in #clinic-status every 30 min until resolved. Then write a postmortem (template in ops/postmortems/).

## Latency p95 high
1. Jaeger/Tempo: open slow traces. Is time in DB spans, Redis, or the app?
2. DB slow: check the slowest queries in Neon; recent migration? missing index?
3. Cold starts: consider min_instance_count = 1 during clinic hours (costs money: check pricing page).

## Restore data (disaster)
Neon point-in-time restore: create a branch at a timestamp before the incident, verify row counts,
then switch DATABASE_URL secret to the new branch and redeploy. Practised: <date>, took <N> min.
```

### Step 6: drills (do them, time them, write them down)

```bash
# Rollback drill: deploy a deliberately broken release (e.g. /readyz returns 503).
git switch -c drill/broken && <make /readyz return 503> && git commit -am "drill: broken readiness"
gh pr create --fill && gh pr merge --squash   # approve the deploy, watch smoke test fail + auto-rollback
gh run watch
curl -s $APP_URL/healthz                      # version = previous SHA again

# Restore drill (Neon): create a branch from a past point in time in the Neon console or CLI,
# point a STAGING deploy at it, and check the data with psql. Write down the minutes it took.

# Game day: enable chaos (Day 34) in staging, confirm the page arrives, follow your own runbook.
```

## Today's challenge

**Problem statement:** A chain of three clinics will use ClinicQueue from Monday. Their requirements, in their words: "It must not go down during OPD hours, a bad update must fix itself, patient data must be safe and recoverable, and the monthly cloud bill must stay small and predictable." Deliver the system and the evidence.

**Must have: the production-readiness checklist** (copy into the README and tick each with a link to proof):

Build and code
- [ ] Multi-stage, non-root image tagged by Git SHA; `.dockerignore` excludes secrets
- [ ] `uv.lock` committed; `uv sync --locked` in CI and Docker
- [ ] Dependabot (or Renovate) for Python deps, GitHub Actions and the base image

Pipeline
- [ ] Ruleset on `main`: PR required, checks required, no force push
- [ ] Lint + tests with real Postgres/Redis on every PR
- [ ] Build once; same image to staging and production
- [ ] Production environment with required reviewer; deploy via OIDC (no cloud keys in GitHub)
- [ ] Smoke test + release gate + automatic rollback; manual `rollback.yml` as backup

Infrastructure
- [ ] Budget alert exists (created first)
- [ ] All cloud resources in OpenTofu/Terraform, remote state with versioning
- [ ] `plan_guard.py` before every apply; `deletion_protection`/`prevent_destroy` on anything stateful
- [ ] Dedicated runtime service account with least privilege; secrets in Secret Manager only
- [ ] `max_instance_count` set; DB connection math written down (instances × pool size < DB limit)

Observability
- [ ] JSON logs with request_id + trace_id, no personal data
- [ ] Golden-signal dashboard; SLO defined; burn-rate alerts routed to a phone/Telegram/Slack
- [ ] Traces visible end-to-end; Sentry receiving errors with release = SHA

Recovery and operations
- [ ] Runbook linked from every alert
- [ ] Rollback drill done and timed; restore drill done and timed
- [ ] One postmortem written (from the game day or a real incident)
- [ ] README: architecture diagram, how to run locally, how to deploy, how to roll back, costs

**Stretch goals:**
- Staging environment auto-deployed on merge, production promoted with the same image after approval.
- Cloud Run traffic splitting for a true canary: deploy with `--no-traffic`, send 10% to the new revision, gate, then 100%.
- Also deploy to your Day 33 kind cluster with Argo CD watching the `k8s/` folder (GitOps).
- Image signing with Sigstore cosign and SBOM generation (`docker buildx build --sbom=true`).
- A public status page fed by an uptime checker hitting `/readyz`.

## Step-by-step plan

1. **Hour 1:** merge Days 30–34 into one repo with the layout above; `make up obs test lint` all green locally.
2. **Hour 2:** infra: budget check, state bucket, `tofu apply` from your laptop once; app reachable on Cloud Run with Neon.
3. **Hour 3:** Workload Identity Federation for GitHub; deploy job runs `tofu apply` from Actions; ruleset + environment approval.
4. **Hour 4:** Grafana Cloud: send metrics (Alloy or OTLP) and traces; import the generated dashboard; add the burn-rate alert with a contact point; Sentry DSN as an env var.
5. **Hour 5:** add the `version` label, `release_gate.py`, automatic rollback; run the rollback drill.
6. **Hour 6:** restore drill on Neon; runbook; postmortem; README checklist with links to proof.
7. **Buffer:** stretch goals or fixing what the drills exposed (they will expose something; that is the point).

## Ship it: deploy + push to GitHub

Everything ships through the pipeline:

```bash
git switch -c release/production-grade
git add . && git commit -m "ClinicQueue production-grade: gate, auto-rollback, runbook, drills"
git push -u origin release/production-grade && gh pr create --fill
gh pr checks --watch && gh pr merge --squash
gh run watch          # approve the production deploy when it pauses
```

Secrets live in exactly three places: GitHub environment secrets (`PROM_TOKEN`), Google Secret Manager (`DATABASE_URL`), and your password manager. Non-secret config (`APP_URL`, `REGISTRY`, `GCP_PROJECT`, `TF_STATE_BUCKET`, `GCP_WIF_PROVIDER`, `GCP_DEPLOY_SA`, `PROM_URL`, `PROM_USER`) lives in GitHub environment variables.

README must contain: live URL and status badge, the architecture diagram, the ticked checklist with proof links (Actions runs, screenshots, postmortem), drill timings ("rollback: 4 min 10 s, restore: 18 min"), monthly cost estimate with "check the pricing pages" for each service, and a 2-minute demo video: push a broken change and show the pipeline rolling it back by itself.

## How professionals do it (going deeper)

- **Readiness reviews:** before launch, teams at Google (PRR) and many startups walk through a checklist like yours with someone from outside the team. The questions people forget most: "what is the DB connection limit?", "who gets paged?", "when did we last test a restore?"
- **Progressive delivery:** feature flags (turn code on for 1% of users without deploying), canaries, and blue/green. Deploy ≠ release: you can ship dark code and switch it on later.
- **DORA metrics** measure a team's delivery: deployment frequency, lead time for changes, change failure rate, and time to restore service. Your pipeline history gives you all four; put them in the README.
- **Cost is a feature.** Scale-to-zero, cleanup policies, right-sized memory, and budgets. A design that is 10x more reliable but 50x more expensive is the wrong design for a three-clinic chain.
- **Common failure in student projects:** a pipeline that "works" but has never seen a failure. Until the rollback has actually run, you don't have a rollback. Same for backups: a backup you haven't restored is a hope, not a backup.
- **Know when to stop.** For this scale, Cloud Run + Neon + Grafana Cloud is the right answer; Kubernetes is the right answer when you have many services and a platform team. Saying that clearly in an interview shows judgement.

## Check yourself

1. Your release gate passes but users report errors on a rarely used endpoint. Why might the gate miss it, and how would you improve it?
<details><summary>Answer</summary>The gate looks at the aggregate error ratio over a few minutes; a low-traffic endpoint's failures are diluted (or there's no traffic on it during the window). Improvements: per-route checks with a minimum request count, synthetic smoke tests for every critical route, longer bake time, canary traffic splitting, and alerting on Sentry "new issue in release".</details>

2. The automatic rollback step runs `tofu apply` with the previous image. What could go wrong if that release also included a database migration?
<details><summary>Answer</summary>The old code may not work with the new schema (e.g. a dropped or renamed column, a new NOT NULL column it doesn't fill), so the rollback itself fails or causes errors. This is why migrations must be backward compatible (expand/contract): each schema change must work with both the current and the previous release.</details>

3. Cloud Run `max_instance_count = 3`, psycopg pool `max_size = 5`, Neon allows 100 connections. Safe? What if someone raises max instances to 30?
<details><summary>Answer</summary>3 x 5 = 15 connections: safe. 30 x 5 = 150 > 100: under load new instances fail to connect, readiness fails and errors spike exactly when traffic is highest. Fix with a connection pooler (Neon's pooled endpoint/PgBouncer), smaller per-instance pools, or capping instances, and write the formula in the runbook.</details>

4. Why does the deploy job read the previous image *before* applying, rather than finding "the last successful run" afterwards?
<details><summary>Answer</summary>What is actually running is the ground truth: the last successful run might be a different environment, or someone may have rolled back manually since. Reading it right before the change captures the exact known state to return to, even if the apply partially succeeds.</details>

5. Which checklist items protect against (a) a leaked GitHub token, (b) a typo in a Terraform file, (c) a slow memory leak?
<details><summary>Answer</summary>(a) OIDC with no stored cloud keys, least-privilege GITHUB_TOKEN permissions, environment approval, pinned actions. (b) Plan review in PR, plan_guard.py blocking deletes, deletion_protection/prevent_destroy, versioned state bucket. (c) Memory metrics and saturation panels on the dashboard, memory limits that restart the instance (OOM) rather than taking down the host, and SLO latency alerts catching the slowdown before total failure.</details>

6. An interviewer asks: "Why not Kubernetes for this?" Give a strong answer.
<details><summary>Answer</summary>One stateless service with spiky, low traffic fits serverless containers: scale to zero, no cluster to patch, no control-plane cost, and the team is one person. Kubernetes adds operational load (upgrades, add-ons, RBAC, capacity) that pays off with many services, custom networking or portability needs. The app is already containerised and the manifests exist, so moving later is cheap if those needs appear.</details>

## Learn more

- [Google SRE book (free online)](https://sre.google/sre-book/table-of-contents/)
- [The Twelve-Factor App](https://12factor.net/)
- [Cloud Run: deploying container images](https://docs.cloud.google.com/run/docs/deploying)
- [google-github-actions/auth (OIDC to Google Cloud)](https://github.com/google-github-actions/auth)
- [Managing environments for deployment (GitHub)](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
- [DevOps roadmap (roadmap.sh)](https://roadmap.sh/devops)
