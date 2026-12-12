# Day 39 — Embeddings + vector search (pgvector)

> **Goal:** turn text into numbers that capture meaning, store them in Postgres with pgvector, and search by meaning instead of exact words. · **Time:** ~5 hours · **You will ship:** semantic search over college notices (FastAPI + Neon Postgres with pgvector)

## Why this matters in the real world

A student types "when can I pay fees without fine" and the notice they need is titled "Revised schedule for even
semester remittance — penalty waiver till 20 Jan". Zero words in common; `LIKE '%fees%'` finds nothing. Flipkart's
"similar products", Spotify's "songs like this", Naukri's job matching and every RAG chatbot (tomorrow) use the same
trick: **embeddings** + **nearest-neighbour search**. Today you build it with tools you already know — Postgres and
Python — instead of a separate vector database.

## Concepts, explained simply

### An embedding is a GPS coordinate for meaning

Imagine a huge map where every sentence has a location. Sentences about fee deadlines sit in one neighbourhood; sentences
about cricket tournaments sit far away. "Pay fees without fine" and "penalty waiver for remittance" land on almost the
same street even though they share no words. To search, you find the query's location and list the nearest neighbours.

**The engineer's version:** an embedding model (a transformer trained with contrastive learning on pairs of related
texts) maps text to a fixed-length vector, e.g. 384 or 1024 floats. Semantically similar texts have vectors pointing in
similar directions. Similarity is usually **cosine similarity** = `a·b / (|a||b|)`, ranging from −1 to 1. If vectors are
normalised to length 1, cosine similarity equals the dot product.

```
          "fee penalty waiver"  ●  ● "pay fees without fine"
                                  ↖ small angle = similar
   origin ●─────────────────────────────────→
                                  ↘ big angle = unrelated
                                     ● "inter-college cricket final"
```

### Choosing an embedding model

| Option | Cost | Dimensions | Notes |
|---|---|---|---|
| `sentence-transformers` locally (e.g. `paraphrase-multilingual-MiniLM-L12-v2`) | free, runs on CPU | 384 | good start; multilingual; private (data never leaves your machine) |
| Ollama `embeddinggemma` | free, local server | model-specific | same `ollama` setup as Day 36 |
| Voyage AI (`voyage-4`, `voyage-4-lite`, `voyage-4-large`) | paid, has a free allowance — check pricing | 1024 default (256/512/2048 selectable) | Anthropic's recommended embeddings partner; separate `input_type` for queries vs documents |
| OpenAI `text-embedding-3-small` / `-large` | paid | 1536 / 3072 (shrinkable via `dimensions`) | widely used |

Anthropic does not sell its own embedding model; pair Claude with any of the above. **Rules that never change:**
use the *same model* for documents and queries; changing models means re-embedding everything; the column dimension must
match the model's output.

### pgvector: vectors inside Postgres

pgvector adds a `vector(n)` column type, distance operators and indexes to Postgres. Neon, Supabase, RDS and Cloud SQL
all support it.

| Operator | Meaning | Use with index ops |
|---|---|---|
| `<->` | Euclidean (L2) distance | `vector_l2_ops` |
| `<=>` | cosine distance (= 1 − cosine similarity) | `vector_cosine_ops` |
| `<#>` | negative inner product | `vector_ip_ops` |

**The engineer's version:** without an index, a query compares against every row (exact, `O(n)` — fine up to ~100k
rows). For more, build an **approximate nearest neighbour (ANN)** index:

- **HNSW** — a multi-layer graph; you enter at the top and greedily hop to closer nodes. Fast, high recall, more memory,
  slower inserts. Tunables: `m`, `ef_construction`, and query-time `hnsw.ef_search`.
- **IVFFlat** — clusters vectors into lists, searches only the nearest lists. Less memory; build it *after* loading data.

ANN trades a little recall for big speed. The index's operator class must match the operator in your `ORDER BY`, or
Postgres silently does a full scan.

### Why keep vectors in Postgres?

One database means one backup, one permission system, transactions, and — crucially — **filters and joins** in the same
query: "notices from the Exam cell, last 30 days, nearest to this query". Dedicated vector DBs (Pinecone, Qdrant) shine
at hundreds of millions of vectors; most apps never get there.

## Live example: build it with me

