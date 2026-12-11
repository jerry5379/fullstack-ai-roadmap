# Day 56 — Capstone 1: Design doc + repo + skeleton deploy

> **Goal:** write a real design doc for CampusOS, set up the monorepo, and get a "hello world" of every moving part deployed end to end. · **Time:** ~5 hours · **You will ship:** a design doc in `docs/design.md`, a monorepo on GitHub, a Next.js 16 skeleton on Vercel that talks to a FastAPI `/healthz` on Render or Cloud Run.

## Why this matters in the real world

Before Swiggy builds a new feature like "group ordering", an engineer writes a design doc. Before Razorpay adds a new payment method, there is a design review where senior engineers poke holes in the plan. Google, Uber, Flipkart and Zerodha all have some version of this habit. Why? Because a bug found in a document costs five minutes to fix; the same bug found in production costs a weekend and an apology email.

The second habit good teams have is the **walking skeleton**: on day one, they deploy the thinnest possible version of the whole system — frontend, backend, database, CI — even though it does nothing useful yet. After that, every feature is "just" adding flesh to bones that already work in production. Teams that leave deployment for the last week discover on the last day that the database cannot be reached from the cloud, the CORS headers are wrong and the build takes 40 minutes.

For the next five days you will build **CampusOS**, an AI-powered college assistant that pulls together almost everything from Days 1–55. Today is the most "senior engineer" day of the course: less code, more thinking.

## Concepts, explained simply

### What a design doc is (and is not)

Think of building a house. Nobody hands bricks to masons and says "start". An architect draws a plan first: how many rooms, where the water pipes go, which walls hold up the roof. The plan is cheap to change; the wall is not.

**The engineer's version:** a design doc is a short (2–6 page) written argument that says *what problem we solve, for whom, what we will NOT do, how the system is shaped, what data it stores, what its APIs are, and what could go wrong*. It is not a spec of every button. Its main job is to make **decisions visible** so others can challenge them, and to record *why* a choice was made (future-you will forget).

The single most valuable section is **Non-goals**. Every project dies of scope creep; writing "we will not build attendance tracking" protects you from yourself.

### Scope: the MVP knife

An MVP (minimum viable product) is the smallest thing a real user would actually use. A useful test: *"If I removed this feature, would my first 5 users still come back tomorrow?"* If yes, cut it.

For CampusOS the core loop is: **a student asks a question about their course → gets a correct, cited answer or a quick human answer on the doubt board**. Everything else is supporting cast.

### Monorepo vs many repos

A monorepo is one Git repository that holds several apps (frontend, backend, worker, infra). Like a family living in one house: shared kitchen (CI, linting rules, types), one front door (one place to clone).

**The engineer's version:** monorepos make atomic changes easy — one pull request can change the API and the frontend that calls it, and CI tests both together. The cost: CI must be smart about only running what changed (path filters, which you learned on Day 31). Google and Meta run giant monorepos; for a solo capstone, it is clearly the right call.

### Walking skeleton

A walking skeleton is a tiny implementation that touches every layer: browser → Next.js → FastAPI → Postgres → back. It proves the *plumbing*: DNS, env vars, CORS, migrations, deploy pipeline. Day 35 taught you how painful it is to add these at the end.

```mermaid
flowchart LR
  U[Student browser] --> W[Next.js 16 on Vercel]
  W -->|fetch /healthz| A[FastAPI on Render/Cloud Run]
  A -->|SELECT 1| P[(Postgres + pgvector on Neon)]
  A -->|PING| R[(Redis on Upstash)]
```

### Architecture Decision Records (ADRs)

Big decisions ("Postgres for vectors instead of a separate vector DB") get a tiny file each: context, decision, consequences. When someone asks in six months "why not Pinecone?", the answer is in `docs/adr/0002-pgvector.md`, not in your memory.

## Live example: build it with me

### Part 1 — The CampusOS design doc

