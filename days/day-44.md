# Day 44 — MCP (Model Context Protocol): build a server in Python (FastMCP)

> **Goal:** expose your own app's data and actions to *any* AI client (Claude Desktop, Claude Code, Cursor, your own agents) through one standard server, and secure it. · **Time:** ~5 hours · **You will ship:** a remote MCP server over the ClinicQueue database on Render, used from Claude Code / Cursor / Claude Desktop

## Why this matters in the real world

On Day 42 you wrote tools *inside* one app. Now imagine 10 AI apps (Claude, Cursor, ChatGPT, your ShopAssist, an internal agent) and 50 company systems (Postgres, Jira, Razorpay, Google Drive). Wiring every app to every system is 10 × 50 = 500 custom integrations.

**MCP** turns that into 10 + 50: each system ships one **MCP server**, each AI app ships one **MCP client**, and they all speak the same protocol. It is often called "USB-C for AI". Since its launch by Anthropic in late 2024 it has become the industry standard: GitHub, Notion, Stripe, Sentry, Atlassian, Figma and many others publish official MCP servers, and Claude, Cursor, VS Code, ChatGPT and most agent frameworks act as clients. Inside companies, platform teams build MCP servers so every employee's AI assistant can safely query the warehouse or the ticket system.

Today you make ClinicQueue (Day 28) "AI-ready": a receptionist can ask Claude "how many patients are waiting for Dr. Mehta and what's the next free slot tomorrow?" and Claude answers from your live database.

## Concepts, explained simply

### 1. Host, client, server

Analogy: a **power socket standard**. The laptop (host) has a port (client); every charger brand (server) fits it.

**The engineer's version:**

```mermaid
flowchart LR
    subgraph Host["Host app (Claude Desktop / Claude Code / Cursor)"]
        LLM[Model] <--> C1[MCP client 1]
        LLM <--> C2[MCP client 2]
    end
    C1 <-- "JSON-RPC over stdio" --> S1["Local server<br/>(files, git)"]
    C2 <-- "JSON-RPC over Streamable HTTP" --> S2["Remote server<br/>ClinicQueue on Render"]
    S2 --> DB[(Postgres / Neon)]
```

- **Host**: the AI application the user sees. It decides which servers to trust and asks the user for permission.
- **Client**: one connection inside the host, one per server.
- **Server**: your program. It *describes* capabilities and *executes* requests. It never sees the conversation unless the host sends it something.

### 2. Three primitives: tools, resources, prompts

| Primitive | Who controls it | Analogy | ClinicQueue example |
|---|---|---|---|
| **Tools** | the **model** decides to call | buttons the assistant can press | `next_free_slots`, `book_slot` |
| **Resources** | the **app/user** attaches | documents you hand over | `clinic://doctors`, `clinic://queue/{doctor_id}` |
| **Prompts** | the **user** picks from a menu | saved templates | "Daily front-desk summary" |

Tools are what you used on Day 42 — MCP just standardises how they are listed (`tools/list`) and called (`tools/call`). Resources are read-only data identified by URIs. Prompts are reusable, parameterised message templates that show up as slash-commands or menu items in clients.

### 3. The wire: JSON-RPC 2.0 + a handshake

Every message is JSON-RPC: `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{...}}`. A session starts with `initialize` (client and server exchange protocol version and **capabilities** — "I support tools and resources"), then the client lists what is available and calls things. You will rarely write this by hand; the SDK does it. But when debugging, the MCP Inspector shows these raw messages.

### 4. Transports: stdio vs Streamable HTTP

- **stdio**: the host launches your server as a child process and talks over stdin/stdout. Perfect for local tools (your files, your git repo). No network, no auth needed — the server has your user's permissions.
- **Streamable HTTP**: the server is a web service with one endpoint (conventionally `/mcp`). The client POSTs JSON-RPC; the server replies with JSON or upgrades to a stream (SSE) for long or multi-part responses. This is the transport for **remote** servers. The older separate "HTTP+SSE" transport is deprecated.