```bash
mkdir notice-search && cd notice-search
uv init --python 3.12
uv add "fastapi[standard]" "sqlalchemy>=2" "psycopg[binary]" pgvector sentence-transformers python-dotenv
# optional providers: uv add voyageai openai
echo 'DATABASE_URL=postgresql+psycopg://USER:PASSWORD@HOST/neondb?sslmode=require' > .env
echo ".env" >> .gitignore
```

`embedder.py` — one interface, swappable provider:

```python
import os
from functools import lru_cache

PROVIDER = os.environ.get("EMBED_PROVIDER", "local")
DIM = {"local": 384, "voyage": 1024, "openai": 1536}[PROVIDER]   # must equal the vector(n) column


@lru_cache  # load the model once per process (it's ~100 MB)
def _local_model():
    from sentence_transformers import SentenceTransformer
    return SentenceTransformer("sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2")


def embed(texts: list[str], kind: str = "document") -> list[list[float]]:
    """kind = 'document' when indexing, 'query' when searching."""
    if PROVIDER == "local":
        vecs = _local_model().encode(texts, normalize_embeddings=True, batch_size=32)  # unit length
        return vecs.tolist()
    if PROVIDER == "voyage":
        import voyageai
        vo = voyageai.Client()  # VOYAGE_API_KEY from env
        return vo.embed(texts, model="voyage-4-lite", input_type=kind).embeddings
    if PROVIDER == "openai":
        from openai import OpenAI
        resp = OpenAI().embeddings.create(model="text-embedding-3-small", input=texts)  # OPENAI_API_KEY
        return [d.embedding for d in resp.data]
    raise ValueError(PROVIDER)
```

`db.py`:

```python
import os
from datetime import date

from dotenv import load_dotenv
from pgvector.sqlalchemy import Vector
from sqlalchemy import Index, String, Text, create_engine, text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

from embedder import DIM

load_dotenv()
engine = create_engine(os.environ["DATABASE_URL"], pool_pre_ping=True)
Session = sessionmaker(engine)


class Base(DeclarativeBase):
    pass


class Notice(Base):
    __tablename__ = "notices"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(300))
    body: Mapped[str] = mapped_column(Text)
    department: Mapped[str] = mapped_column(String(50), index=True)   # filterable metadata
    published_on: Mapped[date]
    embedding: Mapped[list[float]] = mapped_column(Vector(DIM))
    __table_args__ = (
        Index("ix_notices_embedding_hnsw", "embedding", postgresql_using="hnsw",
              postgresql_with={"m": 16, "ef_construction": 64},
              postgresql_ops={"embedding": "vector_cosine_ops"}),   # matches the <=> operator we query with
    )


def init_db():
    with engine.begin() as conn:
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS vector"))  # must exist before the table
    Base.metadata.create_all(engine)
```

`seed.py` — load sample notices:

```python
from datetime import date

from db import Notice, Session, init_db
from embedder import embed

NOTICES = [
    ("Revised schedule for even semester remittance", "Penalty waiver for fee remittance extended till 20 January.", "Accounts", date(2026, 12, 1)),
    ("Inter-college cricket tournament", "Trials for the college cricket team on the main ground, Saturday 7am.", "Sports", date(2026, 11, 20)),
    ("Hall tickets for end-semester exams", "Download hall tickets from the ERP portal from 5 December.", "Exam", date(2026, 11, 28)),
    ("Library closed for stock verification", "Central library remains closed 10-12 December.", "Library", date(2026, 12, 3)),
    ("Scholarship documents deadline", "Submit income certificate and caste validity for post-matric scholarship by 15 December.", "Scholarship", date(2026, 11, 25)),
    ("परीक्षा शुल्क भरने की अंतिम तिथि", "परीक्षा शुल्क 10 दिसंबर तक बिना विलंब शुल्क के जमा करें।", "Exam", date(2026, 11, 30)),
    ("Hostel mess menu change", "From Monday, breakfast will include poha and upma on alternate days.", "Hostel", date(2026, 12, 2)),
    ("Placement drive: TCS Digital", "Eligible final-year students must register by 8 December. Minimum 60% aggregate.", "Placement", date(2026, 12, 4)),
]

init_db()
texts = [f"{t}\n{b}" for t, b, _, _ in NOTICES]          # embed title + body together
vectors = embed(texts, kind="document")                   # one batched call, not one per notice
with Session() as s:
    s.add_all(Notice(title=t, body=b, department=d, published_on=p, embedding=v)
              for (t, b, d, p), v in zip(NOTICES, vectors))
    s.commit()
print(f"inserted {len(NOTICES)} notices, dim={len(vectors[0])}")
```

