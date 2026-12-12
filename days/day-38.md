# Day 38 — Streaming + chat memory + conversation storage

> **Goal:** build a chatbot that types its answer live, remembers the conversation, and survives a server restart because every message lives in Postgres. · **Time:** ~5 hours · **You will ship:** a college helpdesk chatbot with history (FastAPI + Neon, UI on Vercel)

## Why this matters in the real world

When you chat with the Swiggy or Airtel support bot, three things happen that you never notice: words appear as they
are generated (so a 10-second answer *feels* instant), the bot remembers what you said three messages ago, and when you
reopen the app tomorrow the conversation is still there. Behind that: streaming over HTTP, a memory strategy that keeps
the context window small, and a database of conversations that support teams, auditors and analysts read later.

## Concepts, explained simply

### Streaming: watch the chef cook instead of waiting for the plate

Without streaming, the server waits until the model has written the entire answer, then sends it — the user stares at
a spinner for 8 seconds. With streaming, each token is sent the moment it is produced. Total time is the same; *perceived*
time drops to under a second.

**The engineer's version:** the model API sends **Server-Sent Events (SSE)** — a long-lived HTTP response with
`Content-Type: text/event-stream` and lines like `data: {...}\n\n`. Anthropic's stream emits `message_start`,
`content_block_start`, many `content_block_delta` (with `text_delta`), `content_block_stop`, `message_delta` (stop reason
and final usage) and `message_stop`. The Python SDK hides this behind `client.messages.stream(...)` with a convenient
`text_stream` iterator and `get_final_message()`. Our FastAPI server then *re-streams* to the browser, also as SSE.

```mermaid
sequenceDiagram
    participant B as Browser
    participant F as FastAPI
    participant DB as Postgres (Neon)
    participant L as LLM API
    B->>F: POST /chat {message}
    F->>DB: save user message, load history
    F->>L: messages.stream(history + message)
    loop every few tokens
        L-->>F: text_delta
        F-->>B: data: {"type":"delta","text":"..."}
    end
    L-->>F: message_stop + usage
    F->>DB: save assistant message + tokens
    F-->>B: data: {"type":"done"}
```

Metrics that matter: **TTFT** (time to first token — what users feel) and total generation time.

### The model has no memory — you are the memory

Every API call is stateless. The model only "remembers" what you send in `messages` this time. A chatbot "remembers"
because your server re-sends the history every turn.

**The engineer's version:** cost grows with conversation length because each turn re-sends all previous turns. A
30-turn chat can cost 30× the first turn. So you need a **memory strategy**:

| Strategy | How | Good | Bad |
|---|---|---|---|
| Full history | send everything | simplest, perfect recall | cost and latency grow forever; eventually overflows |
| Sliding window | last N turns or last K tokens | cheap, predictable | forgets early facts ("my roll number is...") |
| Summary + window | LLM summarises old turns into a paragraph; send summary + recent turns | long chats, bounded cost | summary can lose details; extra LLM call |
| Retrieval memory | embed old messages, fetch relevant ones (Day 39) | huge histories | more moving parts |

Today: **summary + window**. Anthropic also offers server-side *compaction* (beta) that summarises automatically — useful
later, but building it yourself first teaches you what it does.

### Storing conversations: the data model

```
conversations (id uuid PK, title, summary, summarized_upto, created_at)
messages      (id bigserial PK, conversation_id FK, role, content, input_tokens, output_tokens, created_at)
              index on (conversation_id, id)
```

`summarized_upto` remembers which message id the summary already covers, so you never summarise the same turns twice.
Store token counts per message: that is your cost dashboard and abuse detector.

## Live example: build it with me

```bash
mkdir helpdesk && cd helpdesk
uv init --python 3.12
uv add anthropic "fastapi[standard]" "sqlalchemy[asyncio]>=2" "psycopg[binary]" python-dotenv
```

`.env` (never committed):

```bash
ANTHROPIC_API_KEY=sk-ant-...
DATABASE_URL=postgresql+psycopg://USER:PASSWORD@HOST/neondb?sslmode=require   # from the Neon dashboard
```

`db.py`:

