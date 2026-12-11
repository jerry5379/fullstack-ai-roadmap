# Course outline + writing guide (source of truth for every day page)

Course: **60 Days to Full-Stack + AI Engineer + System Architect (+ DevOps)**.
Reader: a computer-science student. Explain like you would to a bright 10th-standard student,
but go DEEP — the goal is a first-class engineer who understands *why*, not someone who memorised
interview answers. Today is December 2026; use current tools and versions.

Two languages run through the whole course: **Python** (backend, AI, scripting, DevOps automation)
and **TypeScript/JavaScript** (browser, React/Next.js, Node). Every day page must contain real,
runnable code. Prefer Python wherever the topic allows; when the topic is browser-only (HTML/CSS/React),
include a small Python "side quest" if it fits naturally (e.g. a Python script that checks your site,
a FastAPI backend the page talks to), but do not force it.

## The 60 days

| Day | Title | Real-world challenge | Ship to |
|---|---|---|---|
| 1 | How the internet works + terminal + Git | College club has no website: one-page club site | GitHub Pages |
| 2 | HTML in depth (semantic, forms, accessibility) | Tuition teacher's online admission form | GitHub Pages |
| 3 | CSS in depth: box model, Flexbox, Grid | Cafe menu page with dish cards | GitHub Pages |
| 4 | Responsive design + Tailwind CSS | Personal portfolio (used all course) | Vercel |
| 5 | JavaScript fundamentals + the DOM | Restaurant bill splitter | GitHub Pages |
| 6 | Async JavaScript, fetch, JSON, APIs | Weather app on Open-Meteo (no key) | Vercel |
| 7 | Week-1 project | Hostel expense tracker with localStorage | Vercel |
| 8 | Python fundamentals (uv, types, control flow, functions) | Mess-bill calculator CLI for a hostel | GitHub + Replit/Codespaces link |
| 9 | Python in depth: data structures, OOP, files, modules, venv/uv | Library management CLI saving to JSON/CSV | GitHub |
| 10 | Python for real work: requests, async, scraping, CLI (Typer) | Price-drop alert bot for a product page/API | GitHub Actions cron |
| 11 | Modern JavaScript + how JS runs (event loop, promises) | Pomodoro study timer + to-do | Vercel |
| 12 | TypeScript in depth + Zod; Python type hints + Pydantic side by side | Job-application form validator | Vercel |
| 13 | Data structures & algorithms you actually use (Python + TS), Big-O | Instant autocomplete over 10,000 product names | Vercel |
| 14 | Testing (pytest + Vitest) + first CI | Test & fix the bill splitter and mess-bill math | GitHub Actions |
| 15 | React fundamentals: components, props, JSX | College event listing page | Vercel |
| 16 | React state, hooks, effects, lifting state | Kirana store cart with GST | Vercel |
| 17 | Next.js 16 App Router: server vs client components, rendering | Coding-club blog from Markdown | Vercel |
| 18 | Data fetching, Server Actions, caching, loading/error states | Student tech-news reader with "save for later" | Vercel |
| 19 | UI engineering: shadcn/ui, accessibility, dark mode, Lighthouse | Redesign portfolio, Lighthouse > 90 | Vercel |
| 20 | Week project | PYQ (previous-year papers) finder | Vercel |
| 21 | HTTP & REST in depth with FastAPI (Python) + Hono (TS) | Library books API | Render |
| 22 | SQL + PostgreSQL in depth (joins, transactions, normalization) | College canteen database + 10 real queries | Neon |
| 23 | ORMs + migrations + indexes (SQLAlchemy/SQLModel + Alembic; Drizzle) | Library API on Postgres | Render + Neon |
| 24 | Authentication & authorization in depth (hashing, sessions, JWT, OAuth) | Login + Google sign-in + roles for the PYQ site | Vercel + Neon |
| 25 | File uploads, object storage, web security (OWASP Top 10) | Campus lost & found board | Vercel + Supabase Storage |
| 26 | Real-time: WebSockets, SSE (FastAPI websockets) | Live classroom doubt board with upvotes | Render / Supabase Realtime |
| 27 | Payments + webhooks (Razorpay test mode), idempotency | Booking fee for clinic appointments | Vercel/Render |
| 28 | Full-stack project #1 | ClinicQueue: book slot, live "you are #4" queue | Vercel + Neon |
| 29 | DevOps 1: Linux, processes, SSH, networking, ports, DNS, Nginx | Put a FastAPI app on a real Linux VM behind Nginx + HTTPS | Free VM (Oracle Always Free / GCP e2-micro) or local Multipass VM |
| 30 | DevOps 2: Docker in depth (images, layers, multi-stage, Compose) | Dockerize FastAPI + Postgres + Redis | GHCR + Render |
| 31 | DevOps 3: CI/CD with GitHub Actions in depth (matrix, caching, secrets, environments, preview deploys) | Full lint→test→build→deploy pipeline for ClinicQueue | GitHub Actions |
| 32 | DevOps 4: Cloud fundamentals (AWS/GCP) + Infrastructure as Code (Terraform/OpenTofu) | Provision a Cloud Run/AWS service with Terraform | GCP Cloud Run or AWS |
| 33 | DevOps 5: Kubernetes basics (pods, deployments, services, ingress) on kind/minikube | Run ClinicQueue on a local k8s cluster, scale to 3 replicas | Local cluster + manifests in GitHub |
| 34 | DevOps 6: Observability + SRE (logs, metrics, traces, Prometheus/Grafana, Sentry, SLOs, incidents) | Break production on purpose, catch it, write a postmortem | Grafana Cloud free / Sentry |
| 35 | DevOps project | ClinicQueue production-grade: Docker + CI/CD + IaC + monitoring + rollback | Cloud |
| 36 | How LLMs work + calling them from Python (tokens, context, temperature, cost) | "Explain like I'm 10" textbook simplifier | Vercel / HF Spaces |
| 37 | Prompt & context engineering + structured output (Pydantic) | Bilingual product-description writer; invoice/receipt extractor | Render / Vercel |
| 38 | Streaming + chat memory + conversation storage | College helpdesk chatbot with history | Vercel + Neon |
| 39 | Embeddings + vector search (pgvector) | Semantic search over college notices | Neon |
| 40 | RAG in depth: chunking, retrieval, citations | "Chat with your syllabus PDF" with page citations | Render + Vercel |
| 41 | Advanced RAG: hybrid search, re-ranking, local models with Ollama | Improve Day 40, measure gains | HF Spaces / Render |
| 42 | Tool use / function calling | Student weekend-trip planner bot | Vercel |
| 43 | AI agents: the loop, planning, limits, human-in-the-loop | Job-hunt agent: resume vs JD → bullets + cover letter | Vercel |
| 44 | MCP (Model Context Protocol): build a server in Python (FastMCP) | MCP server over ClinicQueue DB, use from Claude/Cursor | Render (remote MCP) |
| 45 | Evals: test sets, LLM-as-judge, regression in CI | 40-question eval for the syllabus bot | GitHub Actions |
| 46 | AI safety, guardrails, cost control, AI observability (Langfuse) | Hack your own bot with prompt injection, then defend | Vercel |
| 47 | AI project #2 | ShopAssist: FAQ RAG bot + order-status tool + human handoff + dashboard | Vercel + Neon |
| 48 | System design 1: scaling, load balancers, stateless servers, load testing (k6/Locust) | Load-test ClinicQueue to breaking point | GitHub |
| 49 | System design 2: caching + CDN + cache invalidation (Redis) | Make the PYQ site survive exam-week traffic | Upstash |
| 50 | System design 3: API design, rate limiting, pagination, idempotency | Harden the ShopAssist API | Render |
| 51 | System design 4: queues & background jobs (Celery/RQ/Arq, Inngest) | 300-page PDF processing without timeouts | Render worker |
| 52 | System design 5: databases at scale (replicas, sharding, CAP, EXPLAIN) | 1M orders, find & fix the slow query | Neon |
| 53 | System design 6: monolith vs microservices, event-driven, message brokers | Split ClinicQueue notifications into an event-driven service | Render |
| 54 | System design 7: reliability & security architecture (least privilege, secrets, backups, DR) | Security + backup/restore drill for your app | GitHub |
| 55 | System design 8: the design-interview method + real designs | Design URL shortener, food-delivery tracking, AI support; build the shortener | Vercel |
| 56 | Capstone 1: design doc + repo + skeleton deploy | CampusOS design doc | Vercel |
| 57 | Capstone 2: core full-stack features | CampusOS features | Vercel |
| 58 | Capstone 3: AI features (RAG, tools, MCP) | CampusOS AI assistant | Vercel/Render |
| 59 | Capstone 4: production-ready (CI/CD, evals, monitoring, load test) | CampusOS hardening + real users | Cloud |
| 60 | Capstone 5: launch, portfolio, what next | Launch + portfolio + resume | Everywhere |

