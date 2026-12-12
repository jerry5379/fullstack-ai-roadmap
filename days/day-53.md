# Day 53 — System design 6: monolith vs microservices, event-driven design, message brokers

> **Goal:** understand when to split a system and when not to, then split ClinicQueue's notifications into an event-driven service using Redis Streams consumer groups and the transactional outbox pattern, so a booking never gets lost and an SMS outage never blocks a booking. · **Time:** ~5 hours · **You will ship:** `clinicqueue-events` (booking API + outbox relay + notification and analytics consumers) on Render, with a crash-and-recover demo in the README.

## Why this matters in the real world

When you place a Swiggy order, one click kicks off many things: the restaurant tablet rings, a delivery partner is searched for, you get a push notification, the payment is captured, loyalty points are updated, analytics dashboards tick up, and fraud checks run. If the order service *called* each of those one by one, a slow loyalty service would make your checkout slow, and a crashed analytics service would make checkout *fail*.

Instead, the order service announces a fact, *"order 123 was placed"*, as an **event** on a log (Kafka, in Swiggy's and most big Indian tech companies' case). Every interested team subscribes and reacts at its own pace. Flipkart, Zomato, PhonePe, Ola, and Hotstar all run on this kind of event backbone. UPI itself is event-heavy: debit, credit, and notification messages flow between banks and NPCI asynchronously, with reconciliation for anything that didn't line up.

But Amazon Prime Video famously moved one monitoring service *back* from distributed microservices to a monolith and cut its cost by 90%. Splitting is a tool with a real price, not a goal.

## Concepts, explained simply

### Monolith, modular monolith, microservices

- **Monolith:** one codebase, one deployable, usually one database. Like a small restaurant where one kitchen does everything. Fast to build, easy to debug (one stack trace), with transactions across everything for free.
- **Modular monolith:** still one deployable, but with strict internal boundaries (a `bookings` module that other modules may only use through its public functions, with no reaching into its tables). This is the right default for most teams, including most startups.
- **Microservices:** many small services, each owning its data and deployed independently. Like a food court, where each stall has its own staff, menu, and hours.

| | Monolith | Microservices |
|---|---|---|
| Deploy | One unit; a bug in one feature can block every release | Independent per team |
| Scaling | Scale everything together | Scale hot parts separately |
| Failure | One process; a memory leak takes everything down | Isolated, *if* designed well |
| Data | One DB, ACID transactions everywhere | DB per service; no cross-service transactions |
| Debugging | One log, one stack trace | Distributed tracing required |
| Team size it suits | 1–30 engineers | Many teams that need autonomy |

**The engineer's version:** microservices solve an *organisational* problem: many teams stepping on each other in one codebase. If you don't have that problem, you mostly get the costs: network calls that fail, distributed transactions, versioned contracts, and ten times the infrastructure. Split along *business capabilities* (bookings, payments, notifications), where the data naturally separates, not along technical layers.

### Synchronous calls vs events

**Synchronous (request/response):** the booking service calls `POST /send-sms` and waits. Simple, but the booking's latency and availability now include the SMS service's. If each of 5 dependencies is 99.9% available, the chain is about 99.5% available, because availability multiplies.

**Asynchronous (events):** the booking service writes a fact, `booking.created`, to a durable log and returns. Consumers process it when they can.

Analogy: a phone call vs a school notice board. With a phone call, both people must be free at the same time. A notice on the board can be read by any number of people, whenever they come by, and the person who pinned it doesn't wait.

```mermaid
flowchart LR
  API[Booking API] -->|1 tx: booking + outbox row| DB[(DB)]
  DB --> RELAY[Outbox relay]
  RELAY -->|XADD booking.created| S[[Redis Stream: clinic.events]]
  S -->|group: notifications| N1[notifier-1]
  S -->|group: notifications| N2[notifier-2]
  S -->|group: analytics| A1[analytics-1]
  N1 & N2 -->|after 3 failures| DLQ[[clinic.events.dlq]]
```

### Events, commands, and contracts