Copy this into `docs/design.md` and adapt it to your college. This is a complete, realistic example.

```markdown
# CampusOS — Design Doc (v1)
Author: <you> · Status: Draft → Reviewed · Last updated: 2026-12-xx

## 1. Problem
Students at <college> lose hours finding answers that already exist: syllabus details,
assignment deadlines, which unit a topic belongs to, last year's notices. Doubts asked in
WhatsApp groups get buried in 400 messages. Faculty answer the same question 30 times.

## 2. Users
- Student (primary): asks questions, posts doubts, upvotes, sees deadlines.
- Class Representative (CR): posts notices/deadlines for a course.
- Faculty: uploads syllabus/notes PDFs, answers and pins doubts.
- Admin (me): manages courses, sees usage and AI cost.

## 3. Goals (MVP, 4 days of build)
G1. Sign in with Google (college email domain only).
G2. Course pages: notices + deadlines.
G3. Real-time doubt board per course, with upvotes and "answered" state.
G4. AI assistant that answers from uploaded course PDFs WITH page citations,
    and can call tools: list deadlines, search doubts, draft a new doubt.
G5. MCP server so the same knowledge works inside Claude/Cursor.
G6. Production basics: CI/CD, evals in CI, rate limits, error + latency monitoring.

## 4. Non-goals (explicitly NOT in v1)
- Attendance, marks, fee payments, timetables from the ERP.
- Mobile apps (responsive web only).
- Multi-college tenancy (one college; schema keeps a college_id for later).
- Fine-tuning models. Answering questions NOT covered by uploaded material.

## 5. Architecture
(see Mermaid diagram)
- web: Next.js 16 (App Router, React 19, Tailwind v4) on Vercel.
- api: FastAPI (Python 3.12+), SQLAlchemy 2.x, Pydantic v2. Stateless; scales horizontally.
- worker: Arq worker for PDF ingestion + embeddings (long jobs never run in a request).
- mcp: FastMCP server exposing read-only tools over Streamable HTTP.
- Postgres + pgvector (Neon): relational data AND vectors in one DB.
- Redis (Upstash): job queue, cache, rate limits, pub/sub for the doubt board.
- Object storage (Supabase Storage / S3): raw PDFs.
- LLM API (provider from Day 36) + local embedding model (Day 41).
- Observability: Sentry (errors), Prometheus metrics → Grafana Cloud, Langfuse (LLM traces).

## 6. Data model — see schema.sql
## 7. API — see table
## 8. Key flows
F1 Ask: web → POST /ask (SSE) → retrieve top-k chunks (hybrid) → LLM with tools → stream
   answer + citations → store message.
F2 Upload: faculty → signed URL upload → POST /documents → enqueue ingest job → worker
   extracts pages, chunks, embeds, inserts chunks → status=ready.
F3 Doubt: POST /doubts → INSERT → PUBLISH course:{id} → every API replica's WS listener
   pushes to connected browsers.

## 9. Risks & mitigations
| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| AI answers wrongly ("hallucinates") | High | High | Citations required; "I don't know" when retrieval score low; eval set in CI |
| Prompt injection via uploaded PDF | Med | High | Treat chunks as data; tools are read-only or need user confirmation (Day 46) |
| LLM cost spike | Med | Med | Per-user daily token budget in Redis; cache answers to identical questions |
| Exam-week traffic spike | High | Med | Stateless API, Redis cache, load test to 10x expected (Day 48) |
| Free-tier DB sleeps / cold starts | High | Low | Health-check pings; show loading states |
| Leaking student emails | Low | High | Least-privilege DB user, no PII in logs, Sentry scrubbing |

## 10. Success metrics
- 5 real students use it twice in one week. - Eval: ≥ 85% correct-with-citation.
- p95 /ask time-to-first-token < 2.5 s. - Zero unhandled 5xx per day after launch week.

## 11. Open questions
- Which embedding model? (start local 384-dim; revisit if eval < 85%)
- Should CRs be able to delete doubts?
```

