# Day 41 — Advanced RAG: hybrid search, re-ranking, local models with Ollama

> **Goal:** make yesterday's syllabus bot measurably better with hybrid search and re-ranking, run it fully offline with Ollama, and prove the improvement with numbers. · **Time:** ~5 hours · **You will ship:** Syllabus RAG v2 with an evaluation report, on Hugging Face Spaces (Docker) or Render

## Why this matters in the real world

"It feels better" is not engineering. When Zomato's search team or a bank's document-AI team changes retrieval, they
show a table: *hit rate went from 72% to 89%, p95 latency +40 ms, cost per query unchanged*. Today you learn the three
upgrades almost every production RAG system uses — keyword + vector **hybrid search**, a **re-ranker**, and the option to
run **local models** for privacy or zero cost — and the habit that matters most: **measure before and after**.

## Concepts, explained simply

### Why vector search alone misses things

Embeddings are great at meaning but fuzzy on exact tokens. Ask "What is CS301?" or "syllabus for BCNF" and the vector
for "CS301" is not very different from "CS302". A librarian who only understands *topics* will hand you the right shelf
but maybe the wrong book. Keyword search is the librarian who reads exact titles — dumb about meaning, perfect on codes,
names, numbers and rare terms.

**The engineer's version:** lexical retrieval (BM25 or Postgres full-text search) scores documents by term matches,
weighting rare terms higher. Dense (vector) retrieval scores by semantic similarity. They fail on *different* queries,
so combining them raises recall.

### Postgres full-text search in 60 seconds

- `to_tsvector('english', text)` → normalised lexemes: "Normalisation forms" → `'form':2 'normalis':1`.
- `websearch_to_tsquery('english', 'BCNF "third normal form" -SQL')` → a query that understands quotes, `OR`, and `-`.
- `@@` tests a match; `ts_rank_cd` scores it.
- A **stored generated column** + **GIN index** makes it fast.
- `'english'` stems words (good for prose); `'simple'` keeps tokens as-is (better for codes like `cs301`).

### Reciprocal Rank Fusion (RRF): merging two ranked lists fairly

Vector search returns cosine distances (0–2); keyword search returns `ts_rank` scores (unbounded). Adding them is like
adding marks out of 10 to marks out of 100. RRF ignores raw scores and uses only **positions**:

```
RRF_score(chunk) = Σ over lists   1 / (k + rank_in_that_list)        k = 60 (standard default)

chunk   vector rank   keyword rank   score
 A           1             —        1/61            = 0.01639
 B           3             1        1/63 + 1/61     = 0.03227   ← wins: both methods like it
 C           2             5        1/62 + 1/65     = 0.03151
```

A chunk liked by both methods beats one loved by only one. `k` dampens the advantage of rank 1 over rank 2.

### Re-ranking: a second, more careful reader

The embedding model is a **bi-encoder**: it encodes the question and each chunk *separately*, so it's fast enough to scan
millions of chunks — but it never sees them together. A **cross-encoder** reads `(question, chunk)` as *one* input and
outputs a relevance score. Much more accurate, much slower — so you use it only on the top 20–50 candidates.

```mermaid
flowchart LR
    Q[Question] --> V[Vector top 30]
    Q --> K[Keyword top 30]
    V --> F[RRF fuse → top 30]
    K --> F
    F --> R[Cross-encoder re-rank]
    R --> T[Top 5 → LLM]
```

Re-ranker options: local and free `sentence-transformers` `CrossEncoder` (e.g. `cross-encoder/ms-marco-MiniLM-L6-v2`
for English, `BAAI/bge-reranker-v2-m3` for multilingual), or hosted APIs such as Voyage `rerank-3` / `rerank-3-lite` and
Cohere Rerank (paid; check pricing pages).

### Local models with Ollama

