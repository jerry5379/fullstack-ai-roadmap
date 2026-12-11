# Day 21 — HTTP & REST in depth with FastAPI (Python) + Hono (TS)

> **Goal:** understand every part of an HTTP request/response and design a clean REST API, then build it twice (FastAPI and Hono). · **Time:** ~5 hours · **You will ship:** a Library Books API on Render with auto-generated docs

## Why this matters in the real world
When you open Swiggy and tap "Track order", the app sends an HTTP request like `GET /orders/9812/status`.
When you pay through any UPI app, the bank's server receives `POST /payments` with a JSON body.
Hospitals send lab reports between systems over HTTP APIs, and Netflix's TV app gets its rows of shows from HTTP APIs.
Nearly every backend you will ever write is "a program that receives HTTP requests and sends back HTTP responses".
If you understand HTTP deeply (methods, headers, status codes, caching, CORS), debugging becomes reading, not guessing.

## Concepts, explained simply

### 1. HTTP is a conversation made of plain text messages
Think of a library counter. You hand over a slip that says *"GET me book #42, I read English, here is my library card"*.
The librarian hands back a slip: *"200 OK, here is the book, it is a paperback, return in 14 days"*.

The engineer's version: HTTP/1.1 is a text protocol on top of TCP (HTTP/2 and HTTP/3 change the
wire format into binary frames / QUIC, but the *meaning* — method, path, headers, body, status — is identical).

```
GET /books/42 HTTP/1.1            <- request line: METHOD PATH VERSION
Host: api.library.dev             <- headers: key: value
Accept: application/json
Authorization: Bearer eyJhbGci...
                                  <- blank line, then (optional) body

HTTP/1.1 200 OK                   <- status line
Content-Type: application/json
Cache-Control: max-age=60
ETag: "v3"

{"id": 42, "title": "Wings of Fire", "author": "A. P. J. Abdul Kalam"}
```

You can see this yourself: `curl -v https://httpbin.org/get` prints `>` lines (what you sent) and `<` lines (what came back).

### 2. Methods: the verb of the sentence
| Method | Meaning | Safe? (no change) | Idempotent? (repeat = same result) |
|---|---|---|---|
| GET | read | yes | yes |
| HEAD | GET but headers only | yes | yes |
| POST | create / trigger an action | no | **no** |
| PUT | replace the whole resource | no | yes |
| PATCH | change some fields | no | not guaranteed |
| DELETE | remove | no | yes |
| OPTIONS | "what am I allowed to do?" (used by CORS) | yes | yes |

**Idempotent** means doing it twice leaves the server in the same state as doing it once. `DELETE /books/42`
twice: the book is gone either way. `POST /books` twice: you now have *two* books. That is why browsers warn
"resubmit form?" on refresh after a POST, and why payment APIs (Day 27) need idempotency keys.

### 3. Status codes: the one-number summary
- **2xx success:** `200 OK`, `201 Created` (+ `Location` header pointing to the new thing), `204 No Content`.
- **3xx go elsewhere:** `301` moved permanently, `304 Not Modified` (your cached copy is still good).
- **4xx you (the client) made a mistake:** `400` bad request, `401` not logged in, `403` logged in but not allowed,
  `404` not found, `409` conflict (e.g. ISBN already exists), `422` valid JSON but fails validation, `429` too many requests.
- **5xx we (the server) broke:** `500` bug, `502/504` upstream/gateway problem, `503` overloaded/maintenance.

Rule of thumb: if retrying the same request could ever succeed without the client changing anything, it is probably 5xx or 429; otherwise 4xx.

### 4. Headers: the envelope's labels
- `Content-Type` — what format the body is in (`application/json`, `multipart/form-data`).
- `Accept` — what format the client wants back (content negotiation).
- `Authorization` — credentials (Day 24).
- `Cache-Control`, `ETag`, `If-None-Match` — caching (below).
- `Origin`, `Access-Control-Allow-*` — CORS (below).
- `Location` — where the newly created resource lives.

### 5. Caching with ETag: "has it changed?"
Analogy: instead of re-photocopying a whole notice every time, you ask the office "is the notice still version 3?". If yes, they just say "yes".

