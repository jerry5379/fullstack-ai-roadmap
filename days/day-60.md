# Day 60 — Capstone 5: Launch, portfolio, what next

> **Goal:** launch CampusOS publicly, package it so anyone (recruiter, senior engineer, open-source maintainer) understands what you built in 2 minutes, and set up the habits that keep you growing after the course. · **Time:** ~5 hours · **You will ship:** a public launch post, a polished README + case study on your Day 4 portfolio, a 90-second demo video, an updated resume, and a 12-week growth plan.

## Why this matters in the real world

Zerodha, Razorpay and Postman all started as small products that a few people launched loudly and improved quickly. Many of the best engineers you will meet got noticed not through a cold job application but because someone saw their project, blog post or pull request. Skill that nobody can see is very hard to hire. A good launch and a clear write-up turn 60 days of work into proof: "this person can take a vague problem, design a system, ship it, run it in production and learn from users."

And the course ending is not the finish line. Technology in 2026 changes every few months; what lasts is *how you learn*: reading primary sources, building things, getting feedback from people better than you, and writing down what you figured out.

## Concepts, explained simply

### A launch is a process, not a post

Think of opening a new chai stall. You do not just put up a board and hope. You tell your friends, offer the first cup free to the hostel next door, watch who comes back, and adjust the sugar. Launching software is the same: **prepare → announce in the right places → be present to respond → measure → follow up**.

**The engineer's version:** before launch, run a final smoke test and check headroom (Day 59's load numbers vs expected traffic), turn on alerts, prepare a rollback. During launch, watch dashboards and reply to every comment within hours. After launch, publish what you learned and what you changed. Many launches fail not because the product is bad but because nobody was watching when the one bug appeared.

### Signal for different readers

The same project is read by different people looking for different things:

| Reader | Time they give you | What they look for |
|---|---|---|
| Recruiter | 10–30 seconds | Live link, clear one-liner, recognisable tech, numbers |
| Hiring engineer | 2–5 minutes | Architecture, trade-offs, tests/CI, code quality in 2–3 files |
| Senior/staff engineer | 10+ minutes | Design doc, what you measured, what failed and how you debugged it |
| Open-source maintainer | your first PR | Did you read the contributing guide, write a test, keep the diff small? |

So you write **layers**: a one-line pitch → a README → a case study → the design doc and code.

### Impact bullets: action + what + how + measurable result

A weak bullet describes a task ("Worked on a chatbot using Python"). A strong bullet tells a small story with evidence. The formula: **verb + what you built + how (key technical choices) + measured result**. Numbers must be real and checkable — an interviewer will ask "how did you measure 89%?", and "from my eval set of 60 real questions, gated in CI" is a great answer. Inventing numbers is the fastest way to fail an interview.

### Compounding: how engineers keep growing

Skill compounds like interest. One deep blog post a month, one open-source PR a month and one hard book a quarter look small; over three years they separate you from everyone who stopped learning at graduation. The engineers who grow fastest have **feedback loops**: code reviews from strangers (open source), readers who correct them (blogging), and users who complain (shipping).

## Live example: build it with me

### 1. Launch-day check (`scripts/launch_check.py`)

A Python script that checks what a launch post will hit: pages load, TLS certificates are not about to expire, security headers exist and latency is sane.