Ollama runs open-weight models on your laptop and exposes an OpenAI-compatible API at `http://localhost:11434/v1`, plus
a native API with JSON-schema-constrained output. Why bother? **Privacy** (student data never leaves the machine),
**zero per-token cost**, offline demos. Costs: your hardware, slower generation, and noticeably weaker reasoning and
Indian-language quality than frontier models — which is exactly why you measure.

### Measuring retrieval: the numbers that matter

For each test question you know the page(s) that contain the answer.

- **Hit rate@k** — % of questions where a correct page appears in the top k. ("Did the answer even reach the model?")
- **MRR (mean reciprocal rank)** — average of `1 / rank of first correct result`. Rewards putting it at #1, not #5.
- **Latency p50/p95** and **cost per question.**
- Answer-level: **citation-verified rate** and "refused when it should / answered when it should".

## Live example: build it with me

Start from Day 40's repo. Add dependencies:

```bash
uv add ollama   # sentence-transformers is already installed (CrossEncoder lives there)
# install Ollama from ollama.com, then:
ollama pull llama3.2          # ~2 GB; use a bigger model if you have 16 GB+ RAM
```

`migrations/002_fulltext.sql`:

```sql
ALTER TABLE chunks
  ADD COLUMN IF NOT EXISTS tsv tsvector
  GENERATED ALWAYS AS (to_tsvector('english', content)) STORED;   -- kept in sync automatically
CREATE INDEX IF NOT EXISTS chunks_tsv_gin ON chunks USING gin (tsv);
```

`rag/retrieval.py`:

```python
from functools import lru_cache

from rag.ingest import embed


def vector_search(conn, question: str, document_id: int, n: int = 30) -> list[int]:
    qvec = embed([question])[0]
    rows = conn.execute(
        "SELECT id FROM chunks WHERE document_id = %s ORDER BY embedding <=> %s LIMIT %s",
        (document_id, qvec, n),
    ).fetchall()
    return [r[0] for r in rows]                       # chunk ids, best first


def keyword_search(conn, question: str, document_id: int, n: int = 30) -> list[int]:
    rows = conn.execute(
        """SELECT id FROM chunks, websearch_to_tsquery('english', %s) AS q
           WHERE document_id = %s AND tsv @@ q
           ORDER BY ts_rank_cd(tsv, q) DESC LIMIT %s""",
        (question, document_id, n),
    ).fetchall()
    return [r[0] for r in rows]


def rrf(ranked_lists: list[list[int]], k: int = 60) -> list[tuple[int, float]]:
    """Reciprocal Rank Fusion: combine rankings using positions only."""
    scores: dict[int, float] = {}
    for ranking in ranked_lists:
        for rank, chunk_id in enumerate(ranking, start=1):
            scores[chunk_id] = scores.get(chunk_id, 0.0) + 1.0 / (k + rank)
    return sorted(scores.items(), key=lambda kv: kv[1], reverse=True)


def fetch_chunks(conn, ids: list[int]) -> list[dict]:
    rows = conn.execute("SELECT id, page, content FROM chunks WHERE id = ANY(%s)", (ids,)).fetchall()
    by_id = {r[0]: {"chunk_id": r[0], "page": r[1], "content": r[2]} for r in rows}
    return [by_id[i] for i in ids if i in by_id]      # preserve the ranked order


@lru_cache
def cross_encoder():
    from sentence_transformers import CrossEncoder
    return CrossEncoder("cross-encoder/ms-marco-MiniLM-L6-v2")   # English; try BAAI/bge-reranker-v2-m3 for Hindi


def rerank(question: str, chunks: list[dict], top_n: int = 5) -> list[dict]:
    ranked = cross_encoder().rank(question, [c["content"] for c in chunks])  # [{'corpus_id', 'score'}], best first
    return [chunks[r["corpus_id"]] | {"rerank_score": float(r["score"])} for r in ranked[:top_n]]


def search(conn, question: str, document_id: int, method: str = "hybrid_rerank", top_n: int = 5) -> list[dict]:
    if method == "vector":
        return fetch_chunks(conn, vector_search(conn, question, document_id, top_n))
    fused = [cid for cid, _ in rrf([vector_search(conn, question, document_id),
                                    keyword_search(conn, question, document_id)])]
    if method == "hybrid":
        return fetch_chunks(conn, fused[:top_n])
    if method == "hybrid_rerank":
        return rerank(question, fetch_chunks(conn, fused[:30]), top_n)
    raise ValueError(method)
```

