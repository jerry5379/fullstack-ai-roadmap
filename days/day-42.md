# Day 42 — Tool use / function calling

> **Goal:** make an LLM *do* things (look up live weather, search a catalogue, compute a budget) by giving it tools, and understand the request → tool call → tool result → answer loop down to the JSON. · **Time:** ~5 hours · **You will ship:** a "Weekend Trip Planner" bot (FastAPI + tiny web page) on Vercel

## Why this matters in the real world

A model on its own only knows what was in its training data and can only produce text. It cannot check today's weather in Lonavala, see whether your Swiggy order has left the restaurant, or add two GST amounts reliably. **Tool use** (also called *function calling*) fixes this: you describe functions to the model, the model replies "please call `get_order_status` with `order_id=8812`", *your code* runs the function, and you hand the result back.

Almost every serious AI product is built this way:

- **Customer support bots** (Zomato, Flipkart, airlines) call `get_order`, `cancel_booking`, `create_refund`.
- **Banking assistants** call balance and transaction APIs — the model never touches the database directly.
- **Coding assistants** (Claude Code, Cursor) are "just" a model with tools like `read_file`, `edit_file`, `run_tests`.
- **Analytics copilots** turn "sales last week in Pune" into a `run_sql` call.

Tomorrow's agents (Day 43), MCP (Day 44) and ShopAssist (Day 47) are all built on today's loop. Get this one right.

## Concepts, explained simply

### 1. The model never runs your code

Think of the model as a very smart manager sitting in a closed room. It cannot leave the room. You slide it a menu: "I can do these jobs for you: check weather, search places, calculate budget." The manager writes a note: "Check weather for Lonavala, 3 days." You do the job, slide the answer back, and the manager writes the final reply.

**The engineer's version:** the API is stateless. You send `tools` (name + description + JSON Schema of inputs) with the messages. If the model decides a tool is needed, the response has `stop_reason == "tool_use"` and one or more `tool_use` content blocks `{id, name, input}`. You execute, then send a new request that contains the whole conversation **plus** a `user` message with `tool_result` blocks whose `tool_use_id` matches each `id`. Repeat until `stop_reason == "end_turn"`.

```mermaid
sequenceDiagram
    participant U as User
    participant A as Your app
    participant M as Claude API
    participant T as Tool (Open-Meteo)
    U->>A: "Plan a cheap trip near Pune this weekend"
    A->>M: messages + tools
    M-->>A: stop_reason=tool_use, tool_use{get_weather_forecast, city:"Lonavala"}
    A->>T: HTTP GET forecast
    T-->>A: JSON
    A->>M: messages + assistant(tool_use) + user(tool_result)
    M-->>A: stop_reason=end_turn, text plan
    A-->>U: plan
```

### 2. A tool definition is a contract

Analogy: a form at the post office. The title says what it is for, each box has a label and a format ("PIN code: 6 digits").

**The engineer's version:** each tool is a JSON object with `name`, `description`, `input_schema` (JSON Schema: `type: object`, `properties`, `required`, `additionalProperties: false`) and optionally `strict: true`. You'll see three real ones in `tools.py` below.

- The **description is a prompt.** The model chooses tools by reading it. Say *when* to use the tool, what it returns, and its limits. Vague descriptions are the number-one cause of wrong tool choices.
- `strict: true` makes the API guarantee the `input` matches your schema exactly (needs `additionalProperties: false` and `required`). It does not check *meaning* — "days": 40 is still a valid integer, so you still validate ranges in code.

### 3. `tool_choice`: who decides?

- `{"type": "auto"}` (default): the model decides whether to call a tool.
- `{"type": "none"}`: tools are visible but cannot be called.
- Forcing a specific tool (`any` / `tool`) is **rejected with a 400 on current models like `claude-sonnet-5-5`**. Steer with the system prompt ("Always check the weather before suggesting outdoor plans") and rely on `strict: true` for well-formed arguments. If you need guaranteed JSON *output* (not a tool call), use structured outputs from Day 37.