```python
"""Usage: uv run --with httpx scripts/launch_check.py https://campusos.vercel.app https://api.example.com/readyz"""
import asyncio
import socket
import ssl
import statistics
import sys
import time
from datetime import datetime, timezone
from urllib.parse import urlparse

import httpx

REQUIRED_HEADERS = ["strict-transport-security", "x-content-type-options", "content-security-policy"]


def cert_days_left(host: str) -> int:
    """Open a TLS connection and read the certificate's expiry date."""
    ctx = ssl.create_default_context()
    with socket.create_connection((host, 443), timeout=5) as sock:
        with ctx.wrap_socket(sock, server_hostname=host) as tls:
            not_after = tls.getpeercert()["notAfter"]          # e.g. 'Mar  1 12:00:00 2027 GMT'
    expires = datetime.fromtimestamp(ssl.cert_time_to_seconds(not_after), tz=timezone.utc)
    return (expires - datetime.now(timezone.utc)).days


async def check(client: httpx.AsyncClient, url: str) -> list[str]:
    problems: list[str] = []
    timings = []
    for _ in range(10):                                        # 10 samples -> rough p50/p90
        start = time.perf_counter()
        r = await client.get(url)
        timings.append((time.perf_counter() - start) * 1000)
        if r.status_code >= 400:
            problems.append(f"HTTP {r.status_code}")
            break
    p50, p90 = statistics.median(timings), sorted(timings)[int(len(timings) * 0.9) - 1]
    missing = [h for h in REQUIRED_HEADERS if h not in r.headers]
    if missing:
        problems.append(f"missing headers: {', '.join(missing)}")
    if p90 > 1500:
        problems.append(f"slow: p90 {p90:.0f} ms")
    days = cert_days_left(urlparse(url).hostname)
    if days < 14:
        problems.append(f"TLS cert expires in {days} days")
    print(f"{'OK ' if not problems else 'BAD'} {url}  p50={p50:.0f}ms p90={p90:.0f}ms cert={days}d")
    return problems


async def main(urls: list[str]) -> int:
    async with httpx.AsyncClient(timeout=10, follow_redirects=True) as client:
        results = await asyncio.gather(*(check(client, u) for u in urls))
    for url, probs in zip(urls, results):
        for p in probs:
            print(f"  - {url}: {p}")
    return 1 if any(results) else 0                            # non-zero exit = do not launch yet


if __name__ == "__main__":
    sys.exit(asyncio.run(main(sys.argv[1:])))
```

Expected output:

```text
OK  https://campusos.vercel.app  p50=84ms p90=190ms cert=71d
BAD https://api.example.com/readyz  p50=310ms p90=2200ms cert=64d
  - https://api.example.com/readyz: missing headers: content-security-policy
  - https://api.example.com/readyz: slow: p90 2200 ms
```

The slow API above is a classic: a cold start after scale-to-zero. For launch day, temporarily set `min_instance_count = 1` in Terraform (Day 59).

### 2. Your real numbers (`scripts/impact.sql`)

Resume and README numbers should come from queries, not memory:

```sql
-- Weekly active askers (people who asked at least one question), last 4 weeks
SELECT date_trunc('week', m.created_at) AS week, count(DISTINCT c.user_id) AS active_askers
FROM messages m JOIN conversations c ON c.id = m.conversation_id
WHERE m.role = 'user' AND m.created_at > now() - interval '28 days'
GROUP BY 1 ORDER BY 1;

-- Grounded-answer rate and average tokens per answer
SELECT round(100.0 * avg((jsonb_array_length(citations) > 0)::int), 1) AS grounded_pct,
       round(avg(input_tokens + output_tokens))                       AS avg_tokens
FROM messages WHERE role = 'assistant';

-- Doubts answered vs total
SELECT count(*) FILTER (WHERE status = 'answered') AS answered, count(*) AS total
FROM doubts;
```

Combine with Day 59's eval score, Locust numbers and Grafana p95s. Screenshot the dashboard for the case study.

### 3. Share-friendly metadata (`apps/web/app/layout.tsx`, excerpt)

When your link is pasted into WhatsApp, LinkedIn or X, these tags decide what preview appears:

```tsx
import type { Metadata } from "next";

export const metadata: Metadata = {
  metadataBase: new URL("https://campusos.vercel.app"),
  title: { default: "CampusOS — your college, answered", template: "%s · CampusOS" },
  description: "Ask questions about your courses and get answers with page citations from your own syllabus.",
  openGraph: { type: "website", images: ["/og.png"] },      // 1200x630 image in /public
  twitter: { card: "summary_large_image" },
};
```