## Template for every `days/day-NN.md` (NN = two digits)

```
# Day N — <Title>

> **Goal:** one sentence. · **Time:** ~5 hours · **You will ship:** <what + where>

## Why this matters in the real world
Short story of where real companies use this (Swiggy, Zomato, UPI, Netflix, hospitals, shops...).

## Concepts, explained simply
Several `###` subsections. Each: plain-language explanation + an everyday analogy, then the precise
technical version ("The engineer's version:"). Include a small ASCII or Mermaid diagram where it helps
(```mermaid blocks are rendered on the site).

## Live example: build it with me
A complete, runnable walkthrough with real code (Python and/or TS), every important line commented.
Show the commands to run it and what output to expect.

## Today's challenge
**Problem statement:** the real-world problem, who has it, why it hurts.
**Must have:** bullet list. **Stretch goals:** bullet list.

## Step-by-step plan
Numbered steps a student can follow without getting stuck.

## Ship it: deploy + push to GitHub
Exact commands (git init / gh repo create / deploy steps for the target platform), how to put secrets
in env vars, and what the README must contain.

## How professionals do it (going deeper)
Production practices, trade-offs, common mistakes and how to debug them.

## Check yourself
5–7 questions (mix of "explain why" and "what would happen if"), answers hidden with
<details><summary>Answer</summary>...</details>.

## Learn more
3–6 links to official docs / high-quality free resources (verified current).
```

Length: aim for 250–450 lines per day. Depth over fluff. No filler motivational talk.
Code must be correct for current versions (Python 3.12+, Node 22 LTS+, Next.js 16, React 19, FastAPI current,
Pydantic v2, SQLAlchemy 2.x, Tailwind v4). When unsure of a current version/API, check the official docs with web search.
Never put real API keys in examples; use `.env` + `os.environ[...]` / `process.env...`.
Platform free tiers change: say "check the pricing page" instead of hard numbers.