The engineer's version: the server sends `ETag: "v3"`. Next time the client sends `If-None-Match: "v3"`.
If unchanged, the server replies `304 Not Modified` with **no body** — saving bandwidth. `Cache-Control: max-age=60`
lets the client skip asking at all for 60 seconds.

### 6. CORS: the browser's bodyguard
Your React app runs at `https://pyq.vercel.app`. It calls `https://api.library.dev`. Different **origin**
(scheme + host + port). The browser blocks the JavaScript from reading the response unless the API says it is OK.

```mermaid
sequenceDiagram
    participant B as Browser (pyq.vercel.app)
    participant A as API (api.library.dev)
    B->>A: OPTIONS /books (preflight)<br/>Origin: https://pyq.vercel.app<br/>Access-Control-Request-Method: POST
    A-->>B: 204<br/>Access-Control-Allow-Origin: https://pyq.vercel.app<br/>Access-Control-Allow-Methods: GET, POST
    B->>A: POST /books (real request)
    A-->>B: 201 + Access-Control-Allow-Origin
```

Key facts most people get wrong:
- CORS is enforced **by browsers only**. `curl`, Python scripts and other servers ignore it. It is **not** a security wall for your API; it protects *users' browsers* from evil sites reading data with their cookies.
- A **preflight** `OPTIONS` happens for "non-simple" requests (e.g. `Content-Type: application/json`, custom headers, PUT/DELETE).
- `Access-Control-Allow-Origin: *` cannot be combined with cookies (`credentials`). List exact origins instead.

### 7. REST: designing URLs like a well-organised library
REST is a style: **resources are nouns** in the URL, **actions are HTTP methods**.

| Good | Bad |
|---|---|
| `GET /books` | `GET /getAllBooks` |
| `POST /books` | `POST /createBook` |
| `GET /books/42` | `GET /book?id=42&action=view` |
| `PATCH /books/42` | `POST /books/42/update` |
| `GET /members/7/loans` | `GET /loansForMember?m=7` |
| `GET /books?author=kalam&limit=20&cursor=abc` | returning all 50,000 books |

Other rules: plural nouns, consistent JSON shape for errors, version your API (`/v1/...`) once outsiders use it,
paginate every list, and never return a 200 with `{"error": ...}` inside — use the status code.

## Live example: build it with me

### FastAPI version (Python)
```bash
mkdir library-api && cd library-api
uv init --python 3.12
uv add "fastapi[standard]"
```