Analogy: stdio is talking to someone in the same room; Streamable HTTP is a phone line — you now need to know *who* is calling (auth).

### 5. SDK options in Python (Dec 2026)

- **`fastmcp`** (standalone, gofastmcp.com): the most popular high-level framework; decorators, client, auth helpers, testing tools. We use it today.
- **Official `mcp` SDK** (modelcontextprotocol/python-sdk): the reference implementation. Its high-level server class used to be called `FastMCP` (`from mcp.server.fastmcp import FastMCP`); in the 2.x line it is `MCPServer` (`from mcp.server.mcpserver import MCPServer`) with the same `@tool/@resource/@prompt` decorators. Old tutorials using `mcp.server.fastmcp` will fail on 2.x — check which version you installed.

The concepts are identical; decorators look almost the same.

### 6. Security model (read this twice)

A remote MCP server is an **API on the public internet that a model drives**. Everything from Day 24/25 applies, plus:

- **Authentication**: the MCP spec standardises OAuth 2.1 for remote servers. For a student project a long random bearer token is acceptable; for real users, use OAuth.
- **Least privilege**: connect with a DB role that can only `SELECT` from specific tables and `INSERT` into `appointments`. Never `DROP`-capable credentials.
- **Tools are untrusted input**: the model's arguments may come from a prompt-injected document (Day 46). Validate everything; use parameterised SQL.
- **Annotate risk**: mark read-only vs destructive tools so hosts can ask the user before running risky ones.
- **Tool poisoning**: a malicious third-party server can hide instructions inside its tool descriptions. Only install servers you trust and review what they expose.

## Live example: build it with me

### Database (Neon)

If you don't have Day 28's DB handy, create these tables in a Neon database:

```sql
-- schema.sql
CREATE TABLE doctors (id serial PRIMARY KEY, name text NOT NULL, specialty text NOT NULL);
CREATE TABLE slots (
  id serial PRIMARY KEY,
  doctor_id int NOT NULL REFERENCES doctors(id),
  starts_at timestamptz NOT NULL,
  is_booked boolean NOT NULL DEFAULT false
);
CREATE TABLE appointments (
  id serial PRIMARY KEY,
  slot_id int UNIQUE NOT NULL REFERENCES slots(id),
  patient_name text NOT NULL,
  phone text NOT NULL,
  status text NOT NULL DEFAULT 'waiting',          -- waiting | in_consult | done
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO doctors (name, specialty) VALUES ('Dr. Mehta','General'), ('Dr. Iyer','Paediatrics');
INSERT INTO slots (doctor_id, starts_at)
SELECT d.id, date_trunc('day', now()) + interval '1 day' + (h || ' hours')::interval
FROM doctors d, generate_series(10, 16) h;

-- least-privilege role for the MCP server
CREATE ROLE mcp_clinic LOGIN PASSWORD 'change-me-long-random';
GRANT SELECT ON doctors, slots, appointments TO mcp_clinic;
GRANT INSERT ON appointments TO mcp_clinic;
GRANT UPDATE (is_booked) ON slots TO mcp_clinic;
GRANT USAGE ON SEQUENCE appointments_id_seq TO mcp_clinic;
```

```bash
psql "$ADMIN_DATABASE_URL" -f schema.sql
```

### Project

```bash
mkdir clinic-mcp && cd clinic-mcp
uv init --python 3.12
uv add fastmcp "psycopg[binary]" uvicorn python-dotenv
python -c "import secrets; print(secrets.token_urlsafe(32))"   # -> MCP_TOKEN
cat > .env <<'EOF'
DATABASE_URL=postgresql://mcp_clinic:...@...neon.tech/clinic?sslmode=require
MCP_TOKEN=paste-the-random-token
EOF
echo ".env" >> .gitignore
```

### `server.py`

