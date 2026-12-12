# Day 30 — DevOps 2: Docker in depth (images, layers, multi-stage, Compose)

> **Goal:** package ClinicQueue so it runs the same on your laptop, a teammate's laptop, CI and the cloud, and run the whole stack (API + Postgres + Redis) with one command. · **Time:** ~5–6 hours · **You will ship:** a small, non-root, multi-stage image on GHCR (`ghcr.io/<you>/clinicqueue`) running on Render, plus a `compose.yaml` that starts the full stack locally

## Why this matters in the real world

Yesterday you set up a server by hand: install uv, the right Python, clone, sync, systemd. Do that on 40 servers and one of them will be different. "Works on my machine" bugs cost real money: a payments team ships code that passed tests on Python 3.13 but production had 3.11. Containers fix this by shipping the **machine's userland together with the code**. Swiggy, Razorpay, Netflix and almost every company that runs Kubernetes ship every service as a container image. The image you build today is the exact artifact that CI (Day 31), Cloud Run (Day 32) and Kubernetes (Day 33) will run.

## Concepts, explained simply

### Container vs VM vs image

A **VM** is a whole flat with its own walls, plumbing and electricity (its own kernel). A **container** is a room in a shared flat: same plumbing (the host kernel), but its own lock, furniture and view of the world. An **image** is the packed furniture kit; a container is that kit unpacked and in use. You can unpack the same kit into 50 rooms.

**The engineer's version:** a container is an ordinary Linux process isolated with **namespaces** (it sees its own PIDs, network interfaces, mount table, hostname) and limited with **cgroups** (CPU, memory, PIDs). There is no guest kernel, so it starts in milliseconds and uses MBs, not GBs. On macOS/Windows, Docker Desktop runs a small Linux VM and your containers run inside it. An image is a stack of read-only **layers** plus metadata (env, user, entrypoint), identified by a content hash (digest).

```text
 VM                                  Container
+---------------------------+       +---------------------------+
| app | libs | guest kernel |       | app | libs   (process)    |
+---------------------------+       +---------------------------+
| hypervisor                |       | host Linux kernel         |
+---------------------------+       +---------------------------+
```

### Layers and the build cache

Each instruction in a Dockerfile (`FROM`, `COPY`, `RUN`) creates a layer, like a stack of transparent sheets: the top sheet shows the final picture, each sheet only stores what changed. When you rebuild, Docker reuses a layer from cache **if that instruction and everything before it is unchanged**. The moment one layer changes, every layer after it is rebuilt.

**The engineer's version:** cache keys are the instruction text plus, for `COPY`/`ADD`, a checksum of the copied files. So order instructions **from least to most frequently changing**: base image → system packages → dependency manifest (`pyproject.toml`, `uv.lock`) → install dependencies → application code. Then editing `main.py` only rebuilds the last tiny layer, and the 200 MB dependency layer is reused.

```text
FROM python:3.13-slim          <- changes rarely      (cached)
COPY uv.lock pyproject.toml    <- changes weekly      (cached)
RUN uv sync                    <- slow, 40 s           (cached!)
COPY app/                      <- changes every commit (rebuilt, 0.1 s)
```

Deleting a file in a later layer does **not** shrink the image: the earlier sheet still contains it. That is why secrets copied in and then deleted are still extractable, and why we use multi-stage builds.

### Build context and `.dockerignore`

`docker build .` sends the whole folder (the **context**) to the builder. Without `.dockerignore` that includes `.venv` (hundreds of MB), `.git`, and your `.env` with real passwords, which can end up baked into an image you push publicly. `.dockerignore` works like `.gitignore` for the build.

### Multi-stage builds

Cooking analogy: you cook in a messy kitchen (compilers, caches, build tools), then serve only the plate. Stage 1 (`builder`) installs uv and dependencies; stage 2 (`runtime`) copies only the finished virtual environment. uv, caches and build tools never reach production, so the image is smaller and has fewer things an attacker could use.

### Non-root, PID 1 and signals

By default a container runs as root. If your app has a bug that allows command execution, the attacker is root inside the container, one kernel bug away from the host. Create a user and switch to it with `USER`.

