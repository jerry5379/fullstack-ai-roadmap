# Day 20 — Week project: PYQ (previous-year papers) finder

> **Goal:** combine everything from Days 11–19 into one real product: a Python data pipeline + FastAPI search API with SQLite full-text search, and a Next.js 16 front end with URL-driven filters, caching, streaming, accessible shadcn/ui and CI. · **Time:** ~5–6 hours · **You will ship:** a PYQ finder for your university on Vercel (two projects: API + web), with tests running in GitHub Actions

## Why this matters in the real world

Two weeks before semester exams, every hostel WhatsApp group fills with "anyone has DBMS 2023 paper??". Papers are scattered across the university website (often a slow, unsearchable PDF list), Telegram channels and seniors' Google Drives. Products like this are how many student founders start — and how companies like Unacademy, Testbook and Shiksha built early traffic: **search over well-structured content**. Building it end to end teaches the core loop of product engineering: clean data → fast queries → a UI that answers the user's question in one or two taps, even on a cheap phone.

## Concepts, explained simply

### The architecture

```mermaid
flowchart LR
    CSV[papers.csv<br/>maintained by volunteers] -->|build_db.py<br/>Pydantic validation| DB[(pyq.db<br/>SQLite + FTS5)]
    DB --> API[FastAPI<br/>/api/papers, /api/facets]
    API -->|fetch, 'use cache'| WEB[Next.js 16<br/>Server Components]
    WEB -->|HTML + streamed results| U[Student's phone]
    U -->|"?q=dbms&semester=4"| WEB
```

Why this split? Python is great at data cleaning and search; Next.js is great at fast, cached, accessible UI. The API is **read-only**, so it scales trivially and SQLite (a single file) is enough — no database server needed yet. Day 22 moves to Postgres when we need writes and many users.

### Full-text search (FTS) in one paragraph

