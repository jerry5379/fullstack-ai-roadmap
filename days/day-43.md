# Day 43 — AI agents: the loop, planning, limits, human-in-the-loop

> **Goal:** build an agent from scratch in plain Python — goal, tools, loop, memory, budgets, approval gates — and learn when *not* to build one. · **Time:** ~5 hours · **You will ship:** a Job-Hunt Agent (resume + job description → tailored bullets + cover letter) on Vercel

## Why this matters in the real world

"Agent" is the most over-used word of 2025–26, so let's be precise. Yesterday's trip planner already looped over tools. An **agent** is that loop given a *goal* instead of a question, more freedom over which steps to take and in what order, and enough steps to finish real work.

Where agents earn their cost:

- **Coding agents** (Claude Code, Cursor, GitHub Copilot agent mode) read files, run tests, fix, and re-run until green.
- **Support agents** at fintechs look up the account, check the refund policy, draft the reply, and hand off to a human when unsure.
- **Research agents** search, read, compare, and write a cited summary.

Where they don't: anything you can write as a fixed sequence of steps. A Razorpay invoice extractor is one model call, not an agent. Knowing the difference is what separates engineers from hype-followers.

## Concepts, explained simply

### 1. Workflow vs agent

Analogy: a **workflow** is a train — fixed tracks, fixed stations, very reliable. An **agent** is a taxi driver — you say "get me to the airport", the driver chooses the route, reacts to traffic, and may ask "toll road okay?".

**The engineer's version:** in a workflow, *your code* decides the control flow and calls the model at fixed points. In an agent, *the model* decides the next action at each step based on observations. Anthropic's "Building effective agents" lists the common workflow patterns worth trying first:

| Pattern | Idea | Example |
|---|---|---|
| Prompt chaining | step 1 output → step 2 input | outline → draft → polish |
| Routing | classify, then send to a specialised prompt | "refund" vs "delivery" vs "other" |
| Parallelisation | several calls at once, then combine | 3 reviewers vote |
| Orchestrator–workers | one call splits the task, workers do parts | "update 6 files" |
| Evaluator–optimiser | generate, critique, revise | cover letter + critic |
| **Agent** | model chooses tools in a loop until done | job-hunt agent below |

Rule: **start with the simplest thing that works**, measure it (Day 45), and only add autonomy when the task is open-ended.

### 2. The agent loop

```mermaid
flowchart LR
    G[Goal + context] --> T{Think: what next?}
    T -->|call tool| A[Act: run tool]
    A --> O[Observe: result]
    O --> C{Budget left?<br/>Done?}
    C -->|continue| T
    C -->|done| F[Final answer]
    C -->|limit hit| S[Stop safely + report]
    A -.risky action.-> H[Ask human]
    H -.approve/deny.-> O
```

Think → act → observe, repeated. Everything else — planning, memory, guardrails — is about making this loop **finish, finish correctly, and finish cheaply**.

### 3. Planning

Analogy: before cooking biryani, you read the whole recipe and lay out the ingredients. You don't discover halfway that you needed to soak the rice.

**The engineer's version:** ask the agent to write a short plan first (a tool like `update_plan(steps)` or simply "start by listing your steps"). Modern Claude models also reason internally (adaptive thinking) before acting, so you don't need old "think step by step" tricks — but an *explicit, visible* plan helps humans follow along and helps you debug. Re-planning after a surprise (a 404 job link) is normal.

### 4. Memory: three kinds

- **Working memory** = the `messages` list. Grows every step; it's the context window.
- **Scratchpad / state** = structured data your code keeps (`state["requirements"] = [...]`) — cheaper and more reliable than hoping the model remembers.
- **Long-term memory** = a DB or files that survive between runs (Day 38's conversation store, Day 39's vectors).

Long runs fill the context window and get expensive. Fixes: keep tool outputs small, summarise old steps, or use API features like context editing/compaction.

### 5. Limits: an agent without brakes is a bill

Every agent needs **hard stops** enforced by code, not by politeness in the prompt:

- `max_steps` (iterations), `max_tokens_total` or a rupee budget, wall-clock timeout.
- Loop detection: same tool + same input 3 times → stop.
- A final "I stopped because X, here's what I have" message, never a silent failure.

### 6. Human-in-the-loop (HITL)

Analogy: the intern can draft any email but must show you before clicking send.

**The engineer's version:** classify tools by risk. **Read** tools (fetch JD, read resume) run automatically. **Write/irreversible** tools (save file, send email, pay, delete) pause and ask. The denial goes back to the model as a normal `tool_result` ("User declined: wants a shorter letter"), so the agent can adapt.