`main.py` — search API:

```python
from datetime import date, timedelta

from fastapi import FastAPI, Query
from sqlalchemy import select, text

from db import Notice, Session
from embedder import embed

app = FastAPI(title="Notice search")


@app.get("/search")
def search(q: str = Query(min_length=2, max_length=300), k: int = Query(5, le=20),
           department: str | None = None, days: int | None = None):
    qvec = embed([q], kind="query")[0]
    distance = Notice.embedding.cosine_distance(qvec).label("distance")   # SQL: embedding <=> :qvec
    stmt = select(Notice, distance).order_by(distance).limit(k)
    if department:                                                       # metadata filter in the same query
        stmt = stmt.where(Notice.department == department)
    if days:
        stmt = stmt.where(Notice.published_on >= date.today() - timedelta(days=days))
    with Session() as s:
        s.execute(text("SET LOCAL hnsw.ef_search = 100"))  # higher = better recall, slower (per transaction)
        rows = s.execute(stmt).all()
    return [{"title": n.title, "department": n.department, "published_on": n.published_on.isoformat(),
             "similarity": round(1 - dist, 3)} for n, dist in rows]
```

Run:

```bash
uv run seed.py                       # first run downloads the local model
uv run fastapi dev main.py
curl -s "localhost:8000/search?q=can%20I%20pay%20fees%20without%20fine" | python3 -m json.tool
```

Expected (scores vary slightly):

```json
[
  {"title": "Revised schedule for even semester remittance", "department": "Accounts", "similarity": 0.62},
  {"title": "परीक्षा शुल्क भरने की अंतिम तिथि", "department": "Exam", "similarity": 0.55},
  {"title": "Scholarship documents deadline", "department": "Scholarship", "similarity": 0.31}
]
```

Notice the Hindi notice matched an English query — the multilingual model put both in the same "meaning space".