The first process in a container is **PID 1**. When Docker stops a container it sends `SIGTERM` to PID 1, waits 10 s, then `SIGKILL`. If your `CMD` is in shell form (`CMD uvicorn ...`), PID 1 is `/bin/sh`, which does not forward the signal: your app never shuts down gracefully, and every deploy kills in-flight requests after 10 s. Use the **exec form** (`CMD ["uvicorn", ...]`), or `exec` inside `sh -c`.

### Volumes, networks and Compose

A container's filesystem is thrown away with the container. Data that must survive (Postgres files) goes into a **volume**. Containers on the same Compose network find each other by **service name**: the API connects to `db:5432`, not `localhost:5432` (inside a container, `localhost` is the container itself, the most common beginner bug).

```mermaid
flowchart LR
  B[Browser / curl] -- "localhost:8000" --> API
  subgraph compose network
    API[api<br/>FastAPI, user app] -- "db:5432" --> DB[(db<br/>postgres:18)]
    API -- "cache:6379" --> R[(cache<br/>redis:8)]
  end
  DB --- V[(volume pgdata)]
```

**Healthchecks** let Compose know when a service is actually ready, not merely started. Postgres takes a few seconds to accept connections; `depends_on: condition: service_healthy` makes the API wait.

## Live example: build it with me

### Step 1: the app (Postgres + Redis edition)

```bash
uv init clinicqueue --python 3.13 && cd clinicqueue   # same Python as the image below
uv add fastapi "uvicorn[standard]" "psycopg[binary]" psycopg-pool redis
uv add --dev pytest httpx ruff
mkdir app && touch app/__init__.py && rm -f main.py
```

`app/main.py`, the version we use for the rest of the DevOps week:

```python
"""ClinicQueue API: Postgres for truth, Redis as an optional short-lived cache."""
import json
import os
import socket
from contextlib import asynccontextmanager

import redis.asyncio as aioredis
from fastapi import FastAPI, HTTPException, Response
from psycopg_pool import AsyncConnectionPool
from pydantic import BaseModel, Field

DATABASE_URL = os.environ["DATABASE_URL"]          # crash early and loudly if missing
REDIS_URL = os.environ.get("REDIS_URL")            # optional: no cache if unset
APP_VERSION = os.environ.get("APP_VERSION", "dev")  # baked in at build time

# open=False: don't connect at import time; connect in lifespan when the app starts.
pool = AsyncConnectionPool(DATABASE_URL, min_size=1, max_size=5, open=False)
cache = aioredis.from_url(REDIS_URL, decode_responses=True) if REDIS_URL else None
QUEUE_KEY = "queue:v1"

SCHEMA = """
CREATE TABLE IF NOT EXISTS tokens (
    id         BIGSERIAL PRIMARY KEY,
    patient    TEXT        NOT NULL,
    served     BOOLEAN     NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
)"""


@asynccontextmanager
async def lifespan(app: FastAPI):
    await pool.open(wait=True, timeout=30)   # fail startup if the DB is unreachable
    async with pool.connection() as conn:    # block exit = COMMIT
        await conn.execute(SCHEMA)           # real projects: Alembic (Day 23)
    yield                                    # app serves requests here
    await pool.close()                       # graceful shutdown on SIGTERM
    if cache:
        await cache.aclose()


app = FastAPI(title="ClinicQueue", version=APP_VERSION, lifespan=lifespan)


class TokenIn(BaseModel):
    patient: str = Field(min_length=1, max_length=80)


@app.get("/healthz")
async def healthz() -> dict:
    """Liveness: the process is up. Never touches dependencies."""
    return {"status": "ok", "version": APP_VERSION, "host": socket.gethostname()}


@app.get("/readyz")
async def readyz(response: Response) -> dict:
    """Readiness: can we actually serve? Checks DB and cache."""
    checks: dict[str, str] = {}
    try:
        async with pool.connection(timeout=2) as conn:
            await conn.execute("SELECT 1")
        checks["db"] = "ok"
    except Exception as exc:  # report, don't crash
        checks["db"] = f"fail: {type(exc).__name__}"
    if cache:
        try:
            await cache.ping()
            checks["cache"] = "ok"
        except Exception as exc:
            checks["cache"] = f"fail: {type(exc).__name__}"
    if any(v != "ok" for v in checks.values()):
        response.status_code = 503
    return checks


@app.post("/tokens", status_code=201)
async def take_token(body: TokenIn) -> dict:
    async with pool.connection() as conn:
        cur = await conn.execute(
            "INSERT INTO tokens (patient) VALUES (%s) RETURNING id", (body.patient,))
        (token_id,) = await cur.fetchone()
        cur = await conn.execute(
            "SELECT count(*) FROM tokens WHERE NOT served AND id < %s", (token_id,))
        (ahead,) = await cur.fetchone()
    if cache:
        await cache.delete(QUEUE_KEY)        # invalidate: the queue changed
    return {"token": token_id, "people_ahead": ahead}


@app.get("/queue")
async def list_queue() -> dict:
    if cache and (hit := await cache.get(QUEUE_KEY)):
        return {"source": "cache", "waiting": json.loads(hit)}
    async with pool.connection() as conn:
        cur = await conn.execute(
            "SELECT id, patient FROM tokens WHERE NOT served ORDER BY id")
        rows = [{"token": r[0], "patient": r[1]} for r in await cur.fetchall()]
    if cache:
        await cache.set(QUEUE_KEY, json.dumps(rows), ex=5)   # 5 s TTL as a safety net
    return {"source": "db", "waiting": rows}


@app.post("/tokens/{token_id}/serve")
async def serve(token_id: int) -> dict:
    async with pool.connection() as conn:
        cur = await conn.execute(
            "UPDATE tokens SET served = true WHERE id = %s AND NOT served RETURNING id",
            (token_id,))
        if await cur.fetchone() is None:
            raise HTTPException(404, "token not found or already served")
    if cache:
        await cache.delete(QUEUE_KEY)
    return {"served": token_id}
```