- A **command** asks for something to happen: `SendSms`. It has one intended handler.
- An **event** states something already happened: `booking.created`. It has zero or more subscribers. The publisher doesn't know or care who listens.
- Events are a **public contract.** Include `event_id`, `type`, `version`, `occurred_at`, and a payload. Add fields compatibly. Never repurpose a field. Use a schema registry (Avro, Protobuf, JSON Schema) at scale.

### Choreography vs orchestration (sagas)

Without cross-service transactions, a multi-step business process (book slot → take payment → confirm) becomes a **saga**: a sequence of local transactions with *compensating actions* if a later step fails (refund the payment, release the slot).

- **Choreography:** each service reacts to events and emits new ones. There's no central brain, so it's loosely coupled, but the overall flow is hard to see.
- **Orchestration:** one coordinator (a workflow engine like Temporal or Inngest, or your own state machine) tells each service what to do. It's easier to understand and monitor. Prefer it for flows with more than about 3 steps.

### Message brokers: which one?

| | Redis Streams | RabbitMQ | Apache Kafka |
|---|---|---|---|
| Model | Append-only log + consumer groups | Queues + exchanges (routing) | Partitioned, replicated log |
| Retention | Until trimmed (in RAM) | Until consumed | Days or forever (disk) |
| Replay old events | Yes (by ID) | Not really (streams plugin aside) | Yes, a core feature |
| Throughput | High, single node | High | Very high, horizontally scalable |
| Ordering | Per stream | Per queue | Per partition |
| Ops burden | Low (you likely run Redis already) | Medium | High (or use a managed service) |
| Use when | Small or medium systems, you already have Redis | Task routing, complex routing rules | Company-wide event backbone, analytics, CDC |

We use **Redis Streams** today because you already run Redis, it works the same locally and on managed services, and its concepts (log, consumer groups, acknowledgement, pending entries, claiming) map one-to-one onto Kafka's.

### The dual-write problem and the outbox pattern

The naive code is:
```python
db.insert(booking); db.commit()
broker.publish("booking.created")   # what if the process crashes right here?
```
If it crashes between the two lines, the booking exists but no event is ever sent, so the patient never gets an SMS. Swap the order and you can publish an event for a booking that then fails to commit. You **cannot atomically write to two different systems.**

**Transactional outbox:** write the booking *and* an `outbox` row in the **same database transaction**. Either both are committed or neither is. A separate **relay** process reads unpublished outbox rows, publishes them, and marks them published. If the relay crashes after publishing and before marking, the event is published twice. That's acceptable because consumers are **idempotent** (they dedupe on `event_id`). Outbox + idempotent consumers give you *effectively-once* processing.

At scale, instead of polling, a **CDC** tool (Debezium) tails the database's WAL and streams outbox rows to Kafka.

### Consumer groups, acks, and redelivery

- A **consumer group** is a team of workers sharing one stream. Each message goes to *one* worker in the group, which spreads the load. Different groups each get *every* message, which is fan-out: notifications and analytics both see every booking.
- A worker must **ACK** a message after processing it. Until then, the message stays in the group's **Pending Entries List (PEL)**.
- If a worker dies holding messages, another worker **claims** them after an idle timeout (`XAUTOCLAIM`). That's at-least-once delivery again, so consumers must be idempotent.
- A message that keeps failing (check its delivery count) is moved to a **dead-letter stream**.

## Live example: build it with me

```bash
mkdir clinicqueue-events && cd clinicqueue-events
uv init --python 3.12 && uv add fastapi "uvicorn[standard]" redis
docker run -d --name redis -p 6379:6379 redis:8-alpine
```

We use SQLite for the booking DB so the example needs nothing else. The pattern is identical with Postgres, where you'd use `SELECT ... FOR UPDATE SKIP LOCKED` to run several relays safely.