### 4. Parallel calls and errors

The model may ask for several tools in one turn ("weather for Lonavala *and* Alibaug"). Run them (concurrently if they are slow), then send **all** `tool_result` blocks back in **one** user message. Splitting them over several messages quietly teaches the model to stop making parallel calls.

If a tool fails, do not crash and do not drop the result. Send `{"type": "tool_result", "tool_use_id": ..., "content": "City not found", "is_error": true}`. The model will usually recover ("I couldn't find 'Lonavla', did you mean Lonavala?").

### 5. Tokens and cost of tools

Tool definitions are sent on **every** request and count as input tokens. Every loop iteration resends the full conversation, including old tool results. A 5-step tool loop is 5 API calls. Rules of thumb: keep tool results small (return the 5 fields the model needs, not the 200-field API response), cap the number of iterations, and put large stable parts (system prompt, tools) first so prompt caching can reuse them (Day 38).

```
Request 1: [system][tools][user]                         -> tool_use
Request 2: [system][tools][user][asst tool_use][results] -> tool_use
Request 3: [system][tools][user][...][...][results]      -> end_turn
           \_______ same prefix, cacheable ______/
```

## Live example: build it with me

We build the trip planner in three files. Setup:

```bash
mkdir trip-planner && cd trip-planner
uv init --python 3.12
uv add anthropic httpx fastapi uvicorn python-dotenv
echo "ANTHROPIC_API_KEY=sk-ant-..." > .env   # your real key, never committed
echo ".env" >> .gitignore
```

### `tools.py` — the real functions + their schemas

