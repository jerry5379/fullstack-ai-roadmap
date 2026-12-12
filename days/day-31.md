# Day 31 — DevOps 3: CI/CD with GitHub Actions in depth

> **Goal:** every push is linted, tested against a real Postgres, built into an image and (after a human approves) deployed, with a one-click rollback. · **Time:** ~5–6 hours · **You will ship:** a complete lint → test → build → deploy pipeline for ClinicQueue in `.github/workflows/`, protected `main` branch, and a rollback workflow

## Why this matters in the real world

On Day 29 you deployed with `./deploy.sh` from your laptop. That works until two people deploy at once, someone deploys untested code on a Friday evening, or the only person with the SSH key is on holiday. Companies like Flipkart, Zerodha and GitHub itself deploy many times a day *because* a machine does it the same way every time: run every test, build one artifact, ship it, check it, roll back if needed. **CI** (continuous integration) = every change is automatically checked. **CD** (continuous delivery/deployment) = every checked change can go to production by pressing a button (delivery) or automatically (deployment).

A live example you are looking at right now: **this course website is itself deployed by a GitHub Actions workflow**. A push to the repo runs `node build.mjs` (which turns these Markdown day pages into HTML), uploads the output folder as an artifact, and publishes it to GitHub Pages. You will write the same kind of workflow below.

## Concepts, explained simply

### The vocabulary

Think of a factory. An **event** (a push, a pull request, a schedule, a button click) rings the bell. A **workflow** (a YAML file in `.github/workflows/`) is the factory's plan. It has **jobs**: separate workstations, each on a fresh machine called a **runner**. Each job has **steps**: either shell commands (`run:`) or reusable tools called **actions** (`uses:`).

```mermaid
flowchart LR
  E[push / PR] --> L[lint<br/>ruff]
  L --> T1[test py3.13<br/>+ Postgres + Redis]
  L --> T2[test py3.14<br/>+ Postgres + Redis]
  T1 --> B[build + push image<br/>ghcr.io/...:sha]
  T2 --> B
  B --> A{{approval<br/>environment: production}}
  A --> D[deploy to Render<br/>+ smoke test]
  D -. fails .-> R[rollback workflow<br/>redeploy previous SHA]
```

**The engineer's version:**
- Jobs run **in parallel** by default on separate VMs; `needs:` creates ordering and lets a job read another's `outputs`.
- Every job starts from a clean VM: files don't carry over between jobs unless you use artifacts, caches or a registry.
- `GITHUB_TOKEN` is a short-lived token created per run; its rights are set with `permissions:`. Default it to read-only and grant more per job (least privilege).
- Contexts: `${{ github.sha }}`, `${{ github.ref }}`, `${{ secrets.X }}`, `${{ vars.X }}`, `${{ matrix.python }}`, `${{ needs.build.outputs.digest }}`.

### Matrix builds

A matrix runs the same job with different inputs, like testing one recipe in three ovens. `python: ["3.13", "3.14"]` makes two parallel jobs. `fail-fast: false` lets the others finish when one fails, so you see the full picture.

### Caching

Each runner is a fresh machine, so without caching every run downloads every dependency. Two caches matter:
- **Dependency cache:** `astral-sh/setup-uv` with `enable-cache: true` stores uv's cache keyed by `uv.lock`'s hash. New lockfile = new key = fresh download; otherwise restored in seconds.
- **Docker layer cache:** `cache-from/cache-to: type=gha` stores BuildKit layers in the Actions cache, so the `uv sync` layer from Day 30 is reused across runs.

A cache is an optimisation, never a source of truth: the build must succeed with an empty cache.

### Service containers

Your tests need a real Postgres, not a mock: the bug you care about is often in the SQL. `services:` starts containers next to the job (Postgres, Redis) with health checks; the job waits until they are healthy.

### Secrets, variables, environments

- **Secrets** are encrypted; they are masked as `***` in logs and are **not** given to workflows triggered by pull requests from forks (otherwise anyone could open a PR that prints them).
- **Variables** (`vars.X`) are for non-secret config like a URL.
- An **environment** (e.g. `production`) groups secrets and adds **protection rules**: required reviewers (someone clicks Approve), wait timers, and which branches may deploy. A job with `environment: production` pauses until approved, and only then can it read production secrets.

### Branch protection (rulesets)

