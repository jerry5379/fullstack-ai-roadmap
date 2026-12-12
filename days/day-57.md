# Day 57 — Capstone 2: Core full-stack features

> **Goal:** build the non-AI heart of CampusOS — sign-in, courses, deadlines and a real-time doubt board — on the skeleton from Day 56. · **Time:** ~5 hours · **You will ship:** signed-in course pages with a live doubt board on Vercel, API on Render/Cloud Run.

## Why this matters in the real world

The "AI" in an AI product is usually 20% of the code. The other 80% is ordinary, careful full-stack work: who is allowed to see what, what happens on double-clicks, how a new message reaches 300 open browser tabs, what the page shows while loading. Swiggy's delivery-tracking map looks simple, but under it is auth, pub/sub fan-out, reconnect logic and idempotent writes. If this layer is sloppy, no amount of clever AI saves the product — users simply leave. Today you reuse, in one codebase: auth from Day 24, ORM + migrations from Day 23, Server Actions from Day 18, WebSockets from Day 26, pagination and rate limits from Day 50 and Redis pub/sub from Day 53.

## Concepts, explained simply

### The BFF (Backend-for-Frontend) auth pattern

Your web app lives on `campusos.vercel.app`, your API on `campusos-api.onrender.com`. Browsers increasingly block cookies sent across different sites, so "log in on one, cookie works on the other" is fragile. Analogy: a hotel guest (browser) shows their key card (session cookie) only at the front desk (Next.js server). The front desk then phones the kitchen (FastAPI) and says "room 204, verified, wants breakfast". The kitchen trusts the front desk's phone line because of a shared secret.

**The engineer's version:** Auth.js in Next.js (Day 24) handles Google sign-in and keeps an httpOnly session cookie on the web domain. When a Server Component or Server Action calls the API, the Next.js server mints a **short-lived JWT** (60 s) signed with a secret shared only by the two servers, and sends it as `Authorization: Bearer`. FastAPI verifies signature, expiry and audience. The browser never sees the API token, so XSS cannot steal a long-lived credential.

```mermaid
sequenceDiagram
  participant B as Browser
  participant N as Next.js server
  participant A as FastAPI
  B->>N: GET /courses/cs301 (session cookie)
  N->>N: auth() -> email, role
  N->>A: GET /courses/.../doubts  Bearer JWT(60s)
  A->>A: verify JWT, load user, check enrollment
  A-->>N: JSON
  N-->>B: HTML (Server Component)
```

### Authorization is per object, not per page

Checking "is logged in" is authentication. Checking "is this user enrolled in *this* course" on *every* request is authorization. The #1 item in OWASP's API Top 10 is broken object-level authorization: changing `/courses/A/doubts` to `/courses/B/doubts` and seeing someone else's data (Day 25). Rule: every route that takes an ID checks ownership/membership in the backend.

### Fan-out with Redis pub/sub

With one API server, a WebSocket broadcast is just a loop over connected sockets. With three replicas behind a load balancer, student A might be connected to replica 1 while student B posts on replica 3. Redis pub/sub is the "school PA system": replica 3 announces on channel `course:cs301`; every replica listening relays it to its own sockets. **The engineer's version:** pub/sub is fire-and-forget — offline listeners miss messages. That is fine here because the database is the source of truth: on reconnect the client re-fetches the list. Never treat pub/sub as storage.

### Idempotent upvotes and denormalised counters

Counting votes with `SELECT count(*)` on every page load is slow on hot doubts. We keep `doubts.votes` as a counter, updated in the **same transaction** as the `doubt_votes` insert. `INSERT ... ON CONFLICT DO NOTHING RETURNING` tells us if the vote was new; only then do we increment. Retries, double-clicks and flaky mobile networks all become safe.

**Cursor pagination** (Day 50) uses the same thinking: `OFFSET 1000` makes Postgres walk past 1,000 rows and breaks when new rows arrive (you see duplicates). A cursor says "give me items after (votes=12, created_at=..., id=...)" — stable and index-friendly (Day 50).

## Live example: build it with me

### 1. Models (`apps/api/src/campusos/models.py`)

