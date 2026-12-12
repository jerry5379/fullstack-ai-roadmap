# Day 28 — Full-stack project #1: ClinicQueue

> **Goal:** combine everything from Days 21–27 into one real product — slot booking, booking fee, and a live "you are #4 in the queue" screen — starting from a written spec and architecture. · **Time:** ~5 hours (plan to polish over the weekend) · **You will ship:** ClinicQueue on Vercel (Next.js) + Render (FastAPI) + Neon (Postgres)

## Why this matters in the real world
Walk into almost any neighbourhood clinic in India in the morning: 30 patients on plastic chairs, a receptionist shouting
names, nobody knowing whether it's a 10-minute or a 2-hour wait. Products like Practo, Eka Care and hospital chains'
own apps solve slices of this. A queue system is a perfect first full-stack project because it touches everything:
a relational data model with real constraints, authentication with roles (patient, receptionist, doctor), payments,
real-time updates, and concurrency (two receptionists calling "next" at the same instant). It's also the app you will
containerize (Day 30), put through CI/CD (Day 31), deploy with Terraform (Day 32), run on Kubernetes (Day 33),
monitor (Day 34), expose to AI through MCP (Day 44) and load-test (Day 48). Design it well today and you reap it for weeks.

## Concepts, explained simply

### 1. Write the spec before the code
Analogy: an architect draws the house before the masons arrive. Changing a wall on paper costs an eraser; changing it after construction costs a hammer.

The engineer's version: a one-page spec answers **who** the users are, **what** they must be able to do (user stories),
**what it must never do** (invariants), and **what's out of scope**. Professionals write this as a short design doc and get it reviewed.

### 2. The ClinicQueue spec

**Users and roles**
| Role | Can |
|---|---|
| Patient | sign in (Google/OTP-less email), book a slot for a doctor/day, pay ₹50 fee, see live position, cancel |
| Receptionist | see today's queue, check a patient in (arrived), add walk-ins, mark no-show |
| Doctor | "Call next", "Done", pause queue (emergency) |
| Admin | manage doctors, session timings, fee |

**User stories (MVP)**
1. As a patient, I choose Dr. Rao → Monday morning session and get token **#12** after paying the fee.
2. As a patient, I open the queue page and see "**You are #4** · ~20 min" update live without refreshing.
3. As a receptionist, I add a walk-in patient who gets the next token number.
4. As a doctor, I press "Call next" and the waiting-room TV shows the called token instantly.
5. As a patient who arrives late, my position is recalculated (receptionist checks me in).

**Invariants (must never happen)**
- Two patients with the same token number in one session.
- A session over capacity.
- A token marked "booked" without verified payment (except walk-ins marked by staff).
- Two "Call next" presses calling two patients at once for one doctor.
- A patient seeing another patient's phone number or details.

**Out of scope for v1:** SMS notifications (Day 53 event-driven), multi-clinic chains, video consults, prescriptions.

### 3. Queue position: computed, not stored
Tempting design: store `position` on each token and update every row whenever someone is called. That's N writes per
event and a race-condition farm. Better: store each token's **number** and **status**; compute position as
"how many tokens before mine are still waiting". The waiting list *derives* from facts.

```
session: Dr. Rao, 2026-12-15 morning
token 1  done
token 2  done
token 3  in_consultation   <- "now serving"
token 4  waiting (checked in)
token 5  no_show
token 6  waiting (checked in)
token 7  waiting  <- me. Position = count(waiting & checked-in & number < 7) + 1 = 3
```
Estimated wait = position × the doctor's rolling average consultation time (computed from `called_at`/`done_at` of today's tokens).

### 4. Architecture
```mermaid
flowchart LR
    subgraph Vercel
      W[Next.js 16 app<br/>patient + staff UI]
    end
    subgraph Render
      A[FastAPI API<br/>REST + SSE]
    end
    N[(Neon Postgres)]
    R[Razorpay]
    G[Google OIDC]
    TV[Waiting-room TV<br/>browser, SSE]
    W -- REST + cookie session --> A
    W -- EventSource --> A
    TV -- EventSource --> A
    A -- SQLAlchemy --> N
    A -- orders --> R
    R -- webhooks --> A
    A -- OIDC --> G
```
Why this split: FastAPI on Render holds long-lived SSE connections (serverless functions are a poor fit for those, Day 26);
Next.js on Vercel gives fast pages and good DX. One API, one database, no microservices — a **modular monolith** is the right
default for a small team (Day 53 discusses when to split).