A rule on `main`: no direct pushes, changes only via pull request, and **required status checks** (`lint`, `test (3.13)`, `test (3.14)`) must pass before merge. Without this, CI is only advice.

### Rollback

If version N is bad, the fastest fix is to run version N-1 again. That is only possible if every build produced an **immutable, uniquely tagged artifact** (the image `:<git-sha>` from Day 30) and deploys are "point the service at image X". Rollback = deploy an old tag. Database migrations make this harder; we cover that in "going deeper".

## Live example: build it with me

Start from the Day 30 `clinicqueue` repo.

### Step 1: tests that talk to a real database

`tests/test_api.py`:

```python
"""API tests. Need DATABASE_URL (and optionally REDIS_URL) pointing at throwaway services."""
import uuid

import pytest
from fastapi.testclient import TestClient

from app.main import app


@pytest.fixture(scope="module")
def client():
    # The `with` block runs FastAPI's lifespan: opens the pool, creates the table.
    with TestClient(app) as c:
        yield c


def test_healthz(client):
    r = client.get("/healthz")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_readyz_checks_dependencies(client):
    r = client.get("/readyz")
    assert r.status_code == 200, r.json()
    assert r.json()["db"] == "ok"


def test_full_token_flow(client):
    name = f"patient-{uuid.uuid4().hex[:6]}"          # unique: tests may share a DB
    r = client.post("/tokens", json={"patient": name})
    assert r.status_code == 201
    token = r.json()["token"]

    waiting = client.get("/queue").json()["waiting"]
    assert {"token": token, "patient": name} in waiting

    assert client.post(f"/tokens/{token}/serve").status_code == 200
    # Serving twice must fail: the UPDATE ... AND NOT served guard.
    assert client.post(f"/tokens/{token}/serve").status_code == 404


@pytest.mark.parametrize("bad", [{"patient": ""}, {"patient": "x" * 81}, {}])
def test_rejects_bad_input(client, bad):
    assert client.post("/tokens", json=bad).status_code == 422
```

Run locally against the Compose services (publish the ports temporarily, or use `docker run -p 5432:5432 -e POSTGRES_PASSWORD=test postgres:18`):

```bash
DATABASE_URL=postgresql://postgres:test@localhost:5432/postgres uv run pytest -q
# ......  6 passed
```

### Step 2: the full pipeline

`.github/workflows/ci-cd.yml`:

```yaml
name: ci-cd

on:
  push:
    branches: [main]
  pull_request:                       # every PR gets lint + test (no deploy)

permissions:
  contents: read                      # least privilege by default; jobs ask for more

concurrency:
  # One run per branch. New pushes to a PR cancel the old run; main never cancels a deploy.
  group: ${{ github.workflow }}-${{ github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

jobs:
  lint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: astral-sh/setup-uv@v10
        with:
          enable-cache: true          # keyed on uv.lock
      - run: uv sync --locked         # fails if uv.lock is out of date with pyproject
      - run: uv run ruff check --output-format=github .   # annotations inline on the PR
      - run: uv run ruff format --check .

  test:
    needs: lint
    runs-on: ubuntu-latest
    timeout-minutes: 15               # a hung test should not burn 6 hours of minutes
    strategy:
      fail-fast: false
      matrix:
        python: ["3.13", "3.14"]
    services:
      postgres:
        image: postgres:18
        env:
          POSTGRES_USER: clinic
          POSTGRES_PASSWORD: test
          POSTGRES_DB: clinic_test
        ports: ["5432:5432"]
        options: >-
          --health-cmd "pg_isready -U clinic -d clinic_test"
          --health-interval 5s --health-timeout 3s --health-retries 10
      redis:
        image: redis:8-alpine
        ports: ["6379:6379"]
        options: >-
          --health-cmd "redis-cli ping"
          --health-interval 5s --health-timeout 3s --health-retries 10
    env:
      DATABASE_URL: postgresql://clinic:test@localhost:5432/clinic_test
      REDIS_URL: redis://localhost:6379/0
    steps:
      - uses: actions/checkout@v7
      - uses: astral-sh/setup-uv@v10
        with:
          enable-cache: true
          python-version: ${{ matrix.python }}
      - run: uv sync --locked
      - run: uv run pytest -q --junitxml=pytest-${{ matrix.python }}.xml
      - uses: actions/upload-artifact@v7
        if: always()                  # upload the report even when tests fail
        with:
          name: pytest-${{ matrix.python }}
          path: pytest-${{ matrix.python }}.xml

  build:
    needs: test
    if: github.event_name == 'push' && github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write                 # push to GHCR with GITHUB_TOKEN
    outputs:
      image: ${{ steps.vars.outputs.image }}
    steps:
      - uses: actions/checkout@v7
      - id: vars
        # Registry names must be lowercase; ${VAR,,} lowercases in bash.
        run: echo "image=ghcr.io/${GITHUB_REPOSITORY,,}:${GITHUB_SHA}" >> "$GITHUB_OUTPUT"
      - uses: docker/setup-buildx-action@v4
      - uses: docker/login-action@v4
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - uses: docker/build-push-action@v7
        with:
          context: .
          push: true
          platforms: linux/amd64
          tags: ${{ steps.vars.outputs.image }}
          build-args: APP_VERSION=${{ github.sha }}
          cache-from: type=gha
          cache-to: type=gha,mode=max # also cache intermediate (builder) layers

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: production                # pauses here until a required reviewer approves
      url: ${{ vars.APP_URL }}
    steps:
      - uses: actions/checkout@v7     # for scripts/smoke.py
      - name: Trigger Render deploy of this exact image
        env:
          HOOK: ${{ secrets.RENDER_DEPLOY_HOOK }}   # environment secret
          IMAGE: ${{ needs.build.outputs.image }}
        run: |
          enc=$(python3 -c 'import os, urllib.parse; print(urllib.parse.quote(os.environ["IMAGE"], safe=""))')
          curl -fsS -X POST "${HOOK}&imgURL=${enc}"
      - name: Smoke test (waits for the new version)
        run: python3 scripts/smoke.py "${{ vars.APP_URL }}" "${{ github.sha }}"
```