```python
import uuid
from datetime import datetime

from sqlalchemy import CheckConstraint, ForeignKey, String, func
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

class Base(DeclarativeBase):
    pass

class User(Base):
    __tablename__ = "users"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String, unique=True)
    name: Mapped[str]
    role: Mapped[str] = mapped_column(default="student")

# Course, Enrollment and Deadline mirror the Day 56 SQL exactly the same way (omitted for space).

class Doubt(Base):
    __tablename__ = "doubts"
    __table_args__ = (CheckConstraint("length(body) BETWEEN 5 AND 2000"),)
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    course_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("courses.id", ondelete="CASCADE"), index=True)
    author_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    body: Mapped[str]
    answer: Mapped[str | None]
    status: Mapped[str] = mapped_column(default="open")
    votes: Mapped[int] = mapped_column(default=0)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())

class DoubtVote(Base):
    __tablename__ = "doubt_votes"
    doubt_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("doubts.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
```

Generate the migration (Day 23): `uv run alembic revision --autogenerate -m "core tables"` then `uv run alembic upgrade head`. Keep the `CREATE EXTENSION vector` and `chunks` table from Day 56 in a hand-written migration — autogenerate does not understand pgvector types unless you register them.

### 2. Auth dependency (`apps/api/src/campusos/auth.py`)

```python
import os
import uuid

import jwt  # uv add pyjwt
from fastapi import Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from .db import get_session
from .models import Enrollment, User

SECRET = os.environ["API_JWT_SECRET"]          # shared ONLY between Next.js server and API
ALLOWED_DOMAIN = os.environ.get("ALLOWED_EMAIL_DOMAIN", "")  # e.g. "mycollege.edu.in"

async def current_user(request: Request, db: AsyncSession = Depends(get_session)) -> User:
    header = request.headers.get("authorization", "")
    if not header.startswith("Bearer "):
        raise HTTPException(401, "missing token")
    try:
        # Verifies signature, 'exp' and audience. Algorithms is a fixed list: never trust the header's alg.
        claims = jwt.decode(header[7:], SECRET, algorithms=["HS256"], audience="campusos-api")
    except jwt.PyJWTError:
        raise HTTPException(401, "invalid token")
    email = claims["email"].lower()
    if ALLOWED_DOMAIN and not email.endswith("@" + ALLOWED_DOMAIN):
        raise HTTPException(403, "college email required")
    # Upsert: first API call by a new Google user creates their row.
    stmt = (
        insert(User)
        .values(id=uuid.uuid4(), email=email, name=claims.get("name", email))
        .on_conflict_do_update(index_elements=["email"], set_={"name": claims.get("name", email)})
        .returning(User)
    )
    user = (await db.execute(stmt)).scalar_one()
    await db.commit()
    return user

async def require_enrolled(course_id: uuid.UUID, user: User, db: AsyncSession) -> None:
    """Object-level authorization: call this in EVERY course-scoped route."""
    if user.role == "admin":
        return
    found = await db.scalar(
        select(Enrollment).where(Enrollment.user_id == user.id, Enrollment.course_id == course_id)
    )
    if not found:
        raise HTTPException(404, "course not found")   # 404, not 403: don't reveal it exists
```

### 3. Doubt routes (`apps/api/src/campusos/routers/doubts.py`)