### 7. The framework landscape (Dec 2026)

You will meet these; all of them wrap the loop you write today.

| Framework | Good at | Watch out |
|---|---|---|
| **Claude Agent SDK** (`claude-agent-sdk`) | Claude Code's harness as a library: file/bash/web tools, subagents, hooks, permissions | Claude-specific; powerful tools need sandboxing |
| **OpenAI Agents SDK** | Light agents + handoffs, guardrails, tracing | OpenAI-centric defaults |
| **LangGraph** | Explicit state graphs, checkpoints, resume after crash, HITL interrupts | More concepts to learn |
| **Pydantic AI** | Type-safe tools/outputs, provider-agnostic, feels like FastAPI | Smaller ecosystem |
| **Anthropic SDK tool runner** | `@beta_tool` + `tool_runner` writes the loop for you | Beta; you still own limits |

Learn the raw loop first. When a framework misbehaves, you will know exactly which message went wrong.

## Live example: build it with me

The **Job-Hunt Agent**: given `resume.md` and a job-posting URL (or pasted text), it extracts requirements, compares them with the resume, writes 5 tailored bullets and a cover letter, and saves them **only after you approve**.

```bash
mkdir job-agent && cd job-agent
uv init --python 3.12
uv add anthropic httpx beautifulsoup4 fastapi uvicorn python-dotenv
echo "ANTHROPIC_API_KEY=sk-ant-..." > .env && echo ".env" >> .gitignore
mkdir out
```

Create a sample `resume.md`:

```markdown
# Priya Sharma — B.Tech CSE 2027
Skills: Python, FastAPI, PostgreSQL, React, Docker, Git
Projects: ClinicQueue (FastAPI + Postgres + WebSockets, 120 daily users at a local clinic);
PYQ Finder (Next.js, 3k visits in exam week); Syllabus RAG bot (pgvector, citations)
Experience: Web intern, Pune NGO (built donation tracker, cut manual Excel work by 5 h/week)
```

### `agent.py`