```python
# common.py — shared settings
import os
import sqlite3

from redis import Redis

STREAM = "clinic.events"          # the event log
DLQ_STREAM = "clinic.events.dlq"  # events that failed too many times
DB_PATH = os.environ.get("DB_PATH", "clinic.db")
redis = Redis.from_url(os.environ.get("REDIS_URL", "redis://localhost:6379/0"), decode_responses=True)


def db() -> sqlite3.Connection:
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")  # lets the relay read while the API writes
    con.executescript("""
    CREATE TABLE IF NOT EXISTS bookings(
        id TEXT PRIMARY KEY, patient TEXT, phone TEXT, doctor TEXT, slot TEXT, created_at TEXT);
    CREATE TABLE IF NOT EXISTS outbox(
        seq INTEGER PRIMARY KEY AUTOINCREMENT,   -- order of events
        event_id TEXT UNIQUE NOT NULL,           -- consumers dedupe on this
        type TEXT NOT NULL, payload TEXT NOT NULL,
        created_at TEXT NOT NULL, published_at TEXT);
    """)
    return con
```

```python
# booking_api.py — the ClinicQueue core: owns bookings, knows NOTHING about SMS or analytics
import json
import uuid
from datetime import datetime, timezone

from fastapi import FastAPI
from pydantic import BaseModel, Field

from common import db

app = FastAPI(title="ClinicQueue bookings")


class BookingIn(BaseModel):
    patient: str = Field(min_length=1, max_length=80)
    phone: str = Field(pattern=r"^\+91\d{10}$")
    doctor: str
    slot: str


@app.post("/bookings", status_code=201)
def create_booking(b: BookingIn):
    now = datetime.now(timezone.utc).isoformat()
    booking_id = str(uuid.uuid4())
    event = {"event_id": str(uuid.uuid4()), "type": "booking.created", "version": 1,
             "occurred_at": now, "data": {"booking_id": booking_id, **b.model_dump()}}
    con = db()
    with con:  # ONE transaction: both rows commit, or neither does
        con.execute("INSERT INTO bookings VALUES (?,?,?,?,?,?)",
                    (booking_id, b.patient, b.phone, b.doctor, b.slot, now))
        con.execute("INSERT INTO outbox(event_id, type, payload, created_at) VALUES (?,?,?,?)",
                    (event["event_id"], event["type"], json.dumps(event), now))
    con.close()
    return {"booking_id": booking_id}  # fast, and can't fail because the SMS gateway is down
```

```python
# relay.py — moves committed outbox rows into the Redis stream (at-least-once)
import time
from datetime import datetime, timezone

from common import STREAM, db, redis


def relay_once(batch: int = 100) -> int:
    con = db()
    rows = con.execute("SELECT seq, event_id, type, payload FROM outbox "
                       "WHERE published_at IS NULL ORDER BY seq LIMIT ?", (batch,)).fetchall()
    for row in rows:
        # A crash right after XADD and before the UPDATE sends this event twice.
        # That's fine: consumers dedupe on event_id.
        redis.xadd(STREAM, {"event_id": row["event_id"], "type": row["type"],
                            "payload": row["payload"]}, maxlen=100_000, approximate=True)
        with con:
            con.execute("UPDATE outbox SET published_at=? WHERE seq=?",
                        (datetime.now(timezone.utc).isoformat(), row["seq"]))
    con.close()
    return len(rows)


if __name__ == "__main__":
    print("relay running; Ctrl+C to stop")
    while True:
        if relay_once() == 0:
            time.sleep(0.2)  # idle: poll gently (Postgres: LISTEN/NOTIFY or CDC instead)
```