```python
import os
import uuid
from datetime import datetime

from dotenv import load_dotenv
from sqlalchemy import ForeignKey, Index, String, Text, func
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

load_dotenv()
engine = create_async_engine(os.environ["DATABASE_URL"], pool_pre_ping=True)  # psycopg 3 works sync and async
Session = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


class Conversation(Base):
    __tablename__ = "conversations"
    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    title: Mapped[str] = mapped_column(String(200), default="New chat")
    summary: Mapped[str] = mapped_column(Text, default="")           # rolling summary of old turns
    summarized_upto: Mapped[int] = mapped_column(default=0)          # last message id inside the summary
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())


class Message(Base):
    __tablename__ = "messages"
    id: Mapped[int] = mapped_column(primary_key=True)
    conversation_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("conversations.id", ondelete="CASCADE"))
    role: Mapped[str] = mapped_column(String(16))                    # "user" | "assistant"
    content: Mapped[str] = mapped_column(Text)
    input_tokens: Mapped[int] = mapped_column(default=0)
    output_tokens: Mapped[int] = mapped_column(default=0)
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    __table_args__ = (Index("ix_messages_conv_id", "conversation_id", "id"),)
```

`memory.py` — summary + sliding window:

```python
from sqlalchemy import select

from db import Conversation, Message

KEEP_RECENT = 8         # always send the last 8 messages verbatim
SUMMARIZE_AFTER = 16    # when more than 16 unsummarised messages exist, fold the oldest into the summary


async def build_context(session, client, conv: Conversation) -> tuple[str, list[dict]]:
    rows = (await session.scalars(
        select(Message).where(Message.conversation_id == conv.id, Message.id > conv.summarized_upto)
        .order_by(Message.id)
    )).all()

    if len(rows) > SUMMARIZE_AFTER:
        old, rows = rows[:-KEEP_RECENT], rows[-KEEP_RECENT:]
        transcript = "\n".join(f"{m.role}: {m.content}" for m in old)
        resp = await client.messages.create(
            model="claude-haiku-5-5", max_tokens=1500, output_config={"effort": "low"},
            system="Update the running summary of a student helpdesk chat. Keep names, roll numbers, "
                   "course, dates, open questions and promises made. Under 150 words.",
            messages=[{"role": "user", "content":
                       f"<summary>{conv.summary}</summary>\n<new_turns>\n{transcript}\n</new_turns>"}],
        )
        conv.summary = "".join(b.text for b in resp.content if b.type == "text")
        conv.summarized_upto = old[-1].id
        await session.commit()

    history = [{"role": m.role, "content": m.content} for m in rows]
    while history and history[0]["role"] != "user":   # the messages list must start with a user turn
        history.pop(0)
    return conv.summary, history
```

`main.py` — streaming endpoint:

```python
import json
import uuid
from contextlib import asynccontextmanager

import anthropic
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select

from db import Base, Conversation, Message, Session, engine
from memory import build_context

client = anthropic.AsyncAnthropic()  # async client: never block the event loop while streaming

SYSTEM = """You are the helpdesk assistant for Sunrise College of Engineering, Pune.
Answer only from the FAQ below. If the answer is not there, say you don't know and give the office email.
<faq>
- Fee payment deadline (even semester): 15 January. Late fee ₹500/week.
- Bonafide certificate: apply on the ERP portal, ready in 2 working days.
- Library hours: 8am-9pm weekdays, 9am-5pm Saturday.
- Office email: office@sunrise.example.edu
</faq>"""


@asynccontextmanager
async def lifespan(app: FastAPI):
    async with engine.begin() as conn:  # dev convenience; use Alembic migrations in production (Day 23)
        await conn.run_sync(Base.metadata.create_all)
    yield

app = FastAPI(lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5500", "https://your-ui.vercel.app"],
                   allow_methods=["*"], allow_headers=["*"])


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=2000)


def sse(obj: dict) -> str:
    return f"data: {json.dumps(obj, ensure_ascii=False)}\n\n"   # one SSE event


@app.post("/conversations")
async def new_conversation():
    async with Session() as s:
        conv = Conversation()
        s.add(conv)
        await s.commit()
        return {"id": str(conv.id)}


@app.get("/conversations/{cid}/messages")
async def get_messages(cid: uuid.UUID):
    async with Session() as s:
        rows = (await s.scalars(select(Message).where(Message.conversation_id == cid).order_by(Message.id))).all()
        return [{"role": m.role, "content": m.content} for m in rows]


@app.post("/conversations/{cid}/chat")
async def chat(cid: uuid.UUID, body: ChatIn):
    async with Session() as s:
        conv = await s.get(Conversation, cid)
        if conv is None:
            raise HTTPException(404, "conversation not found")
        s.add(Message(conversation_id=cid, role="user", content=body.message))
        await s.commit()                                   # user message is safe even if the stream dies
        summary, history = await build_context(s, client, conv)

    system = SYSTEM + (f"\n<earlier_conversation_summary>{summary}</earlier_conversation_summary>" if summary else "")

    async def event_stream():
        parts: list[str] = []
        usage = None
        try:
            async with client.messages.stream(
                model="claude-haiku-5-5", max_tokens=4000, system=system,
                messages=history, output_config={"effort": "low"},
            ) as stream:
                async for text in stream.text_stream:      # yields only text deltas
                    parts.append(text)
                    yield sse({"type": "delta", "text": text})
                final = await stream.get_final_message()
                usage = final.usage
            yield sse({"type": "done", "input_tokens": usage.input_tokens, "output_tokens": usage.output_tokens})
        except anthropic.APIError as e:
            yield sse({"type": "error", "message": "The assistant is busy, please retry."})
            print("LLM error:", repr(e))
        finally:
            if parts:                                       # save even a partial answer (user closed the tab)
                async with Session() as s2:
                    s2.add(Message(conversation_id=cid, role="assistant", content="".join(parts),
                                   input_tokens=usage.input_tokens if usage else 0,
                                   output_tokens=usage.output_tokens if usage else 0))
                    await s2.commit()

    return StreamingResponse(event_stream(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})  # stop proxy buffering
```