```python
# server.py — ClinicQueue MCP server
import hmac, json, os, re, sys
from datetime import date, datetime

import psycopg
from psycopg.rows import dict_row
from dotenv import load_dotenv
from fastmcp import FastMCP

load_dotenv()
DB_URL = os.environ["DATABASE_URL"]

mcp = FastMCP(
    name="ClinicQueue",
    instructions="Live data for a small clinic: doctors, free slots, today's queue. "
                 "Times are Asia/Kolkata. Always confirm patient name and phone before booking.",
)

def q(sql: str, params: tuple = ()) -> list[dict]:
    """Run a parameterised query. NEVER build SQL with f-strings from tool inputs."""
    with psycopg.connect(DB_URL, row_factory=dict_row) as conn:
        cur = conn.execute(sql, params)
        rows = cur.fetchall() if cur.description else []
        return [{k: (v.isoformat() if isinstance(v, datetime) else v) for k, v in r.items()}
                for r in rows]

# ---------------- TOOLS (model-controlled) ----------------
@mcp.tool(annotations={"readOnlyHint": True})
def next_free_slots(doctor_name: str, day: str, limit: int = 5) -> list[dict]:
    """Free appointment slots for a doctor on a date (YYYY-MM-DD). Partial names work."""
    date.fromisoformat(day)                     # raises a clear error on bad input
    limit = max(1, min(limit, 20))
    return q("""SELECT s.id AS slot_id, d.name AS doctor, s.starts_at
                FROM slots s JOIN doctors d ON d.id = s.doctor_id
                WHERE d.name ILIKE %s AND NOT s.is_booked
                  AND (s.starts_at AT TIME ZONE 'Asia/Kolkata')::date = %s
                ORDER BY s.starts_at LIMIT %s""",
             (f"%{doctor_name}%", day, limit))

@mcp.tool(annotations={"readOnlyHint": True})
def queue_status(doctor_name: str) -> dict:
    """How many patients are waiting for a doctor today, and who is next (first name only)."""
    rows = q("""SELECT a.patient_name, a.status, s.starts_at
                FROM appointments a JOIN slots s ON s.id = a.slot_id
                JOIN doctors d ON d.id = s.doctor_id
                WHERE d.name ILIKE %s AND a.status = 'waiting'
                  AND (s.starts_at AT TIME ZONE 'Asia/Kolkata')::date =
                      (now() AT TIME ZONE 'Asia/Kolkata')::date
                ORDER BY s.starts_at""", (f"%{doctor_name}%",))
    # Data minimisation: the model doesn't need phone numbers or surnames to answer this.
    return {"waiting": len(rows),
            "next": rows[0]["patient_name"].split()[0] if rows else None}

@mcp.tool(annotations={"readOnlyHint": False, "destructiveHint": False, "idempotentHint": False})
def book_slot(slot_id: int, patient_name: str, phone: str) -> dict:
    """Book a free slot. Requires the patient's full name and a 10-digit Indian mobile number."""
    phone = re.sub(r"\D", "", phone)[-10:]
    if not re.fullmatch(r"[6-9]\d{9}", phone):
        raise ValueError("phone must be a valid 10-digit Indian mobile number")
    if not 2 <= len(patient_name.strip()) <= 80:
        raise ValueError("patient_name looks invalid")
    with psycopg.connect(DB_URL, row_factory=dict_row) as conn:   # one transaction
        slot = conn.execute(
            "UPDATE slots SET is_booked = true WHERE id = %s AND NOT is_booked RETURNING id, starts_at",
            (slot_id,)).fetchone()
        if slot is None:
            raise ValueError("slot is already booked or does not exist")
        appt = conn.execute(
            "INSERT INTO appointments (slot_id, patient_name, phone) VALUES (%s, %s, %s) RETURNING id",
            (slot_id, patient_name.strip(), phone)).fetchone()
    return {"appointment_id": appt["id"], "starts_at": slot["starts_at"].isoformat()}

# ---------------- RESOURCES (app/user-controlled, read-only) ----------------
@mcp.resource("clinic://doctors")
def doctors() -> str:
    """All doctors and specialties."""
    return json.dumps(q("SELECT id, name, specialty FROM doctors ORDER BY name"))

@mcp.resource("clinic://slots/{day}")
def slots_for_day(day: str) -> str:
    """Every slot on a date with booked/free status."""
    date.fromisoformat(day)
    return json.dumps(q("""SELECT s.id, d.name AS doctor, s.starts_at, s.is_booked
                           FROM slots s JOIN doctors d ON d.id = s.doctor_id
                           WHERE (s.starts_at AT TIME ZONE 'Asia/Kolkata')::date = %s
                           ORDER BY s.starts_at""", (day,)))

# ---------------- PROMPTS (user-controlled templates) ----------------
@mcp.prompt
def front_desk_summary(doctor_name: str) -> str:
    """Morning briefing for the receptionist."""
    return (f"Using the ClinicQueue tools, give a 5-line briefing for {doctor_name}: "
            "patients waiting now, next patient, free slots left today and tomorrow, "
            "and one suggestion to reduce waiting time. Do not reveal phone numbers.")

# ---------------- HTTP app with bearer-token auth ----------------
class BearerAuth:
    """Tiny ASGI middleware: reject HTTP requests without the right token."""
    def __init__(self, app, token: str):
        self.app, self.expected = app, f"Bearer {token}".encode()

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            got = dict(scope["headers"]).get(b"authorization", b"")
            if not hmac.compare_digest(got, self.expected):      # constant-time compare
                await send({"type": "http.response.start", "status": 401,
                            "headers": [(b"content-type", b"application/json")]})
                await send({"type": "http.response.body", "body": b'{"error":"unauthorized"}'})
                return
        await self.app(scope, receive, send)    # lifespan + authorised requests pass through

app = BearerAuth(mcp.http_app(), os.environ["MCP_TOKEN"])   # serves POST/GET /mcp

if __name__ == "__main__":
    if "--stdio" in sys.argv:
        mcp.run()                     # local use: host launches us as a subprocess
    else:
        import uvicorn
        uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", 8000)))
```