```python
# consumer.py — run: python consumer.py <group> <consumer-name> [fail_rate]
import json
import random
import sys

from redis.exceptions import ResponseError

from common import DLQ_STREAM, STREAM, redis

GROUP, NAME = sys.argv[1], sys.argv[2]
FAIL_RATE = float(sys.argv[3]) if len(sys.argv) > 3 else 0.0
MAX_DELIVERIES = 3


def ensure_group() -> None:
    try:  # id="0": a brand-new group starts from the beginning of the stream
        redis.xgroup_create(STREAM, GROUP, id="0", mkstream=True)
    except ResponseError as e:
        if "BUSYGROUP" not in str(e):  # "group already exists" is fine
            raise


def handle(event: dict) -> None:
    d = event["data"]
    if GROUP == "notifications":
        if random.random() < FAIL_RATE:
            raise TimeoutError("SMS gateway timeout")
        print(f"[{NAME}] SMS to {d['phone']}: Hi {d['patient']}, booked with {d['doctor']} at {d['slot']}")
    elif GROUP == "analytics":
        redis.hincrby("stats:bookings_per_doctor", d["doctor"], 1)
        print(f"[{NAME}] counted booking for {d['doctor']}")


def process(msg_id: str, fields: dict) -> None:
    event = json.loads(fields["payload"])
    # Idempotency: remember processed event ids per group for 7 days, so redeliveries are no-ops.
    # (Strictly, "do the work" and "mark done" should be atomic; with a DB-backed consumer,
    #  write the result and the processed id in one transaction.)
    done_key = f"processed:{GROUP}:{event['event_id']}"
    if redis.exists(done_key):
        redis.xack(STREAM, GROUP, msg_id)
        return
    try:
        handle(event)
    except Exception as exc:
        info = redis.xpending_range(STREAM, GROUP, min=msg_id, max=msg_id, count=1)
        deliveries = info[0]["times_delivered"] if info else 1
        print(f"[{NAME}] failed {msg_id} (delivery {deliveries}): {exc}")
        if deliveries >= MAX_DELIVERIES:  # poison message: park it, stop retrying
            redis.xadd(DLQ_STREAM, {**fields, "group": GROUP, "error": repr(exc)})
            redis.xack(STREAM, GROUP, msg_id)
        return  # NOT acked: stays pending and gets reclaimed after the idle timeout
    redis.set(done_key, 1, ex=7 * 86_400)
    redis.xack(STREAM, GROUP, msg_id)  # "done": remove it from this group's pending list


def entries(resp) -> list:
    """Flatten an XREADGROUP reply into [(id, fields), ...] for either Redis protocol."""
    if not resp:
        return []
    if isinstance(resp, dict):  # RESP3: {stream: [[(id, fields), ...]]}
        return [m for wrapped in resp.values() for msgs in wrapped for m in msgs]
    return [m for _stream, msgs in resp for m in msgs]  # RESP2: [[stream, [(id, fields), ...]]]


def run_once(block_ms: int = 2000) -> None:
    # 1) take over messages that some consumer left pending for > 5 s (it crashed or failed)
    _, claimed, *_ = redis.xautoclaim(STREAM, GROUP, NAME, min_idle_time=5000,
                                      start_id="0-0", count=10)
    for msg_id, fields in claimed:
        if fields:  # entries already trimmed from the stream come back empty
            process(msg_id, fields)
    # 2) read new messages: ">" means "never delivered to anyone in this group"
    resp = redis.xreadgroup(GROUP, NAME, {STREAM: ">"}, count=10, block=block_ms)
    for msg_id, fields in entries(resp):
        process(msg_id, fields)


if __name__ == "__main__":
    ensure_group()
    print(f"consumer {NAME} in group {GROUP} (fail_rate={FAIL_RATE})")
    while True:
        run_once()
```

### Run the whole system (5 terminals, or use `tmux`)

```bash
uv run uvicorn booking_api:app --port 8000          # T1: booking API
uv run relay.py                                      # T2: outbox relay
uv run consumer.py notifications sms-1 0.3           # T3: notifier, 30% simulated SMS failures
uv run consumer.py notifications sms-2               # T4: a second notifier in the SAME group
uv run consumer.py analytics stats-1                 # T5: a different group: sees EVERY event
```

```bash
for i in $(seq 1 10); do
  curl -s -X POST localhost:8000/bookings -H 'content-type: application/json' \
    -d "{\"patient\":\"Patient $i\",\"phone\":\"+9198765432$(printf %02d $i)\",\"doctor\":\"Dr. Rao\",\"slot\":\"10:$((i*5))\"}"
done
```