`index.html` — browser side. `EventSource` only supports GET, so we read the POST body stream manually:

```html
<!doctype html><meta charset="utf-8"><title>Helpdesk</title>
<div id="log"></div><form id="f"><input id="q" autofocus><button>Send</button></form>
<script>
const API = "http://localhost:8000";
let cid = localStorage.getItem("cid");
async function init() {
  if (!cid) { cid = (await (await fetch(`${API}/conversations`, {method: "POST"})).json()).id;
              localStorage.setItem("cid", cid); }
  for (const m of await (await fetch(`${API}/conversations/${cid}/messages`)).json()) add(m.role, m.content);
}
function add(role, text) { const p = document.createElement("p"); p.textContent = `${role}: ${text}`;
  document.getElementById("log").append(p); return p; }
document.getElementById("f").onsubmit = async (e) => {
  e.preventDefault(); const q = document.getElementById("q"); add("user", q.value);
  const out = add("assistant", ""); const res = await fetch(`${API}/conversations/${cid}/chat`, {
    method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({message: q.value})});
  q.value = ""; const reader = res.body.pipeThrough(new TextDecoderStream()).getReader(); let buf = "";
  while (true) { const {value, done} = await reader.read(); if (done) break; buf += value;
    const events = buf.split("\n\n"); buf = events.pop();              // keep incomplete event in buffer
    for (const ev of events) { const data = JSON.parse(ev.replace(/^data: /, ""));
      if (data.type === "delta") out.textContent += data.text;
      if (data.type === "error") out.textContent += " [" + data.message + "]"; } }
};
init();
</script>
```

Run:

```bash
uv run fastapi dev main.py                      # API on :8000
python3 -m http.server 5500                     # serve index.html on :5500 (in another terminal)
curl -N -X POST localhost:8000/conversations/<id>/chat -H 'content-type: application/json' \
     -d '{"message":"When is the fee deadline?"}'   # -N disables curl buffering
```

Expected `curl` output, arriving piece by piece:

```
data: {"type": "delta", "text": "The even-semester fee"}
data: {"type": "delta", "text": " deadline is 15 January."}
data: {"type": "done", "input_tokens": 231, "output_tokens": 38}
```

Restart the server, reload the page — history is still there, loaded from Neon.

## Today's challenge