### Step 2: `.dockerignore`

```text
.git
.venv
__pycache__/
*.pyc
.pytest_cache/
.ruff_cache/
.env
.env.*
tests/
Dockerfile
compose*.yaml
```

### Step 3: a multi-stage Dockerfile with uv

```dockerfile
# syntax=docker/dockerfile:1

############ Stage 1: builder (has uv, caches, build tools) ############
FROM python:3.13-slim AS builder
# Copy the uv binary from its official image (pin a version; pin a digest in prod).
COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /uvx /bin/

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=0
# COMPILE_BYTECODE: write .pyc now, so containers don't do it on every cold start.
# LINK_MODE=copy: cache mount and venv are on different filesystems.
# PYTHON_DOWNLOADS=0: use the image's Python; it must match the runtime stage.

WORKDIR /app
# Install ONLY dependencies first. Bind-mounting the two manifest files means this
# layer's cache key depends on them alone, not on your source code.
RUN --mount=type=cache,target=/root/.cache/uv \
    --mount=type=bind,source=uv.lock,target=uv.lock \
    --mount=type=bind,source=pyproject.toml,target=pyproject.toml \
    uv sync --locked --no-install-project --no-dev
# (ClinicQueue is an "app" project, not a package, so there is nothing else to install.)

############ Stage 2: runtime (only Python + the finished venv + code) ############
FROM python:3.13-slim AS runtime

# A fixed UID makes file ownership predictable across machines and in Kubernetes.
RUN groupadd --system --gid 10001 app \
 && useradd --system --uid 10001 --gid app --no-create-home app

WORKDIR /app
COPY --from=builder /app/.venv /app/.venv
COPY app ./app
# Files stay owned by root and are read-only for the app user: a compromised
# process cannot rewrite its own code.

ARG APP_VERSION=dev
ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    APP_VERSION=${APP_VERSION}
# PYTHONUNBUFFERED: print/log lines appear immediately in `docker logs`.

USER app
EXPOSE 8000

HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=3 \
  CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=2)"]

# exec form + `exec`: uvicorn becomes PID 1 and receives SIGTERM directly.
# ${PORT:-8000}: platforms like Render/Cloud Run inject PORT.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
```