### Part 2 — The architecture diagram

```mermaid
flowchart TB
  subgraph Client
    B[Browser]
    C[Claude / Cursor]
  end
  subgraph Vercel
    W[Next.js 16 web]
  end
  subgraph Backend [Render or Cloud Run]
    A[FastAPI api x N]
    K[Arq worker]
    M[FastMCP server]
  end
  P[(Postgres + pgvector)]
  R[(Redis)]
  S[(Object storage)]
  L[LLM API]
  O[Sentry / Grafana / Langfuse]
  B --> W --> A
  B <-->|WebSocket| A
  C -->|MCP over HTTP| M --> P
  A --> P
  A <--> R
  K <--> R
  K --> S
  K --> P
  A --> L
  A -.-> O
  K -.-> O
```

### Part 3 — The data model (`apps/api/schema.sql`)

You will manage this with Alembic (Day 23), but writing raw SQL first forces you to think clearly.

```sql
CREATE EXTENSION IF NOT EXISTS vector;          -- pgvector (Day 39)

CREATE TABLE users (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email       text UNIQUE NOT NULL,
  name        text NOT NULL,
  role        text NOT NULL DEFAULT 'student'
              CHECK (role IN ('student','cr','faculty','admin')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE courses (
  id      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code    text UNIQUE NOT NULL,                  -- e.g. 'CS301'
  title   text NOT NULL
);

CREATE TABLE enrollments (                         -- many-to-many users <-> courses
  user_id   uuid REFERENCES users(id) ON DELETE CASCADE,
  course_id uuid REFERENCES courses(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, course_id)
);

CREATE TABLE deadlines (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id  uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title      text NOT NULL,
  due_at     timestamptz NOT NULL,
  created_by uuid REFERENCES users(id)
);
CREATE INDEX ON deadlines (course_id, due_at);     -- "upcoming deadlines for course X"

CREATE TABLE doubts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id   uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  author_id   uuid NOT NULL REFERENCES users(id),
  body        text NOT NULL CHECK (length(body) BETWEEN 5 AND 2000),
  answer      text,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered')),
  votes       int  NOT NULL DEFAULT 0,           -- denormalised counter for fast sort
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ON doubts (course_id, votes DESC, created_at DESC);

CREATE TABLE doubt_votes (                         -- PK makes upvote idempotent
  doubt_id uuid REFERENCES doubts(id) ON DELETE CASCADE,
  user_id  uuid REFERENCES users(id)  ON DELETE CASCADE,
  PRIMARY KEY (doubt_id, user_id)
);

CREATE TABLE documents (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id   uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  title       text NOT NULL,
  storage_key text NOT NULL,
  status      text NOT NULL DEFAULT 'queued'
              CHECK (status IN ('queued','processing','ready','failed')),
  error       text,
  uploaded_by uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE chunks (
  id          bigserial PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  course_id   uuid NOT NULL,                     -- copied for fast filtering
  page        int  NOT NULL,
  content     text NOT NULL,
  embedding   vector(384) NOT NULL,              -- MUST match your embedding model's size
  tsv         tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);
CREATE INDEX ON chunks USING hnsw (embedding vector_cosine_ops);   -- semantic search
CREATE INDEX ON chunks USING gin (tsv);                            -- keyword search (Day 41)
CREATE INDEX ON chunks (course_id);

CREATE TABLE conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course_id  uuid REFERENCES courses(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE messages (
  id              bigserial PRIMARY KEY,
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user','assistant')),
  content         text NOT NULL,
  citations       jsonb NOT NULL DEFAULT '[]',   -- [{chunk_id, document, page}]
  input_tokens    int, output_tokens int,        -- cost tracking (Day 46)
  created_at      timestamptz NOT NULL DEFAULT now()
);
```

Notice the design choices: `doubt_votes` has a composite primary key, so a double-click cannot vote twice (idempotency, Day 50). `chunks.course_id` is duplicated from `documents` so the hot retrieval query does not need a join. The `tsv` column is generated, so you can never forget to update it.