`main.py`:
```python
from datetime import datetime, UTC
from fastapi import FastAPI, HTTPException, Response, Request, Query, status
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
import os

app = FastAPI(title="Library Books API", version="1.0.0")

# CORS: list the exact frontends allowed to call us from a browser.
origins = os.environ.get("ALLOWED_ORIGINS", "http://localhost:3000").split(",")
app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,               # never "*" if you use cookies
    allow_methods=["GET", "POST", "PATCH", "DELETE"],
    allow_headers=["Content-Type", "Authorization", "If-None-Match"],
    expose_headers=["ETag", "Location"],  # let browser JS read these
)

# ---------- Schemas (what goes in / out over the wire) ----------
class BookIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    author: str = Field(min_length=1, max_length=120)
    isbn: str = Field(pattern=r"^\d{10}(\d{3})?$")   # ISBN-10 or ISBN-13 digits
    copies: int = Field(default=1, ge=0, le=1000)

class BookPatch(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    copies: int | None = Field(default=None, ge=0, le=1000)

class BookOut(BookIn):
    id: int
    version: int
    updated_at: datetime

class Page(BaseModel):
    items: list[BookOut]
    next_cursor: int | None      # id to start after; None = last page

# ---------- "Database" (a dict for today; Postgres on Day 23) ----------
BOOKS: dict[int, BookOut] = {}
NEXT_ID = 1

def etag_of(book: BookOut) -> str:
    return f'"{book.id}-{book.version}"'   # ETags are quoted strings

# ---------- Routes ----------
@app.get("/v1/books", response_model=Page)
def list_books(
    author: str | None = None,
    limit: int = Query(default=20, ge=1, le=100),   # cap page size!
    cursor: int = Query(default=0, ge=0),
):
    rows = sorted(BOOKS.values(), key=lambda b: b.id)
    if author:
        rows = [b for b in rows if author.lower() in b.author.lower()]
    rows = [b for b in rows if b.id > cursor][: limit + 1]   # fetch one extra to know if more exist
    has_more = len(rows) > limit
    rows = rows[:limit]
    return Page(items=rows, next_cursor=rows[-1].id if has_more else None)

@app.post("/v1/books", response_model=BookOut, status_code=status.HTTP_201_CREATED)
def create_book(body: BookIn, response: Response):
    global NEXT_ID
    if any(b.isbn == body.isbn for b in BOOKS.values()):
        raise HTTPException(status.HTTP_409_CONFLICT, detail="ISBN already exists")
    book = BookOut(id=NEXT_ID, version=1, updated_at=datetime.now(UTC), **body.model_dump())
    BOOKS[book.id] = book
    NEXT_ID += 1
    response.headers["Location"] = f"/v1/books/{book.id}"   # where the new thing lives
    return book

@app.get("/v1/books/{book_id}", response_model=BookOut)
def get_book(book_id: int, request: Request, response: Response):
    book = BOOKS.get(book_id)
    if book is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Book not found")
    tag = etag_of(book)
    if request.headers.get("if-none-match") == tag:
        return Response(status_code=status.HTTP_304_NOT_MODIFIED)   # no body
    response.headers["ETag"] = tag
    response.headers["Cache-Control"] = "private, max-age=30"
    return book

@app.patch("/v1/books/{book_id}", response_model=BookOut)
def update_book(book_id: int, body: BookPatch, request: Request):
    book = BOOKS.get(book_id)
    if book is None:
        raise HTTPException(404, "Book not found")
    # Optimistic concurrency: client says "I am editing version X".
    if_match = request.headers.get("if-match")
    if if_match and if_match != etag_of(book):
        raise HTTPException(status.HTTP_412_PRECONDITION_FAILED, "Book changed; reload first")
    changes = body.model_dump(exclude_unset=True)   # only fields the client actually sent
    updated = book.model_copy(update={**changes, "version": book.version + 1,
                                       "updated_at": datetime.now(UTC)})
    BOOKS[book_id] = updated
    return updated

@app.delete("/v1/books/{book_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_book(book_id: int):
    BOOKS.pop(book_id, None)   # idempotent: deleting twice is fine, still 204
    return Response(status_code=204)
```

Run it and explore:
```bash
uv run fastapi dev main.py          # auto-reload, http://127.0.0.1:8000/docs for Swagger UI
```
```bash
curl -i -X POST localhost:8000/v1/books -H 'Content-Type: application/json' \
  -d '{"title":"Wings of Fire","author":"A. P. J. Abdul Kalam","isbn":"9788173711466","copies":3}'
# HTTP/1.1 201 Created
# location: /v1/books/1
curl -i localhost:8000/v1/books/1                         # note the etag: "1-1"
curl -i localhost:8000/v1/books/1 -H 'If-None-Match: "1-1"'   # HTTP/1.1 304 Not Modified
curl -i -X POST localhost:8000/v1/books -H 'Content-Type: application/json' -d '{"title":""}'
# HTTP/1.1 422 Unprocessable Entity  + a JSON list of exactly which fields failed
```

### Hono version (TypeScript)
Hono is a tiny, fast web framework built on Web-standard `Request`/`Response`, so the same code runs on
Node, Bun, Deno, Cloudflare Workers and Vercel.

```bash
npm create hono@latest library-hono   # choose the "nodejs" template
cd library-hono && npm i zod @hono/zod-validator
```