**Key decisions (write these as ADRs — Architecture Decision Records — in `docs/adr/`):**
| Decision | Choice | Why | Rejected |
|---|---|---|---|
| Real-time | SSE | one-way updates, auto-reconnect, plain HTTP | WebSocket (no client→server stream needed), polling (laggy) |
| Token numbering | per-session counter row updated with `UPDATE … RETURNING` | atomic, gap-free enough, no race | `MAX(number)+1` (races) |
| Auth | server sessions in Postgres, HttpOnly cookie | instant logout, simple | JWT in localStorage (XSS risk) |
| Money | Razorpay order + verified webhook | Day 27 | trusting client callback |
| Hosting | Vercel + Render + Neon | free tiers, managed | single VM (Day 29 will do this for learning) |

### 5. Data model
```mermaid
erDiagram
    users ||--o{ tokens : holds
    doctors ||--o{ sessions : runs
    sessions ||--o{ tokens : issues
    tokens ||--o| payments : "paid by"
    users { uuid id PK  text email UK  text role }
    doctors { int id PK  text name  text specialty }
    sessions { int id PK  int doctor_id FK  date day  text slot  int capacity  int next_number  text state }
    tokens { int id PK  int session_id FK  uuid user_id FK  int number  text status  bool checked_in  timestamptz called_at  timestamptz done_at }
    payments { int id PK  int token_id FK  text razorpay_order_id UK  text razorpay_payment_id  text status }
```

## Live example: build it with me
The three pieces that carry the hardest logic. Everything else is CRUD you already know.

### 1. Schema essentials (Alembic migration body or raw SQL)
```sql
CREATE TABLE sessions (
  id          int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doctor_id   int NOT NULL REFERENCES doctors(id),
  day         date NOT NULL,
  slot        text NOT NULL CHECK (slot IN ('morning', 'evening')),
  capacity    int  NOT NULL CHECK (capacity > 0),
  next_number int  NOT NULL DEFAULT 1,
  state       text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'paused', 'closed')),
  UNIQUE (doctor_id, day, slot)
);

CREATE TABLE tokens (
  id         int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id int  NOT NULL REFERENCES sessions(id),
  user_id    uuid REFERENCES users(id),               -- NULL for walk-ins
  walk_in_name text,
  number     int  NOT NULL,
  status     text NOT NULL DEFAULT 'pending_payment'
             CHECK (status IN ('pending_payment','waiting','in_consultation','done','no_show','cancelled')),
  checked_in boolean NOT NULL DEFAULT false,
  called_at  timestamptz,
  done_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, number)                          -- invariant: no duplicate token numbers
);
-- At most ONE patient in consultation per session (partial unique index = invariant in the DB):
CREATE UNIQUE INDEX one_in_consultation ON tokens (session_id) WHERE status = 'in_consultation';
CREATE INDEX tokens_queue ON tokens (session_id, status, number);
```

