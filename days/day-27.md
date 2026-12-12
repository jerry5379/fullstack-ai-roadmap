# Day 27 — Payments + webhooks (Razorpay test mode), idempotency

> **Goal:** take money correctly: create orders on the server, verify signatures, handle webhooks that arrive late, twice, or out of order, and never charge or confirm twice. · **Time:** ~5 hours · **You will ship:** a ₹50 booking-fee flow for clinic appointments on Render (API) + Vercel (page), in Razorpay test mode

## Why this matters in the real world
Every Indian product that takes money — BookMyShow, Practo, Urban Company, your college fee portal — sits on a payment
gateway like Razorpay, Cashfree, PayU or Stripe. Payments are where small bugs become real losses: a booking confirmed
without payment (revenue lost), a payment taken without a booking (angry patient, refund, support ticket), or the classic
"user clicked Pay twice on a slow network and got charged twice". The tools to prevent all of these — **server-side
amounts, signature verification, webhooks, and idempotency** — are also general distributed-systems ideas you will reuse
for every integration with an outside system (Day 50 revisits idempotency at API scale).

## Concepts, explained simply

### 1. Who's who in a payment
Analogy: buying a train ticket through a travel agent. You (customer) pay the agent (gateway); the agent talks to the
bank and railways (card networks, UPI/NPCI, banks), and later deposits the money to the travel company (merchant = you, the developer's clinic).

The engineer's version: your server creates an **Order** with the gateway (amount, currency, receipt). The browser opens
the gateway's **Checkout** with that order id; the customer pays via UPI/card/netbanking. The gateway tells you the result
two ways: a **client-side callback** (fast, but runs on the user's device — untrusted) and a **webhook** (server-to-server
HTTP POST — authoritative). Money moves: authorized → captured → settled to your bank days later.

### 2. Never trust the browser with amounts
If the browser says "charge ₹50", an attacker edits it to "₹1". The **server** decides the amount from its own database
(the fee for this clinic/slot) and creates the order. The browser only ever sees an order id.

### 3. Signatures: proof a message really came from Razorpay
Analogy: a wax seal that only Razorpay and you can make, because only you two know the secret recipe.

The engineer's version: **HMAC-SHA256**. Razorpay computes `HMAC(secret, message)` and sends it. You recompute with your
copy of the secret and compare with a **constant-time** comparison. Anyone can send your webhook URL a fake
"payment.captured" — only a correct HMAC proves it's genuine.
- Checkout success: `signature = HMAC_SHA256(key_secret, order_id + "|" + payment_id)`.
- Webhook: header `X-Razorpay-Signature = HMAC_SHA256(webhook_secret, raw_request_body)`. Must be the **raw bytes** — parsing JSON and re-serializing changes spacing and breaks the signature.

### 4. Webhooks: "don't call us, we'll call you"
The user might close the tab right after paying; the client callback never reaches you. The webhook still will. Facts about webhooks
you must design for:
- They can arrive **more than once** (retries if you didn't reply 2xx fast enough).
- They can arrive **out of order** (`payment.failed` for attempt 1 after `order.paid` for attempt 2).
- They can arrive **late** (minutes).
- Your endpoint must respond quickly (do heavy work in the background).

### 5. Idempotency: doing it twice = doing it once
Analogy: a lift button. Pressing it 5 times doesn't call 5 lifts.

The engineer's version: an operation is idempotent if repeating it has no extra effect. We get it with **unique keys stored in the DB**:
- Webhooks: store `x-razorpay-event-id` in a table with a `UNIQUE` constraint. If insert fails → already processed → reply 200 and stop.
- Order creation: the client sends an `Idempotency-Key` (a UUID per click of "Pay"). Same key again → return the same order instead of making a new one.
- State changes guarded by the current state: `UPDATE bookings SET status='paid' WHERE id=:id AND status='pending'`. Second time, 0 rows change.

```mermaid
stateDiagram-v2
    [*] --> pending: booking created + Razorpay order
    pending --> paid: verified order.paid / payment.captured
    pending --> expired: 15 min, no payment (release slot)
    paid --> refunded: refund processed
    expired --> paid: late payment arrives → auto-refund or honour (business decision!)
```

### 6. The full flow
```mermaid
sequenceDiagram
    participant B as Browser
    participant S as Your server
    participant R as Razorpay
    B->>S: POST /bookings (slot_id, Idempotency-Key)
    S->>S: lock slot, compute fee from DB, create booking (pending)
    S->>R: create order (amount in paise, receipt=booking_id, notes)
    R-->>S: order_id
    S-->>B: {order_id, key_id, amount}
    B->>R: Checkout (UPI/card)
    R-->>B: handler(payment_id, order_id, signature)
    B->>S: POST /payments/verify
    S->>S: verify HMAC → mark paid (if pending)
    R->>S: webhook order.paid (X-Razorpay-Signature, x-razorpay-event-id)
    S->>S: verify HMAC on raw body, dedupe event id, mark paid (no-op if already)
    S-->>R: 200 OK
```

## Live example: build it with me
1. Sign up at razorpay.com, switch the dashboard to **Test Mode**, generate test API keys (Key Id starts `rzp_test_`).
2. Webhooks need a public URL. Locally, tunnel with `cloudflared tunnel --url http://localhost:8000` (or ngrok). In
   Dashboard → Webhooks, add `https://<tunnel>/webhooks/razorpay`, set a webhook secret, select `order.paid`, `payment.captured`, `payment.failed`.

```bash
mkdir clinic-pay && cd clinic-pay && uv init --python 3.12
uv add "fastapi[standard]" razorpay python-dotenv "sqlalchemy>=2.0"
```
`.env` (never commit):
```
RAZORPAY_KEY_ID=rzp_test_xxxxxxxx
RAZORPAY_KEY_SECRET=xxxxxxxx
RAZORPAY_WEBHOOK_SECRET=a-long-random-string-you-chose
DATABASE_URL=sqlite:///./clinic.db
```

### `main.py`
```python
import hmac, hashlib, json, os, uuid
from datetime import datetime, UTC
from typing import Annotated
from dotenv import load_dotenv
load_dotenv()

import razorpay
from razorpay.errors import SignatureVerificationError
from fastapi import FastAPI, Header, HTTPException, Request, BackgroundTasks
from fastapi.responses import HTMLResponse
from pydantic import BaseModel
from sqlalchemy import create_engine, String, Integer, DateTime, UniqueConstraint, update, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, Session

KEY_ID = os.environ["RAZORPAY_KEY_ID"]
KEY_SECRET = os.environ["RAZORPAY_KEY_SECRET"]
WEBHOOK_SECRET = os.environ["RAZORPAY_WEBHOOK_SECRET"]
client = razorpay.Client(auth=(KEY_ID, KEY_SECRET))
engine = create_engine(os.environ["DATABASE_URL"])

class Base(DeclarativeBase): ...

class Booking(Base):
    __tablename__ = "bookings"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    slot_id: Mapped[str] = mapped_column(String(50), unique=True)     # one booking per slot
    patient_name: Mapped[str] = mapped_column(String(100))
    amount_paise: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(20), default="pending")
    razorpay_order_id: Mapped[str | None] = mapped_column(String(40), unique=True)
    razorpay_payment_id: Mapped[str | None] = mapped_column(String(40))
    idempotency_key: Mapped[str] = mapped_column(String(64), unique=True)

class ProcessedEvent(Base):
    __tablename__ = "processed_events"
    event_id: Mapped[str] = mapped_column(String(64), primary_key=True)  # PK = UNIQUE = dedupe
    received_at: Mapped[datetime] = mapped_column(DateTime, default=lambda: datetime.now(UTC))

Base.metadata.create_all(engine)    # Alembic in a real project (Day 23)
app = FastAPI(title="ClinicPay")
BOOKING_FEE_PAISE = 50_00           # ₹50 — amounts are integers in the smallest unit (paise)

class BookingIn(BaseModel):
    slot_id: str
    patient_name: str

@app.post("/bookings")
def create_booking(body: BookingIn, idempotency_key: Annotated[str, Header()]):
    with Session(engine) as db:
        # 1) Same click retried? Return the SAME order, don't create a new one.
        existing = db.scalar(select(Booking).where(Booking.idempotency_key == idempotency_key))
        if existing:
            return {"booking_id": existing.id, "order_id": existing.razorpay_order_id,
                    "amount": existing.amount_paise, "key_id": KEY_ID}
        booking = Booking(id=str(uuid.uuid4()), slot_id=body.slot_id, patient_name=body.patient_name,
                          amount_paise=BOOKING_FEE_PAISE, idempotency_key=idempotency_key)
        db.add(booking)
        try:
            db.flush()                      # UNIQUE(slot_id) fires here if the slot is taken
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Slot already booked")
        # 2) Server decides the amount. receipt + notes tie the gateway order back to our booking.
        order = client.order.create(data={
            "amount": booking.amount_paise, "currency": "INR",
            "receipt": booking.id[:40], "notes": {"booking_id": booking.id},
        })
        booking.razorpay_order_id = order["id"]
        db.commit()
        return {"booking_id": booking.id, "order_id": order["id"],
                "amount": booking.amount_paise, "key_id": KEY_ID}

def mark_paid(order_id: str, payment_id: str) -> bool:
    """Idempotent state transition. Returns True only the first time."""
    with Session(engine) as db:
        res = db.execute(
            update(Booking)
            .where(Booking.razorpay_order_id == order_id, Booking.status == "pending")
            .values(status="paid", razorpay_payment_id=payment_id)
        )
        db.commit()
        return res.rowcount == 1

class VerifyIn(BaseModel):
    razorpay_order_id: str
    razorpay_payment_id: str
    razorpay_signature: str

@app.post("/payments/verify")
def verify_payment(body: VerifyIn):
    try:
        # Recomputes HMAC_SHA256(key_secret, order_id|payment_id) and compares safely.
        client.utility.verify_payment_signature(body.model_dump())
    except SignatureVerificationError:
        raise HTTPException(400, "Invalid payment signature")
    first = mark_paid(body.razorpay_order_id, body.razorpay_payment_id)
    return {"status": "paid", "newly_confirmed": first}

def verify_webhook(raw: bytes, signature: str) -> bool:
    """Same as client.utility.verify_webhook_signature, written out so you see the HMAC."""
    expected = hmac.new(WEBHOOK_SECRET.encode(), raw, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)    # constant time: no timing leaks

def send_confirmation_sms(order_id: str) -> None:
    print(f"[background] SMS: booking for order {order_id} confirmed")   # slow work goes here

@app.post("/webhooks/razorpay")
async def razorpay_webhook(
    request: Request, background: BackgroundTasks,
    x_razorpay_signature: Annotated[str, Header()],
    x_razorpay_event_id: Annotated[str, Header()],
):
    raw = await request.body()                           # RAW bytes, before any JSON parsing
    if not verify_webhook(raw, x_razorpay_signature):
        raise HTTPException(400, "Bad signature")
    with Session(engine) as db:                          # dedupe: each event processed once
        db.add(ProcessedEvent(event_id=x_razorpay_event_id))
        try:
            db.commit()
        except IntegrityError:
            return {"status": "duplicate ignored"}       # still 200, so Razorpay stops retrying
    event = json.loads(raw)
    if event["event"] in ("order.paid", "payment.captured"):
        payment = event["payload"]["payment"]["entity"]
        if mark_paid(payment["order_id"], payment["id"]):
            background.add_task(send_confirmation_sms, payment["order_id"])
    elif event["event"] == "payment.failed":
        pass   # keep booking pending; user may retry. Log reason: payment["error_description"]
    return {"status": "ok"}                              # reply fast (< a few seconds)

@app.get("/")
def page():
    return HTMLResponse(open("index.html").read())
```

### `index.html` — Razorpay Checkout
```html
<!doctype html><meta charset="utf-8"><title>Book appointment</title>
<input id="name" placeholder="Patient name"> <input id="slot" value="dr-rao-2026-12-15-10:30">
<button id="pay">Pay ₹50 booking fee</button>
<p id="msg"></p>
<script src="https://checkout.razorpay.com/v1/checkout.js"></script>
<script>
const $ = (id) => document.getElementById(id);
const slot = $("slot"), patient = $("name"), msg = $("msg");
let idemKey = crypto.randomUUID();       // one key per booking attempt, reused on retries
$("pay").onclick = async () => {
  const res = await fetch("/bookings", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": idemKey },
    body: JSON.stringify({ slot_id: slot.value, patient_name: patient.value }),
  });
  const data = await res.json();
  if (!res.ok) { msg.textContent = data.detail; return; }
  const rzp = new Razorpay({
    key: data.key_id, order_id: data.order_id, amount: data.amount, currency: "INR",
    name: "Sunrise Clinic", description: "Appointment booking fee",
    handler: async (r) => {               // runs in the browser: we VERIFY on the server
      const v = await fetch("/payments/verify", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(r),
      });
      msg.textContent = v.ok ? "Booked! See you at the clinic." : "Verification failed";
    },
  });
  rzp.on("payment.failed", (r) => (msg.textContent = "Payment failed: " + r.error.description));
  rzp.open();
};
</script>
```

Run and test:
```bash
uv run fastapi dev main.py            # + cloudflared tunnel in another terminal
```
Open the page, pay with Razorpay's test UPI/card details (listed in their docs — test mode never moves real money).
Expected server log: `/bookings` 200 → `/payments/verify` 200 (`newly_confirmed: true`) → webhook 200 → a *second*
webhook for the same order is processed but `mark_paid` returns False, so no duplicate SMS. Try forging a webhook:
```bash
curl -i -X POST localhost:8000/webhooks/razorpay -H 'X-Razorpay-Signature: fake' \
  -H 'x-razorpay-event-id: evt_fake' -H 'Content-Type: application/json' -d '{"event":"order.paid"}'
# HTTP/1.1 400 Bad Request  {"detail":"Bad signature"}
```

## Today's challenge
**Problem statement:** A small clinic loses ~30% of morning slots to no-shows. The doctor wants a ₹50 booking fee
(adjusted against the consultation) so patients who book actually come. It must never double-book a slot, never confirm
without payment, and never charge twice.

**Must have:**
- Slots table; booking reserves a slot as `pending` for 15 minutes; fee read from the DB, not the client.
- Razorpay order creation with `Idempotency-Key` handling; Checkout on a page.
- Server-side verification of the checkout signature **and** a webhook endpoint with raw-body HMAC + event-id dedupe.
- Idempotent `pending → paid` transition; confirmation side effects (SMS/email stub) fire exactly once.
- A job (cron or on-request check) that expires stale pending bookings and frees the slot.

**Stretch goals:**
- Refund via `client.payment.refund(payment_id, {...})` when the clinic cancels, triggered by an admin button.
- Late-payment rule: payment arrives after expiry → auto-refund, tested by shortening expiry to 1 minute.
- A reconciliation script that lists today's Razorpay payments (`client.payment.all({...})`) and flags any not marked paid in your DB.

## Step-by-step plan
1. Create test keys and a webhook secret; store in `.env`; start the tunnel and register the webhook URL.
2. Run the example end-to-end once; watch the webhook arrive in your log and in Dashboard → Webhooks → logs.
3. Move tables to Postgres (Neon) with Alembic; add `slots` with `status` and `held_until`.
4. Implement the hold/expire logic with a conditional UPDATE (`WHERE status='free' OR held_until < now()`).
5. Click "Pay" twice fast; confirm one booking and one order exist (idempotency key works).
6. Use Dashboard → Webhooks → resend to deliver the same event again; confirm no duplicate side effects.
7. Close the browser tab right after paying (before the handler runs); confirm the webhook alone marks it paid.

## Ship it: deploy + push to GitHub
```bash
echo -e ".env\n*.db" >> .gitignore
uv export --no-hashes --format requirements-txt > requirements.txt
git init && git add . && git commit -m "Clinic booking fee: Razorpay orders, verified webhooks, idempotency"
gh repo create clinic-pay --public --source=. --push
```
Render web service: start `uvicorn main:app --host 0.0.0.0 --port $PORT`; add env vars `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`,
`RAZORPAY_WEBHOOK_SECRET`, `DATABASE_URL`. Update the Razorpay test webhook URL to `https://<service>.onrender.com/webhooks/razorpay`.
(A free instance that's asleep may miss the first webhook attempt — Razorpay retries, which your dedupe handles.) README: the
sequence diagram, the state machine, how to test with test-mode payment methods, and a "what if" table (double click, tab closed, duplicate webhook, forged webhook).

## How professionals do it (going deeper)
- **Webhook = source of truth, client callback = UX.** Show "processing…" until either confirms; fulfil only on verified data.
- **Respond 2xx fast, process async.** Put the event in a queue (Day 51) and acknowledge; slow handlers cause retries and duplicates.
- **Reconciliation is mandatory.** Finance teams run daily jobs comparing gateway settlements to internal records. Webhooks can be missed entirely (outages, bugs).
- **Store everything:** raw webhook payloads (minus card data, which you never receive anyway), gateway ids, and state transition history — you'll need them for disputes.
- **Money as integers in the smallest unit** (paise); never floats. Include currency on every amount.
- **Secrets:** separate test and live keys per environment; rotate webhook secrets; never log signatures with secrets.
- **Compliance:** using hosted Checkout keeps card numbers off your servers, which keeps you out of most PCI-DSS scope. Never build your own card form.
- **Common bugs:** verifying the webhook against `json.dumps(await request.json())` instead of raw bytes (always fails); using `==` instead of `compare_digest`; marking paid on the client callback without verifying; trusting `amount` from the browser.

## Check yourself
1. Why must the webhook signature be computed over the raw body, not the parsed JSON?
<details><summary>Answer</summary>HMAC is computed over exact bytes. Parsing and re-serializing can change whitespace, key order or number formatting, giving a different byte string and a mismatched signature (or worse, tempting you to skip verification).</details>

2. The user pays and immediately closes the tab. How does the booking still get confirmed?
<details><summary>Answer</summary>Razorpay sends the `order.paid`/`payment.captured` webhook server-to-server; our endpoint verifies it and marks the booking paid. The browser handler is not needed.</details>

3. Razorpay delivers the same `payment.captured` webhook three times. What stops three confirmation SMSes?
<details><summary>Answer</summary>Two layers: the `processed_events` primary key on the event id rejects repeats, and `mark_paid` only updates rows still `pending`, returning True only once; the SMS is sent only when it returns True.</details>

4. What attack does `hmac.compare_digest` prevent compared to `==`?
<details><summary>Answer</summary>Timing attacks: `==` may return as soon as one character differs, so response timing leaks how many leading characters were correct, letting an attacker guess a valid signature byte by byte. `compare_digest` takes constant time.</details>

5. Why does the server, not the browser, decide the amount?
<details><summary>Answer</summary>The browser is fully controlled by the user; they can change any value sent from it. The server reads the fee from its own DB and creates the order, so the gateway only charges the correct amount.</details>

6. What would happen without the `Idempotency-Key` if the user's network retried `POST /bookings`?
<details><summary>Answer</summary>Two bookings/orders might be created (or the second hits the slot UNIQUE constraint with a confusing "already booked" for the same person). With the key, the retry returns the original booking and order.</details>

## Learn more
- Razorpay — Standard Checkout integration: https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/
- Razorpay — Validate and test webhooks: https://razorpay.com/docs/webhooks/validate-test/
- Razorpay — Python SDK (GitHub): https://github.com/razorpay/razorpay-python
- Razorpay — Test mode payment details: https://razorpay.com/docs/payments/payments/test-card-details/
- Stripe engineering — Designing robust and predictable APIs with idempotency: https://stripe.com/blog/idempotency
- Python `hmac` module: https://docs.python.org/3/library/hmac.html