`--forwarded-allow-ips='*'` is acceptable here only because the container is never reachable except through the platform's load balancer; on a VM (Day 29) you restrict it to the proxy's IP.

Build and look inside:

```bash
docker build -t clinicqueue:dev --build-arg APP_VERSION=$(git rev-parse --short HEAD) .
docker image ls clinicqueue                 # aim for well under 200 MB
docker history clinicqueue:dev              # one line per layer, with sizes
docker run --rm clinicqueue:dev id          # uid=10001(app) gid=10001(app): not root
```

Prove the cache: change a string in `app/main.py`, rebuild, and watch the `uv sync` step say `CACHED`. Then add a dependency (`uv add rich`) and watch it rerun.

### Step 4: Compose with healthchecks

`.env` (git-ignored; Compose reads it automatically for `${...}`):

```bash
POSTGRES_PASSWORD=change-me-locally
```

`compose.yaml`:

```yaml
services:
  api:
    build:
      context: .
      args:
        APP_VERSION: local
    image: clinicqueue:dev
    ports:
      - "8000:8000"                       # host:container
    environment:
      # Service names are DNS names on the Compose network.
      DATABASE_URL: postgresql://clinic:${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD in .env}@db:5432/clinic
      REDIS_URL: redis://cache:6379/0
    depends_on:
      db:
        condition: service_healthy        # wait until pg_isready succeeds
      cache:
        condition: service_healthy
    restart: unless-stopped

  db:
    image: postgres:18
    environment:
      POSTGRES_USER: clinic
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?}
      POSTGRES_DB: clinic
    volumes:
      # Postgres 18+ images keep data under /var/lib/postgresql (older: .../data).
      - pgdata:/var/lib/postgresql
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U clinic -d clinic"]
      interval: 5s
      timeout: 3s
      retries: 10
    # No "ports:": the DB is reachable only from inside the Compose network.

  cache:
    image: redis:8-alpine
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 5s
      timeout: 3s
      retries: 10

volumes:
  pgdata:
```

Run it:

```bash
docker compose up --build -d
docker compose ps                      # STATUS shows (healthy) for all three
curl -s localhost:8000/readyz          # {"db":"ok","cache":"ok"}
curl -s -X POST localhost:8000/tokens -H 'content-type: application/json' -d '{"patient":"Asha"}'
# {"token":1,"people_ahead":0}
curl -s localhost:8000/queue           # "source":"db" ... call again within 5 s: "source":"cache"
docker compose logs -f api             # Ctrl+C to stop following
docker compose exec db psql -U clinic -c "select * from tokens;"
```

Break things to learn:

```bash
docker compose stop cache && curl -s -o /dev/null -w "%{http_code}\n" localhost:8000/readyz   # 503
docker compose start cache
docker compose down          # containers gone, volume kept: data survives
docker compose up -d && curl -s localhost:8000/queue      # Asha is still there
docker compose down -v       # -v deletes volumes too: data gone
```

Time a graceful stop: `time docker compose stop api` should take about 1 s, not 10 s. If it takes 10 s, PID 1 is ignoring `SIGTERM`.

### Step 5: Python side quest: where do the megabytes go?

`layers.py`:

```python
"""Print image layers biggest-first. Usage: uv run layers.py clinicqueue:dev"""
import json
import subprocess
import sys

UNITS = {"B": 1, "kB": 1e3, "KB": 1e3, "MB": 1e6, "GB": 1e9}


def to_bytes(size: str) -> float:
    for unit in sorted(UNITS, key=len, reverse=True):   # match "MB" before "B"
        if size.endswith(unit):
            return float(size[: -len(unit)]) * UNITS[unit]
    return 0.0


image = sys.argv[1]
out = subprocess.run(
    ["docker", "image", "history", "--no-trunc", "--format", "{{json .}}", image],
    check=True, capture_output=True, text=True).stdout
layers = [json.loads(line) for line in out.splitlines()]
layers.sort(key=lambda layer: to_bytes(layer["Size"]), reverse=True)

total = sum(to_bytes(layer["Size"]) for layer in layers)
print(f"{image}: {total / 1e6:.0f} MB in {len(layers)} layers\n")
for layer in layers[:6]:
    cmd = layer["CreatedBy"].replace("/bin/sh -c ", "")[:70]
    print(f"{layer['Size']:>9}  {cmd}")
```