### 2. Issuing tokens and calling "next" without races (`queue_logic.py`)
```python
from sqlalchemy import text
from sqlalchemy.orm import Session

def issue_token(db: Session, session_id: int, user_id: str | None, walk_in_name: str | None = None) -> int:
    """Atomically take the next number. Two simultaneous bookings can never get the same number."""
    row = db.execute(text("""
        UPDATE sessions
           SET next_number = next_number + 1
         WHERE id = :sid AND state = 'open' AND next_number <= capacity
     RETURNING next_number - 1 AS number
    """), {"sid": session_id}).first()          # row lock on the session serializes concurrent bookers
    if row is None:
        raise ValueError("Session full or closed")
    status = "waiting" if walk_in_name else "pending_payment"   # walk-ins pay at the desk
    db.execute(text("""
        INSERT INTO tokens (session_id, user_id, walk_in_name, number, status, checked_in)
        VALUES (:sid, :uid, :name, :num, :status, :walkin)
    """), {"sid": session_id, "uid": user_id, "name": walk_in_name, "num": row.number,
           "status": status, "walkin": walk_in_name is not None})
    db.commit()
    return row.number

def call_next(db: Session, session_id: int) -> int | None:
    """Finish the current patient and call the lowest waiting, checked-in token."""
    db.execute(text("""
        UPDATE tokens SET status = 'done', done_at = now()
         WHERE session_id = :sid AND status = 'in_consultation'
    """), {"sid": session_id})
    row = db.execute(text("""
        UPDATE tokens SET status = 'in_consultation', called_at = now()
         WHERE id = (
            SELECT id FROM tokens
             WHERE session_id = :sid AND status = 'waiting' AND checked_in
             ORDER BY number
             LIMIT 1
             FOR UPDATE SKIP LOCKED            -- a double-click's 2nd txn won't grab the same row
         )
     RETURNING number
    """), {"sid": session_id}).first()
    db.commit()                                 # partial unique index guarantees max one in consultation
    return row.number if row else None

def queue_view(db: Session, session_id: int) -> dict:
    """Everything the UI needs, computed from facts in one round trip."""
    rows = db.execute(text("""
        SELECT number, status, checked_in, user_id,
               ROW_NUMBER() OVER (ORDER BY number) AS position     -- window function from Day 22
          FROM tokens
         WHERE session_id = :sid AND status = 'waiting' AND checked_in
         ORDER BY number
    """), {"sid": session_id}).all()
    serving = db.execute(text(
        "SELECT number FROM tokens WHERE session_id = :sid AND status = 'in_consultation'"
    ), {"sid": session_id}).scalar()
    avg_min = db.execute(text("""
        SELECT COALESCE(EXTRACT(EPOCH FROM AVG(done_at - called_at)) / 60, 8)   -- default 8 min
          FROM tokens WHERE session_id = :sid AND status = 'done'
    """), {"sid": session_id}).scalar()
    return {"now_serving": serving, "avg_minutes": float(avg_min),
            "waiting": [{"number": r.number, "position": r.position, "user_id": str(r.user_id)} for r in rows]}
```

### 3. Live position over SSE (`main.py` excerpt)
```python
import asyncio
from collections.abc import AsyncIterable
from fastapi import FastAPI, Depends
from fastapi.sse import EventSourceResponse, ServerSentEvent
from db import SessionLocal
from queue_logic import queue_view, call_next          # the functions above (never name a file queue.py: it shadows the stdlib module)
from auth import current_user, require_role            # Day 24 dependencies

app = FastAPI(title="ClinicQueue")
CHANGED: dict[int, asyncio.Event] = {}                  # per-session "something changed" signal (single instance)

def notify(session_id: int) -> None:
    ev = CHANGED.pop(session_id, None)
    if ev:
        ev.set()                                         # wake every listener of this session

@app.post("/sessions/{sid}/next")
def next_patient(sid: int, staff=Depends(require_role("doctor", "receptionist"))):
    with SessionLocal() as db:
        number = call_next(db, sid)
    notify(sid)
    return {"called": number}

@app.get("/sessions/{sid}/live", response_class=EventSourceResponse)
async def live(sid: int, user=Depends(current_user)) -> AsyncIterable[ServerSentEvent]:
    while True:
        with SessionLocal() as db:
            view = queue_view(db, sid)
        mine = next((w for w in view["waiting"] if w["user_id"] == str(user["id"])), None)
        # Privacy: patients get only their own position + public numbers, never others' user ids.
        yield ServerSentEvent(event="queue", data={
            "now_serving": view["now_serving"],
            "my_position": mine["position"] if mine else None,
            "eta_minutes": round(mine["position"] * view["avg_minutes"]) if mine else None,
            "waiting_count": len(view["waiting"]),
        })
        ev = CHANGED.setdefault(sid, asyncio.Event())
        try:
            await asyncio.wait_for(ev.wait(), timeout=30)   # wake on change, or refresh every 30 s anyway
        except TimeoutError:
            pass
```
Call `notify(sid)` after every state change (payment webhook marks paid → `waiting`, check-in, no-show, cancel).
With more than one API instance, replace `CHANGED` with Postgres `LISTEN/NOTIFY` or Redis Pub/Sub (Day 26).