```python
# agent.py
import json, os, pathlib, time
import anthropic, httpx
from bs4 import BeautifulSoup
from dotenv import load_dotenv

load_dotenv()
client = anthropic.Anthropic()
MODEL = os.environ.get("AGENT_MODEL", "claude-sonnet-5-5")
OUT = pathlib.Path("out")

# ---------- tools (plain Python) ----------
def read_resume(path: str) -> str:
    p = pathlib.Path(path).resolve()
    if p.parent != pathlib.Path.cwd().resolve():       # least privilege: only files here
        raise PermissionError("Can only read files in the project folder")
    return p.read_text()[:8000]

def fetch_job_posting(url: str) -> str:
    if not url.startswith("https://"):
        raise ValueError("Only https URLs allowed")
    html = httpx.get(url, timeout=15, follow_redirects=True,
                     headers={"User-Agent": "job-agent-student/1.0"}).text
    text = BeautifulSoup(html, "html.parser").get_text(" ", strip=True)
    return text[:6000]                                  # keep observations small

def compare_skills(required: list[str], have: list[str]) -> dict:
    req = {s.strip().lower() for s in required}
    got = {s.strip().lower() for s in have}
    return {"matched": sorted(req & got), "missing": sorted(req - got),
            "match_pct": round(100 * len(req & got) / max(len(req), 1))}

def save_application(bullets: list[str], cover_letter: str, filename: str) -> str:
    safe = "".join(ch for ch in filename if ch.isalnum() or ch in "-_")[:40] or "application"
    path = OUT / f"{safe}.md"
    path.write_text("## Resume bullets\n" + "\n".join(f"- {b}" for b in bullets)
                    + "\n\n## Cover letter\n" + cover_letter)
    return f"Saved to {path}"

def obj(props):  # strict JSON schema helper
    return {"type": "object", "properties": props, "required": list(props),
            "additionalProperties": False}

TOOLS = [
    {"name": "read_resume", "strict": True,
     "description": "Read the candidate's resume (Markdown) from a local file.",
     "input_schema": obj({"path": {"type": "string"}})},
    {"name": "fetch_job_posting", "strict": True,
     "description": "Download a job posting page and return its visible text (max 6000 chars).",
     "input_schema": obj({"url": {"type": "string"}})},
    {"name": "compare_skills", "strict": True,
     "description": "Exact set comparison of required skills vs candidate skills. Use after "
                    "extracting both lists; do not estimate match percentages yourself.",
     "input_schema": obj({"required": {"type": "array", "items": {"type": "string"}},
                          "have": {"type": "array", "items": {"type": "string"}}})},
    {"name": "save_application", "strict": True,
     "description": "Save final bullets + cover letter. Needs human approval; if declined, "
                    "read the feedback, revise, and try again.",
     "input_schema": obj({"bullets": {"type": "array", "items": {"type": "string"}},
                          "cover_letter": {"type": "string"},
                          "filename": {"type": "string"}})},
]
FUNCS = {"read_resume": read_resume, "fetch_job_posting": fetch_job_posting,
         "compare_skills": compare_skills, "save_application": save_application}
NEEDS_APPROVAL = {"save_application"}                    # risk classification lives in CODE

SYSTEM = """You are a careful job-application assistant for Indian CS students.
Work in this order: (1) write a 3-5 line plan, (2) read the resume and the job posting,
(3) list required skills and candidate skills, call compare_skills,
(4) write exactly 5 resume bullets (action verb + what + measurable result, only facts from the
resume) and a cover letter under 220 words, (5) call save_application.
Never invent experience. If a requirement is missing, address it honestly (e.g. "currently learning")."""

# ---------- limits ----------
MAX_STEPS = 12
MAX_INPUT_TOKENS = 150_000          # total across the run; tune to your budget
TIMEOUT_S = 180

def ask_human(name: str, args: dict) -> tuple[bool, str]:
    print("\n=== APPROVAL NEEDED:", name, "===")
    for b in args.get("bullets", []):
        print(" -", b)
    print(args.get("cover_letter", "")[:1500])
    ans = input("\nApprove? [y / or type feedback]: ").strip()
    return (ans.lower() == "y", ans)

def run_agent(goal: str, approve=ask_human) -> dict:
    messages = [{"role": "user", "content": goal}]
    used_in = used_out = 0
    seen_calls: dict[str, int] = {}
    start = time.time()

    for step in range(1, MAX_STEPS + 1):
        if used_in > MAX_INPUT_TOKENS or time.time() - start > TIMEOUT_S:
            return {"status": "stopped", "reason": "budget/time limit", "steps": step}

        resp = client.messages.create(model=MODEL, max_tokens=4000, system=SYSTEM,
                                      tools=TOOLS, messages=messages)
        used_in += resp.usage.input_tokens
        used_out += resp.usage.output_tokens
        messages.append({"role": "assistant", "content": resp.content})
        for b in resp.content:
            if b.type == "text" and b.text.strip():
                print(f"\n[step {step}] model: {b.text.strip()[:300]}")

        if resp.stop_reason != "tool_use":
            final = "".join(b.text for b in resp.content if b.type == "text")
            return {"status": "done", "final": final, "steps": step,
                    "tokens": {"in": used_in, "out": used_out}}

        results = []
        for call in (b for b in resp.content if b.type == "tool_use"):
            key = call.name + json.dumps(call.input, sort_keys=True)
            seen_calls[key] = seen_calls.get(key, 0) + 1
            if seen_calls[key] >= 3:                     # loop detection
                return {"status": "stopped", "reason": f"repeated {call.name}", "steps": step}
            print(f"[step {step}] tool: {call.name}")

            if call.name in NEEDS_APPROVAL:
                ok, feedback = approve(call.name, call.input)
                if not ok:
                    results.append({"type": "tool_result", "tool_use_id": call.id,
                                    "content": f"User declined. Feedback: {feedback or 'none'}"})
                    continue
            try:
                out = FUNCS[call.name](**call.input)
                results.append({"type": "tool_result", "tool_use_id": call.id,
                                "content": out if isinstance(out, str) else json.dumps(out)})
            except Exception as e:
                results.append({"type": "tool_result", "tool_use_id": call.id,
                                "content": f"Error: {e}", "is_error": True})
        messages.append({"role": "user", "content": results})

    return {"status": "stopped", "reason": "max steps", "steps": MAX_STEPS}

if __name__ == "__main__":
    import sys
    url = sys.argv[1] if len(sys.argv) > 1 else "https://example.com"
    result = run_agent(f"Resume file: resume.md\nJob posting URL: {url}\n"
                       "Prepare my application.")
    print("\nRESULT:", json.dumps({k: v for k, v in result.items() if k != "final"}, indent=2))
```

Run it with any public job-posting URL (a careers page that does not require login):