```python
# tools.py
import httpx

# A tiny "catalogue" of weekend spots. In a real app this is a database table.
PLACES = [
    {"name": "Lonavala", "from": "Pune", "hours": 1.5, "type": ["hills", "waterfalls"], "stay_per_night": 1500},
    {"name": "Alibaug", "from": "Mumbai", "hours": 2.5, "type": ["beach"], "stay_per_night": 2000},
    {"name": "Mahabaleshwar", "from": "Pune", "hours": 3.5, "type": ["hills", "strawberries"], "stay_per_night": 1800},
    {"name": "Kolad", "from": "Pune", "hours": 3.0, "type": ["rafting", "adventure"], "stay_per_night": 1200},
    {"name": "Nandi Hills", "from": "Bengaluru", "hours": 1.5, "type": ["hills", "sunrise"], "stay_per_night": 1600},
]


def get_weather_forecast(city: str, days: int) -> dict:
    """Real data from Open-Meteo (free, no key)."""
    days = max(1, min(days, 7))  # strict mode checks types, not ranges -> validate here
    geo = httpx.get(
        "https://geocoding-api.open-meteo.com/v1/search",
        params={"name": city, "count": 1, "country": "IN"},
        timeout=10,
    ).json()
    if not geo.get("results"):
        raise ValueError(f"City '{city}' not found")
    loc = geo["results"][0]
    fc = httpx.get(
        "https://api.open-meteo.com/v1/forecast",
        params={
            "latitude": loc["latitude"],
            "longitude": loc["longitude"],
            "daily": "temperature_2m_max,temperature_2m_min,precipitation_probability_max",
            "timezone": "auto",
            "forecast_days": days,
        },
        timeout=10,
    ).json()["daily"]
    # Return a SMALL, clean result: the model pays tokens for every character.
    return {
        "city": loc["name"],
        "days": [
            {"date": d, "max_c": hi, "min_c": lo, "rain_chance_pct": rain}
            for d, hi, lo, rain in zip(
                fc["time"], fc["temperature_2m_max"], fc["temperature_2m_min"],
                fc["precipitation_probability_max"],
            )
        ],
    }


def search_places(near_city: str, max_hours: float, interest: str) -> list[dict]:
    hits = [
        p for p in PLACES
        if p["from"].lower() == near_city.lower()
        and p["hours"] <= max_hours
        and (interest == "any" or interest.lower() in p["type"])
    ]
    return hits or [{"note": "No matches. Try a larger max_hours or interest='any'."}]


def estimate_budget(people: int, nights: int, travel_per_person: int,
                    stay_per_night: int, food_per_person_per_day: int) -> dict:
    # Maths belongs in code, not in the model's head.
    rooms = -(-people // 2)  # ceil(people/2): two people per room
    stay = rooms * stay_per_night * nights
    food = people * food_per_person_per_day * (nights + 1)
    travel = people * travel_per_person
    total = stay + food + travel
    return {"stay": stay, "food": food, "travel": travel, "total": total,
            "per_person": round(total / people)}


def _schema(props: dict) -> dict:
    return {"type": "object", "properties": props,
            "required": list(props), "additionalProperties": False}


TOOLS = [
    {
        "name": "get_weather_forecast",
        "description": "Daily max/min temperature (C) and rain chance (%) for a city in India. "
                       "Call this before recommending any outdoor destination.",
        "strict": True,
        "input_schema": _schema({
            "city": {"type": "string", "description": "Town name, e.g. 'Lonavala'"},
            "days": {"type": "integer", "description": "Days to forecast, 1-7"},
        }),
    },
    {
        "name": "search_places",
        "description": "Find weekend destinations reachable from a home city within a travel time. "
                       "Returns name, travel hours, tags and typical stay cost per night (INR).",
        "strict": True,
        "input_schema": _schema({
            "near_city": {"type": "string", "description": "Home city, e.g. 'Pune'"},
            "max_hours": {"type": "number", "description": "Max one-way travel hours"},
            "interest": {"type": "string", "description": "e.g. 'hills', 'beach', 'adventure' or 'any'"},
        }),
    },
    {
        "name": "estimate_budget",
        "description": "Exact trip cost in INR. Always use this instead of doing arithmetic yourself.",
        "strict": True,
        "input_schema": _schema({
            "people": {"type": "integer", "description": "Number of travellers"},
            "nights": {"type": "integer", "description": "Number of nights"},
            "travel_per_person": {"type": "integer", "description": "Return travel INR per person"},
            "stay_per_night": {"type": "integer", "description": "Room cost per night INR (2 per room)"},
            "food_per_person_per_day": {"type": "integer", "description": "Food INR per person per day"},
        }),
    },
]

REGISTRY = {
    "get_weather_forecast": get_weather_forecast,
    "search_places": search_places,
    "estimate_budget": estimate_budget,
}
```

### `planner.py` — the tool loop, written by hand

```python
# planner.py
import json
import os
from concurrent.futures import ThreadPoolExecutor

import anthropic
from dotenv import load_dotenv

from tools import REGISTRY, TOOLS

load_dotenv()
client = anthropic.Anthropic()  # reads ANTHROPIC_API_KEY from the environment
MODEL = os.environ.get("PLANNER_MODEL", "claude-sonnet-5-5")
MAX_STEPS = 6  # hard cap: a confused model must not loop (and bill) forever

SYSTEM = """You plan budget weekend trips for Indian college students.
- Use search_places to find options, get_weather_forecast before recommending outdoor plans,
  and estimate_budget for every rupee figure. Never invent prices or weather.
- If rain chance > 70%, say so and suggest an indoor-friendly alternative.
- Reply in under 200 words: destination, why, weather, day-wise plan, budget table."""


def run_tool(block) -> dict:
    """Execute one tool_use block and wrap the outcome as a tool_result."""
    fn = REGISTRY.get(block.name)
    try:
        if fn is None:
            raise ValueError(f"Unknown tool {block.name}")
        result = fn(**block.input)          # input is already a parsed dict
        return {"type": "tool_result", "tool_use_id": block.id,
                "content": json.dumps(result, ensure_ascii=False)}
    except Exception as e:                   # report errors to the model, don't crash
        return {"type": "tool_result", "tool_use_id": block.id,
                "content": f"Error: {e}", "is_error": True}


def plan_trip(user_message: str, trace: list | None = None) -> str:
    messages = [{"role": "user", "content": user_message}]
    for step in range(MAX_STEPS):
        resp = client.messages.create(
            model=MODEL, max_tokens=4000, system=SYSTEM, tools=TOOLS, messages=messages,
        )
        # Keep the FULL content (text, tool_use and any thinking blocks) in history.
        messages.append({"role": "assistant", "content": resp.content})

        if resp.stop_reason != "tool_use":
            return "".join(b.text for b in resp.content if b.type == "text")

        calls = [b for b in resp.content if b.type == "tool_use"]
        for c in calls:
            print(f"  [step {step}] {c.name}({json.dumps(c.input)})")
            if trace is not None:
                trace.append({"tool": c.name, "input": c.input})
        # Run parallel calls concurrently; return ALL results in ONE user message.
        with ThreadPoolExecutor() as pool:
            results = list(pool.map(run_tool, calls))
        messages.append({"role": "user", "content": results})

    return "Sorry, I could not finish planning within my step limit."


if __name__ == "__main__":
    print(plan_trip("4 of us from Pune, 1 night this weekend, max 3 hours away, "
                    "we like hills. Budget about 2500 each including bus."))
```

