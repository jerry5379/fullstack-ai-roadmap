# Day 26 — Real-time: WebSockets, SSE (FastAPI websockets)

> **Goal:** understand how servers push data to browsers instantly, choose correctly between polling, SSE and WebSockets, and build a real-time app with FastAPI. · **Time:** ~5 hours · **You will ship:** a Live Classroom Doubt Board with upvotes on Render (or Supabase Realtime)

## Why this matters in the real world
When your Swiggy rider's bike icon moves on the map, when a Zerodha Kite price ticks, when a WhatsApp message shows
"typing…", when ChatGPT/Claude streams an answer word by word, or when a cricket app updates the score ball by ball — the
server is *pushing* data to you. Plain HTTP is "client asks, server answers". Real-time features need the server to speak
first. Getting this right involves connection management, fan-out to thousands of users, reconnection, and scaling across
many servers — topics that come up in every system design interview and every product with a "live" feature.

## Concepts, explained simply

### 1. Four ways to get fresh data
Analogy: waiting for exam results.
- **Polling:** you call the office every 10 seconds: "results out?" Simple, wasteful, delayed.
- **Long polling:** you call, and the clerk keeps the line open until there's news, then you call again.
- **SSE (Server-Sent Events):** you subscribe to an announcement loudspeaker. The office talks, you only listen.
- **WebSocket:** a phone call. Both sides talk any time.

```
Polling       C→S ? ... C→S ? ... C→S ? → data      (many empty requests)
SSE           C→S subscribe ══════ S→C data ═ S→C data ═ S→C data   (one HTTP response that never ends)
WebSocket     C⇄S upgrade ══ C→S msg ══ S→C msg ══ S→C msg ══ C→S msg   (full duplex)
```

### 2. Server-Sent Events, precisely
SSE is a normal HTTP `GET` whose response has `Content-Type: text/event-stream` and simply doesn't end. The server
writes text blocks:
```
id: 42
event: vote
data: {"doubt_id": 7, "votes": 13}

```
(each event ends with a blank line). The browser's built-in `EventSource` parses them, and **automatically reconnects**
if the connection drops, sending `Last-Event-ID: 42` so the server can resume. One-way only (server → client); the client
uses ordinary `POST`s to send. Works through most proxies and HTTP/2. LLM streaming APIs use exactly this format.

### 3. WebSockets, precisely
A WebSocket starts as an HTTP request with `Upgrade: websocket`. The server replies `101 Switching Protocols`, and from then on
the same TCP connection carries small **frames** in both directions (text, binary, ping/pong, close). URL scheme `ws://`
or `wss://` (TLS). No automatic reconnect — you write that yourself. Good for chat, multiplayer games, collaborative editing,
and anything where the client sends frequently.

| | Polling | SSE | WebSocket |
|---|---|---|---|
| Direction | client pulls | server → client | both ways |
| Protocol | HTTP | HTTP | upgraded TCP |
| Auto-reconnect | n/a | yes (built in) | DIY |
| Binary data | yes | text only | yes |
| Best for | rare updates | feeds, notifications, LLM tokens | chat, games, collab |

Rule: **start with SSE unless the client must stream lots of messages to the server.**

### 4. Fan-out and the "many servers" problem
Your server keeps a list of open connections per room. When someone upvotes, you loop over the room's connections and
send the update — **fan-out**. But in production you run 3 copies of the server behind a load balancer. Asha is connected
to server A, Rohan to server B. Rohan's upvote reaches B; A never hears about it.

```mermaid
flowchart LR
    U1[Asha] -- ws --> A[Server A]
    U2[Rohan] -- ws --> B[Server B]
    U3[Meera] -- sse --> B
    A <-- publish/subscribe --> R[(Redis Pub/Sub)]
    B <-- publish/subscribe --> R
```
Fix: every server **publishes** events to a broker (Redis Pub/Sub, Postgres `LISTEN/NOTIFY`, NATS) and **subscribes** to it,
then delivers to its local connections. Managed services (Supabase Realtime, Pusher, Ably) do this for you.

### 5. State: the database is the truth, the socket is the messenger
Never keep the only copy of votes in memory. Write to the DB first, then broadcast. When a client (re)connects, send a
full **snapshot**, then incremental **events**. Clients that missed events while disconnected simply re-fetch the snapshot.

## Live example: build it with me
```bash
mkdir doubt-board && cd doubt-board && uv init --python 3.12
uv add "fastapi[standard]>=0.135"      # 0.135+ has built-in SSE (fastapi.sse)
```