```python
import base64
import json
import uuid
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select, tuple_, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from ..auth import current_user, require_enrolled
from ..db import get_session
from ..models import Doubt, DoubtVote, User
from ..ratelimit import rate_limit  # the sliding-window limiter from Day 50

router = APIRouter()

class DoubtIn(BaseModel):
    body: str = Field(min_length=5, max_length=2000)

class DoubtOut(BaseModel):
    id: uuid.UUID
    body: str
    votes: int
    status: str
    answer: str | None
    created_at: datetime

def encode_cursor(d: Doubt) -> str:
    raw = json.dumps([d.votes, d.created_at.isoformat(), str(d.id)])
    return base64.urlsafe_b64encode(raw.encode()).decode()

@router.get("/courses/{course_id}/doubts")
async def list_doubts(course_id: uuid.UUID, cursor: str | None = None, limit: int = 20,
                      user: User = Depends(current_user), db: AsyncSession = Depends(get_session)):
    await require_enrolled(course_id, user, db)
    limit = min(limit, 50)                                   # never let clients ask for 10,000
    q = select(Doubt).where(Doubt.course_id == course_id)
    if cursor:
        votes, created, did = json.loads(base64.urlsafe_b64decode(cursor))
        # Rows "after" the cursor in (votes DESC, created_at DESC, id DESC) order.
        q = q.where(tuple_(Doubt.votes, Doubt.created_at, Doubt.id)
                    < (votes, datetime.fromisoformat(created), uuid.UUID(did)))
    q = q.order_by(Doubt.votes.desc(), Doubt.created_at.desc(), Doubt.id.desc()).limit(limit + 1)
    rows = list((await db.scalars(q)).all())
    page, more = rows[:limit], len(rows) > limit             # fetched one extra to know if more exist
    return {"items": [DoubtOut.model_validate(d, from_attributes=True) for d in page],
            "next_cursor": encode_cursor(page[-1]) if more else None}

@router.post("/courses/{course_id}/doubts", status_code=201)
async def create_doubt(course_id: uuid.UUID, data: DoubtIn, request: Request,
                       user: User = Depends(current_user), db: AsyncSession = Depends(get_session)):
    await require_enrolled(course_id, user, db)
    r = request.app.state.redis
    if not await rate_limit(r, f"rl:doubt:{user.id}", limit=5, window_s=60):
        raise HTTPException(429, "Slow down: max 5 doubts per minute")
    doubt = Doubt(course_id=course_id, author_id=user.id, body=data.body.strip())
    db.add(doubt)
    await db.commit()                                        # commit FIRST, then announce
    await db.refresh(doubt)
    out = DoubtOut.model_validate(doubt, from_attributes=True)
    await r.publish(f"course:{course_id}", json.dumps({"type": "doubt.created", "doubt": out.model_dump(mode="json")}))
    return out

@router.post("/doubts/{doubt_id}/vote")
async def vote(doubt_id: uuid.UUID, request: Request,
               user: User = Depends(current_user), db: AsyncSession = Depends(get_session)):
    doubt = await db.get(Doubt, doubt_id)
    if not doubt:
        raise HTTPException(404)
    await require_enrolled(doubt.course_id, user, db)
    inserted = await db.scalar(
        insert(DoubtVote).values(doubt_id=doubt_id, user_id=user.id)
        .on_conflict_do_nothing().returning(DoubtVote.user_id)
    )
    if inserted:                                             # only a NEW vote bumps the counter
        await db.execute(update(Doubt).where(Doubt.id == doubt_id).values(votes=Doubt.votes + 1))
    await db.commit()
    votes = await db.scalar(select(Doubt.votes).where(Doubt.id == doubt_id))
    if inserted:
        await request.app.state.redis.publish(
            f"course:{doubt.course_id}", json.dumps({"type": "doubt.voted", "id": str(doubt_id), "votes": votes}))
    return {"votes": votes, "counted": bool(inserted)}
```

### 4. WebSocket fan-out (`apps/api/src/campusos/routers/live.py`)

Browsers cannot set an `Authorization` header on WebSockets, so the Next.js server hands the browser a 60-second **ticket** (a JWT with `aud="campusos-ws"` and the course id) that the browser passes as a query parameter.

```python
import asyncio
import os
import uuid

import jwt
from fastapi import APIRouter, WebSocket, WebSocketDisconnect

router = APIRouter()
SECRET = os.environ["API_JWT_SECRET"]

@router.websocket("/ws/courses/{course_id}")
async def course_feed(ws: WebSocket, course_id: uuid.UUID, ticket: str):
    try:
        claims = jwt.decode(ticket, SECRET, algorithms=["HS256"], audience="campusos-ws")
        if claims["course_id"] != str(course_id):           # ticket is valid for ONE course only
            raise ValueError("wrong course")
    except (jwt.PyJWTError, KeyError, ValueError):
        await ws.close(code=4401)
        return
    await ws.accept()
    pubsub = ws.app.state.redis.pubsub()
    await pubsub.subscribe(f"course:{course_id}")

    async def pump() -> None:
        async for msg in pubsub.listen():                   # yields subscribe acks + messages
            if msg["type"] == "message":
                await ws.send_text(msg["data"])

    task = asyncio.create_task(pump())
    try:
        while True:
            await ws.receive_text()                          # keep-alive pings from client; detects disconnect
    except WebSocketDisconnect:
        pass
    finally:
        task.cancel()
        await pubsub.unsubscribe()
        await pubsub.aclose()
```