Run it:

```bash
uv run planner.py
```

Expected output (your numbers and weather will differ):

```
  [step 0] search_places({"near_city": "Pune", "max_hours": 3, "interest": "hills"})
  [step 1] get_weather_forecast({"city": "Lonavala", "days": 3})
  [step 2] estimate_budget({"people": 4, "nights": 1, "travel_per_person": 300, "stay_per_night": 1500, "food_per_person_per_day": 500})
**Lonavala** (1.5 h from Pune) — hills, waterfalls, fits your budget.
Weather: Sat 27/18 C, 10% rain; Sun 28/19 C ...
| Item | INR |
| Stay (2 rooms) | 3,000 | ...
Per person: ~1,750 — under your 2,500.
```

Notice `max_hours: 3` became `3.0`-compatible because the schema said `number`, and the model never did arithmetic itself.

### `app.py` — put it on the web

```python
# app.py
from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from pydantic import BaseModel, Field

from planner import plan_trip

app = FastAPI(title="Weekend Trip Planner")


class PlanRequest(BaseModel):
    message: str = Field(min_length=5, max_length=500)  # bound input = bound cost


@app.post("/api/plan")
def plan(req: PlanRequest):
    trace: list = []
    reply = plan_trip(req.message, trace)
    return {"reply": reply, "tools_used": trace}  # show tools: great for debugging + trust


@app.get("/", response_class=HTMLResponse)
def home():
    return """<!doctype html><html><body style="font-family:system-ui;max-width:640px;margin:2rem auto">
<h1>Weekend Trip Planner</h1>
<textarea id="m" rows="4" style="width:100%">3 friends from Mumbai, beach, 1 night, 2000 each</textarea>
<button onclick="go()">Plan</button><pre id="out" style="white-space:pre-wrap"></pre>
<script>
async function go(){
  out.textContent = "Planning...";
  const r = await fetch("/api/plan",{method:"POST",headers:{"Content-Type":"application/json"},
    body: JSON.stringify({message: m.value})});
  const j = await r.json();
  out.textContent = j.reply + "\\n\\nTools: " + j.tools_used.map(t=>t.tool).join(" -> ");
}
</script></body></html>"""
```

```bash
uv run uvicorn app:app --reload
# open http://127.0.0.1:8000
```

### Swapping providers (free options)

The loop shape is universal; only the JSON field names change. Gemini (free tier), Groq and Ollama all expose an **OpenAI-compatible** endpoint, so one `openai` client works for all three:

| Concept | Anthropic | OpenAI-compatible (Gemini / Groq / Ollama) |
|---|---|---|
| Tool schema key | `input_schema` | `{"type":"function","function":{"name","description","parameters"}}` |
| Model asks for tool | content block `tool_use` | `message.tool_calls[i].function.arguments` (a JSON **string**) |
| Stop signal | `stop_reason == "tool_use"` | `finish_reason == "tool_calls"` |
| Return result | user msg, `tool_result` block | message `{"role":"tool","tool_call_id":..., "content":...}` |