### `main.py`
```python
import asyncio, itertools
from collections import defaultdict
from collections.abc import AsyncIterable
from typing import Annotated
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, Header, HTTPException
from fastapi.responses import HTMLResponse
from fastapi.sse import EventSourceResponse, ServerSentEvent
from pydantic import BaseModel, Field

app = FastAPI(title="Doubt Board")

# ---------------- State (use Postgres in the challenge) ----------------
class Doubt(BaseModel):
    id: int
    text: str
    votes: int = 0
    answered: bool = False

ROOMS: dict[str, dict[int, Doubt]] = defaultdict(dict)
_ids = itertools.count(1)
_event_ids = itertools.count(1)
VOTED: set[tuple[str, int, str]] = set()        # (room, doubt_id, client_id) => one vote each

# ---------------- Hub: who is listening to which room ----------------
class Hub:
    def __init__(self) -> None:
        self.sockets: dict[str, set[WebSocket]] = defaultdict(set)
        self.queues: dict[str, set[asyncio.Queue]] = defaultdict(set)   # one queue per SSE listener

    async def broadcast(self, room: str, event: str, data: dict) -> None:
        msg = {"type": event, "id": next(_event_ids), **data}
        # WebSockets: send directly; drop sockets that died.
        dead = []
        for ws in self.sockets[room]:
            try:
                await ws.send_json(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.sockets[room].discard(ws)
        # SSE listeners: put into their queues (never block on a slow client).
        for q in self.queues[room]:
            if q.full():
                continue           # slow consumer: skip; it will resync from snapshot on reconnect
            q.put_nowait(msg)

hub = Hub()

def snapshot(room: str) -> list[dict]:
    return [d.model_dump() for d in sorted(ROOMS[room].values(), key=lambda d: (-d.votes, d.id))]

# ---------------- WebSocket: students ask + vote ----------------
@app.websocket("/ws/{room}")
async def ws_room(ws: WebSocket, room: str, client_id: str):
    # client_id comes from ?client_id=... ; in production derive identity from a session cookie (Day 24).
    await ws.accept()
    hub.sockets[room].add(ws)
    await ws.send_json({"type": "snapshot", "doubts": snapshot(room)})   # full state on connect
    try:
        while True:
            msg = await ws.receive_json()                  # waits without blocking other clients
            if msg.get("type") == "ask":
                text = str(msg.get("text", "")).strip()[:300]
                if not text:
                    await ws.send_json({"type": "error", "message": "Empty doubt"})
                    continue
                d = Doubt(id=next(_ids), text=text)
                ROOMS[room][d.id] = d                      # 1) write state first
                await hub.broadcast(room, "new", {"doubt": d.model_dump()})   # 2) then notify
            elif msg.get("type") == "vote":
                did = int(msg.get("doubt_id", 0))
                d = ROOMS[room].get(did)
                key = (room, did, client_id)
                if d and key not in VOTED:                 # idempotent: double-clicks don't double-count
                    VOTED.add(key)
                    d.votes += 1
                    await hub.broadcast(room, "vote", {"doubt_id": did, "votes": d.votes})
    except WebSocketDisconnect:
        pass
    finally:
        hub.sockets[room].discard(ws)                      # always clean up, or memory leaks

# ---------------- Teacher marks answered (plain HTTP POST) ----------------
class Answer(BaseModel):
    doubt_id: int = Field(gt=0)

@app.post("/rooms/{room}/answered")
async def mark_answered(room: str, body: Answer):
    d = ROOMS[room].get(body.doubt_id)
    if d is None:
        raise HTTPException(404, "No such doubt")
    d.answered = True
    await hub.broadcast(room, "answered", {"doubt_id": d.id})
    return {"ok": True}

# ---------------- SSE: read-only projector screen ----------------
@app.get("/rooms/{room}/events", response_class=EventSourceResponse)
async def room_events(room: str,
                      last_event_id: Annotated[str | None, Header()] = None) -> AsyncIterable[ServerSentEvent]:
    q: asyncio.Queue = asyncio.Queue(maxsize=100)
    hub.queues[room].add(q)
    try:
        # On (re)connect always send a snapshot; simpler and safer than replaying a log.
        yield ServerSentEvent(data={"doubts": snapshot(room)}, event="snapshot")
        while True:
            msg = await q.get()
            yield ServerSentEvent(data=msg, event=msg["type"], id=str(msg["id"]))
    finally:
        hub.queues[room].discard(q)    # runs when the client disconnects and the generator is closed

# ---------------- Tiny demo page ----------------
PAGE = """<!doctype html><meta charset=utf-8><title>Doubts</title>
<input id=t placeholder="Ask a doubt" size=50><button id=ask>Ask</button><ol id=list></ol>
<script>
const room = "cs101", me = crypto.randomUUID();
let doubts = new Map();
function render() {
  const ol = document.getElementById("list"); ol.replaceChildren();
  [...doubts.values()].sort((a,b)=>b.votes-a.votes||a.id-b.id).forEach(d => {
    const li = document.createElement("li");
    li.textContent = `${d.text} (${d.votes})${d.answered ? " ✓" : ""} `;   // textContent: XSS-safe
    const b = document.createElement("button"); b.textContent = "▲";
    b.onclick = () => ws.send(JSON.stringify({type: "vote", doubt_id: d.id}));
    li.append(b); ol.append(li);
  });
}
let ws;
function connect(delay = 500) {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws/${room}?client_id=${me}`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "snapshot") doubts = new Map(m.doubts.map(d => [d.id, d]));
    if (m.type === "new") doubts.set(m.doubt.id, m.doubt);
    if (m.type === "vote") doubts.get(m.doubt_id).votes = m.votes;
    if (m.type === "answered") doubts.get(m.doubt_id).answered = true;
    render();
  };
  // Reconnect with exponential backoff (capped) — WebSockets don't do this for you.
  ws.onclose = () => setTimeout(() => connect(Math.min(delay * 2, 10000)), delay);
}
connect();
document.getElementById("ask").onclick = () => {
  const t = document.getElementById("t");
  ws.send(JSON.stringify({type: "ask", text: t.value})); t.value = "";
};
</script>"""

@app.get("/")
def page():
    return HTMLResponse(PAGE)
```

Run it:
```bash
uv run fastapi dev main.py
```
Open `http://localhost:8000` in two browser windows, ask a doubt in one and watch it appear in both; upvote and watch the
order change. In a terminal, watch the SSE stream raw:
```bash
curl -N localhost:8000/rooms/cs101/events
# event: snapshot
# data: {"doubts":[...]}
#
# event: vote
# id: 5
# data: {"type":"vote","id":5,"doubt_id":1,"votes":2}
```
(`-N` disables curl's buffering.) The browser equivalent for a projector page:
```js
const es = new EventSource("/rooms/cs101/events");
es.addEventListener("vote", (e) => console.log(JSON.parse(e.data)));   // auto-reconnects on its own
```

### A Python client (for testing and bots)
```python
# uv add websockets ; uv run client.py
import asyncio, json, websockets

async def main():
    async with websockets.connect("ws://localhost:8000/ws/cs101?client_id=bot") as ws:
        print(json.loads(await ws.recv())["type"])          # snapshot
        await ws.send(json.dumps({"type": "ask", "text": "Why is quicksort O(n^2) in the worst case?"}))
        print(json.loads(await ws.recv()))                  # {'type': 'new', ...}

asyncio.run(main())
```

## Today's challenge
**Problem statement:** In a 120-student lecture, shy students never ask doubts, and the same 3 questions get asked
repeatedly. The professor wants a board where students post doubts anonymously, upvote others, and the top doubts float
up live on the projector.

**Must have:**
- Rooms by code (e.g. `cs101-dec12`), WebSocket for students (ask + vote), SSE for the projector view.
- Doubts and votes stored in Postgres (Neon); one vote per student per doubt enforced by a `UNIQUE (doubt_id, voter_id)` constraint.
- Snapshot on connect, incremental events after; client reconnects with backoff.
- Teacher-only "mark answered" and "delete" (reuse Day 24 auth or a room admin secret).
- Message validation: max length, rate limit (e.g. 1 doubt per 30 s per student).

**Stretch goals:**
- Redis Pub/Sub (Upstash) so two server instances share events; prove it by running two uvicorn processes on different ports.
- Or replace the hub entirely with Supabase Realtime (Postgres Changes) and compare the code size.
- Heartbeat: server pings every 20 s and closes dead sockets; show "N students online" with presence.

## Step-by-step plan
1. Run the example; test with two windows, the curl SSE stream, and the Python client.
2. Kill the server while a window is open; restart it; confirm the page reconnects and re-renders the snapshot.
3. Create `rooms`, `doubts`, `votes` tables (migration via Alembic, Day 23).
4. Replace `ROOMS`/`VOTED` with DB reads/writes; on `IntegrityError` for duplicate votes, ignore silently.
5. Add the projector page that uses `EventSource` and big fonts.
6. Add teacher auth and the rate limit.
7. Load test lightly: a Python script that opens 100 WebSocket clients and votes randomly; watch CPU and latency.

## Ship it: deploy + push to GitHub
```bash
uv export --no-hashes --format requirements-txt > requirements.txt
git init && git add . && git commit -m "Live doubt board: WebSockets + SSE"
gh repo create doubt-board --public --source=. --push
```
Render → New Web Service → start command `uvicorn main:app --host 0.0.0.0 --port $PORT`. Render supports WebSockets on
web services; use `wss://` from HTTPS pages (the demo page picks it automatically). Set `DATABASE_URL` in the dashboard.
**Run a single instance** unless you've added Redis Pub/Sub. Note: serverless platforms (Vercel functions) are a poor fit for
long-lived WebSocket servers — that's why this one goes to Render, or uses Supabase Realtime. README: protocol messages table
(type → fields), architecture diagram, and how reconnection works.

## How professionals do it (going deeper)
- **Backpressure:** a slow phone on 2G can't receive as fast as you send. Bounded queues per client and dropping/closing slow consumers prevent one client from eating server memory.
- **Authentication:** browsers can't set custom headers on `new WebSocket()`. Use the session cookie (same site) or a short-lived token in the first message — avoid long-lived tokens in query strings (they end up in logs).
- **Check `Origin` on WebSocket handshakes:** CORS does not apply to WebSockets, so a malicious site can open a socket to your server with the user's cookies (Cross-Site WebSocket Hijacking). Reject unknown origins.
- **Load balancers:** need long idle timeouts and HTTP/1.1 upgrade support; nginx needs `proxy_set_header Upgrade $http_upgrade` (Day 29) and `proxy_buffering off` for SSE.
- **Scale:** one async Python process can hold thousands of idle connections; the limit is usually memory and fan-out cost. Large systems (Slack, Discord) use dedicated gateway services that only hold connections and route messages.
- **Ordering and duplicates:** include event ids/sequence numbers; clients ignore events older than their snapshot.
- **Debugging:** browser DevTools → Network → WS tab shows every frame; for SSE, the EventStream tab. `websocat` is curl for WebSockets.

## Check yourself
1. Why does SSE get automatic reconnection "for free" but WebSocket doesn't?
<details><summary>Answer</summary>`EventSource` is a browser API specified with reconnection and `Last-Event-ID` behaviour built in. The WebSocket API is a raw bidirectional pipe; the spec leaves reconnection, resumption and heartbeats to the application.</details>

2. You deploy 2 instances without Redis. What exactly will users notice?
<details><summary>Answer</summary>Users connected to different instances see different boards: a doubt posted via instance A only reaches clients on A. Data in the DB is correct, so a refresh may show it, but live updates are split.</details>

3. Why send a full snapshot on every (re)connect instead of only events?
<details><summary>Answer</summary>The client may have missed any number of events while disconnected (or be brand new). A snapshot guarantees a correct starting state; later events are applied on top.</details>

4. What happens if `hub.sockets[room].discard(ws)` is not in a `finally` block?
<details><summary>Answer</summary>When a client disconnects with an unexpected exception, the dead socket stays in the set: memory leaks, and every broadcast tries (and fails) to send to it, slowing fan-out.</details>

5. Why is the vote "one per student per doubt" enforced by a database UNIQUE constraint rather than only an in-memory set?
<details><summary>Answer</summary>Memory is lost on restart and isn't shared across instances; concurrent requests can race. A UNIQUE constraint is atomic and global, so double-votes are impossible no matter how many servers or retries.</details>

6. A feature needs the server to stream LLM tokens to the browser. SSE or WebSocket?
<details><summary>Answer</summary>SSE: the data flows one way, it's plain HTTP (works through proxies/CDNs), reconnects automatically, and it's what LLM APIs themselves use.</details>

## Learn more
- FastAPI — WebSockets: https://fastapi.tiangolo.com/advanced/websockets/
- FastAPI — Server-Sent Events: https://fastapi.tiangolo.com/tutorial/server-sent-events/
- MDN — Using server-sent events: https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events
- MDN — The WebSocket API: https://developer.mozilla.org/en-US/docs/Web/API/WebSockets_API
- Python `websockets` library docs: https://websockets.readthedocs.io/
- Supabase Realtime: https://supabase.com/docs/guides/realtime