`src/index.ts`:
```ts
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";

const BookIn = z.object({
  title: z.string().min(1).max(200),
  author: z.string().min(1).max(120),
  isbn: z.string().regex(/^\d{10}(\d{3})?$/),
  copies: z.number().int().min(0).max(1000).default(1),
});
type Book = z.infer<typeof BookIn> & { id: number; version: number };

const books = new Map<number, Book>();
let nextId = 1;

const app = new Hono();
app.use("/v1/*", cors({
  origin: (process.env.ALLOWED_ORIGINS ?? "http://localhost:3000").split(","),
  allowMethods: ["GET", "POST", "PATCH", "DELETE"],
  exposeHeaders: ["ETag", "Location"],
}));

app.get("/v1/books", (c) => {
  const limit = Math.min(Number(c.req.query("limit") ?? 20), 100);
  const cursor = Number(c.req.query("cursor") ?? 0);
  const rows = [...books.values()].filter((b) => b.id > cursor).slice(0, limit + 1);
  const hasMore = rows.length > limit;
  const items = rows.slice(0, limit);
  return c.json({ items, next_cursor: hasMore ? items.at(-1)!.id : null });
});

app.post("/v1/books", zValidator("json", BookIn), (c) => {
  const body = c.req.valid("json");                      // already typed + validated
  if ([...books.values()].some((b) => b.isbn === body.isbn))
    return c.json({ detail: "ISBN already exists" }, 409);
  const book: Book = { ...body, id: nextId++, version: 1 };
  books.set(book.id, book);
  c.header("Location", `/v1/books/${book.id}`);
  return c.json(book, 201);
});

app.get("/v1/books/:id", (c) => {
  const book = books.get(Number(c.req.param("id")));
  if (!book) return c.json({ detail: "Book not found" }, 404);
  const tag = `"${book.id}-${book.version}"`;
  if (c.req.header("If-None-Match") === tag) return c.body(null, 304);
  c.header("ETag", tag);
  return c.json(book);
});

app.delete("/v1/books/:id", (c) => {
  books.delete(Number(c.req.param("id")));
  return c.body(null, 204);
});

const port = Number(process.env.PORT ?? 3001);
serve({ fetch: app.fetch, port });
console.log(`Hono listening on :${port}`);
```

Run with `npm run dev` and repeat the same curl commands against port 3001. Notice how both frameworks express
the same HTTP ideas: validation → 422/400, conflict → 409, created → 201 + Location, conditional GET → 304.

## Today's challenge
**Problem statement:** Your college library still tracks books in a register. Students cannot check from
the hostel whether a book is available, and the librarian cannot share data with the PYQ site you built on Day 20.
Build a clean, documented REST API that any frontend (web, mobile, a Python script) can use.

**Must have:**
- `/v1/books` CRUD with validation, correct status codes (201/204/404/409/422) and `Location` on create.
- `/v1/members` and `/v1/members/{id}/loans` (borrow = `POST`, return = `DELETE` or `PATCH` with `returned_at`).
- Borrowing when `copies == 0` returns `409` with a clear `detail`.
- Cursor pagination on every list endpoint, `limit` capped at 100.
- CORS restricted to your Vercel origin + localhost via an env var.
- Swagger docs at `/docs` with a short description on every route.

**Stretch goals:**
- ETag + `If-None-Match` (304) and `If-Match` (412) on books.
- A consistent error shape `{"error": {"code": "BOOK_NOT_FOUND", "message": "..."}}` via a custom exception handler.
- Rebuild the members routes in Hono and compare response times with `hey` or `oha`.

## Step-by-step plan
1. Draw your resources on paper: Book, Member, Loan. Write the URL + method table before any code.
2. Create the project with `uv init` and `uv add "fastapi[standard]"`; copy the books code above and run it.
3. Add `Member` and `Loan` Pydantic models; store them in dicts like `BOOKS`.
4. Implement borrow: check member exists (404), book exists (404), copies > 0 (409), then decrement copies and create the loan (201).
5. Implement return: mark the loan returned and increment copies. Returning twice must not add two copies (idempotency!).
6. Test every route with curl `-i` so you see the status line and headers, not just the body.
7. Write 5 pytest tests with `fastapi.testclient.TestClient` (create → get → borrow → borrow-when-empty → 409).
8. Add `ALLOWED_ORIGINS` and confirm a `fetch()` from your Vercel site works and from another origin fails in the browser console.

## Ship it: deploy + push to GitHub
```bash
uv export --no-hashes --format requirements-txt > requirements.txt   # Render reads this
git init && git add . && git commit -m "Library Books API v1"
gh repo create library-api --public --source=. --push
```
On Render: **New → Web Service → connect the repo**.
- Runtime: Python. Build command: `pip install -r requirements.txt`
- Start command: `uvicorn main:app --host 0.0.0.0 --port $PORT` (Render injects `PORT`)
- Environment variable: `ALLOWED_ORIGINS=https://your-portfolio.vercel.app,http://localhost:3000`