Run it on `python:3.13` (full) vs your image to see why `-slim` and multi-stage matter.

### Step 6: push to GitHub Container Registry (GHCR)

Create a classic personal access token with `write:packages` (Settings → Developer settings). In CI (Day 31) we use the built-in `GITHUB_TOKEN` instead.

```bash
export CR_PAT=...                                   # never commit this
echo "$CR_PAT" | docker login ghcr.io -u <your-github-username> --password-stdin

# Apple Silicon builds arm64 by default; most cloud machines are amd64. Build both:
docker buildx build --platform linux/amd64,linux/arm64 \
  --build-arg APP_VERSION=$(git rev-parse --short HEAD) \
  -t ghcr.io/<you>/clinicqueue:$(git rev-parse --short HEAD) \
  -t ghcr.io/<you>/clinicqueue:latest \
  --push .
```

On GitHub → your profile → Packages → `clinicqueue` → Package settings: link it to the repo and set visibility to public (or give Render registry credentials).

## Today's challenge

**Problem statement:** ClinicQueue lost its whole queue every restart (Day 29) and new interns spend half a day installing Postgres and Redis. The clinic wants one command to run everything locally and one immutable artifact to deploy.

**Must have:**
- Multi-stage Dockerfile with uv, dependency layer cached separately from code, non-root user, exec-form start, `HEALTHCHECK`.
- `.dockerignore` that excludes `.env`, `.git`, `.venv`.
- `compose.yaml` with API + Postgres + Redis, healthchecks, `depends_on: service_healthy`, a named volume, no DB port published.
- Image on GHCR tagged with the Git SHA, running on Render.
- README table: image size before (single-stage `python:3.13`) vs after.

**Stretch goals:**
- `compose.override.yaml` for development: bind-mount `./app` and run uvicorn with `--reload`.
- Scan the image: `docker scout cves clinicqueue:dev` or `trivy image clinicqueue:dev`; fix what you can.
- Run the container with `--read-only --tmpfs /tmp --cap-drop ALL` and prove it still works.
- Add an `nginx` service in Compose as the reverse proxy (Day 29 config, now containerized).

## Step-by-step plan

1. Create the project, write `app/main.py`, run it against Compose's DB first: `docker compose up -d db cache` (temporarily publish 5432 if you want to run uvicorn on the host).
2. Write `.dockerignore`, then the Dockerfile. Build; check `id` prints uid 10001.
3. Edit code and rebuild to confirm the dependency layer is `CACHED`.
4. Write `compose.yaml`; `up --build -d`; wait for three `(healthy)`.
5. Run the curl script and the "break things" commands; note what each status code means.
6. Run `layers.py` on both images and record sizes.
7. Log in to GHCR, `buildx --push` for amd64+arm64, make the package public.
8. Deploy on Render (next section).

## Ship it: deploy + push to GitHub

```bash
git add . && git commit -m "Dockerize ClinicQueue: multi-stage uv image + Compose stack"
gh repo create clinicqueue --public --source=. --push
```

Render: New → Web Service → **Existing image** → `ghcr.io/<you>/clinicqueue:<sha>`. Environment variables: `DATABASE_URL` = your Neon connection string (from Day 22/23, with `?sslmode=require`), optionally `REDIS_URL` from Render Key Value or Upstash. Health check path: `/readyz`. Render injects `PORT`, which our `CMD` respects. Check the platform's pricing page for current free-tier limits (free services may sleep when idle).

README must contain: the live URL, `docker compose up` instructions, the `.env` variables needed (names only), the architecture diagram, the image-size table, and the exact image tag that is deployed.

## How professionals do it (going deeper)