Analogy: the index at the back of a textbook. Instead of reading every page to find "normalization", you look up the word and get page numbers. `LIKE '%dbms%'` reads every row (O(n)); a full-text index maps each word to the rows that contain it (an **inverted index**), so lookups stay fast as data grows, and results can be **ranked** by relevance (SQLite's FTS5 uses BM25, the same family of ranking classic search engines use). Prefix queries (`"dat"*`) give search-as-you-type.

### URL as state

Filters live in the URL: `/?q=os&course=btech-cse&semester=4`. That makes results shareable in a WhatsApp group, bookmarkable, back-button friendly and **cacheable per URL**. The search form is a plain `GET` form — it works before JavaScript loads (or on Opera Mini).

### What runs where, and what's cached

| Piece | Where | Cached? |
|---|---|---|
| Facet lists (courses, years) | Server Component → API | `"use cache"`, `cacheLife("days")` |
| Search results for a given query | Server Component inside `<Suspense>` → API | `"use cache"`, `cacheLife("hours")`, keyed by normalized filters |
| Reading `searchParams` | request time | never (it's per request) |
| Paper page | Server Component + `loading.tsx` | `getPaper(id)` cached `"days"` |

## Live example: build it with me

### 1. Data pipeline (Python)

```bash
mkdir pyq-finder && cd pyq-finder && mkdir api && cd api
uv init --app . && uv add "fastapi[standard]" && uv add --dev pytest httpx
```

`api/papers.csv` (start with real public links from your university's website; collect 50+ rows with friends):

```csv
id,university,course,semester,subject,subject_code,year,exam,pdf_url,pages
mu-cse-4-dbms-2024,Mumbai University,btech-cse,4,Database Management Systems,CSC402,2024,regular,https://example.edu/pyq/csc402-2024.pdf,3
mu-cse-4-dbms-2023,Mumbai University,btech-cse,4,Database Management Systems,CSC402,2023,regular,https://example.edu/pyq/csc402-2023.pdf,3
mu-cse-4-os-2024,Mumbai University,btech-cse,4,Operating Systems,CSC403,2024,regular,https://example.edu/pyq/csc403-2024.pdf,2
mu-cse-3-dsa-2024,Mumbai University,btech-cse,3,Data Structures,CSC302,2024,regular,https://example.edu/pyq/csc302-2024.pdf,2
mu-cse-3-dsa-2023s,Mumbai University,btech-cse,3,Data Structures,CSC302,2023,supplementary,https://example.edu/pyq/csc302-2023s.pdf,2
mu-it-5-cn-2024,Mumbai University,btech-it,5,Computer Networks,ITC501,2024,regular,https://example.edu/pyq/itc501-2024.pdf,3
```

`api/build_db.py`:

```python
import csv
import sqlite3
import sys
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field, HttpUrl, ValidationError

ROOT = Path(__file__).resolve().parent

class Paper(BaseModel):
    id: str = Field(pattern=r"^[a-z0-9-]+$")
    university: str
    course: str = Field(pattern=r"^[a-z0-9-]+$")
    semester: int = Field(ge=1, le=10)
    subject: str = Field(min_length=2)
    subject_code: str
    year: int = Field(ge=2000, le=2100)
    exam: Literal["regular", "supplementary", "midsem"]
    pdf_url: HttpUrl
    pages: int = Field(gt=0)

def main() -> None:
    papers, errors = [], []
    with open(ROOT / "papers.csv", newline="", encoding="utf-8") as f:
        for line, row in enumerate(csv.DictReader(f), start=2):
            try:
                papers.append(Paper.model_validate(row))
            except ValidationError as e:
                err = e.errors()[0]
                errors.append(f"papers.csv line {line}: {err['loc'][0]} → {err['msg']}")
    if len({p.id for p in papers}) != len(papers):
        errors.append("duplicate ids in papers.csv")
    if errors:
        sys.exit("\n".join(errors))                       # non-zero exit fails the build/CI

    db_path = ROOT / "pyq.db"
    db_path.unlink(missing_ok=True)                       # rebuild from scratch: CSV is the source of truth
    con = sqlite3.connect(db_path)
    con.executescript("""
        CREATE TABLE papers (
            id TEXT PRIMARY KEY, university TEXT, course TEXT, semester INTEGER, subject TEXT,
            subject_code TEXT, year INTEGER, exam TEXT, pdf_url TEXT, pages INTEGER);
        CREATE INDEX idx_papers_filters ON papers(course, semester, year);   -- speeds up filter-only queries
        -- External-content FTS5 table: an inverted index over these columns of `papers`
        CREATE VIRTUAL TABLE papers_fts USING fts5(
            subject, subject_code, university, content='papers', content_rowid='rowid');
    """)
    con.executemany(
        "INSERT INTO papers VALUES (:id, :university, :course, :semester, :subject, :subject_code,"
        " :year, :exam, :pdf_url, :pages)",
        [p.model_dump(mode="json") for p in papers],
    )
    con.execute("INSERT INTO papers_fts(rowid, subject, subject_code, university)"
                " SELECT rowid, subject, subject_code, university FROM papers")
    con.commit()
    con.close()
    print(f"built {db_path.name} with {len(papers)} papers")

if __name__ == "__main__":
    main()
```

### 2. Search API (FastAPI)

`api/main.py`:

```python
import re
import sqlite3
from collections.abc import Iterator
from pathlib import Path
from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException, Query
from pydantic import BaseModel

DB_PATH = Path(__file__).resolve().parent / "pyq.db"
PAGE_SIZE = 20

class PaperOut(BaseModel):
    id: str; university: str; course: str; semester: int; subject: str
    subject_code: str; year: int; exam: str; pdf_url: str; pages: int

class SearchOut(BaseModel):
    total: int
    page: int
    page_size: int
    items: list[PaperOut]

class Facets(BaseModel):
    courses: list[str]
    semesters: list[int]
    years: list[int]

def get_db() -> Iterator[sqlite3.Connection]:
    con = sqlite3.connect(f"file:{DB_PATH}?mode=ro", uri=True)   # read-only: the API can never modify data
    con.row_factory = sqlite3.Row
    try:
        yield con
    finally:
        con.close()

Db = Annotated[sqlite3.Connection, Depends(get_db)]
app = FastAPI(title="PYQ Finder API")

def fts_query(q: str) -> str | None:
    # Never pass raw user text to MATCH: quotes/operators would cause syntax errors.
    tokens = re.findall(r"\w+", q.lower())[:8]
    return " ".join(f'"{t}"*' for t in tokens) or None   # "dat"* = prefix match on each word

@app.get("/api/papers")
def search(
    db: Db,
    q: Annotated[str, Query(max_length=60)] = "",
    course: str | None = None,
    semester: Annotated[int | None, Query(ge=1, le=10)] = None,
    year: Annotated[int | None, Query(ge=2000, le=2100)] = None,
    page: Annotated[int, Query(ge=1, le=500)] = 1,
) -> SearchOut:
    where, args = [], []
    match = fts_query(q)
    join = ""
    if match:
        join = "JOIN papers_fts ON papers_fts.rowid = p.rowid"
        where.append("papers_fts MATCH ?")
        args.append(match)
    for column, value in (("course", course), ("semester", semester), ("year", year)):
        if value is not None:
            where.append(f"p.{column} = ?")                 # column names are ours; values are parameters
            args.append(value)
    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    order = "ORDER BY bm25(papers_fts), p.year DESC" if match else "ORDER BY p.year DESC, p.subject"

    total = db.execute(f"SELECT COUNT(*) FROM papers p {join} {where_sql}", args).fetchone()[0]
    rows = db.execute(
        f"SELECT p.* FROM papers p {join} {where_sql} {order} LIMIT ? OFFSET ?",
        [*args, PAGE_SIZE, (page - 1) * PAGE_SIZE],
    ).fetchall()
    return SearchOut(total=total, page=page, page_size=PAGE_SIZE, items=[PaperOut(**dict(r)) for r in rows])

@app.get("/api/papers/{paper_id}")
def get_paper(paper_id: str, db: Db) -> PaperOut:
    row = db.execute("SELECT * FROM papers WHERE id = ?", (paper_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "paper not found")
    return PaperOut(**dict(row))

@app.get("/api/facets")
def facets(db: Db) -> Facets:
    col = lambda sql: [r[0] for r in db.execute(sql)]        # noqa: E731 — tiny local helper
    return Facets(
        courses=col("SELECT DISTINCT course FROM papers ORDER BY course"),
        semesters=col("SELECT DISTINCT semester FROM papers ORDER BY semester"),
        years=col("SELECT DISTINCT year FROM papers ORDER BY year DESC"),
    )
```

`api/tests/test_api.py`:

```python
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

API_DIR = Path(__file__).resolve().parent.parent

@pytest.fixture(scope="session")
def client() -> TestClient:
    subprocess.run([sys.executable, str(API_DIR / "build_db.py")], check=True)   # fresh DB from the CSV
    from main import app
    return TestClient(app)

def test_prefix_search_finds_dbms(client):
    r = client.get("/api/papers", params={"q": "datab"})
    assert r.status_code == 200
    assert {p["subject_code"] for p in r.json()["items"]} == {"CSC402"}

def test_filters_combine(client):
    items = client.get("/api/papers", params={"course": "btech-cse", "semester": 3}).json()["items"]
    assert items and all(p["semester"] == 3 for p in items)

def test_hostile_query_does_not_crash(client):
    r = client.get("/api/papers", params={"q": '"; DROP TABLE papers; -- OR NEAR('})
    assert r.status_code == 200                               # sanitised, parameterised, read-only

def test_validation_and_404(client):
    assert client.get("/api/papers", params={"semester": 42}).status_code == 422
    assert client.get("/api/papers/nope").status_code == 404
```

Add `[tool.pytest.ini_options]` with `pythonpath = ["."]` to `pyproject.toml`, then:

```bash
uv run build_db.py && uv run pytest -q          # 4 passed
uv run fastapi dev main.py                      # http://localhost:8000/docs
```

### 3. The web app (Next.js 16 + shadcn/ui)

```bash
cd .. && npx create-next-app@latest web --yes && cd web
npm install server-only && npx shadcn@latest init && npx shadcn@latest add button card badge
echo 'PYQ_API_URL=http://localhost:8000' > .env.local
```

`lib/pyq.ts`:

```ts
import "server-only";
import { cacheLife, cacheTag } from "next/cache";

export type Paper = {
  id: string; university: string; course: string; semester: number; subject: string;
  subject_code: string; year: number; exam: string; pdf_url: string; pages: number;
};
export type Filters = { q: string; course: string; semester: string; year: string; page: string };

const API = process.env.PYQ_API_URL;

async function api<T>(path: string): Promise<T | null> {
  const res = await fetch(`${API}${path}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`PYQ API ${res.status} on ${path}`);   // → error.tsx
  return res.json();
}

export function normalize(sp: Record<string, string | string[] | undefined>): Filters {
  const one = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).trim().slice(0, 60) : "");
  return { q: one("q"), course: one("course"), semester: one("semester"), year: one("year"), page: one("page") || "1" };
}