```python
# openai_compat.py — same tools, other providers (uv add openai)
import json, os
from openai import OpenAI
from tools import TOOLS, REGISTRY

PROVIDERS = {  # base_url, env var holding the key, a tool-capable model (check each provider's model list)
    "gemini": ("https://generativelanguage.googleapis.com/v1beta/openai/", "GEMINI_API_KEY", "gemini-2.5-flash"),
    "groq":   ("https://api.groq.com/openai/v1", "GROQ_API_KEY", "llama-3.3-70b-versatile"),
    "ollama": ("http://localhost:11434/v1", None, "qwen3:8b"),
}
base, key_env, model = PROVIDERS[os.environ.get("PROVIDER", "ollama")]
client = OpenAI(base_url=base, api_key=os.environ[key_env] if key_env else "ollama")
oa_tools = [{"type": "function", "function": {"name": t["name"], "description": t["description"],
             "parameters": t["input_schema"]}} for t in TOOLS]

messages = [{"role": "user", "content": "Hill trip from Pune under 2 hours for 2 people, 1 night"}]
for _ in range(6):
    msg = client.chat.completions.create(model=model, messages=messages, tools=oa_tools).choices[0].message
    messages.append(msg)
    if not msg.tool_calls:
        print(msg.content); break
    for call in msg.tool_calls:
        args = json.loads(call.function.arguments)        # arguments arrive as a string
        out = REGISTRY[call.function.name](**args)
        messages.append({"role": "tool", "tool_call_id": call.id, "content": json.dumps(out)})
```

Smaller local models choose tools less reliably — that is exactly why Day 45 teaches evals.

## Today's challenge

**Problem statement:** Every Friday, hostel groups spend an hour on WhatsApp arguing about where to go, whether it will rain and whether it fits everyone's pocket. Build a bot that answers "4 of us, Pune, 1 night, ₹2500 each, hills" with a grounded plan: real weather, real catalogue options, exact budget.

**Must have:**
- At least 3 tools with `strict: true` schemas and clear descriptions; one tool hits a real API (Open-Meteo).
- Hand-written loop with a step cap, `is_error` results for failures, and all parallel results in one message.
- All money maths done by a tool; the reply shows which tools ran.
- `POST /api/plan` + a minimal page, deployed on Vercel, key in env vars.

**Stretch goals:**
- Add `get_bus_options(from, to)` backed by a JSON file of MSRTC-style buses with fares and times.
- Stream the final answer (Day 38) while still showing tool steps live.
- Log `resp.usage` per step and display total input/output tokens per plan.
- Run the same 5 prompts on Claude, Groq and Ollama; record which picked the right tools.

## Step-by-step plan

1. Create the project with `uv`, add the dependencies, create `.env` and `.gitignore`.
2. Write `tools.py` functions first and test them **without any LLM**: `uv run python -c "from tools import *; print(get_weather_forecast('Lonavala', 2))"`.
3. Write the schemas. Read each description aloud: would a new teammate know when to use it?
4. Write `planner.py`. Print every tool call. Try a prompt that needs zero tools ("hi") and one that needs all three.
5. Break things on purpose: misspell a city, make `estimate_budget` raise. Confirm the model recovers from `is_error`.
6. Add `app.py`, test locally in the browser.
7. Deploy (below), then try 5 real requests from friends and note one failure to fix.

## Ship it: deploy + push to GitHub

```bash
uv export --no-hashes --format requirements-txt > requirements.txt   # Vercel reads this
git init && git add . && git commit -m "Weekend trip planner with tool use"
gh repo create trip-planner --public --source=. --push

npm i -g vercel
vercel link
vercel env add ANTHROPIC_API_KEY      # paste key; choose Production + Preview
vercel --prod
```