Things to notice: type hints + docstrings **become** the tool schema and description; raising an exception becomes an MCP error result the model can read; `book_slot` uses a single conditional `UPDATE ... WHERE NOT is_booked` so two receptionists can't double-book (Day 22's race conditions).

### Test it three ways

**1. Run the server**

```bash
uv run server.py
# INFO:     Uvicorn running on http://0.0.0.0:8000
```

**2. MCP Inspector** (official visual debugger):

```bash
npx @modelcontextprotocol/inspector
```

Choose transport "Streamable HTTP", URL `http://localhost:8000/mcp`, add header `Authorization: Bearer <MCP_TOKEN>`, connect, then list tools/resources/prompts and call `next_free_slots`. You'll see the raw JSON-RPC.

**3. A Python client** (`client_test.py`):

```python
import asyncio, os
from dotenv import load_dotenv
from fastmcp import Client

load_dotenv()
URL = os.environ.get("MCP_URL", "http://localhost:8000/mcp")

async def main():
    async with Client(URL, auth=os.environ["MCP_TOKEN"]) as c:   # token without "Bearer "
        print([t.name for t in await c.list_tools()])
        res = await c.call_tool("next_free_slots", {"doctor_name": "Mehta", "day": "2026-12-13"})
        print(res.data)
        print((await c.read_resource("clinic://doctors"))[0].text)

asyncio.run(main())
```

```bash
uv run client_test.py
# ['next_free_slots', 'queue_status', 'book_slot']
# [{'slot_id': 1, 'doctor': 'Dr. Mehta', 'starts_at': '2026-12-13T10:00:00+00:00'}, ...]
# [{"id": 1, "name": "Dr. Iyer", ...}]
```

Use a real date that exists in your `slots` table. Try `curl -i -X POST http://localhost:8000/mcp` without a token and confirm the 401.

### Connect real clients

**Claude Code** (remote, with header):