Things to notice:
- `ruff --output-format=github` turns lint errors into inline PR annotations.
- Secrets are passed through `env:` and referenced as `$HOOK`, never pasted into `run:` with `${{ }}` (which would inline the value into the script text).
- The `build` job only runs on `main`; PRs stop after `test`.

### Step 3: the smoke test (Python)

`scripts/smoke.py`, standard library only so it runs on any runner:

```python
"""Wait until the deployed app reports the expected version, then check it works.

Usage: python3 scripts/smoke.py https://clinicqueue.onrender.com <git-sha>
Exit code 0 = healthy new version, 1 = failed (the pipeline turns red).
"""
import json
import sys
import time
import urllib.error
import urllib.request

base, expected = sys.argv[1].rstrip("/"), sys.argv[2]
deadline = time.monotonic() + 600          # Render image deploys can take minutes


def get(path: str) -> tuple[int, dict]:
    try:
        with urllib.request.urlopen(base + path, timeout=10) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:     # 4xx/5xx still have a body
        return e.code, {}
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
        return 0, {}


while time.monotonic() < deadline:
    status, body = get("/healthz")
    running = body.get("version", "?")
    print(f"healthz={status} running={running[:7]} want={expected[:7]}", flush=True)
    if status == 200 and running == expected:
        break
    time.sleep(15)
else:
    sys.exit("new version never became healthy")

status, body = get("/readyz")
print(f"readyz={status} {body}")
if status != 200:
    sys.exit("new version is up but not ready (DB/cache?)")
print("smoke test passed")
```

### Step 4: rollback workflow

`.github/workflows/rollback.yml`: a button in the Actions tab.

```yaml
name: rollback
on:
  workflow_dispatch:
    inputs:
      sha:
        description: "Git SHA of a previous good build (image tag)"
        required: true

jobs:
  rollback:
    runs-on: ubuntu-latest
    environment: production           # same approval + secrets as a normal deploy
    steps:
      - uses: actions/checkout@v7
      - name: Redeploy old image
        env:
          HOOK: ${{ secrets.RENDER_DEPLOY_HOOK }}
          SHA: ${{ inputs.sha }}
        run: |
          image="ghcr.io/${GITHUB_REPOSITORY,,}:${SHA}"
          enc=$(python3 -c 'import sys, urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "$image")
          curl -fsS -X POST "${HOOK}&imgURL=${enc}"
      - run: python3 scripts/smoke.py "${{ vars.APP_URL }}" "${{ inputs.sha }}"
```

No rebuild: the exact bytes that ran before run again. Find good SHAs with `gh run list --workflow ci-cd --status success` or in the GHCR package page. From the terminal: `gh workflow run rollback -f sha=<sha>`.