Vercel's Python runtime detects a FastAPI `app` object in a top-level `app.py`; if your layout differs, check Vercel's FastAPI docs. Long tool loops can exceed default function time limits — check your plan's limit and keep `MAX_STEPS` small.

README must contain: what it does, a screenshot, the tool list with one line each, the loop diagram, how to run locally, env vars needed (`ANTHROPIC_API_KEY`, optional `PLANNER_MODEL`), and one known limitation.

## How professionals do it (going deeper)

- **Design tools for the model, not for your API.** One `get_trip_context(city)` that returns exactly what is needed beats five thin wrappers the model must chain. Return human-meaningful fields (`"rain_chance_pct": 80`) not codes (`"wc": 61`). Anthropic's "Writing tools for agents" post is the best guide.
- **Namespacing and count.** Past ~20 tools, selection accuracy drops. Group with prefixes (`orders_get`, `orders_cancel`) or load tools on demand (the API's tool search feature, or MCP servers on Day 44).
- **Never trust tool inputs.** The model's arguments are untrusted user-ish input: validate ranges, use parameterised SQL, check ownership (`order.user_id == current_user`). Day 46 shows how prompt injection turns sloppy tools into data leaks.
- **Side effects need confirmation.** Read tools can run freely; `cancel_order` or `send_email` should require a human click (Day 43).
- **Use the SDK helpers when you don't need control.** The Python SDK has a beta tool runner (`@beta_tool` + `client.beta.messages.tool_runner(...)`) that writes this loop for you. Learn the manual loop first so you can debug the runner.
- **Debugging checklist:** model ignores a tool → improve its description and the system prompt; 400 error about `tool_use_id` → every `tool_use` must be answered by a `tool_result` in the very next user message; model "does maths" → add "always use estimate_budget"; costs creeping → log `usage` per step and shrink tool outputs.
- **Timeouts.** A slow third-party API inside a tool stalls the whole request. Set `timeout=` on every HTTP call and return `is_error` quickly.

## Check yourself

1. Why does the model return `tool_use` instead of calling Open-Meteo itself?
<details><summary>Answer</summary>The model only produces tokens; it has no network or code execution in your process. Your app owns execution, which is also what lets you enforce permissions, validation and logging.</details>

2. What happens if you append only the text of the assistant reply (not the `tool_use` block) and then send a `tool_result`?
<details><summary>Answer</summary>The API rejects it: each `tool_result.tool_use_id` must refer to a `tool_use` block in the immediately preceding assistant message. Always append the full `resp.content`.</details>

3. `strict: true` is on. Can the model still send `days: 30`? What should you do?
<details><summary>Answer</summary>Yes. Strict mode guarantees schema validity (an integer), not business rules. Clamp or reject in code and, if rejecting, return an `is_error` result that explains the valid range.</details>

4. The model asks for weather in two cities in one turn. You send two separate user messages, one result each. What goes wrong?
<details><summary>Answer</summary>It breaks the expected structure (all results belong in one user message) and, over time, discourages parallel calls, making the bot slower. Send both results in one message.</details>

5. Why is `estimate_budget` a tool when the model "can do maths"?
<details><summary>Answer</summary>LLMs predict tokens; arithmetic over several numbers is error-prone and unauditable. Code is exact, testable and cheap. Use the model for judgement, code for calculation.</details>

6. Your bill doubled after adding a tool that returns the full Open-Meteo JSON. Why?
<details><summary>Answer</summary>Tool results stay in the conversation and are resent on every later loop step, so large results multiply input tokens. Return only the fields the model needs.</details>

## Learn more

- [Claude docs — Tool use overview](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview)
- [Claude docs — How to implement tool use](https://platform.claude.com/docs/en/agents-and-tools/tool-use/implement-tool-use)
- [Anthropic engineering — Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents)
- [Gemini API — OpenAI compatibility](https://ai.google.dev/gemini-api/docs/openai)
- [Groq — Tool use](https://console.groq.com/docs/tool-use)
- [Ollama — Tool calling](https://docs.ollama.com/capabilities/tool-calling)