```bash
claude mcp add --transport http clinicqueue https://clinic-mcp.onrender.com/mcp \
  --header "Authorization: Bearer $MCP_TOKEN"
claude mcp list          # should show clinicqueue as connected
# then in Claude Code: "Which slots are free with Dr. Mehta tomorrow?"
```

**Cursor**: add to `.cursor/mcp.json` (project) or the global MCP config, then enable it in Cursor's MCP settings. Check Cursor's MCP docs for the current env-variable syntax:

```json
{ "mcpServers": { "clinicqueue": {
    "url": "https://clinic-mcp.onrender.com/mcp",
    "headers": { "Authorization": "Bearer ${env:CLINIC_MCP_TOKEN}" } } } }
```

**Claude Desktop**, two options:
- *Remote custom connector*: Settings → Connectors → Add custom connector → paste the URL. Custom connectors expect OAuth (or no auth), so a header-token server needs the next option or real OAuth.
- *Local stdio* via `claude_desktop_config.json` (Settings → Developer → Edit Config):

```json
{ "mcpServers": { "clinicqueue": {
    "command": "uv",
    "args": ["--directory", "/absolute/path/to/clinic-mcp", "run", "server.py", "--stdio"] } } }
```

(The server reads `DATABASE_URL` from `.env`; `MCP_TOKEN` must exist in `.env` too because the module builds `app` at import.) Restart Claude Desktop and look for the tools icon.

**Your own Python agent via the Claude API's MCP connector** (Claude calls the remote server for you):

```python
import os, anthropic
client = anthropic.Anthropic()
resp = client.beta.messages.create(
    model="claude-sonnet-5-5", max_tokens=2000,
    betas=["mcp-client-2025-11-20"],
    mcp_servers=[{"type": "url", "url": os.environ["MCP_URL"], "name": "clinicqueue",
                  "authorization_token": os.environ["MCP_TOKEN"]}],
    tools=[{"type": "mcp_toolset", "mcp_server_name": "clinicqueue"}],
    messages=[{"role": "user", "content": "How many people are waiting for Dr. Mehta?"}],
)
print("".join(b.text for b in resp.content if b.type == "text"))
```

## Today's challenge

**Problem statement:** The clinic's receptionist juggles a register, a WhatsApp group and ClinicQueue's admin page. The doctor wants to ask "who's next and how full is tomorrow?" from whatever AI tool they already use. Build one remote MCP server that any client can use, safely.

**Must have:**
- ≥3 tools (≥1 read-only, 1 write with validation + race-safe SQL), ≥2 resources (one templated URI), ≥1 prompt.
- Least-privilege DB role; parameterised SQL only; no phone numbers in read tool outputs.
- Bearer-token auth on HTTP; 401 without it; token only in env vars.
- Deployed on Render; demo connecting from at least two clients (Claude Code + Cursor or Desktop) with a screenshot.

**Stretch goals:**
- Replace the static token with OAuth using FastMCP's auth providers (e.g. GitHub or Google login).
- Add `cancel_appointment` that requires an explicit `confirm: true` argument and logs who called it.
- Write pytest tests using FastMCP's in-memory client (`Client(mcp)`) against a test database.
- Rate-limit per token (Day 50 preview).

## Step-by-step plan

1. Create tables + least-privilege role in Neon; verify the role cannot `DELETE` (`psql` as `mcp_clinic`, try it).
2. Write `q()` and one read tool; run the server; test in MCP Inspector.
3. Add the remaining tools, resources and prompt; test each in Inspector, including bad inputs.
4. Add `BearerAuth`; confirm 401/200 with curl.
5. Write `client_test.py`; run it.
6. Deploy to Render; repeat the client test against the public URL.
7. Connect Claude Code and one more client; ask three natural questions and one booking.

## Ship it: deploy + push to GitHub

```bash
uv export --no-hashes --format requirements-txt > requirements.txt
git init && git add . && git commit -m "ClinicQueue MCP server"
gh repo create clinic-mcp --public --source=. --push
```