### Step 5: the course-website workflow (GitHub Pages)

This is the shape of the workflow that publishes this course site: build static HTML with Node, upload it, deploy to Pages. The real file is [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml), and you can watch every run in the repo's **Actions** tab. (It pins slightly older action versions; both work. Compare them and notice the one real difference: `cancel-in-progress`.)

```yaml
name: pages
on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write          # allowed to publish to Pages
  id-token: write       # OIDC token that proves "this run is from this repo"

concurrency:
  group: pages
  cancel-in-progress: false   # never cut a deploy in half

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: actions/setup-node@v7
        with:
          node-version: 24
          cache: npm
      - run: npm ci
      - run: node build.mjs                # Markdown days/*.md -> HTML in the output folder
      - uses: actions/configure-pages@v6
      - uses: actions/upload-pages-artifact@v5
        with:
          path: site                       # the folder build.mjs writes

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v5
```

In repo Settings → Pages, set **Source: GitHub Actions**. Every time a new day page is pushed, the site rebuilds itself: that is CD in its simplest form.

### Step 6: configure GitHub (one-time)

```bash
# Production environment secret + variable (requires the environment to exist: Settings → Environments → New)
gh secret set RENDER_DEPLOY_HOOK --env production     # paste the hook URL from Render settings
gh variable set APP_URL --env production --body "https://clinicqueue.onrender.com"
```