What to watch:
- T3 and T4 **split** the 10 SMS between them (same group = load sharing). T5 counts **all** 10 (different group = fan-out).
- T3's failures are not acked. A few seconds later, `XAUTOCLAIM` hands them to whichever notifier asks next, and they succeed.
- A message that fails 3 times lands in the DLQ: `docker exec redis redis-cli XRANGE clinic.events.dlq - +`.

### The crash drills (the real point of the day)

```bash
# Drill 1: SMS service completely down. Stop T3 and T4 and book 5 patients.
#   Bookings still return 201 in milliseconds. Events wait in the stream.
docker exec redis redis-cli XINFO GROUPS clinic.events     # 'lag' for notifications grows
#   Restart a notifier: it catches up, and every patient gets exactly one SMS.

# Drill 2: Redis down. docker stop redis; book 3 patients -> still 201 (only the DB is touched).
sqlite3 clinic.db "SELECT count(*) FROM outbox WHERE published_at IS NULL"   # 3 waiting
#   The relay logs connection errors (wrap its loop in try/except + sleep for production).
docker start redis   # restart the relay -> the 3 events flow out. Nothing lost.

# Drill 3: duplicates. Re-publish everything:
sqlite3 clinic.db "UPDATE outbox SET published_at = NULL"
#   The relay re-sends every event; consumers print nothing new: event_id dedupe works.
docker exec redis redis-cli HGETALL stats:bookings_per_doctor   # count unchanged
```

## Today's challenge

**Problem statement:** ClinicQueue sends a booking SMS inside the booking request. Last Monday the SMS provider had a 20-minute outage. Bookings timed out, patients retried and some got double-booked, and the clinic's front desk was flooded. The owner also wants a WhatsApp reminder and a daily stats email, and doesn't want each new feature to risk the booking flow again.

**Must have:**
- The booking API writes bookings + outbox events in one transaction and never calls SMS directly.
- A relay that survives Redis outages (retry with backoff) and publishes in order.
- At least two consumer groups (notifications, analytics), with ack, reclaim, delivery-count DLQ, and event_id dedupe.
- All three crash drills run, with their output in the README.
- A short design note: which parts of ClinicQueue you would keep in the monolith and why.