### 5. Next.js: calling the API as the user (`apps/web/lib/api.ts`)

```ts
import "server-only";                       // build fails if a client component imports this
import { SignJWT } from "jose";
import { auth } from "@/auth";              // Auth.js config from Day 24

const secret = new TextEncoder().encode(process.env.API_JWT_SECRET!);

async function mint(aud: string, extra: Record<string, string> = {}) {
  const session = await auth();
  if (!session?.user?.email) throw new Error("not signed in");
  return new SignJWT({ email: session.user.email, name: session.user.name ?? "", ...extra })
    .setProtectedHeader({ alg: "HS256" })
    .setAudience(aud)
    .setExpirationTime("60s")               // short-lived: useless if it leaks
    .sign(secret);
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = await mint("campusos-api");
  const res = await fetch(`${process.env.API_URL}${path}`, {
    ...init,
    headers: { ...init.headers, Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`API ${res.status}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

export const mintApiToken = () => mint("campusos-api");          // reused by Day 58's /api/ask
// Only mint a ticket AFTER the API has confirmed enrollment (the page below awaits the API first).
export const wsTicket = (courseId: string) => mint("campusos-ws", { course_id: courseId });
```

`apps/web/proxy.ts` — Next.js 16 renamed `middleware.ts` to `proxy.ts`. Do only an optimistic cookie check here; the real check is `auth()` on the server and `current_user` in the API.

```ts
import { NextResponse, type NextRequest } from "next/server";

export function proxy(req: NextRequest) {
  const hasSession =
    req.cookies.has("authjs.session-token") || req.cookies.has("__Secure-authjs.session-token");
  if (!hasSession) return NextResponse.redirect(new URL("/login", req.url));
}

export const config = { matcher: ["/courses/:path*", "/ask/:path*"] };
```

### 6. The doubt board page

`apps/web/app/courses/[id]/page.tsx` (Server Component + Server Action):

```tsx
import { revalidatePath } from "next/cache";
import { api, wsTicket } from "@/lib/api";
import DoubtBoard, { type Doubt } from "./doubt-board";

export default async function CoursePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;                     // params is a Promise in Next.js 15+
  const { items } = await api<{ items: Doubt[] }>(`/courses/${id}/doubts`); // throws if not enrolled
  const ticket = await wsTicket(id);               // so a ticket is only minted for enrolled users

  async function postDoubt(formData: FormData) {
    "use server";                                  // runs on the server, called from the form
    await api(`/courses/${id}/doubts`, {
      method: "POST",
      body: JSON.stringify({ body: String(formData.get("body") ?? "") }),
    });
    revalidatePath(`/courses/${id}`);
  }

  async function upvote(doubtId: string) {
    "use server";
    await api(`/doubts/${doubtId}/vote`, { method: "POST" });
  }

  return (
    <main className="mx-auto max-w-2xl p-6">
      <form action={postDoubt} className="flex gap-2">
        <input name="body" required minLength={5} maxLength={2000} aria-label="Your doubt"
               className="flex-1 rounded border p-2" placeholder="Ask your doubt…" />
        <button className="rounded bg-black px-4 text-white dark:bg-white dark:text-black">Post</button>
      </form>
      <DoubtBoard initial={items} courseId={id} ticket={ticket}
                  wsBase={process.env.API_WS_URL!} upvote={upvote} />
    </main>
  );
}
```

`apps/web/app/courses/[id]/doubt-board.tsx` (Client Component):

```tsx
"use client";
import { useEffect, useOptimistic, useState, startTransition } from "react";