1. **Settings → Environments → production:** add yourself (or a friend) as **Required reviewer**; restrict deployment branches to `main`. (Check GitHub's docs for which protection rules your plan includes on private repos; public repos have them.)
2. **Settings → Rules → Rulesets → New branch ruleset** for `main`: require a pull request, require status checks `lint`, `test (3.13)`, `test (3.14)`, block force pushes.
3. **Settings → Actions → General:** workflow permissions = read-only by default.

### Step 7: watch it run

```bash
git switch -c ci && git add . && git commit -m "CI/CD pipeline + smoke test + rollback"
git push -u origin ci && gh pr create --fill
gh pr checks --watch                  # lint, test (3.13), test (3.14)
gh pr merge --squash                  # after green; triggers build + waiting deploy
gh run watch                          # approve in the browser when it pauses
```

Then break it on purpose: push a PR with a failing assertion and see merge blocked; deploy a version where `/readyz` returns 503 and watch the smoke test turn the run red; then run `rollback`.

## Today's challenge

**Problem statement:** ClinicQueue is about to be used by three clinics. Last week someone deployed from their laptop with an uncommitted change and nobody could reproduce the bug. The clinics need every release tested, traceable to a commit, approved by a second person, and reversible in under five minutes.

**Must have:**
- `ci-cd.yml` with lint (ruff check + format), matrix tests with Postgres + Redis service containers, image build with GHA layer cache, push to GHCR tagged with the SHA.
- `production` environment with required reviewer; deploy job + `smoke.py`.
- `rollback.yml` and a recorded rollback drill (timestamps in the README).
- Ruleset on `main` requiring the checks.

**Stretch goals:**
- A `staging` environment deployed automatically, `production` only after approval, same image promoted (not rebuilt).
- Preview deploys: Render/Vercel preview per PR, URL posted as a PR comment.
- Pin every third-party action to a full commit SHA and let Dependabot update them (`.github/dependabot.yml` with `package-ecosystem: github-actions`).
- Coverage gate: `pytest --cov=app --cov-fail-under=80`.

## Step-by-step plan

1. Write the tests; run them locally against a throwaway Postgres.
2. Add `lint` + `test` jobs only; open a PR; get them green.
3. Add the ruleset requiring those checks; confirm a red PR can't be merged.
4. Add `build`; merge; find the image in GHCR with the SHA tag.
5. Create the `production` environment, secret and variable; add `deploy` + `smoke.py`.
6. Merge a visible change (e.g. new field in `/healthz`), approve, watch smoke test pass.
7. Add `rollback.yml`; roll back to the previous SHA; time it.
8. Add the Pages workflow to your portfolio or notes repo for practice.

## Ship it: deploy + push to GitHub

Everything ships through the pipeline now: `git push` → PR → green checks → merge → approve → live. README must contain: a status badge (`![ci](https://github.com/<you>/clinicqueue/actions/workflows/ci-cd.yml/badge.svg)`), the pipeline diagram, which secrets/variables exist (names only) and where they live, how to roll back (`gh workflow run rollback -f sha=...`), and your rollback drill timings.

## How professionals do it (going deeper)

- **Build once, promote many.** The image tested in staging must be byte-identical to production. Rebuilding for prod means you ship something you never tested.
- **Supply-chain security.** In March 2025 the popular `tj-actions/changed-files` action was compromised and tags were re-pointed to code that dumped secrets into logs. Tags like `@v7` are mutable; pinning to a full commit SHA (`uses: actions/checkout@<40-char-sha> # v7.0.1`) is the defence. Never run untrusted PR code with secrets (`pull_request_target` + checkout of the PR head is the classic hole).
- **OIDC instead of long-lived cloud keys.** `id-token: write` lets a job get a short-lived token that AWS/GCP trust directly (Day 32), so no cloud key is stored in GitHub at all.
- **Migrations and rollback.** Rolling back code is easy; rolling back a schema is not. Use **expand/contract**: release 1 adds the new column (old code ignores it), release 2 uses it, release 3 removes the old one. Then any single release can be rolled back safely.
- **Fast feedback.** Lint in under a minute, unit tests in a few, slow end-to-end tests in parallel or nightly. Developers stop trusting (and start skipping) a 40-minute pipeline.
- **Flaky tests are bugs.** Retrying until green hides race conditions. Quarantine and fix them.
- **Debugging Actions:** re-run with debug logging (`ACTIONS_STEP_DEBUG` secret = `true`), `gh run view --log-failed`, and the [`act`](https://github.com/nektos/act) tool to run workflows locally. "Works locally, fails in CI" is usually: a missing env var, a different Python, or tests depending on order or on leftover data.

## Check yourself

1. Why do PRs from forks not get secrets, and what attack would be possible otherwise?
<details><summary>Answer</summary>The PR author controls the workflow code and the test code in the PR. If secrets were available, they could add a step (or a test) that sends secrets to their server. GitHub withholds secrets and gives a read-only token to fork PRs on the pull_request event.</details>

2. The test job passes locally but fails in CI with "connection refused" on port 5432 for the first test only. What is likely missing?
<details><summary>Answer</summary>A health check on the service container: without --health-cmd options, the job starts as soon as the container starts, before Postgres accepts connections. With health options the runner waits until the service is healthy.</details>

3. Your `build` job runs on pull requests too and pushes images. Why is that a problem?
<details><summary>Answer</summary>Untested/unreviewed code becomes a pushable artifact in your production registry (and fork PRs can't get packages: write anyway). It also wastes minutes and storage. Build-and-push should run on main (or tags); PRs can build without pushing if you want to verify the Dockerfile.</details>

4. Explain what `cache-to: type=gha,mode=max` stores and why `mode=max` helps a multi-stage build.
<details><summary>Answer</summary>It exports BuildKit layer cache to the GitHub Actions cache. The default mode=min only caches layers of the final stage; mode=max also caches intermediate stages such as the builder stage where uv sync installs dependencies, which is the expensive part.</details>

5. Deploy of SHA `b2` broke production. Why is "revert the commit and let CI redeploy" slower and riskier than running `rollback` with SHA `a1`?
<details><summary>Answer</summary>A revert goes through review, lint, test, build and approval again (many minutes), produces a new never-run artifact, and the revert itself could conflict. rollback reuses the exact image that already ran in production, so it takes only the deploy time and has a known-good behaviour. Revert afterwards, calmly.</details>

6. Release N added a NOT NULL column and code that writes it. You roll back to N-1. What breaks, and how do you design to avoid it?
<details><summary>Answer</summary>N-1 code inserts rows without the new column, so inserts fail with a NOT NULL violation. Use expand/contract: add the column as nullable or with a default first, deploy code that writes it, backfill, and only enforce NOT NULL in a later release, so every adjacent pair of releases is compatible with the schema.</details>

## Learn more

- [Workflow syntax for GitHub Actions](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)
- [Creating PostgreSQL service containers](https://docs.github.com/en/actions/use-cases-and-examples/using-containerized-services/creating-postgresql-service-containers)
- [Managing environments for deployment](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments)
- [Using secrets in GitHub Actions](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) and [About rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets)
- [Using uv in GitHub Actions](https://docs.astral.sh/uv/guides/integration/github/)
- [Using custom workflows with GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)