Free instances sleep when idle, so the first request after a while is slow (check Render's pricing page).
README must contain: the endpoint table, example curl for each, the live `/docs` URL, and how to run locally.

## How professionals do it (going deeper)
- **Contract first.** FastAPI generates OpenAPI at `/openapi.json`. Teams generate TypeScript clients from it
  (`openapi-typescript`) so the frontend can never call a field that does not exist.
- **Validation at the edge.** Never trust the body: Pydantic/Zod at the boundary, and the database constraints (Day 22) as the last line.
- **Errors are part of the API.** RFC 9457 "Problem Details" (`application/problem+json`) is the standard error shape; at minimum, be consistent.
- **Timeouts everywhere.** A server waiting forever on a slow upstream ties up a worker. Clients should set timeouts and retry only idempotent requests (GET/PUT/DELETE) with backoff.
- **PATCH vs PUT bugs.** Using `model_dump()` instead of `model_dump(exclude_unset=True)` on PATCH silently overwrites fields with `None`. Classic production bug.
- **Debugging checklist:** `curl -v` first (is it the server or the browser?). If curl works but the browser fails, it is almost always CORS — look for the failed `OPTIONS` preflight in DevTools → Network.
- **REST is not the only style.** GraphQL (client chooses fields), gRPC (binary, service-to-service), and tRPC (TS end-to-end types) exist; REST + OpenAPI remains the default for public APIs because every tool speaks it.

## Check yourself
1. Why is `POST /books` not idempotent but `PUT /books/42` is?
<details><summary>Answer</summary>Each POST creates a new resource with a new id, so two POSTs leave two books. PUT replaces resource 42 with the given representation; doing it again leaves the exact same state.</details>

2. Your API works from curl but the React app shows "blocked by CORS policy". What is happening and where do you fix it?
<details><summary>Answer</summary>The browser sent a preflight OPTIONS (or the real request) and the response lacked an `Access-Control-Allow-Origin` matching the page's origin. curl ignores CORS. Fix it on the server: add the frontend origin to the CORS allow-list.</details>

3. What is the difference between 401 and 403?
<details><summary>Answer</summary>401 = we don't know who you are (missing/invalid credentials). 403 = we know who you are, but you are not allowed to do this.</details>

4. What would happen if `limit` had no maximum and someone called `?limit=10000000`?
<details><summary>Answer</summary>The server tries to load and serialize everything: huge memory use, slow response, possibly crashing the worker. It is a cheap denial-of-service. Always cap page size.</details>

5. Why does a 304 response have no body, and why is that useful?
<details><summary>Answer</summary>304 means "the copy you already have (identified by the ETag you sent) is still current". The client reuses its cached body, so the server saves bandwidth and serialization time.</details>

6. Why is cursor pagination (`id > cursor`) better than `OFFSET` for a list that changes while you page through it?
<details><summary>Answer</summary>With OFFSET, inserting/deleting rows shifts positions, so pages skip or repeat items, and large offsets make the DB scan and throw away many rows. A cursor says "start after this exact item", which is stable and uses an index.</details>

7. Is CORS protecting your API from hackers with Python scripts?
<details><summary>Answer</summary>No. CORS is enforced only by browsers, to stop malicious websites reading responses with a user's credentials. Scripts ignore it. API protection comes from authentication, authorization and rate limiting.</details>

## Learn more
- MDN — An overview of HTTP: https://developer.mozilla.org/en-US/docs/Web/HTTP/Overview
- MDN — Cross-Origin Resource Sharing (CORS): https://developer.mozilla.org/en-US/docs/Web/HTTP/CORS
- FastAPI tutorial (official): https://fastapi.tiangolo.com/tutorial/
- FastAPI CORS: https://fastapi.tiangolo.com/tutorial/cors/
- Hono docs (getting started + Node.js): https://hono.dev/docs/
- RFC 9110 — HTTP Semantics (the real spec for methods and status codes): https://www.rfc-editor.org/rfc/rfc9110