### Part 4 — The API list

| Method | Path | Who | Purpose |
|---|---|---|---|
| GET | `/healthz` | anyone | liveness (no DB) |
| GET | `/readyz` | anyone | readiness (DB + Redis reachable) |
| GET | `/me` | signed in | current user + enrolled courses |
| GET | `/courses/{id}/deadlines?after=` | enrolled | upcoming deadlines |
| POST | `/courses/{id}/deadlines` | cr, faculty | create deadline |
| GET | `/courses/{id}/doubts?cursor=` | enrolled | doubts, cursor-paginated (Day 50) |
| POST | `/courses/{id}/doubts` | enrolled | post doubt (rate-limited) |
| POST | `/doubts/{id}/vote` | enrolled | upvote, idempotent |
| POST | `/doubts/{id}/answer` | faculty, cr | answer + mark answered |
| WS | `/ws/courses/{id}` | enrolled | live doubt events |
| POST | `/courses/{id}/documents` | faculty | register upload, enqueue ingest |
| GET | `/documents/{id}` | enrolled | ingest status |
| POST | `/ask` | enrolled | AI answer, SSE stream, rate-limited + token budget |

### Part 5 — Monorepo layout + skeleton

```text
campusos/
├── apps/
│   ├── web/                 # Next.js 16 (TypeScript)
│   ├── api/                 # FastAPI (Python, uv project)
│   │   ├── src/campusos/    #   package: main.py, db.py, routers/, ai/, worker.py
│   │   ├── migrations/      #   Alembic
│   │   └── tests/
│   └── mcp/                 # FastMCP server (Python)
├── evals/                   # golden questions + runner (Day 45)
├── infra/terraform/         # Cloud Run, secrets (Day 32)
├── loadtest/                # k6 scripts (Day 48)
├── docs/design.md  docs/adr/
├── docker-compose.yml       # local Postgres(pgvector) + Redis (Day 30)
└── .github/workflows/ci.yml # Day 31
```

Create it:

```bash
mkdir campusos && cd campusos && git init
mkdir -p apps docs/adr evals infra/terraform loadtest
# Backend
uv init --package apps/api --name campusos
cd apps/api && uv add "fastapi[standard]" "sqlalchemy[asyncio]>=2" asyncpg pydantic-settings redis && cd ../..
# Frontend (accept defaults: TypeScript, Tailwind, App Router)
npx create-next-app@latest apps/web
```

`docker-compose.yml` — local infra identical in shape to production:

```yaml
services:
  db:
    image: pgvector/pgvector:pg17          # Postgres with pgvector preinstalled
    environment: { POSTGRES_PASSWORD: dev, POSTGRES_DB: campusos }
    ports: ["5432:5432"]
  redis:
    image: redis:7
    ports: ["6379:6379"]
```

`apps/api/src/campusos/main.py` — the skeleton API:

```python
from contextlib import asynccontextmanager

import redis.asyncio as redis
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic_settings import BaseSettings
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine


class Settings(BaseSettings):
    # Read from environment variables (or .env). Never hard-code secrets.
    database_url: str = "postgresql+asyncpg://postgres:dev@localhost:5432/campusos"
    redis_url: str = "redis://localhost:6379"
    web_origin: str = "http://localhost:3000"   # the Next.js site allowed by CORS


settings = Settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Create shared clients ONCE per process, not per request (connection pooling).
    app.state.engine = create_async_engine(settings.database_url, pool_pre_ping=True)
    app.state.redis = redis.from_url(settings.redis_url, decode_responses=True)
    yield
    await app.state.engine.dispose()
    await app.state.redis.aclose()


app = FastAPI(title="CampusOS API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[settings.web_origin],
    allow_methods=["*"],
    allow_headers=["*"],
    allow_credentials=True,
)


@app.get("/healthz")
async def healthz() -> dict:
    # Liveness: "is the process alive?" Must NOT touch the DB, or a DB blip restarts all pods.
    return {"ok": True}


@app.get("/readyz")
async def readyz() -> dict:
    # Readiness: "can I serve traffic?" Checks dependencies.
    async with app.state.engine.connect() as conn:
        db = (await conn.execute(text("SELECT extversion FROM pg_extension WHERE extname='vector'"))).scalar()
    pong = await app.state.redis.ping()
    return {"db": "ok", "pgvector": db, "redis": pong}
```