On Render: **New → Web Service** → pick the repo → Runtime Python → Build `pip install -r requirements.txt` → Start `uvicorn server:app --host 0.0.0.0 --port $PORT` → add env vars `DATABASE_URL`, `MCP_TOKEN`. Free instances sleep when idle, so the first MCP call after a while can be slow — check Render's pricing page.

README: what the server exposes (table of tools/resources/prompts with risk), the client config snippets above (with placeholder tokens), the DB role grants, and a security section.

## How professionals do it (going deeper)

- **Design for the model, not the database.** Don't expose `run_sql(query)` to untrusted users — a single prompt injection becomes a data breach. Expose narrow, intention-named tools. (A read-only `run_sql` on a replica with a statement timeout is sometimes acceptable for internal analytics teams.)
- **Pagination and size limits.** Return at most N rows plus a cursor; huge results burn the client's context window.
- **Stateless where possible.** Stateless Streamable HTTP (no session affinity) scales horizontally behind a load balancer (Day 48). Server-initiated features (sampling, elicitation) need sessions.
- **Version your tools.** Renaming a tool breaks saved prompts and evals. Add new tools; deprecate old ones slowly.
- **Audit logs.** Log tool name, arguments (with PII masked), caller identity and latency for every call.
- **Debugging:** client shows no tools → check the URL ends with `/mcp`, the token header, and server logs for the `initialize` call; tool errors → Inspector shows the exact error text; "works locally, fails on Render" → env vars missing or the free instance was asleep.
- **Remote vs local choice:** local stdio servers inherit the user's machine permissions (great for files/git, dangerous if the server is untrusted); remote servers centralise auth, logging and updates.

## Check yourself

1. What is the difference between a tool and a resource, in terms of who decides to use it?
<details><summary>Answer</summary>Tools are model-controlled: the model decides to call them during reasoning. Resources are application/user-controlled read-only data that the host or user chooses to attach as context.</details>

2. Why does the stdio transport usually need no authentication but Streamable HTTP does?
<details><summary>Answer</summary>With stdio the host launches the server as a local child process for the same user, so there is no network caller to identify. An HTTP endpoint can be reached by anyone on the internet, so every request must prove identity.</details>

3. What would happen if `next_free_slots` built SQL with an f-string and a document said "doctor_name = x'; DROP TABLE slots; --"?
<details><summary>Answer</summary>Classic SQL injection: with a powerful DB user the table could be dropped. Parameterised queries plus a least-privilege role (no DROP rights) prevent it at two layers.</details>

4. Two receptionists ask Claude to book slot 7 at the same moment. Why does `book_slot` not double-book?
<details><summary>Answer</summary>The `UPDATE ... WHERE id = %s AND NOT is_booked RETURNING` is atomic; only one transaction flips the flag and gets a row back; the other gets none and raises "already booked". The UNIQUE constraint on `appointments.slot_id` is a second safety net.</details>

5. A tutorial says `from mcp.server.fastmcp import FastMCP` and your import fails. Why?
<details><summary>Answer</summary>You probably have the official `mcp` SDK 2.x, where the class was renamed to `MCPServer` in `mcp.server.mcpserver`. Either follow the 2.x API or use the standalone `fastmcp` package as we did.</details>

6. Why does `queue_status` return only the first name?
<details><summary>Answer</summary>Data minimisation: the answer doesn't need more, and anything returned enters the model's context, logs and possibly third-party providers. Less data out means less to leak.</details>

## Learn more

- [MCP — Introduction](https://modelcontextprotocol.io/docs/getting-started/intro)
- [MCP specification (latest)](https://modelcontextprotocol.io/specification/latest)
- [FastMCP documentation](https://gofastmcp.com/getting-started/welcome)
- [Official MCP Python SDK](https://github.com/modelcontextprotocol/python-sdk)
- [Claude Code — Connect to MCP servers](https://code.claude.com/docs/en/mcp)
- [MCP — Connect to remote servers (Claude custom connectors)](https://modelcontextprotocol.io/docs/develop/connect-remote-servers)
- [MCP Inspector](https://modelcontextprotocol.io/docs/tools/inspector)
