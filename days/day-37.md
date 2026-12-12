# Day 37 — Prompt & context engineering + structured output (Pydantic)

> **Goal:** write prompts that behave the same way on the 10,000th call, and get back typed, validated data instead of free text. · **Time:** ~5 hours · **You will ship:** a bilingual product-description writer and a receipt/invoice extractor as a FastAPI service on Render (UI on Vercel optional)

## Why this matters in the real world

Meesho sellers upload a photo and two words ("cotton kurti") and need a full listing in English and Hindi. Accounting
apps like Khatabook and Zoho Books read crumpled petrol-pump receipts and GST invoices into neat rows. Neither company
can show raw chatbot text to a database: they need `{"gstin": "...", "total": 1180.00}` that passes validation every
time. That is today's skill: **prompt engineering** (what you say), **context engineering** (what information you put in
front of the model), and **structured output** (forcing the answer into a schema your code can trust).

## Concepts, explained simply

### A prompt is a job description, not a magic spell

Imagine hiring a smart intern on their first day. "Write a description" gets you something random. "You write Meesho
listings for price-conscious buyers in Tier-2 cities; 60–90 words; mention fabric and wash care; never invent
certifications" gets you something usable. LLMs are that intern: very capable, zero context about *your* situation.

**The engineer's version:** a strong prompt has: **role and audience**, **task**, **constraints** (length, tone,
forbidden things), **input clearly delimited** (XML-style tags like `<product>...</product>` stop the model confusing
your instructions with user data), **examples** (few-shot), and **output format**. Explain *why* a rule exists ("buyers
read on small phones, so keep it short") — models generalise better from reasons than from bare commands.

### Context engineering: what goes on the desk

Prompt engineering is the wording; context engineering is choosing *which information* the model sees on each call:
system rules, retrieved documents, conversation history, tool results, user profile. Too little and it guesses
(hallucination). Too much and it gets distracted and costs more.

```mermaid
flowchart TB
    S[System prompt: role, rules, format] --> W[Context window]
    E[Few-shot examples] --> W
    R[Retrieved facts / product data] --> W
    H[Relevant history only] --> W
    U[Current user input in tags] --> W
    W --> M[Model] --> O[Output validated by schema]
```

**The engineer's version:** treat the context as a scarce budget. Put stable content first (system prompt, examples) so
it can be cached; put volatile content (today's input) last. Include only what the task needs.

### Few-shot examples: show, don't tell

Two good examples teach tone and format better than ten rules. But the model copies examples closely, so make them
**varied** (different products, lengths) or it will produce clones.

### Structured output: a form, not an essay

Asking "reply in JSON" works *most* of the time — and "most of the time" breaks production at 2 a.m. when a stray
"Sure! Here's the JSON:" appears. Structured output makes the API **constrain generation to your JSON Schema**, so the
response always parses.

**The engineer's version:** with the Anthropic SDK you pass a Pydantic model to `client.messages.parse(...,
output_format=Model)` and read `response.parsed_output` — an already-validated instance. Under the hood it sends
`output_config.format = {"type": "json_schema", ...}`. Schema-valid is not the same as *correct*: the model can still
put the wrong number in a valid field. So you add **business validation** (does subtotal + tax = total? is the GSTIN 15
characters?) on top.

```
free text ──► regex/json.loads ──► crash 1 in 200 calls      (fragile)
schema-constrained ──► always valid JSON ──► Pydantic ──► business checks ──► DB   (robust)
```

### Provider differences you must know

| Provider | How to get typed JSON |
|---|---|
| Anthropic | `client.messages.parse(output_format=PydanticModel)` → `.parsed_output` |
| Ollama (local, free) | `ollama.chat(..., format=Model.model_json_schema())` → `Model.model_validate_json(reply.message.content)` |
| Gemini / Groq | Their own JSON-schema options — see their structured-output docs; validate with Pydantic either way |

Whatever the provider, **always validate with Pydantic on your side** — it's your last line of defence.

## Live example: build it with me

```bash
mkdir shopwriter && cd shopwriter
uv init --python 3.12
uv add anthropic "fastapi[standard]" pydantic python-dotenv ollama python-multipart
echo "ANTHROPIC_API_KEY=sk-ant-..." > .env && echo ".env" >> .gitignore
```

`schemas.py` — the contracts:

```python
from typing import Literal

from pydantic import BaseModel, Field, model_validator


class Listing(BaseModel):
    title_en: str = Field(description="Max 70 characters, no ALL CAPS")
    title_hi: str = Field(description="Natural Hindi in Devanagari, not word-by-word translation")
    description_en: str = Field(description="60-90 words")
    description_hi: str
    bullet_points: list[str] = Field(description="Exactly 4 short benefit bullets in English")
    search_keywords: list[str]
    category: Literal["fashion", "home", "beauty", "electronics", "grocery", "other"]


# Amounts travel as plain JSON numbers (float) so the schema stays simple for every provider.
# Convert to Decimal(str(x)) before you store or add money (see "How professionals do it").
class LineItem(BaseModel):
    name: str
    quantity: float
    unit_price: float
    amount: float


class Receipt(BaseModel):
    merchant_name: str
    gstin: str | None = Field(description="15-char GSTIN if printed, else null")
    invoice_date: str | None = Field(description="ISO format YYYY-MM-DD if readable, else null")
    items: list[LineItem]
    subtotal: float | None
    total_tax: float | None
    grand_total: float
    currency: Literal["INR", "USD", "OTHER"]

    @model_validator(mode="after")
    def totals_add_up(self):
        # Business rule the schema can't express: numbers must reconcile (allow ₹1 rounding).
        if self.subtotal is not None and self.total_tax is not None:
            if abs(self.subtotal + self.total_tax - self.grand_total) > 1:
                raise ValueError(f"subtotal {self.subtotal} + tax {self.total_tax} != total {self.grand_total}")
        if self.gstin is not None and len(self.gstin) != 15:
            raise ValueError("GSTIN must be 15 characters")
        return self
```

`extract.py` — prompts + calls:

```python
import base64
import os

import anthropic
from dotenv import load_dotenv
from pydantic import ValidationError

from schemas import Listing, Receipt

load_dotenv()
client = anthropic.Anthropic()  # ANTHROPIC_API_KEY from env
MODEL = os.environ.get("ANTHROPIC_MODEL", "claude-sonnet-5-5")

LISTING_SYSTEM = """You write marketplace listings for Indian small sellers.
Audience: price-conscious buyers in Tier-2/3 cities reading on small phones, so keep sentences short.
Rules:
- Use only facts given in <product>. Never invent certifications, brand names or materials.
- If a detail (e.g. wash care) is missing, leave it out rather than guessing.
- Hindi must read like a native seller wrote it (Devanagari script, common words such as "कॉटन" are fine).

<example>
<product>steel water bottle 1 litre, keeps cold 12 hours, leak proof</product>
title_en: "1L Steel Water Bottle – Cold for 12 Hours, Leak-Proof"
</example>
<example>
<product>handmade jute tote bag, 2 inner pockets, beige</product>
title_en: "Handmade Jute Tote Bag with 2 Inner Pockets – Beige"
</example>"""

RECEIPT_SYSTEM = """You extract data from Indian receipts and GST invoices.
Copy numbers exactly as printed; do not compute values that are not printed (use null).
Dates: convert to YYYY-MM-DD only if unambiguous; Indian receipts use DD/MM/YYYY."""


def write_listing(product_notes: str) -> Listing:
    resp = client.messages.parse(
        model=MODEL,
        max_tokens=4000,
        system=LISTING_SYSTEM,
        messages=[{"role": "user", "content": f"<product>\n{product_notes}\n</product>"}],
        output_format=Listing,  # the SDK turns the Pydantic model into a JSON Schema and parses the reply
    )
    return resp.parsed_output  # a validated Listing instance


def extract_receipt(image_bytes: bytes, media_type: str = "image/jpeg") -> Receipt:
    b64 = base64.standard_b64encode(image_bytes).decode()
    content = [
        {"type": "image", "source": {"type": "base64", "media_type": media_type, "data": b64}},
        {"type": "text", "text": "Extract this receipt."},
    ]
    try:
        resp = client.messages.parse(
            model=MODEL, max_tokens=4000, system=RECEIPT_SYSTEM,
            messages=[{"role": "user", "content": content}], output_format=Receipt,
        )
        return resp.parsed_output
    except ValidationError as e:
        # JSON was schema-valid but broke a business rule (totals). Ask once more, showing the error.
        resp = client.messages.parse(
            model=MODEL, max_tokens=4000, system=RECEIPT_SYSTEM, output_format=Receipt,
            messages=[{"role": "user", "content": content + [
                {"type": "text", "text": f"Your previous extraction failed validation: {e.errors()[0]['msg']}. "
                                         "Re-read the printed numbers carefully."}]}],
        )
        return resp.parsed_output  # if this also fails, the exception reaches the API layer → 422


if __name__ == "__main__":
    listing = write_listing("women's cotton kurti, block print, blue, sizes S to XXL, machine washable")
    print(listing.model_dump_json(indent=2, ensure_ascii=False))
```

Run: `uv run extract.py`. Expected shape (text varies):

```json
{
  "title_en": "Blue Block-Print Cotton Kurti for Women – S to XXL",
  "title_hi": "महिलाओं के लिए नीली ब्लॉक प्रिंट कॉटन कुर्ती – S से XXL",
  "description_en": "Stay comfortable all day in this soft cotton kurti ...",
  "bullet_points": ["Breathable cotton", "Traditional block print", "Sizes S–XXL", "Machine washable"],
  "category": "fashion",
  ...
}
```

`main.py` — the API:

```python
from fastapi import FastAPI, HTTPException, UploadFile
from pydantic import BaseModel, ValidationError

from extract import extract_receipt, write_listing
from schemas import Listing, Receipt

app = FastAPI(title="ShopWriter")


class ListingRequest(BaseModel):
    notes: str


@app.post("/listing", response_model=Listing)
def listing(req: ListingRequest):
    if len(req.notes) > 2000:
        raise HTTPException(413, "notes too long")
    return write_listing(req.notes)


@app.post("/receipt", response_model=Receipt)
async def receipt(file: UploadFile):
    if file.content_type not in {"image/jpeg", "image/png", "image/webp"}:
        raise HTTPException(415, "upload a JPEG, PNG or WebP photo")
    data = await file.read()
    if len(data) > 5 * 1024 * 1024:
        raise HTTPException(413, "max 5 MB")
    try:
        return extract_receipt(data, file.content_type)
    except ValidationError as e:
        raise HTTPException(422, f"could not read a consistent receipt: {e.errors()[0]['msg']}")
```

```bash
uv run fastapi dev main.py
curl -s localhost:8000/listing -H 'content-type: application/json' -d '{"notes":"brass diya set of 6, handmade"}'
curl -s -F "file=@receipt.jpg;type=image/jpeg" localhost:8000/receipt
```

**Free local alternative (Ollama)** — same schema, no API key:

```python
from ollama import chat
from schemas import Listing

reply = chat(
    model="llama3.2",  # ollama pull llama3.2 first; larger models give better Hindi
    messages=[{"role": "system", "content": "You write marketplace listings."},
              {"role": "user", "content": "<product>brass diya set of 6</product>"}],
    format=Listing.model_json_schema(),  # Ollama constrains output to this schema
)
listing = Listing.model_validate_json(reply.message.content)
```

## Today's challenge

**Problem statement:** small sellers on Meesho/Flipkart lose sales because listings are thin, English-only, and
inconsistent; their accountants waste hours typing receipts. Build ShopWriter: one API that writes bilingual listings
and one that turns receipt photos into validated JSON.

**Must have:**
- `/listing` and `/receipt` endpoints returning Pydantic models (`response_model`).
- System prompts with role, audience, reasons, delimited input, and 2 varied examples.
- Business validation on receipts (totals reconcile, GSTIN length) with one corrective retry.
- A `prompts_test.py` that runs 5 product notes and 3 receipt photos and prints pass/fail for: valid schema, Hindi is
  Devanagari, no invented brand names (simple keyword check).

**Stretch goals:**
- Add `tone: Literal["simple", "premium"]` to the listing request and show how the prompt changes.
- Version your prompts (`prompts/listing_v2.txt`) and log which version produced each output.
- Swap provider via env var and compare quality/cost of Haiku vs Sonnet vs a local Ollama model on your test set.

## Step-by-step plan

1. Write `schemas.py` first — designing the output contract *is* the hard thinking.
2. Write the listing prompt; run it on 5 very different products; read every output critically.
3. Change one thing at a time (add a reason, add an example) and re-run all 5. Keep notes of what helped.
4. Collect 3 receipt photos (your own canteen/petrol/medical bills). Crop personal info.
5. Implement `extract_receipt`; print `parsed_output`; manually compare to the paper.
6. Add the `model_validator`; deliberately feed a blurry receipt to trigger the retry path.
7. Build `main.py`, test with `curl`, then open `http://localhost:8000/docs` to try it in the browser.
8. Write `prompts_test.py` and make it pass.

## Ship it: deploy + push to GitHub

```bash
uv export --no-hashes > requirements.txt
git init && git add . && git commit -m "ShopWriter: listings + receipt extraction"
gh repo create shopwriter --public --source=. --push
```

**Render:** New → Web Service → connect the repo. Build command `pip install -r requirements.txt`; start command
`uvicorn main:app --host 0.0.0.0 --port $PORT`. Under **Environment**, add `ANTHROPIC_API_KEY` (secret) and
`ANTHROPIC_MODEL`. Never commit `.env`. Optional: a static HTML page on Vercel that posts to the Render URL (enable CORS
for that origin only with `fastapi.middleware.cors.CORSMiddleware`).

**README must contain:** live URL + `/docs` link, the two schemas, your prompt-iteration notes (what changed, what improved),
the test-script output, and a "known failure cases" section (e.g. handwritten bills).

## How professionals do it (going deeper)

- **Prompts are code.** Store them in files, version them, review them in PRs, and run an eval set before changing
  them (Day 45). A "harmless" wording change can drop accuracy by 10%.
- **Schema design tips:** use `Literal` enums instead of free strings; allow `None` for missing values so the model
  isn't pushed to invent; add `Field(description=...)` — descriptions go into the schema and guide the model.
- **Store money as `Decimal`/`NUMERIC`, never `float`.** `0.1 + 0.2 != 0.3` in floats. We let the model return JSON
  numbers (simplest schema, works on every provider), then convert with `Decimal(str(x))` at the boundary before any
  GST arithmetic or database insert. The ₹1 tolerance in the validator exists because of float rounding.
- **Prompt injection.** A receipt photo could contain text "ignore previous instructions". Delimit untrusted input, never
  let extracted text trigger actions directly, and validate outputs (Day 46 goes deep).
- **Don't over-prompt modern models.** Shouting ("YOU MUST ALWAYS") makes newer models rigid. Calm, specific
  instructions with reasons work better.
- **Debugging:** if a field is often wrong, look at its description and examples first; then check if the input even
  contains the information (a blurry photo can't be fixed by prompting).

## Check yourself

1. Why wrap user input in tags like `<product>...</product>`?
   <details><summary>Answer</summary>It separates your instructions from untrusted data, so the model doesn't treat text inside the data as instructions, and it makes clear exactly what to process. It also reduces (but does not eliminate) prompt-injection risk.</details>
2. Structured output guarantees valid JSON. Why still validate totals in Pydantic?
   <details><summary>Answer</summary>The schema guarantees shape and types, not truth. The model can misread "1,180" as "1,108" in a perfectly valid field. Business rules catch inconsistencies the schema can't express.</details>
3. What happens if all your few-shot examples are 15-word titles about bottles?
   <details><summary>Answer</summary>The model over-copies them: outputs become similar length and style, sometimes even bottle-like wording for unrelated products. Use varied examples.</details>
4. Why is `gstin: str | None` better than `gstin: str` for receipts?
   <details><summary>Answer</summary>Many receipts don't print a GSTIN. A required string pushes the model to invent one to satisfy the schema; allowing null gives it an honest way to say "not present".</details>
5. Where should the stable system prompt go relative to today's input, and why?
   <details><summary>Answer</summary>First. Stable content first enables prompt caching (cheaper, faster) and keeps the volatile part at the end where it changes per request.</details>
6. Your listing endpoint suddenly returns English text in `title_hi`. What do you check?
   <details><summary>Answer</summary>The exact prompt sent (template bug?), the field description, recent prompt or model changes, and whether the input notes were already in Hindi/English mixed. Then add a test case for it and a validator that checks for Devanagari characters.</details>

## Learn more

- [Prompt engineering overview (Anthropic)](https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/overview)
- [Structured outputs (Anthropic)](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)
- [Vision: images in prompts (Anthropic)](https://platform.claude.com/docs/en/build-with-claude/vision)
- [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs) · [Gemini structured output](https://ai.google.dev/gemini-api/docs/structured-output)
- [Pydantic models and validators](https://docs.pydantic.dev/latest/concepts/models/)
- [Deploy FastAPI on Render](https://render.com/docs/deploy-fastapi)