The same fusion can run entirely in SQL (handy when you want one round-trip); this mirrors the pgvector-python example:

```sql
WITH v AS (SELECT id, RANK() OVER (ORDER BY embedding <=> %(qvec)s) AS r
           FROM chunks WHERE document_id = %(doc)s ORDER BY embedding <=> %(qvec)s LIMIT 30),
     k AS (SELECT id, RANK() OVER (ORDER BY ts_rank_cd(tsv, q) DESC) AS r
           FROM chunks, websearch_to_tsquery('english', %(question)s) q
           WHERE document_id = %(doc)s AND tsv @@ q ORDER BY ts_rank_cd(tsv, q) DESC LIMIT 30)
SELECT COALESCE(v.id, k.id) AS id,
       COALESCE(1.0 / (60 + v.r), 0) + COALESCE(1.0 / (60 + k.r), 0) AS score
FROM v FULL OUTER JOIN k ON v.id = k.id
ORDER BY score DESC LIMIT 30;
```

`rag/generate.py` — swappable generator (Claude or local Ollama), same `RagAnswer` schema as Day 40:

```python
import os

from rag.answer import SYSTEM, RagAnswer   # reuse Day 40's prompt and schema

PROVIDER = os.environ.get("LLM_PROVIDER", "anthropic")   # anthropic | ollama


def generate(question: str, chunks: list[dict]) -> tuple[RagAnswer, dict[str, dict]]:
    sources = {f"S{i}": c for i, c in enumerate(chunks, start=1)}
    context = "\n".join(f'<source id="{s}" page="{c["page"]}">\n{c["content"]}\n</source>' for s, c in sources.items())
    user = f"{context}\n\n<question>{question}</question>"

    if PROVIDER == "anthropic":
        import anthropic
        resp = anthropic.Anthropic().messages.parse(
            model=os.environ.get("ANTHROPIC_MODEL", "claude-sonnet-5-5"), max_tokens=4000,
            system=SYSTEM, messages=[{"role": "user", "content": user}], output_format=RagAnswer,
        )
        return resp.parsed_output, sources

    from ollama import chat   # local, free, private
    reply = chat(
        model=os.environ.get("OLLAMA_MODEL", "llama3.2"),
        messages=[{"role": "system", "content": SYSTEM}, {"role": "user", "content": user}],
        format=RagAnswer.model_json_schema(),            # constrain output to the schema
        options={"temperature": 0},                      # open models still accept sampling options
    )
    return RagAnswer.model_validate_json(reply.message.content), sources
```

`eval_retrieval.py` — the scoreboard. `eval.jsonl` has one line per question:
`{"question": "Which unit covers BCNF?", "document_id": 1, "pages": [4]}`

```python
import json
import os
import statistics
import time

import psycopg
from dotenv import load_dotenv
from pgvector.psycopg import register_vector

load_dotenv()
from rag.retrieval import search  # noqa: E402

K = 5
cases = [json.loads(line) for line in open("eval.jsonl", encoding="utf-8")]
conn = psycopg.connect(os.environ["DATABASE_URL"], autocommit=True)
register_vector(conn)

search(conn, cases[0]["question"], cases[0]["document_id"])   # warm-up: load models before timing

print(f"{'method':<15}{'hit@5':>8}{'MRR':>8}{'p50 ms':>9}{'p95 ms':>9}")
for method in ("vector", "hybrid", "hybrid_rerank"):
    hits, rr, times = 0, [], []
    for case in cases:
        t0 = time.perf_counter()
        results = search(conn, case["question"], case["document_id"], method, top_n=K)
        times.append((time.perf_counter() - t0) * 1000)
        ranks = [i for i, c in enumerate(results, start=1) if c["page"] in case["pages"]]
        hits += bool(ranks)
        rr.append(1 / ranks[0] if ranks else 0.0)
    times.sort()
    p95 = times[min(len(times) - 1, int(0.95 * len(times)))]
    print(f"{method:<15}{hits / len(cases):>8.0%}{statistics.mean(rr):>8.2f}{statistics.median(times):>9.0f}{p95:>9.0f}")
```