### 4. README template (top of `README.md`)

```markdown
# CampusOS — your college, answered
AI course assistant: ask about your syllabus and get answers with page citations,
plus a real-time doubt board. Used by <N> students at <college>.

**Live:** https://campusos.vercel.app · **Demo (90 s):** <link> · **Design doc:** docs/design.md

![screenshot](docs/screenshot.png)

## What it does
- Answers from uploaded course PDFs with page citations; says "I don't know" otherwise
- Real-time doubt board with upvotes across devices
- Tools: deadlines, doubt search, draft-a-doubt (human confirms)
- MCP server: use your course notes from Claude/Cursor

## Architecture
<Mermaid diagram from Day 56> — one paragraph on the key choices and why.

## Numbers
| Metric | Value | How measured |
|---|---|---|
| Eval accuracy (60 questions) | 89% | evals/run_evals.py, gated in CI |
| p95 time-to-first-token | 1.8 s | Grafana, 7-day window |
| Load test | 300 users, p95 210 ms | Locust, staging |

## Decisions & trade-offs
pgvector over a vector DB · BFF JWT auth · Arq worker for ingestion · see docs/adr/

## What I'd do next
## Run locally
docker compose up -d && cd apps/api && uv run fastapi dev ... (exact steps)
```

The "How measured" column is what separates you from 95% of student projects.

### 5. Portfolio case study (on your Day 4 site)

Structure, 600–1,000 words:

1. **The problem** — one paragraph, with a real quote from a classmate.
2. **What I built** — screenshot + 3 bullets.
3. **Architecture** — diagram + the 3 decisions you would defend in an interview.
4. **The hardest bug** — a story: symptom → hypotheses → how you found it → fix → what you changed so it cannot recur. (E.g. "upvotes double-counted under retries" or "answers cited pages that didn't exist".)
5. **Results** — your numbers, what users said, the two changes their feedback caused.
6. **What I'd do differently.** Honesty here reads as seniority.

### 6. Resume template + an example strong bullet

```text
YOUR NAME · city · email · github.com/you · yoursite.dev · linkedin.com/in/you

EDUCATION
B.Tech Computer Science, <College>, 2024–2028 · CGPA x.x (only if strong)

PROJECTS
CampusOS — AI course assistant (live, <N> users)          Next.js 16, FastAPI, Postgres/pgvector, Redis, GCP
• Built and launched an AI course assistant used by 140 students across 3 classes; hybrid
  retrieval (pgvector + full-text, RRF) with verified page citations raised answer accuracy
  from 71% to 89% on a 60-question eval set enforced as a CI gate.
• Designed a real-time doubt board (WebSockets + Redis pub/sub across replicas) with
  idempotent upvotes and per-course authorization; sustained 300 concurrent users at
  p95 210 ms in Locust load tests.
• Shipped with Docker, GitHub Actions and Terraform on Cloud Run (keyless OIDC deploys,
  one-command rollback); Sentry + Grafana alerts on latency, errors and AI cost.

<Project 2: ShopAssist (Day 47) or ClinicQueue (Day 35) — 2 bullets each>

OPEN SOURCE / WRITING
• Merged PR to <project>: <what, link> · Blog: "How I made my RAG bot stop making up page numbers"

SKILLS
Python, TypeScript, SQL · FastAPI, React/Next.js · Postgres, Redis · Docker, GitHub Actions,
Terraform, GCP · LLM APIs, RAG, evals, MCP
```

The numbers above are an example — use **your** real ones. One page. No skill-rating bars, no photo, no "proficient in MS Office". Every bullet should survive "tell me more about that" for 10 minutes.

### 7. The 90-second demo video