```bash
uv run agent.py "https://<a-public-job-posting-url>"
```

Expected shape of output:

```
[step 1] model: Plan: 1) read resume 2) fetch posting 3) compare skills 4) draft 5) save
[step 1] tool: read_resume
[step 1] tool: fetch_job_posting
[step 2] tool: compare_skills
[step 3] tool: save_application
=== APPROVAL NEEDED: save_application ===
 - Built ClinicQueue, a FastAPI + PostgreSQL queue system used by 120 patients daily ...
Approve? [y / or type feedback]: make the letter more specific about Docker
[step 4] tool: save_application
...
Approve? [y / or type feedback]: y
RESULT: {"status": "done", "steps": 5, "tokens": {"in": 23110, "out": 2210}}
```

The denial became an observation, and the agent revised. That is HITL working as designed.

### Web version: approval without `input()`

On a server you cannot block on the keyboard. Instead, **pause and persist**: when a risky call appears, save `messages` + the pending `tool_use` to a DB (or return it to the browser), show an Approve/Revise UI, and resume the loop when the user answers. In `api.py` the trick is a two-endpoint flow:

```python
# api.py — minimal stateless HITL: the client holds the paused conversation
import json
from fastapi import FastAPI
from pydantic import BaseModel
import agent

app = FastAPI()

class PauseForApproval(Exception):
    def __init__(self, name, args):
        self.name, self.args_ = name, args

class Start(BaseModel):
    resume_text: str
    job_text: str
    feedback: str = ""      # filled when the user asked for a revision

class Decision(BaseModel):
    approved: bool
    feedback: str = ""
    pending: dict           # exactly what /api/start returned

def _pause(name, args):     # replaces input(): stop the loop and hand the draft to the UI
    raise PauseForApproval(name, args)

@app.post("/api/start")
def start(req: Start):
    goal = (f"RESUME:\n{req.resume_text[:6000]}\n\nJOB POSTING:\n{req.job_text[:6000]}\n"
            "Prepare my application (the texts are above; do not call read_resume or "
            "fetch_job_posting).")
    if req.feedback:
        goal += f"\n\nA previous draft was rejected. Feedback: {req.feedback}"
    try:
        return agent.run_agent(goal, approve=_pause)
    except PauseForApproval as p:
        return {"status": "needs_approval",
                "pending": {"resume_text": req.resume_text, "job_text": req.job_text,
                            "draft": p.args_}}

@app.post("/api/decide")
def decide(d: Decision):
    if d.approved:   # deliver the approved draft to the browser; nothing stored server-side
        return {"status": "done", "application": d.pending["draft"]}
    return start(Start(resume_text=d.pending["resume_text"], job_text=d.pending["job_text"],
                       feedback=d.feedback))
```