export type Doubt = { id: string; body: string; votes: number; status: string; answer: string | null };

export default function DoubtBoard({ initial, courseId, ticket, wsBase, upvote }: {
  initial: Doubt[]; courseId: string; ticket: string; wsBase: string;
  upvote: (id: string) => Promise<void>;
}) {
  const [doubts, setDoubts] = useState(initial);
  const [shown, bump] = useOptimistic(doubts, (cur, id: string) =>
    cur.map((d) => (d.id === id ? { ...d, votes: d.votes + 1 } : d)));

  useEffect(() => {
    const ws = new WebSocket(`${wsBase}/ws/courses/${courseId}?ticket=${ticket}`);
    ws.onmessage = (e) => {
      const ev = JSON.parse(e.data);
      setDoubts((cur) =>
        ev.type === "doubt.created"
          ? cur.some((d) => d.id === ev.doubt.id) ? cur : [ev.doubt, ...cur]   // de-dupe
          : ev.type === "doubt.voted"
            ? cur.map((d) => (d.id === ev.id ? { ...d, votes: ev.votes } : d))
            : cur);
    };
    const ping = setInterval(() => ws.readyState === 1 && ws.send("ping"), 25_000);
    return () => { clearInterval(ping); ws.close(); };    // cleanup on unmount (Day 16)
  }, [courseId, ticket, wsBase]);

  return (
    <ul className="mt-6 space-y-3" aria-live="polite">
      {[...shown].sort((a, b) => b.votes - a.votes).map((d) => (
        <li key={d.id} className="flex gap-3 rounded border p-3">
          <button aria-label={`Upvote, ${d.votes} votes`} className="font-mono"
                  onClick={() => startTransition(async () => { bump(d.id); await upvote(d.id); })}>
            ▲ {d.votes}
          </button>
          <p className="flex-1">{d.body}</p>
          {d.status === "answered" && <span className="text-green-600">answered</span>}
        </li>
      ))}
    </ul>
  );
}
```

Note: the ticket expires after 60 s, which only matters at connect time. For reconnects after a network drop, add a tiny route handler `GET /api/ws-ticket?course=` that returns a fresh one.

### 7. Test the invariant that matters most

In `apps/api/tests/test_votes.py`, seed a course + doubt in the compose Postgres, then call `POST /doubts/{id}/vote` twice through `httpx.AsyncClient(transport=ASGITransport(app=app))` with the same signed token. Assert the first returns `{"votes": 1, "counted": True}` and the second `{"votes": 1, "counted": False}`. Add a second test: a token for a non-enrolled email gets `404` on `GET /courses/{id}/doubts`.

## Today's challenge

**Problem statement:** In a 120-student class WhatsApp group, the same doubt is asked five times and the important ones scroll away. Faculty cannot see which doubts most students share. Build a course doubt board where the most-shared doubts rise to the top in real time, and only enrolled students can see or post.

**Must have:**
- Google sign-in restricted to your college domain; users upserted in the API.
- Course page with upcoming deadlines (CR/faculty can add them).
- Doubt board: post, upvote (idempotent), live updates across two browsers, faculty "answer".
- Object-level authorization on every course-scoped route; rate limit on posting.
- Cursor pagination; loading and error states (`loading.tsx`, `error.tsx`, Day 18).
- The double-vote test plus an authorization test (non-enrolled user gets 404).

**Stretch goals:**
- "Similar doubt already exists" check using pg_trgm `similarity()` before insert.
- Notify the author by email when their doubt is answered via a background job (Day 51).

## Step-by-step plan

1. Add models + Alembic migration; seed 2 courses, 3 users, enrollments with a script.
2. Write `auth.py` (test with a token from `jwt.encode(...)` in a REPL), then the doubt routes; exercise them with `curl` first.
3. Add the WebSocket route; test with `websocat` or two browser tabs.
4. Set up Auth.js Google provider in `apps/web` (Day 24), then `lib/api.ts` and `proxy.ts`.
5. Build the course page and DoubtBoard. Open two browsers (one incognito, second account) and watch votes sync.
6. Write the two tests; run `uv run pytest` and `npm run build`.
7. Deploy and repeat step 5 against production.

## Ship it: deploy + push to GitHub

```bash
openssl rand -base64 48     # generate API_JWT_SECRET; set the SAME value on Vercel and Render
git checkout -b feat/doubt-board && git add -A && git commit -m "Doubt board: auth, votes, live updates"
gh pr create --fill && gh pr merge --squash
```

New env vars — API: `API_JWT_SECRET`, `ALLOWED_EMAIL_DOMAIN`. Web: `API_JWT_SECRET`, `API_WS_URL` (`wss://<api-host>`), `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`. Add your Vercel URL's `/api/auth/callback/google` to the Google OAuth client's redirect URIs. Run `alembic upgrade head` against Neon from your laptop or as a Render pre-deploy command. README: add a "Features" section with a GIF of two browsers syncing, and an "Auth model" paragraph explaining the BFF JWT.