export async function searchPapers(f: Filters) {
  "use cache";                                 // f is the cache key → normalize first so equal searches share it
  cacheLife("hours");
  cacheTag("papers");
  const params = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== ""));
  return (await api<{ total: number; page: number; page_size: number; items: Paper[] }>(`/api/papers?${params}`))!;
}

export async function getFacets() {
  "use cache";
  cacheLife("days");
  cacheTag("papers");
  return (await api<{ courses: string[]; semesters: number[]; years: number[] }>("/api/facets"))!;
}

export async function getPaper(id: string) {
  "use cache";
  cacheLife("days");
  cacheTag("papers", `paper-${id}`);
  return api<Paper>(`/api/papers/${encodeURIComponent(id)}`);
}
```

`app/page.tsx`:

```tsx
import { Suspense } from "react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { getFacets, normalize, searchPapers, type Filters } from "@/lib/pyq";

export default function Home({ searchParams }: PageProps<"/">) {
  return (
    <main className="mx-auto max-w-4xl space-y-6 p-4">
      <h1 className="text-3xl font-bold">Find previous-year papers</h1>
      <Suspense fallback={<div className="h-24 animate-pulse rounded-lg bg-muted" />}>
        <SearchForm searchParams={searchParams} />
      </Suspense>
      <Suspense fallback={<p aria-busy="true">Searching…</p>}>
        <Results searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function SearchForm({ searchParams }: Pick<PageProps<"/">, "searchParams">) {
  const [f, facets] = await Promise.all([searchParams.then(normalize), getFacets()]);
  const select = "h-10 rounded-md border bg-background px-2";
  return (
    <form action="/" role="search" className="grid gap-3 sm:grid-cols-[1fr_auto_auto_auto_auto]">
      <label className="sr-only" htmlFor="q">Subject or code</label>
      <input id="q" name="q" defaultValue={f.q} placeholder="e.g. DBMS, CSC402, networks" className="h-10 rounded-md border bg-background px-3" />
      <label className="sr-only" htmlFor="course">Course</label>
      <select id="course" name="course" defaultValue={f.course} className={select}>
        <option value="">All courses</option>
        {facets.courses.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
      <label className="sr-only" htmlFor="semester">Semester</label>
      <select id="semester" name="semester" defaultValue={f.semester} className={select}>
        <option value="">Any sem</option>
        {facets.semesters.map((s) => <option key={s} value={s}>Sem {s}</option>)}
      </select>
      <label className="sr-only" htmlFor="year">Year</label>
      <select id="year" name="year" defaultValue={f.year} className={select}>
        <option value="">Any year</option>
        {facets.years.map((y) => <option key={y} value={y}>{y}</option>)}
      </select>
      <Button type="submit">Search</Button>
    </form>
  );
}

async function Results({ searchParams }: Pick<PageProps<"/">, "searchParams">) {
  const f = normalize(await searchParams);
  const { total, page, page_size, items } = await searchPapers(f);
  const pages = Math.max(1, Math.ceil(total / page_size));
  const hrefFor = (p: number) => `/?${new URLSearchParams({ ...strip(f), page: String(p) })}`;

  if (total === 0) return <p>No papers found. Try fewer filters or a shorter word.</p>;
  return (
    <section aria-labelledby="results-heading" className="space-y-4">
      <h2 id="results-heading" className="text-sm text-muted-foreground" aria-live="polite">
        {total} paper{total === 1 ? "" : "s"} found
      </h2>
      <ul className="grid gap-3">
        {items.map((p) => (
          <li key={p.id}>
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">
                  <Link href={`/paper/${p.id}`} className="hover:underline">{p.subject} ({p.subject_code}) — {p.year}</Link>
                </CardTitle>
                <CardDescription className="flex flex-wrap gap-2">
                  <Badge variant="secondary">Sem {p.semester}</Badge>
                  <Badge variant="secondary">{p.course}</Badge>
                  {p.exam !== "regular" && <Badge>{p.exam}</Badge>}
                  <span>{p.university} · {p.pages} pages</span>
                </CardDescription>
              </CardHeader>
            </Card>
          </li>
        ))}
      </ul>
      <nav aria-label="Pagination" className="flex items-center justify-between">
        {Number(page) > 1 ? <Link className={buttonVariants({ variant: "outline" })} href={hrefFor(page - 1)}>← Previous</Link> : <span />}
        <span className="text-sm">Page {page} of {pages}</span>
        {page < pages ? <Link className={buttonVariants({ variant: "outline" })} href={hrefFor(page + 1)}>Next →</Link> : <span />}
      </nav>
    </section>
  );
}

function strip(f: Filters): Record<string, string> {
  return Object.fromEntries(Object.entries(f).filter(([k, v]) => v && k !== "page"));
}
```

`app/paper/[id]/page.tsx` (with a sibling `loading.tsx` returning a skeleton, so awaiting `params` streams behind it):

```tsx
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { getPaper } from "@/lib/pyq";

export async function generateMetadata({ params }: PageProps<"/paper/[id]">): Promise<Metadata> {
  const paper = await getPaper((await params).id);
  return { title: paper ? `${paper.subject} ${paper.year} PYQ` : "Paper not found" };
}

export default async function PaperPage({ params }: PageProps<"/paper/[id]">) {
  const paper = await getPaper((await params).id);
  if (!paper) notFound();
  const issue = new URLSearchParams({                       // "report broken link" with zero backend
    title: `Broken link: ${paper.id}`,
    body: `The PDF for ${paper.subject} ${paper.year} (${paper.pdf_url}) doesn't open.`,
  });
  return (
    <main className="mx-auto max-w-2xl space-y-4 p-4">
      <h1 className="text-2xl font-bold">{paper.subject} ({paper.subject_code})</h1>
      <p className="text-muted-foreground">
        {paper.university} · {paper.course} · Semester {paper.semester} · {paper.year} {paper.exam} exam · {paper.pages} pages
      </p>
      <div className="flex gap-3">
        <a href={paper.pdf_url} target="_blank" rel="noopener noreferrer" className={buttonVariants()}>Open PDF</a>
        <a href={`https://github.com/<you>/pyq-finder/issues/new?${issue}`} className={buttonVariants({ variant: "outline" })}>
          Report broken link
        </a>
      </div>
    </main>
  );
}
```

Add `app/error.tsx` with a `retry()` button (copy Day 18's) and the theme toggle from Day 19. Run the API and `npm run dev`; search `dat`, filter Sem 4, share the URL with a friend.

## Today's challenge

**Problem statement:** Students at your university waste hours before exams hunting for previous-year papers across dead links and WhatsApp forwards. Build the one place they bookmark: type a subject or code, filter by course/semester/year, open the PDF in two taps — fast on a budget phone and usable with a screen reader.

**Must have:**
- At least 50 real, publicly published papers in `papers.csv` (link to official sources; don't rehost copyrighted material).
- `build_db.py` validates with Pydantic and builds SQLite + FTS5; bad rows fail the build.
- FastAPI search with prefix FTS, filters, pagination, facets, 404s, read-only DB; 4+ pytest tests.
- Next.js: GET-form filters in the URL, results in `<Suspense>`, cached data functions with `cacheLife`/`cacheTag`, paper page with metadata, `loading.tsx`, `error.tsx`, `notFound()`.
- Accessible: labelled controls, landmarks, keyboard-only usable, dark mode; Lighthouse ≥ 90 (Day 19 script).
- GitHub Actions running pytest (and Vitest if you add TS tests) on every PR (Day 14 workflow).

**Stretch goals:**
- Search-as-you-type with a debounced client component that updates the URL (`router.replace`) — keep the GET form as fallback.
- "Most searched this week" using a heap over logged queries (Day 13) — needs storage, so preview of Day 22.
- `app/sitemap.ts` listing every paper page; OG image per paper.
- A Python link-checker GitHub Action (cron, Day 10) that HEAD-requests every `pdf_url` weekly and opens an issue for dead ones.

## Step-by-step plan

1. **Data (45 min):** collect papers with classmates in a shared sheet; export CSV; run `build_db.py` until clean.
2. **API (60 min):** write `main.py`; test every endpoint in `/docs`; write the four tests; run them.
3. **CI (15 min):** add `.github/workflows/ci.yml` (Day 14) with the `api/` job; push; get green.
4. **Web skeleton (30 min):** create the app, shadcn init, `lib/pyq.ts`; print raw JSON on the page first.
5. **Search UX (60 min):** form + results + pagination; verify the URL round-trips and the back button works.
6. **Paper page + errors (30 min):** dynamic route, `loading.tsx`, `notFound()`, `error.tsx` (stop the API to test).
7. **Polish (45 min):** dark mode, keyboard pass, Lighthouse, mobile check on a real phone.
8. **Ship (20 min):** deploy both, set env vars, run the smoke test (Day 17) and Lighthouse script against production.

## Ship it: deploy + push to GitHub

```bash
cd pyq-finder
git init && git add . && git commit -m "PYQ finder: FastAPI + SQLite FTS5 + Next.js 16"
gh repo create pyq-finder --public --source=. --push
```

Vercel, two projects from the same repo:

1. **API** — Root Directory `api/`. In `api/pyproject.toml` add a build step so the DB is rebuilt from the CSV on every deploy:
   ```toml
   [tool.vercel.scripts]
   build = "python build_db.py"
   ```
2. **Web** — Root Directory `web/`; env var `PYQ_API_URL=https://<your-api>.vercel.app` (server-only, no `NEXT_PUBLIC_`).

Adding papers is now: edit CSV → PR → CI validates → merge → both redeploy. README: live URL, architecture diagram, "How to add papers" for non-coders, the caching table, test + Lighthouse results, and a "Known limitations" section (read-only, single SQLite file, no accounts yet).

## How professionals do it (going deeper)

- **Data quality is the product.** Validation at ingest (Pydantic), unique ids, and a human review step (PRs) beat any clever UI. Track `source_url` and `last_checked` per row in real systems.
- **Search at scale:** SQLite FTS5 is excellent up to millions of rows on one machine. Beyond that, or for typo tolerance and synonyms ("OS" = "Operating Systems"), teams use Postgres full-text + `pg_trgm`, Meilisearch/Typesense, or OpenSearch — and from Day 39, semantic (vector) search.
- **Never build SQL from user input:** values go through `?` parameters; identifiers (column names) come only from your own code; FTS `MATCH` strings are sanitised. The DB is opened read-only as defence in depth.
- **Cache keys matter:** normalise inputs before calling a cached function (`?q=DBMS%20` and `?q=dbms` should hit the same entry if you lowercase); unbounded keys (raw free text) can fill a cache — cap length.
- **Scope ruthlessly for a one-day project:** ship search + filters + paper page; put accounts, uploads and comments in "next steps". A working small product beats an unfinished big one.
- **Common mistakes:** `LIKE '%x%'` on every keystroke without an index; forgetting pagination (returning 5,000 rows to a phone); filters held only in client state (unshareable); `NEXT_PUBLIC_` API URLs leaking internal services; deploying the API with a stale `pyq.db`.

## Check yourself

1. Why is the search form a plain `<form action="/">` GET instead of React state + `fetch`?
<details><summary>Answer</summary>Filters land in the URL: shareable, bookmarkable, back-button friendly, works without JS, and each URL's results can be rendered and cached on the server. Client state would lose all of that.</details>

2. What does the FTS5 index give you over `WHERE subject LIKE '%dat%'`?
<details><summary>Answer</summary>An inverted index finds matching rows without scanning the table, supports word-prefix queries, and ranks results by relevance with BM25. `LIKE` with a leading wildcard scans every row and can't rank.</details>

3. Why normalise `searchParams` before calling the cached `searchPapers`?
<details><summary>Answer</summary>The arguments form the cache key. Normalising (trim, defaults, dropping unknown keys) makes equivalent searches share one entry and stops attackers from creating unlimited distinct keys with junk parameters.</details>

4. What would happen if `fts_query` passed the raw user string to `MATCH`?
<details><summary>Answer</summary>Characters like `"`, `(`, `NEAR`, `-` have meaning in FTS5 syntax; a stray quote raises a syntax error → 500. Tokenising to `\w+` words and quoting each one makes every input a valid query.</details>

5. The API is read-only and uses SQLite. What breaks first if you add "upload a paper" to this design on Vercel?
<details><summary>Answer</summary>Serverless instances have read-only, ephemeral file systems and many instances run in parallel, so writes to a local SQLite file are lost or inconsistent. Writes need a real shared database (Postgres on Day 22) and object storage for files (Day 25).</details>

6. Why does the paper page need `loading.tsx` with Cache Components enabled?
<details><summary>Answer</summary>It awaits `params` for ids not known at build time (no `generateStaticParams`), which is request-time data. `loading.tsx` wraps the page in a Suspense boundary, so the shell renders immediately and the page streams in instead of blocking.</details>

## Learn more

- [SQLite — FTS5 extension](https://www.sqlite.org/fts5.html)
- [FastAPI — Testing](https://fastapi.tiangolo.com/tutorial/testing/)
- [Next.js — Caching](https://nextjs.org/docs/app/getting-started/caching)
- [Next.js — `loading.js` file convention](https://nextjs.org/docs/app/api-reference/file-conventions/loading)
- [Vercel — Deploy a FastAPI app](https://vercel.com/docs/frameworks/backend/fastapi)
- [shadcn/ui — Next.js installation](https://ui.shadcn.com/docs/installation/next)