**Problem statement:** the college office answers the same 40 questions (fees, certificates, timetable) hundreds of
times each semester by phone and WhatsApp. Build a helpdesk chatbot that streams answers, remembers context ("and the
late fee?"), keeps full history for the office to review, and never invents rules not in the FAQ.

**Must have:**
- Streaming SSE endpoint; browser shows text as it arrives.
- Conversations and messages in Postgres (Neon); reload restores history.
- Summary + sliding-window memory; tokens per message stored.
- Answers only from the FAQ; unknown → office email.
- Input length limit and friendly error event on API failure.

**Stretch goals:**
- Sidebar listing past conversations with auto-generated titles (one cheap Haiku call after the first exchange).
- "Stop generating" button (abort the fetch with `AbortController`; confirm the partial answer is saved).
- An `/admin/stats` endpoint: conversations per day, average tokens, top 10 questions.

## Step-by-step plan

1. Create a Neon project, copy the connection string, change the scheme to `postgresql+psycopg://`, put it in `.env`.
2. Write `db.py`; start the app once so tables are created; check them in Neon's SQL editor.
3. Build `/conversations` and `/messages` endpoints without any LLM; test with `curl`.
4. Add the streaming `/chat` endpoint; test with `curl -N` before touching the browser.
5. Write `index.html`; test streaming, then reload to test persistence.
6. Lower `SUMMARIZE_AFTER` to 4 temporarily, chat 6 turns mentioning your roll number early, then ask "what is my roll
   number?". Confirm the summary kept it (inspect the `conversations.summary` column).
7. Kill the API mid-answer (Ctrl-C) and check what got saved.

## Ship it: deploy + push to GitHub

```bash
uv export --no-hashes > requirements.txt
git init && git add . && git commit -m "Helpdesk chatbot: streaming + memory + Neon"
gh repo create college-helpdesk --public --source=. --push
```

**API on Vercel:** Vercel runs a FastAPI `app` found in `main.py` and supports `StreamingResponse`.
`npm i -g vercel`, then `vercel` in the project folder, and add secrets:
`vercel env add ANTHROPIC_API_KEY` and `vercel env add DATABASE_URL`. If you hit function duration limits on long
answers, set `maxDuration` in `vercel.json` or deploy the API to Render instead (`uvicorn main:app --host 0.0.0.0 --port $PORT`).
Put `index.html` in a `public/` folder (served from the CDN), update `API` and the CORS origins, and redeploy.

**README must contain:** live URL, architecture diagram (the sequence diagram above), table schema, memory strategy and
its limits, measured TTFT, and how to run locally.

## How professionals do it (going deeper)

- **Proxies buffer streams.** Nginx and some CDNs collect the whole response before sending — streaming "doesn't work"
  in production but works locally. Fix with `X-Accel-Buffering: no`, `proxy_buffering off`, and no gzip on SSE.
- **Client disconnects.** When the user closes the tab, the generator is cancelled; a `finally` block is where you save
  partial output and stop spending tokens. Test this explicitly.
- **Authorization.** Anyone who knows a conversation UUID can read it in our demo. Real apps tie conversations to a
  `user_id` and check ownership on every request (Day 24).
- **Retention and privacy.** Chat logs contain personal data. Define how long you keep them, who can read them, and how a
  user deletes theirs.
- **Token budgets, not message counts.** Production memory windows are measured in tokens (use the count-tokens endpoint
  or the `usage` stored per message) because one pasted essay can be larger than twenty short turns.
- **Common bugs:** sending two `user` messages in a row after a failed turn (fine for Claude — they get merged — but check
  other providers); forgetting `ensure_ascii=False` and getting `ह` noise; using the sync client inside `async def`
  and freezing the server for every other user.

## Check yourself

1. Streaming doesn't make the model finish faster. Why do users still prefer it?
   <details><summary>Answer</summary>Perceived latency is time to first token. Seeing text within ~1 second feels responsive, and users can start reading (or stop a bad answer) while generation continues.</details>
2. Why is the user message saved before calling the model, and the assistant message in `finally`?
   <details><summary>Answer</summary>So nothing is lost if the model call fails or the client disconnects: the question is always recorded, and a partial answer is saved even when the stream is cut off.</details>
3. A chat has 60 turns. With full-history memory, how does the cost of turn 60 compare with turn 1?
   <details><summary>Answer</summary>Turn 60 re-sends all 59 earlier turns as input, so its input cost is roughly 60× larger (depending on message lengths). Total cost of the conversation grows quadratically.</details>
4. What could go wrong with a sliding window of the last 6 messages only?
   <details><summary>Answer</summary>Facts given early (name, roll number, the original problem) fall out of the window, so the bot asks again or answers wrongly. A summary or retrieval memory keeps them.</details>
5. Why use `AsyncAnthropic` instead of `Anthropic` in an `async def` FastAPI endpoint?
   <details><summary>Answer</summary>The sync client blocks the event loop while waiting for the network, so one streaming chat would freeze every other request on that worker. The async client yields control while waiting.</details>
6. Streaming works locally but arrives all at once on your VM behind Nginx. What do you check?
   <details><summary>Answer</summary>Proxy buffering (`proxy_buffering off` / `X-Accel-Buffering: no`), compression on `text/event-stream`, and any CDN in front that buffers responses.</details>

## Learn more

- [Streaming messages (Anthropic)](https://platform.claude.com/docs/en/build-with-claude/streaming)
- [Using server-sent events (MDN)](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)
- [FastAPI custom responses incl. StreamingResponse](https://fastapi.tiangolo.com/advanced/custom-response/)
- [Deploy FastAPI on Vercel](https://vercel.com/docs/frameworks/backend/fastapi)
- [Compaction for long conversations (Anthropic)](https://platform.claude.com/docs/en/build-with-claude/compaction)