Run it:

```bash
docker compose up -d
docker compose exec db psql -U postgres -d campusos -c "CREATE EXTENSION IF NOT EXISTS vector;"
cd apps/api && uv run fastapi dev src/campusos/main.py
curl localhost:8000/readyz
# {"db":"ok","pgvector":"0.8.x","redis":true}
```

`apps/web/app/page.tsx` — a Server Component that proves web → api works:

```tsx
// Server Component: runs on the server, so the API URL is never exposed to bundles.
export const dynamic = "force-dynamic"; // always fetch fresh; this is a status page

async function getStatus() {
  try {
    const res = await fetch(`${process.env.API_URL}/readyz`, { cache: "no-store" });
    return res.ok ? await res.json() : { error: `HTTP ${res.status}` };
  } catch (e) {
    return { error: String(e) };
  }
}

export default async function Home() {
  const status = await getStatus();
  return (
    <main className="mx-auto max-w-xl p-8">
      <h1 className="text-3xl font-bold">CampusOS</h1>
      <p className="mt-2 text-gray-600">Your college, answered.</p>
      <pre className="mt-6 rounded bg-gray-100 p-4 text-sm dark:bg-gray-900">
        {JSON.stringify(status, null, 2)}
      </pre>
    </main>
  );
}
```

## Today's challenge