### 4. The patient screen (Next.js 16 client component)
```tsx
"use client";
import { useEffect, useState } from "react";

type Live = { now_serving: number | null; my_position: number | null; eta_minutes: number | null; waiting_count: number };

export function LivePosition({ sessionId }: { sessionId: number }) {
  const [live, setLive] = useState<Live | null>(null);
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const es = new EventSource(`${process.env.NEXT_PUBLIC_API_URL}/sessions/${sessionId}/live`,
                               { withCredentials: true });           // send the session cookie cross-origin
    es.addEventListener("queue", (e) => { setLive(JSON.parse((e as MessageEvent).data)); setOnline(true); });
    es.onerror = () => setOnline(false);                             // EventSource retries by itself
    return () => es.close();                                         // cleanup on unmount (Day 16)
  }, [sessionId]);

  if (!live) return <p>Connecting…</p>;
  return (
    <section aria-live="polite" className="rounded-2xl p-6 text-center shadow">
      <p className="text-sm text-gray-500">Now serving</p>
      <p className="text-5xl font-bold">#{live.now_serving ?? "–"}</p>
      {live.my_position !== null ? (
        <p className="mt-4 text-2xl">You are <b>#{live.my_position}</b> · ~{live.eta_minutes} min</p>
      ) : (
        <p className="mt-4">Check in at the reception desk to join the queue.</p>
      )}
      {!online && <p role="status" className="text-amber-600">Reconnecting…</p>}
    </section>
  );
}
```
`aria-live="polite"` makes screen readers announce position changes — accessibility from Day 19. For cross-origin
cookies, the API's CORS must list the Vercel origin with `allow_credentials=True`, and the cookie needs `SameSite=None; Secure`
(or put the API on a subdomain of the same site, e.g. `api.clinicqueue.in`, and keep `Lax`).

## Today's challenge
**Problem statement:** Sunrise Clinic (one doctor, ~40 patients per morning) wants patients to book from home, pay a
₹50 fee to cut no-shows, and wait at the chai stall instead of the cramped waiting room, watching their position live.

**Must have:**
- `SPEC.md` (stories, invariants, out-of-scope) and 3 ADRs in `docs/adr/`.
- Postgres schema via Alembic with the constraints above; seed script for 2 doctors × 7 days of sessions.
- Patient flow: sign in → choose session → Razorpay test payment → token issued → live position page.
- Staff flow: role-protected dashboard with check-in, walk-in, call next, no-show, pause.
- Waiting-room TV page (`/tv/{session}`): big "Now serving" number via SSE, no login, no personal data.
- A test that fires 20 concurrent `issue_token` calls and asserts 20 distinct numbers (use `concurrent.futures` + separate DB sessions).

**Stretch goals:**
- "Running late" button for the doctor that shifts ETAs and shows a banner.
- Unpaid `pending_payment` tokens expire after 15 minutes and release capacity (Day 27 logic).
- Polling fallback: if SSE fails 3 times, poll `/sessions/{id}/queue` every 15 s.
- Lighthouse > 90 on the patient pages (Day 19).

## Step-by-step plan
1. **Hour 1 — paper.** Write `SPEC.md`, draw the ER diagram and the booking sequence diagram, write 3 ADRs. Don't open the editor before this.
2. **Hour 2 — data.** Create the monorepo (`/api` FastAPI, `/web` Next.js), Neon DB, Alembic migration, seed script. Run the concurrency test against `issue_token` first — it's the riskiest part.
3. **Hour 3 — API.** Auth (reuse Day 24), sessions list, booking + Razorpay order + webhook (reuse Day 27), staff endpoints, SSE `live`.
4. **Hour 4 — UI.** Next.js pages: sessions list, booking, my token (LivePosition), staff dashboard, TV page. shadcn/ui components.
5. **Hour 5 — end-to-end.** Two browsers (patient + receptionist) and the TV page open together; book, pay, check in, call next; watch all three update. Fix what breaks. Write the README.