**Check the index is used** (in Neon's SQL editor; HNSW is chosen when the table is big enough to make it worth it):

```sql
EXPLAIN ANALYZE
SELECT id, title FROM notices ORDER BY embedding <=> (SELECT embedding FROM notices WHERE id = 1) LIMIT 5;
-- look for: Index Scan using ix_notices_embedding_hnsw
```

## Today's challenge

**Problem statement:** college notices are PDFs and WhatsApp forwards with bureaucratic titles; students miss deadlines
because keyword search fails. Build semantic search over notices with filters, so "exam fee last date" finds the
right notice even when it's titled "Remittance schedule" or written in Hindi.

**Must have:**
- `notices` table with `vector(n)` column and HNSW cosine index on Neon.
- Seed at least 30 realistic notices (English + at least 5 in Hindi or Marathi).
- `/search` with `k`, `department` and `days` filters, returning similarity scores.
- `POST /notices` to add a notice (embeds on insert).
- A comparison script: run 10 queries with `ILIKE '%word%'` vs vector search and print which found the right notice.

**Stretch goals:**
- Similarity threshold: return "no good match" when the best similarity is below a value you choose from data.
- "Related notices" endpoint: nearest neighbours of an existing notice's own embedding.
- Swap `EMBED_PROVIDER` to `voyage` (new column dim!) and compare results on your 10 queries.

## Step-by-step plan

1. Create a Neon project; run `CREATE EXTENSION vector;` in its SQL editor to confirm pgvector is available.
2. Write `embedder.py`; in a Python shell, embed two similar and one unrelated sentence and compute dot products by hand.
3. Write `db.py` and `seed.py`; run the seed; inspect rows in Neon (`SELECT title, vector_dims(embedding) FROM notices`).
4. Build `/search`; test 10 natural-language queries; write down misses.
5. Add `POST /notices` with a Pydantic body; embed `title + body` and insert.
6. Write `compare.py` (keyword vs vector) and paste the result table into the README.
7. Experiment: set `normalize_embeddings=False` and see whether cosine results change (they shouldn't — explain why).

## Ship it: deploy + push to GitHub

```bash
uv export --no-hashes > requirements.txt
git init && git add . && git commit -m "Semantic notice search with pgvector"
gh repo create notice-search --public --source=. --push
```

The database already lives on Neon. Deploy the API on Render (start command
`uvicorn main:app --host 0.0.0.0 --port $PORT`) with `DATABASE_URL` and `EMBED_PROVIDER` as environment variables.
Note: the local sentence-transformers model needs ~1 GB RAM with PyTorch; if your free instance runs out of memory, use
`EMBED_PROVIDER=voyage` in production (re-seed with the new dimension) — check each platform's pricing page for limits.

**README must contain:** live URL, the keyword-vs-vector comparison table, which embedding model and why, index type and
parameters, and how to re-embed when switching models.

## How professionals do it (going deeper)

- **Batch embeddings.** Send 32–128 texts per call; one call per row is 50× slower and hits rate limits.
- **Store the model name** (e.g. an `embedding_model` column) so you know which rows to re-embed after an upgrade.
- **Chunk long documents** before embedding (Day 40) — one vector for a 20-page PDF averages away all detail.
- **Filtered ANN pitfall.** HNSW finds the nearest ~`ef_search` candidates *then* applies `WHERE`; a strict filter can
  return fewer than `k` rows. Fixes: raise `hnsw.ef_search`, use pgvector's iterative index scans (see the pgvector
  README), or partial indexes per department.
- **Measure recall.** Compare ANN results with exact search (`SET enable_indexscan = off`) on sample queries; aim for
  >95% overlap.
- **Cost of dimensions.** 1M rows × 1536 floats × 4 bytes ≈ 6 GB before index. Smaller dims (Voyage `output_dimension`,
  OpenAI `dimensions`) or `halfvec` cut storage with small quality loss.
- **Common bugs:** dimension mismatch errors after switching models; using `<->` in queries but `vector_cosine_ops` in
  the index (index ignored); embedding queries with a different model than documents (garbage results).

## Check yourself

1. Why can vector search find a notice that shares no words with the query?
   <details><summary>Answer</summary>The embedding model maps meaning, not spelling, into vector space. It learned from many paraphrase pairs that "fees without fine" and "penalty waiver for remittance" mean similar things, so their vectors point in similar directions.</details>
2. If all vectors are normalised to length 1, why do cosine and inner-product rankings agree?
   <details><summary>Answer</summary>Cosine similarity is a·b divided by the product of lengths; with lengths equal to 1 it is exactly a·b, so ordering by either gives the same ranking.</details>
3. You switch from a 384-dim local model to Voyage (1024-dim). What breaks and what must you do?
   <details><summary>Answer</summary>Inserts fail with a dimension mismatch, and old vectors are in a different space anyway. Create a new column/table with vector(1024), re-embed every document with the new model, rebuild the index, then switch queries.</details>
4. Your HNSW index exists but `EXPLAIN` shows a sequential scan. Two likely causes?
   <details><summary>Answer</summary>The operator doesn't match the index opclass (e.g. `<->` with `vector_cosine_ops`), or the table is so small the planner decides a scan is cheaper. Also check the query has ORDER BY distance + LIMIT.</details>
5. What does raising `hnsw.ef_search` trade?
   <details><summary>Answer</summary>Higher recall (more candidates explored, fewer missed true neighbours) for higher latency per query.</details>
6. Why embed `title + body` rather than only the title?
   <details><summary>Answer</summary>Titles are often vague bureaucratic phrases; the body contains the actual facts (dates, fee, eligibility) a student searches for. Combining them gives the vector the full meaning.</details>

## Learn more

- [pgvector (README: operators, HNSW, IVFFlat, filtering)](https://github.com/pgvector/pgvector)
- [pgvector-python (psycopg 3 and SQLAlchemy)](https://github.com/pgvector/pgvector-python)
- [pgvector on Neon](https://neon.com/docs/extensions/pgvector)
- [Embeddings with Claude (Anthropic guide)](https://platform.claude.com/docs/en/build-with-claude/embeddings)
- [Voyage AI embeddings](https://docs.voyageai.com/docs/embeddings) · [OpenAI embeddings](https://developers.openai.com/api/docs/guides/embeddings)
- [Sentence Transformers documentation](https://sbert.net/)