Run:

```bash
psql "$DATABASE_URL" -f migrations/002_fulltext.sql
uv run eval_retrieval.py
```

Example output on a 30-question set (your numbers will differ — that's the point):

```
method            hit@5     MRR   p50 ms   p95 ms
vector              73%    0.58       41       77
hybrid              87%    0.66       55       96
hybrid_rerank       93%    0.81      182      260
```

Read it like an engineer: hybrid fixed the code/acronym questions; re-ranking mostly improved *ordering* (MRR) at the
cost of ~130 ms on CPU. Then run answers end-to-end with `LLM_PROVIDER=ollama` and with Claude, and compare
citation-verified rate and refusals on the same questions.

## Today's challenge

**Problem statement:** students complain the Day 40 bot "can't find CS301" and sometimes cites the wrong page; the
college also asks whether it can run on a campus server without sending data outside. Upgrade the bot and *prove*
the improvement.

**Must have:**
- Generated `tsvector` column + GIN index; keyword search with `websearch_to_tsquery`.
- RRF in Python (and optionally the SQL version), with unit tests on a hand-made example.
- Cross-encoder re-ranking of the top 30 fused results.
- `eval.jsonl` with at least 30 questions (include codes, acronyms, paraphrases, and 5 unanswerable ones).
- Scoreboard table (hit@5, MRR, p50/p95) for vector vs hybrid vs hybrid+rerank in the README.
- `LLM_PROVIDER=ollama` mode that works with no internet after models are pulled.

**Stretch goals:**
- Tune: try chunk sizes 150/220/350 words and RRF `k` 20/60/100; keep a results log.
- Add a "query rewrite" step (a cheap model turns "wats the passing marks??" into a clean search query) and measure it.
- Local embeddings via Ollama (`embeddinggemma`) — new vector dimension, so re-ingest into a separate table and compare.

## Step-by-step plan

1. **Baseline first.** Write `eval.jsonl` and `eval_retrieval.py` with only the `vector` method. Save the numbers.
2. Run the full-text migration; test `keyword_search` alone on "CS301" and "BCNF" queries.
3. Implement `rrf`; test it with the table above (B should beat A and C).
4. Add `hybrid` to the eval; compare. Look at questions that changed (fixed *and* broken).
5. Add `rerank`; compare; note the latency cost.
6. Install Ollama, pull a model, run `generate` with `LLM_PROVIDER=ollama`; compare answers against Claude on 10
   questions (correct? cited correctly? refused when it should?).
7. Wire `search(..., "hybrid_rerank")` + `generate` into the `/ask` endpoint behind an env flag.
8. Write the README results section: table, 3 example questions that improved, 1 that still fails and why.

## Ship it: deploy + push to GitHub

```bash
uv export --no-hashes > requirements.txt
git add . && git commit -m "Hybrid search + re-ranking + eval scoreboard"
git push
```

**Hugging Face Spaces (Docker SDK):** create a Space with SDK "Docker", add this front matter to its `README.md`, and a
`Dockerfile`:

```yaml
---
title: Syllabus RAG v2
sdk: docker
app_port: 7860
---
```

```dockerfile
FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "7860"]
```

Add `ANTHROPIC_API_KEY` and `DATABASE_URL` as Space **secrets**, `LLM_PROVIDER=anthropic` as a variable. Hosted Spaces
can't reach the Ollama on your laptop, so the deployed demo uses Claude; document the offline mode for local/campus use.
Render works the same way as Day 40.

**README must contain:** the scoreboard table, what each upgrade fixed (examples), latency/cost trade-offs, how to run
fully offline with Ollama, and the eval file format.

## How professionals do it (going deeper)

- **Eval set hygiene.** Write questions the way real users type (typos, Hinglish, vague). Keep a held-out set you don't
  tune on, or you'll overfit to your own 30 questions.
- **Look at failures, not averages.** Print every question whose hit changed between methods; the patterns tell you
  what to fix next (tables? acronyms? multi-page answers?).
- **Re-ranker placement.** Re-rank 20–50 candidates, not 500 — cost and latency grow linearly. Cache re-ranker results
  for popular questions.
- **Language configs.** Postgres has no Hindi stemmer; for Indian-language text use the `'simple'` config or a separate
  column, and rely more on multilingual embeddings and re-rankers.
- **Score thresholds** from re-rankers are more meaningful than cosine similarity for "refuse if irrelevant" — calibrate
  them on your eval's unanswerable questions.
- **Local model reality check.** A small local model may produce valid JSON but weaker answers or wrong citations. Your
  citation verifier (Day 40) protects you; your eval tells you whether it's good enough.
- **Common mistakes:** comparing methods on different data; forgetting the warm-up (first call includes model loading);
  tuning on the test set; adding re-ranking without checking latency budgets.

## Check yourself

1. Why does RRF use ranks instead of adding the raw scores from both searches?
   <details><summary>Answer</summary>The scores are on different, incomparable scales (cosine distance vs ts_rank). Ranks are comparable, robust to outliers, and need no normalisation or tuning beyond k.</details>
2. Give a query where keyword search beats vector search, and one where the reverse is true.
   <details><summary>Answer</summary>Keyword wins on exact codes/names/numbers, e.g. "CS301 credits". Vector wins on paraphrases with no shared words, e.g. "how do I avoid failing" matching "minimum passing criterion".</details>
3. Why can't we use the cross-encoder to search all chunks directly?
   <details><summary>Answer</summary>It must run the model on every (question, chunk) pair at query time — thousands of forward passes per question. Bi-encoders precompute chunk vectors once, so search is a fast index lookup.</details>
4. Hit@5 stayed the same after adding re-ranking but MRR rose from 0.66 to 0.81. What happened?
   <details><summary>Answer</summary>The same correct chunks were already in the top 5, but re-ranking moved them nearer to #1. Better ordering helps the LLM and lets you send fewer chunks.</details>
5. What happens if you run the eval without a warm-up call?
   <details><summary>Answer</summary>The first query's latency includes loading the embedding and re-ranker models, inflating p95/p50 for whichever method runs first and making the comparison unfair.</details>
6. Name two reasons a college might prefer the Ollama mode despite lower quality.
   <details><summary>Answer</summary>Data privacy (student and internal documents never leave campus) and zero per-token cost / offline availability. Also no dependency on an external API's uptime.</details>

## Learn more

- [pgvector hybrid search example (RRF)](https://github.com/pgvector/pgvector-python) · [pgvector README](https://github.com/pgvector/pgvector)
- [PostgreSQL full-text search: parsing and ranking](https://www.postgresql.org/docs/current/textsearch-controls.html)
- [Reciprocal Rank Fusion paper (Cormack et al., 2009)](https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf)
- [Sentence Transformers: CrossEncoder usage](https://sbert.net/docs/cross_encoder/usage/usage.html) · [Voyage reranker](https://docs.voyageai.com/docs/reranker)
- [Ollama OpenAI compatibility](https://docs.ollama.com/api/openai-compatibility) · [Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)
- [Contextual Retrieval (Anthropic)](https://www.anthropic.com/news/contextual-retrieval)