## Ship it: deploy + push to GitHub
```bash
gh repo create clinicqueue --public --source=. --push
# API on Render: root dir /api, build "pip install -r requirements.txt",
#   pre-deploy "alembic upgrade head", start "uvicorn main:app --host 0.0.0.0 --port $PORT"
#   env: DATABASE_URL, SESSION_SECRET, GOOGLE_CLIENT_ID/SECRET, RAZORPAY_KEY_ID/SECRET/WEBHOOK_SECRET, ALLOWED_ORIGINS
# Web on Vercel:
cd web && vercel link && vercel env add NEXT_PUBLIC_API_URL production && vercel --prod
```
Point the Razorpay test webhook at the Render URL and add the production Google redirect URI. README must contain: a
screenshot/GIF of the three screens updating together, the architecture diagram, the ER diagram, how to run locally
(`docker run postgres` + both apps), env var table (names only), the invariants and how each is enforced, and links to the ADRs.

## How professionals do it (going deeper)
- **Enforce invariants in the database** (UNIQUE, partial unique index, CHECK, conditional UPDATE). Application checks alone lose to concurrency.
- **Derive, don't duplicate.** Positions, counts and ETAs computed from source facts can't drift out of sync. Cache them later (Day 49) only if measurements demand it.
- **Thin vertical slices.** Get one ugly path working end-to-end (book → pay → see position) before polishing any single screen.
- **Design for failure:** what if Razorpay is down (show "pay at desk" option)? What if SSE is blocked by a hospital firewall (polling fallback)? What if the doctor's internet dies (receptionist can call next too)?
- **Privacy by design:** patient health context is sensitive personal data under India's DPDP Act. Collect the minimum (no diagnosis fields in v1), never expose user ids or phones to other patients, and log access to staff screens.
- **Observability hooks now:** add a request id middleware and structured logs today; Day 34 builds on them.
- **Common mistakes:** computing `MAX(number)+1` in Python (duplicate tokens under load), storing positions (constant rewrites), N+1 on the staff dashboard (Day 23), forgetting `withCredentials` on EventSource (silent 401 loops).

## Check yourself
1. Why is `UPDATE sessions SET next_number = next_number + 1 … RETURNING` safe for concurrent bookings when `SELECT MAX(number)+1` is not?
<details><summary>Answer</summary>The UPDATE takes a row lock on the session row; concurrent transactions queue behind it and each sees the incremented value, so numbers are unique. Two concurrent `SELECT MAX` calls can read the same max and both insert the same number (the UNIQUE constraint would then reject one, causing errors instead of correct behaviour).</details>

2. What does the partial unique index `ON tokens (session_id) WHERE status = 'in_consultation'` guarantee?
<details><summary>Answer</summary>At most one token per session can be in consultation at any time. Even if buggy code or a double-click tries to call two patients, the second update violates the index and fails.</details>

3. Why compute queue position instead of storing it?
<details><summary>Answer</summary>Stored positions need updating for every waiting patient on every event (many writes, race conditions, drift). Computing from number + status is always correct and cheap with an index on (session_id, status, number).</details>

4. The TV page has no login. How do you keep it from leaking patient data?
<details><summary>Answer</summary>Give it a separate endpoint/stream that only returns public fields (now-serving number, waiting count); never names, phones or user ids. Optionally protect it with a per-session display code.</details>

5. What happens to live updates if you scale the API to 3 instances with the in-memory `CHANGED` dict?
<details><summary>Answer</summary>A "call next" handled by instance A only wakes listeners on A; patients connected to B and C wait up to the 30 s timeout. Use Postgres LISTEN/NOTIFY or Redis Pub/Sub so every instance hears every change.</details>

6. Why choose a modular monolith over microservices for ClinicQueue v1?
<details><summary>Answer</summary>One small team, one database and strong consistency needs (tokens, payments). Microservices add network failures, distributed transactions and deployment overhead with no benefit at this scale. Clear internal modules keep a later split possible.</details>

## Learn more
- PostgreSQL — Partial indexes: https://www.postgresql.org/docs/current/indexes-partial.html
- PostgreSQL — `SELECT … FOR UPDATE SKIP LOCKED` (locking clause): https://www.postgresql.org/docs/current/sql-select.html#SQL-FOR-UPDATE-SHARE
- FastAPI — Server-Sent Events: https://fastapi.tiangolo.com/tutorial/server-sent-events/
- Next.js docs (App Router): https://nextjs.org/docs/app
- Architecture Decision Records (adr.github.io): https://adr.github.io/
- Render — Deploy a FastAPI app: https://render.com/docs/deploy-fastapi