## How professionals do it (going deeper)

- **Write first, then publish.** Publishing before commit can announce a doubt that then fails to save. Even stronger is the *outbox pattern* (Day 53): write the event into an `outbox` table in the same transaction; a relay publishes it. Use it when losing an event matters (payments), not for upvotes.
- **WebSocket scaling limits:** each socket holds a Redis subscription here. At thousands of sockets per replica, switch to one subscription per replica that dispatches to local sockets by course. Managed alternatives (Supabase Realtime, Ably, Pusher) are reasonable when you do not want to own this.
- **Do not trust the client's role.** The JWT contains only email; role comes from the DB. If you put `role` in a token, a leaked signing secret becomes admin access.
- **Common bugs:** stale closures in `useEffect` (missing deps), duplicate items when both the Server Action revalidation and the WS event add the same doubt (de-dupe by id), and WebSockets silently dying behind proxies after 60 s idle (send pings).
- **Debugging live updates:** `redis-cli MONITOR` (dev only!) shows every PUBLISH. If PUBLISH appears but the browser gets nothing, the bug is in the subscriber or WS; if no PUBLISH, it is in the route.

## Check yourself

1. Why return 404 instead of 403 when a non-enrolled user requests a course's doubts?
<details><summary>Answer</summary>403 confirms the course exists, leaking information (course IDs, private groups). 404 reveals nothing. It is a common defence against enumeration.</details>

2. What happens if two API replicas run and you broadcast WebSocket messages only to sockets in the same process?
<details><summary>Answer</summary>Users connected to other replicas never see the update — the board looks randomly out of sync depending on which replica the load balancer picked. Redis pub/sub (or a broker) fans out across replicas.</details>

3. Why is the counter increment safe against double-clicks even under concurrency?
<details><summary>Answer</summary>The primary key on (doubt_id, user_id) makes the insert atomic; only the transaction whose insert succeeds gets a RETURNING row and increments. The second gets nothing and does not increment.</details>

4. Why mint a 60-second JWT per request instead of giving the browser a long-lived API token?
<details><summary>Answer</summary>The browser never holds an API credential, so XSS cannot steal one; any leaked server-side token expires almost immediately; and revocation is simply signing the user out of Auth.js.</details>

5. Why is `proxy.ts` only an "optimistic" check?
<details><summary>Answer</summary>It only sees that a cookie exists, not that it is valid; it should stay fast and avoid DB calls. Real verification happens in `auth()` on the server and in FastAPI. Security must never depend only on the proxy.</details>

## Learn more

- [Next.js — proxy.ts file convention](https://nextjs.org/docs/app/api-reference/file-conventions/proxy)
- [Auth.js — Next.js reference](https://authjs.dev/reference/nextjs)
- [FastAPI — WebSockets](https://fastapi.tiangolo.com/advanced/websockets/)
- [redis-py asyncio examples (pub/sub)](https://redis.readthedocs.io/en/stable/examples/asyncio_examples.html)
- [OWASP API Security Top 10](https://owasp.org/API-Security/)
- [React — useOptimistic](https://react.dev/reference/react/useOptimistic)