**Problem statement:** At most Indian colleges, course information lives in five places (ERP, WhatsApp, Google Classroom, PDFs, the CR's memory). Students waste time, faculty repeat themselves, and doubts asked at 11 pm before an exam go unanswered. You will design a system that fixes this for *your* college, and prove its skeleton runs in production.

**Must have:**
- `docs/design.md` with all 11 sections, adapted to your college (real course codes, real pain points).
- At least 2 ADRs (e.g. "pgvector over a separate vector DB", "Arq worker for ingestion").
- The monorepo layout above, pushed to GitHub.
- `/healthz` and `/readyz` live on Render or Cloud Run, connected to Neon (pgvector enabled) and Upstash Redis.
- Next.js page on Vercel showing the live `/readyz` JSON.

**Stretch goals:**
- Ask two classmates to review the design doc via GitHub PR comments; resolve every comment.
- Add a "capacity estimate" section: students × questions/day × tokens/question → monthly LLM cost.
- Generate TypeScript types from FastAPI's OpenAPI schema (`npx openapi-typescript`).

## Step-by-step plan

1. Interview 3 classmates for 10 minutes each: "What course info do you struggle to find?" Write their exact words into section 1.
2. Fill sections 2–4. Be ruthless in Non-goals.
3. Draw the diagram; for every arrow, ask "what happens if this is down?" Add answers to Risks.
4. Write `schema.sql`; run it against local Postgres to catch typos.
5. Write the API table; check every row has an auth rule.
6. Create the monorepo, compose file, skeleton API and page. Run both locally.
7. Create Neon project → run `CREATE EXTENSION vector;`. Create Upstash Redis.
8. Deploy API (Render: root dir `apps/api`, start command below). Deploy web on Vercel (root dir `apps/web`).
9. Open the Vercel URL. You should see `"pgvector": "0.8.x"`. Screenshot it for your README.

## Ship it: deploy + push to GitHub

```bash
gh repo create campusos --public --source=. --push
```

Render web service (API): root directory `apps/api`, build `pip install uv && uv sync --frozen`, start `uv run fastapi run src/campusos/main.py --port $PORT`. Env vars: `DATABASE_URL` (Neon URL, rewritten to `postgresql+asyncpg://...`; asyncpg wants `ssl=require` instead of `sslmode=require`), `REDIS_URL` (Upstash `rediss://` URL), `WEB_ORIGIN` (your Vercel URL).

Vercel: import repo, set **Root Directory** = `apps/web`, env var `API_URL` = Render URL. Free-tier limits change often; check each provider's pricing page.

README must contain: one-paragraph pitch, the architecture diagram, links to the live site and design doc, local setup (`docker compose up -d`, `uv run ...`, `npm run dev`), and the status of each component.

## How professionals do it (going deeper)

- **Design docs are reviewed, not just written.** At Google, reviewers focus on alternatives considered. Add a short "Alternatives" list: "Separate vector DB (Qdrant) — rejected: another system to run, our scale is < 1M chunks."
- **Write for capacity.** 2,000 students × 5 questions/day = 10,000 asks/day ≈ 0.12/s average, but exam nights may be 20× that in two hours. Back-of-envelope numbers (Day 55) decide whether you need a queue, a cache or neither.
- **Keep liveness dumb.** A classic outage: liveness probe checks the DB; DB has a 30 s blip; orchestrator kills every API pod; everything restarts at once and stampedes the DB. Liveness = process alive; readiness = dependencies.
- **Common mistake:** designing for a million users on day one (Kafka, Kubernetes, microservices). Design for 10× your realistic load and write down what you would change at 100×.
- **Debugging the skeleton:** CORS errors appear only in the browser console, not server logs — check `WEB_ORIGIN` has no trailing slash. "Connection refused" from Render to Neon usually means the wrong driver prefix or SSL params.

## Check yourself

1. Why is "Non-goals" often called the most important section of a design doc?
<details><summary>Answer</summary>It prevents scope creep and sets expectations. Reviewers can object early ("you need attendance for adoption") instead of the team discovering mid-build that scope doubled.</details>

2. What would happen if `/healthz` queried Postgres and Neon had a 20-second hiccup?
<details><summary>Answer</summary>Every replica would fail liveness, the platform would restart them all, and on restart they would hit the database together — turning a short blip into a full outage. Liveness should check only the process.</details>

3. Why store vectors in Postgres instead of a dedicated vector database for CampusOS?
<details><summary>Answer</summary>One system to run, back up and secure; transactional consistency between documents and chunks; SQL filters (course_id) in the same query; pgvector with HNSW is fast enough far beyond a college's data size.</details>

4. Why does `doubt_votes` use `(doubt_id, user_id)` as the primary key?
<details><summary>Answer</summary>The database enforces one vote per user per doubt. Retries and double-clicks become harmless (idempotent), and you do not need application-level locking.</details>

5. What is a walking skeleton and what class of bugs does it catch early?
<details><summary>Answer</summary>A thin end-to-end deployment touching every layer. It catches integration and environment bugs — DNS, CORS, env vars, SSL, drivers, build config — that unit tests never see.</details>

6. Why is `chunks.course_id` duplicated when it can be derived from `documents`?
<details><summary>Answer</summary>Denormalisation for the hot path: retrieval filters by course on every ask; avoiding a join keeps the query simple and fast. The cost is keeping it consistent, which is easy since chunks are written once by the worker.</details>

## Learn more

- [Google's design docs culture (Industrial Empathy)](https://www.industrialempathy.com/posts/design-docs-at-google/)
- [Architecture Decision Records](https://adr.github.io/)
- [pgvector README (HNSW indexes, operators)](https://github.com/pgvector/pgvector)
- [FastAPI — Lifespan events](https://fastapi.tiangolo.com/advanced/events/)
- [Next.js docs — App Router](https://nextjs.org/docs/app)
- [Mermaid flowchart syntax](https://mermaid.js.org/syntax/flowchart.html)