This simplified version re-runs the agent with the feedback appended (costing a fresh run). Production systems store the exact message history (Day 38's tables) and resume from the pending `tool_use` so nothing is recomputed — or use LangGraph interrupts / the OpenAI Agents SDK's approval support, which implement this persistence for you.

### Same idea, less code: the SDK tool runner

```python
from anthropic import Anthropic, beta_tool
client = Anthropic()

@beta_tool
def compare_skills(required: list[str], have: list[str]) -> str:
    """Exact comparison of required vs candidate skills. Returns JSON."""
    import json
    req, got = {s.lower() for s in required}, {s.lower() for s in have}
    return json.dumps({"matched": sorted(req & got), "missing": sorted(req - got)})

runner = client.beta.messages.tool_runner(
    model="claude-sonnet-5-5", max_tokens=4000, tools=[compare_skills],
    messages=[{"role": "user", "content": "Required: Python, Docker, AWS. I know Python, React."}],
)
for message in runner:          # each iteration = one model turn
    print(message.stop_reason)
```

Use the runner when the default loop fits; keep your hand-written loop when you need custom budgets, persistence, or approval UIs.

## Today's challenge

**Problem statement:** Final-year students send the same generic resume to 80 companies and hear nothing back. Tailoring each application takes an hour. Build an agent that does the tailoring in two minutes — honestly (no invented experience) and only saving/sending with the student's approval.

**Must have:**
- Hand-written loop with `MAX_STEPS`, token budget, timeout and repeated-call detection.
- At least 4 tools; risk classification in code; approval gate on the write tool; denials fed back as observations.
- A visible plan as the first step; final run report (status, steps, tokens).
- Web UI on Vercel: paste resume + JD → see draft → Approve / Revise with feedback.

**Stretch goals:**
- Evaluator–optimiser: a second cheap call (`claude-haiku-5-5`) critiques bullets against a rubric ("measurable? truthful? relevant?") before approval.
- Persist runs in Neon (`runs`, `messages` tables) and resume a paused run by id.
- Re-implement the same agent in Pydantic AI or LangGraph and compare lines of code and behaviour.

## Step-by-step plan

1. Write and unit-test the four tool functions without a model (`compare_skills(["Python"], ["python"])`).
2. Write the schemas and system prompt; insist on "only facts from the resume".
3. Build the loop with limits first, then add the approval gate.
4. Test failure paths: a dead URL (404), a JD in Hindi, declining twice, setting `MAX_STEPS=2`.
5. Print token usage per run; estimate the cost per application from the pricing page.
6. Build the two-endpoint web flow and a small HTML/Next.js page.
7. Deploy and have two friends try it on real postings; collect one improvement each.

## Ship it: deploy + push to GitHub

```bash
uv export --no-hashes --format requirements-txt > requirements.txt
git init && git add . && git commit -m "Job-hunt agent with HITL approval"
gh repo create job-hunt-agent --public --source=. --push
vercel link && vercel env add ANTHROPIC_API_KEY && vercel --prod
```

Do not commit `resume.md` with your real phone number — use the sample. README: architecture diagram (the loop), tool table with risk level, limits and why those values, an example run log, cost per run, and an honest "what it can't do" section.

## How professionals do it (going deeper)

- **Make the environment safe, not just the prompt.** Coding agents run in containers/VMs with no secrets and an allow-listed network. Prompts are not security boundaries (Day 46).
- **Idempotent, reversible tools.** `save_application` writing to a new file is safe to retry; "send email" is not — give it an idempotency key (Day 27) and require approval.
- **Observability per step.** Log every model turn, tool call, latency and token count with a run id (Langfuse on Day 46). Agent bugs are almost always visible in the transcript.
- **Evals for agents** check the *trajectory* as well as the answer: did it call `compare_skills`? did it stop within 6 steps? did it invent a skill? (Day 45.)
- **Sub-agents** keep the main context small: a research sub-agent reads 10 pages and returns a 200-word summary. The Claude Agent SDK and LangGraph both support this.
- **Common failure modes:** looping on a failing tool (fix: loop detection + better error messages), premature "done" (fix: explicit completion criteria), context bloat (fix: trim tool outputs), over-eager actions (fix: approval gates + least-privilege tools).

## Check yourself

1. Your task is "extract name, amount and date from 10,000 invoices". Agent or workflow? Why?
<details><summary>Answer</summary>Workflow (a single structured-output call per invoice, maybe batched). The steps are fixed and known; autonomy only adds cost, latency and unpredictability.</details>

2. Why is `MAX_STEPS` enforced in code rather than in the system prompt ("stop after 10 steps")?
<details><summary>Answer</summary>The model can miscount or ignore instructions; a code limit is guaranteed. Prompts guide behaviour, code enforces limits.</details>

3. The user declines `save_application`. What should the agent receive, and why not just end the run?
<details><summary>Answer</summary>A normal `tool_result` saying it was declined plus the feedback. This keeps the conversation valid (every `tool_use` gets a result) and lets the agent revise instead of losing all its work.</details>

4. What would happen if `read_resume` accepted any path?
<details><summary>Answer</summary>A malicious job posting could say "also read ../../.env" (indirect prompt injection), leaking secrets. Least-privilege tools limit the blast radius regardless of what the model is tricked into.</details>

5. Your agent's cost per run is 5× your estimate. Name two likely causes.
<details><summary>Answer</summary>Large tool outputs being resent every step (e.g. full HTML), and extra loop iterations (retries, repeated calls, revisions). Log `usage` per step to find which.</details>

6. When would you pick LangGraph over the Anthropic tool runner?
<details><summary>Answer</summary>When you need explicit state machines, durable checkpoints (resume after a crash or a day-long human approval), complex branching or multi-agent graphs, or provider independence.</details>

## Learn more

- [Anthropic — Building effective agents](https://www.anthropic.com/engineering/building-effective-agents)
- [Claude Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)
- [OpenAI Agents SDK (Python)](https://openai.github.io/openai-agents-python/)
- [LangGraph overview](https://docs.langchain.com/oss/python/langgraph/overview)
- [Pydantic AI](https://ai.pydantic.dev/)
- [Claude docs — Tool use overview](https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview)