- **Tag by Git SHA, never deploy `latest`.** `latest` is a moving label; you can't tell what is running or roll back to it. Deploy `:3f9c2ab` (or by digest `@sha256:...`), keep `latest` only as a convenience.
- **One process per container.** Don't run Nginx + app + cron in one container with a supervisor; run separate containers and let the orchestrator restart each.
- **Config from the environment (12-factor).** The same image goes to staging and production; only env vars differ. Never bake secrets into an image: anyone who can pull it can read every layer (`docker save` + `tar`).
- **Pin base images** (`python:3.13-slim`, ideally by digest) and rebuild weekly to pick up security patches; Dependabot/Renovate can bump digests automatically.
- **Distroless / Chainguard / `-slim` vs alpine.** Alpine uses musl libc; many Python wheels are built for glibc, so you end up compiling from source (slow builds, subtle bugs). For Python, `-slim` is usually the right default.
- **Debugging:** `docker logs <c>`, `docker exec -it <c> sh` (if the image has a shell), `docker inspect <c>` for env/health/state, `docker events` to watch restarts. Exit code 137 = killed with SIGKILL, very often OOM (check `docker inspect --format '{{.State.OOMKilled}}'`). Exit 143 = SIGTERM, a normal stop.
- **`depends_on` is not a retry strategy.** In production the DB can disappear after startup too. Your app must survive reconnects (the pool does) and report 503 on `/readyz` meanwhile, which is exactly what orchestrators use to stop sending traffic.

## Check yourself

1. You put `COPY . .` before `RUN uv sync`. What happens to build times and why?
<details><summary>Answer</summary>Every code change changes the checksum of the COPY layer, which invalidates the cache for every later instruction, so uv sync reinstalls all dependencies on every build (tens of seconds to minutes instead of under a second). Copy only the lockfile/manifest first, install, then copy code.</details>

2. A teammate adds `RUN rm .env` at the end of the Dockerfile to "remove the secret". Is the image safe to push?
<details><summary>Answer</summary>No. The .env file still exists in the earlier layer that copied it; the rm only adds a whiteout in a new layer. Anyone can pull the image and extract the old layer. Fix: exclude it with .dockerignore and pass secrets at runtime (env vars, secret managers) or via BuildKit secret mounts at build time.</details>

3. Inside the `api` container, `DATABASE_URL=postgresql://...@localhost:5432/clinic` fails with "connection refused". Why?
<details><summary>Answer</summary>Inside a container localhost is the container itself, where nothing listens on 5432. Postgres runs in a different container reachable by its service name on the Compose network: db:5432.</details>

4. `docker compose stop api` always takes exactly 10 seconds. What is wrong and what is the user-visible impact in production?
<details><summary>Answer</summary>PID 1 is ignoring SIGTERM (usually a shell-form CMD where /bin/sh doesn't forward the signal), so Docker waits the 10 s grace period and SIGKILLs it. In production every deploy hard-kills in-flight requests and skips cleanup (closing DB connections), causing errors during deploys. Fix with exec-form CMD or exec in sh -c.</details>

5. What is the difference between `/healthz` and `/readyz`, and why would using `/readyz` as a *liveness* check be dangerous?
<details><summary>Answer</summary>healthz says the process is alive; readyz says it can serve right now (DB and cache reachable). If readiness were used for liveness, a short database outage would make every app container "dead", so the orchestrator would restart all of them at once, turning a DB blip into a full outage and a restart storm. Readiness failures should only remove an instance from load balancing.</details>

6. Your Mac-built image runs locally but Render shows `exec format error`. Explain.
<details><summary>Answer</summary>The image was built for arm64 (Apple Silicon) and the server is amd64. Binaries in the image can't execute on the other CPU architecture. Build with docker buildx --platform linux/amd64 (or both, as a multi-arch manifest).</details>

## Learn more

- [Dockerfile reference](https://docs.docker.com/reference/dockerfile/)
- [Docker build best practices](https://docs.docker.com/build/building/best-practices/) and [build cache](https://docs.docker.com/build/cache/)
- [Multi-stage builds](https://docs.docker.com/build/building/multi-stage/)
- [Using uv in Docker (official guide)](https://docs.astral.sh/uv/guides/integration/docker/)
- [Compose startup order and healthchecks](https://docs.docker.com/compose/how-tos/startup-order/)
- [Working with the GitHub Container registry](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)