**Stretch goals:**
- Swap SQLite for Postgres and run two relays safely with `FOR UPDATE SKIP LOCKED`.
- A `reminder` consumer that schedules a WhatsApp reminder 1 hour before the slot (combine with Day 51's queue).
- Re-implement the consumer against RabbitMQ (`pika`) or Kafka (Redpanda in Docker + `aiokafka`) and compare.
- Add OpenTelemetry trace context to event fields so one trace spans API → relay → consumer.

## Step-by-step plan

1. Run Redis, create the four files, and start the API and relay. Book once and inspect the event with `XRANGE clinic.events - +`.
2. Start one notifier and confirm the SMS print and `XPENDING clinic.events notifications` dropping to 0.
3. Add the second notifier and the analytics group. Observe load-sharing vs fan-out.
4. Turn on `fail_rate` and watch reclaim and the DLQ.
5. Run the three crash drills, saving terminal output.
6. Harden the relay loop (try/except, exponential backoff) and add a `/health` that reports outbox backlog and stream lag.
7. Deploy and document.

## Ship it: deploy + push to GitHub

```bash
printf ".venv/\n*.db\n.env\n" > .gitignore
git init && git add . && git commit -m "ClinicQueue events: outbox + Redis Streams consumer groups"
gh repo create clinicqueue-events --public --source=. --push
```

On Render, the API is a Web Service (`uv run uvicorn booking_api:app --host 0.0.0.0 --port $PORT`), and the relay and each consumer are Background Workers (`uv run relay.py`, `uv run consumer.py notifications sms-1`). All of them get `REDIS_URL` from the dashboard. SQLite is per-machine, so on Render the API and relay must share a real database: switch `common.db()` to Postgres (Neon) via `DATABASE_URL` for the deployed version. Check Render's pricing page for worker availability. The README should include the architecture diagram, the event schema, the delivery guarantees in one paragraph, and the three drill outputs.

## How professionals do it (going deeper)

- **Start with a modular monolith,** extract a service only when you have a clear reason: a different scaling profile (GPU OCR), a different team, a different release cadence, or isolation of a risky dependency (like SMS today).
- **Each service owns its data.** Shared databases between services recreate a monolith with network calls added. Other services get data through APIs or events (and keep their own read copies, which is a form of CQRS).
- **Ordering:** brokers guarantee order only within a partition or stream. Partition by entity id (`booking_id`) so all events for one booking stay in order. Design consumers to tolerate out-of-order events (use versions or timestamps and ignore stale ones).
- **Retention and replay:** Kafka keeps events for days or forever, so a new service can replay history to build its state. That's event sourcing's superpower, and also why schemas must evolve compatibly.
- **Observability:** consumer lag (Kafka) or pending count/lag (Redis `XINFO GROUPS`) is the key metric. Alert when it grows. Trace IDs must flow through events.
- **Common mistakes:** dual writes without an outbox; non-idempotent consumers; acking *before* processing (that's at-most-once, and messages are lost on a crash); giant events containing whole database rows; using events for request/response ("ask and wait for a reply event") where a plain API call is simpler; a "distributed monolith" where every service must be deployed together.

## Check yourself

1. Why can't the booking API just `commit()` and then `XADD`, with a try/except around the XADD?
<details><summary>Answer</summary>The process can crash (deploy, OOM, power loss) between the commit and the XADD. No except block runs, and the event is lost forever. The outbox makes the event part of the same atomic DB transaction, and the relay retries until it's published.</details>

2. Two notifiers are in the group `notifications` and one worker is in `analytics`. 10 events arrive. How many does each process?
<details><summary>Answer</summary>The two notifiers split the 10 between them (for example 5 and 5, or 6 and 4), because each message goes to one member of a group. The analytics worker gets all 10, because each group independently receives every message.</details>

3. A notifier sends an SMS and then crashes before `XACK`. What happens, and how do you avoid a second SMS?
<details><summary>Answer</summary>The message stays in the PEL, and after the idle time another consumer claims it with XAUTOCLAIM and processes it again (at-least-once delivery). To avoid a duplicate SMS, record the event_id as processed (and use the SMS provider's idempotency key) before or atomically with sending, and check that record before sending.</details>

4. What would happen if consumers acked messages *before* processing them?
<details><summary>Answer</summary>A crash during processing would lose the message, because it was already acknowledged and won't be redelivered. That's at-most-once delivery, which is wrong for SMS confirmations and fine only for things like low-value metrics.</details>

5. Your team has 4 engineers and one product. A senior suggests 12 microservices. What do you argue?
<details><summary>Answer</summary>A modular monolith with clear boundaries, plus asynchronous processing (queues/events) for slow or unreliable side effects. Twelve services would multiply deployments, network failure modes, data consistency problems, and infrastructure cost without solving a team-coordination problem the team doesn't have. Extract services later along proven boundaries.</details>

6. Why does each event carry `version`, and what's a safe change to the `booking.created` schema?
<details><summary>Answer</summary>Consumers deployed at different times must be able to parse old and new events. Adding an optional field is safe. Removing, renaming, or changing the meaning or type of a field is breaking and needs a new version (`booking.created` v2) published alongside v1 until all consumers migrate.</details>

## Learn more

- [Redis docs: Streams](https://redis.io/docs/latest/develop/data-types/streams/), including consumer groups, XAUTOCLAIM, and the PEL
- [microservices.io: Transactional outbox pattern](https://microservices.io/patterns/data/transactional-outbox.html) and [Saga](https://microservices.io/patterns/data/saga.html)
- [Martin Fowler: MonolithFirst](https://martinfowler.com/bliki/MonolithFirst.html) and [What do you mean by "Event-Driven"?](https://martinfowler.com/articles/201701-event-driven.html)
- [Apache Kafka documentation: introduction and design](https://kafka.apache.org/documentation/)
- [Designing Data-Intensive Applications](https://dataintensive.net/), the chapter on stream processing
- [ByteByteGo blog](https://blog.bytebytego.com/): message queues and event-driven architecture explained visually