- **Script it** (≈ 200 words): 10 s problem → 60 s demo of the core loop → 20 s "how it works" over the architecture diagram.
- **Show, don't list:** ask a real question, show the citation, click it, open the PDF page. Then post a doubt in one browser and watch it appear in another.
- **Prepare data:** a seeded course with good PDFs; no "test test 123".
- **Record cleanly:** 1080p, browser zoom 125%, hide bookmarks and notifications, a cheap USB mic beats a laptop mic. OBS (free) or any screen recorder works.
- **Captions** — many people watch muted on LinkedIn. Upload to YouTube (unlisted is fine) and link it from the README.

## Today's challenge

**Problem statement:** You have built something real, but right now only you know it exists and only you can explain it. Make it findable, understandable and credible — and set yourself up to keep improving after the course ends.

**Must have:**
- `launch_check.py` passes against production.
- README following the template, with real numbers and a "How measured" column.
- Case study on your portfolio site; 90-second demo video linked.
- Launch posts in at least two places (college groups + LinkedIn/X/dev.to); reply to every comment for 48 hours.
- Updated one-page resume with 3 CampusOS bullets.
- A written 12-week growth plan (below) committed to `docs/next.md`.

**Stretch goals:**
- "Show HN"/Reddit post with a technical angle ("Hybrid search in plain Postgres for a college RAG bot").
- Give a 10-minute talk at your college coding club using the case study as slides.
- Open-source a reusable piece (e.g. the eval runner) as its own small package.

## Step-by-step plan

1. Run `launch_check.py`; fix anything BAD. Set min instances to 1 for launch week.
2. Run `impact.sql`; collect eval, load and latency numbers.
3. Write the README, then the case study (hardest-bug story first — it is the most interesting part).
4. Script, record and caption the demo.
5. Update the resume; ask a senior or friend to read it for 30 seconds and tell you what they remember.
6. Launch: college groups first (real users), then LinkedIn/X/dev.to. Watch Grafana and Sentry for the next few hours.
7. Write `docs/next.md` with your growth plan.

## Ship it: deploy + push to GitHub

```bash
git checkout -b launch && git add -A && git commit -m "Launch: README, case study, launch checks"
gh pr create --fill && gh pr merge --squash
gh repo edit --description "AI course assistant with cited answers + real-time doubt board" \
  --homepage https://campusos.vercel.app --add-topic fastapi --add-topic nextjs --add-topic rag
```

Pin CampusOS, ShopAssist and ClinicQueue on your GitHub profile, and add a profile README (repo named exactly like your username) with a three-line intro and links.

## How professionals do it (going deeper): growing after the course

**Contribute to open source.** Start with projects you *used* in this course (FastAPI, pgvector, FastMCP, Locust, uv, Next.js docs). Read `CONTRIBUTING.md`, look for "good first issue" or a docs bug you hit yourself, comment before starting big work, keep the PR small, include a test. Expect review comments — that free feedback from expert engineers is the real prize. One merged PR in a well-known project is worth more than ten tutorial clones.

**Read deeply, a little every day.** A reading list that lasts a career:

- *Designing Data-Intensive Applications*, 2nd edition (Kleppmann & Riccomini, O'Reilly, 2026) — the single best book on how databases, replication, streams and distributed systems actually work. Read a chapter, then implement a toy version (a log-structured key-value store, a replicated log).
- *Site Reliability Engineering* (Google, free online) — how production is run at scale.
- *A Philosophy of Software Design* (John Ousterhout) — how to keep code simple as it grows.
- *AI Engineering* (Chip Huyen) — evaluation, RAG and production practices for LLM apps.
- Classic papers: Amazon's Dynamo, Google's MapReduce and Bigtable, "Attention Is All You Need". Engineering blogs: Cloudflare, Netflix, Uber, Stripe, Discord, and Indian ones like Razorpay, Swiggy, Zerodha.
- Public postmortems — every one teaches a failure mode you will meet someday.

**Build in public.** Post what you learn weekly: a bug you fixed, a benchmark you ran, a diagram you understood. Short and specific beats polished and rare. Writing forces clarity, and readers correct you, which is free mentorship. Over a year, 50 small posts become a reputation.

**Deliberate practice.** Rebuild things to understand them: a mini Redis (RESP protocol, `GET/SET/EXPIRE`), a tiny HTTP server, a vector index from scratch, a toy Raft. Read the source of tools you use daily. Each project should stretch exactly one skill you are weak at.

**Interviews are a side effect, not the goal.** Keep a steady cadence (a few DSA problems a week from Day 13's patterns; one system design a week using Day 55's method, spoken out loud), but the projects, PRs and write-ups above are what make interviews easy, because you can talk from experience.

**A 12-week plan template (`docs/next.md`):**

| Weeks | Build | Read | Share |
|---|---|---|---|
| 1–4 | Iterate CampusOS from user feedback; reach 25 weekly users | DDIA ch. 1–4 | 2 posts + launch retrospective |
| 5–8 | First 2 open-source PRs; mini-Redis in Python | DDIA ch. 5–8, SRE book ch. 6 | 2 posts (one per PR) |
| 9–12 | One new system: e.g. event-driven notifications at scale, or a local-model RAG | DDIA ch. 9–12 | Talk at college club |

**Common mistakes after a course:** jumping to the next shiny tutorial instead of deepening one real project; hiding a project because it is "not perfect yet"; collecting certificates instead of shipped work; learning alone. Find 2–3 peers who also build, and review each other's PRs every week.

## Check yourself

1. Why should resume numbers come from queries and eval reports, not memory?
<details><summary>Answer</summary>Interviewers probe numbers. If you can say exactly how a number was measured (query, eval set, load-test setup), it becomes a strength; if it was a guess, it collapses under one follow-up question and damages trust in everything else.</details>

2. What would happen if you launched with the API scaled to zero and no one watching dashboards?
<details><summary>Answer</summary>The first visitors would hit cold starts (slow first impression), and any launch-day bug would go unnoticed until users gave up or complained publicly. Warm instances and active monitoring during the launch window prevent both.</details>

3. Why is a "hardest bug" story more valuable in a case study than a feature list?
<details><summary>Answer</summary>Feature lists look alike; debugging stories show how you think — forming hypotheses, using evidence (logs, metrics, tests), fixing root causes and preventing recurrence. That is what real engineering work is mostly made of.</details>

4. Why is one merged open-source PR worth more than many tutorial projects?
<details><summary>Answer</summary>It proves you can read an unfamiliar codebase, follow a project's standards, communicate with maintainers and pass review by experienced engineers — skills tutorials never test.</details>

5. Why read DDIA *and* build toy implementations, instead of only reading?
<details><summary>Answer</summary>Reading gives the concepts; building exposes the edge cases (crash recovery, ordering, compaction) that you only truly understand when your own code gets them wrong. The two together make knowledge stick and become usable.</details>

6. Your launch post gets 3 likes and 2 users. Is the launch a failure?
<details><summary>Answer</summary>No. Two real users giving feedback are more valuable than likes. Talk to them, improve, and post again with what changed. Most successful products had quiet first launches; persistence and iteration matter more than the first spike.</details>

## Learn more

- [Designing Data-Intensive Applications, 2nd edition (O'Reilly)](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/)
- [Google SRE books (free online)](https://sre.google/books/)
- [GitHub — How to contribute to open source](https://opensource.guide/how-to-contribute/)
- [Next.js — Metadata and Open Graph images](https://nextjs.org/docs/app/getting-started/metadata-and-og-images)
- [GitHub — Managing your profile README](https://docs.github.com/en/account-and-profile/setting-up-and-managing-your-github-profile/customizing-your-profile/managing-your-profile-readme)
- [build-your-own-x (rebuild tools to understand them)](https://github.com/codecrafters-io/build-your-own-x)
