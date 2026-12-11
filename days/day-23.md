# Day 23 — ORMs + migrations + indexes (SQLAlchemy 2.x / SQLModel + Alembic; Drizzle)

> **Goal:** move the Day 21 Library API onto Postgres using an ORM, evolve the schema safely with migrations, and make queries fast with indexes while avoiding the N+1 trap. · **Time:** ~5 hours · **You will ship:** Library API on Render backed by Neon Postgres

## Why this matters in the real world
On Day 22 you wrote raw SQL. In a real codebase with 80 tables and 15 developers, raw SQL strings everywhere become
hard to refactor and easy to break. Most product teams (Instagram's Django, Shopify's Rails, countless FastAPI shops)
use an ORM for everyday CRUD and drop to SQL for heavy reports. The other half of the story is **migrations**: Swiggy
cannot "drop the database and recreate it" when adding a column — millions of live orders are in there. Migrations are
version control for your schema. And when a page that took 40 ms suddenly takes 4 seconds, the cause is almost always a
missing index or an N+1 query — the two topics of today's "going deeper".

## Concepts, explained simply

### 1. What an ORM does (and doesn't)
Analogy: an interpreter at a meeting. You speak Python (`session.get(Book, 42)`), the interpreter speaks SQL
(`SELECT … FROM books WHERE id = 42`) to the database and translates the answer back into a Python object.

The engineer's version: an ORM (Object-Relational Mapper) maps classes to tables and instances to rows. SQLAlchemy has
two layers: **Core** (a Python SQL expression builder) and the **ORM** (identity map + unit of work). The `Session`
tracks objects you load or add; on `commit()` it works out the INSERT/UPDATE/DELETE statements to send, in a transaction.
The ORM does *not* remove the need to understand SQL — it generates SQL, and you must know whether that SQL is good.

### 2. SQLAlchemy 2.x style
SQLAlchemy 2.0 introduced typed models: `Mapped[int]` + `mapped_column(...)`, and queries built with `select()`
and executed with `session.execute()` / `session.scalars()`. Old tutorials using `session.query(...)` are the legacy 1.x style — still works, but don't learn it first.

**SQLModel** (by FastAPI's author) is a thin layer that makes one class act as both a Pydantic model and a SQLAlchemy
table. Great for small apps; we'll use plain SQLAlchemy 2.x today because it is what you'll meet in most companies, and show the SQLModel equivalent.

### 3. Migrations: git for your schema
Analogy: renovating a hostel while students still live in it. You don't demolish the building; you follow a numbered
plan: "step 7: add a shelf to every room", and every hostel (dev laptop, staging, production) applies the same steps in order.

The engineer's version: Alembic stores numbered revision files, each with `upgrade()` and `downgrade()`. A table
`alembic_version` in the database records which revision it's at. `alembic revision --autogenerate` diffs your models
against the live DB and drafts a migration — **always read it**; autogenerate can't detect renames (it sees drop + add, which loses data).

```mermaid
flowchart LR
    A[edit models.py] --> B[alembic revision --autogenerate]
    B --> C[read + fix the generated file]
    C --> D[alembic upgrade head locally]
    D --> E[commit to git]
    E --> F[deploy runs alembic upgrade head]
```

### 4. Indexes: the book's index page
Without an index, finding "Kalam" means reading every row (a **sequential scan**) — like flipping every page of a
textbook. An index is a sorted structure (a **B-tree**) pointing to rows — like the index at the back of the book.

The engineer's version: a B-tree index makes `=`, `<`, `>`, `BETWEEN`, `ORDER BY` and prefix `LIKE 'abc%'` fast (O(log n)).
Costs: extra disk, and every INSERT/UPDATE must also update every index. Rules of thumb:
- Postgres auto-indexes PRIMARY KEY and UNIQUE columns, but **not foreign keys** — index FK columns you join or filter on.
- Composite index `(member_id, borrowed_at)` serves `WHERE member_id = ?` and `WHERE member_id = ? ORDER BY borrowed_at`, but not `WHERE borrowed_at > ?` alone (leftmost-prefix rule).
- `LIKE '%kalam%'` can't use a B-tree; use the `pg_trgm` extension with a GIN index, or full-text search.
- Verify with `EXPLAIN ANALYZE`, never by guessing.

### 5. The N+1 query problem
You show 50 loans with each member's name. Code: load 50 loans (1 query), then for each loan touch `loan.member.name`
— the ORM lazily runs one query per loan (50 queries). Total 51. On a cloud DB with 5 ms round-trips, that's 255 ms of
pure waiting, and it grows with the page size.

Fix: tell the ORM to load relationships up front — `selectinload(Loan.member)` (one extra `WHERE id IN (...)` query)
or `joinedload` (a JOIN in the same query). Result: 2 queries instead of 51.

## Live example: build it with me

```bash
cd library-api            # your Day 21 project
uv add "sqlalchemy>=2.0" "psycopg[binary]" alembic python-dotenv
```

### `db.py` — engine and session
```python
import os
from collections.abc import Iterator
from dotenv import load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker, Session

load_dotenv()
# "postgresql+psycopg://" tells SQLAlchemy to use the psycopg 3 driver.
DATABASE_URL = os.environ["DATABASE_URL"]
engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,   # test connections before use (cloud DBs drop idle ones)
    echo=os.environ.get("SQL_ECHO") == "1",  # print every SQL statement: your N+1 detector
)
SessionLocal = sessionmaker(engine, expire_on_commit=False)

def get_session() -> Iterator[Session]:
    """FastAPI dependency: one session per request, always closed."""
    with SessionLocal() as session:
        yield session
```

### `models.py` — tables as typed classes
```python
from datetime import datetime
from sqlalchemy import ForeignKey, String, CheckConstraint, Index, func
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

class Base(DeclarativeBase):
    pass

class Book(Base):
    __tablename__ = "books"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(200))
    author: Mapped[str] = mapped_column(String(120), index=True)   # we filter by author
    isbn: Mapped[str] = mapped_column(String(13), unique=True)      # unique => auto-indexed
    copies: Mapped[int] = mapped_column(default=1)
    loans: Mapped[list["Loan"]] = relationship(back_populates="book")
    __table_args__ = (CheckConstraint("copies >= 0", name="copies_non_negative"),)

class Member(Base):
    __tablename__ = "members"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    email: Mapped[str] = mapped_column(String(255), unique=True)
    loans: Mapped[list["Loan"]] = relationship(back_populates="member")

class Loan(Base):
    __tablename__ = "loans"
    id: Mapped[int] = mapped_column(primary_key=True)
    book_id: Mapped[int] = mapped_column(ForeignKey("books.id"), index=True)  # FKs are NOT auto-indexed
    member_id: Mapped[int] = mapped_column(ForeignKey("members.id"))
    borrowed_at: Mapped[datetime] = mapped_column(server_default=func.now())
    returned_at: Mapped[datetime | None]          # Optional => nullable column
    book: Mapped[Book] = relationship(back_populates="loans")
    member: Mapped[Member] = relationship(back_populates="loans")
    # Composite index for "this member's loans, newest first"
    __table_args__ = (Index("ix_loans_member_borrowed", "member_id", "borrowed_at"),)
```

### Alembic setup
```bash
uv run alembic init migrations
```
Edit `migrations/env.py` so Alembic knows your models and URL (replace the `target_metadata = None` line and add the URL):
```python
import os
from dotenv import load_dotenv
from models import Base

load_dotenv()
config.set_main_option("sqlalchemy.url", os.environ["DATABASE_URL"])
target_metadata = Base.metadata
```
```bash
uv run alembic revision --autogenerate -m "create books members loans"
# open migrations/versions/xxxx_create_books_members_loans.py and READ it
uv run alembic upgrade head          # applies it; check with \dt in psql
uv run alembic current               # shows the revision the DB is at
```

### `main.py` — routes using the session
```python
from fastapi import FastAPI, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, selectinload
from datetime import datetime
from db import get_session
from models import Book, Loan, Member

app = FastAPI(title="Library API (Postgres)")

class BookIn(BaseModel):
    title: str
    author: str
    isbn: str
    copies: int = 1

class BookOut(BookIn):
    model_config = ConfigDict(from_attributes=True)   # build from ORM objects
    id: int

class LoanOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: int
    book_title: str
    member_name: str
    borrowed_at: datetime

@app.post("/v1/books", response_model=BookOut, status_code=201)
def create_book(body: BookIn, db: Session = Depends(get_session)):
    book = Book(**body.model_dump())
    db.add(book)
    try:
        db.commit()                      # INSERT happens here
    except IntegrityError:               # UNIQUE(isbn) violated — the DB is the source of truth
        db.rollback()
        raise HTTPException(409, "ISBN already exists")
    return book

@app.get("/v1/books", response_model=list[BookOut])
def list_books(author: str | None = None, limit: int = 20, cursor: int = 0,
               db: Session = Depends(get_session)):
    stmt = select(Book).where(Book.id > cursor).order_by(Book.id).limit(min(limit, 100))
    if author:
        stmt = stmt.where(Book.author == author)   # uses ix_books_author
    return db.scalars(stmt).all()

@app.post("/v1/books/{book_id}/borrow/{member_id}", status_code=201)
def borrow(book_id: int, member_id: int, db: Session = Depends(get_session)):
    if db.get(Member, member_id) is None:
        raise HTTPException(404, "Member not found")
    # Atomic conditional decrement: no read-then-write race.
    result = db.execute(
        update(Book).where(Book.id == book_id, Book.copies > 0)
        .values(copies=Book.copies - 1).returning(Book.id)
    )
    if result.first() is None:
        db.rollback()
        raise HTTPException(status.HTTP_409_CONFLICT, "No copies available (or no such book)")
    loan = Loan(book_id=book_id, member_id=member_id)
    db.add(loan)
    db.commit()                          # decrement + loan insert commit together
    return {"loan_id": loan.id}

@app.get("/v1/loans", response_model=list[LoanOut])
def list_loans(db: Session = Depends(get_session)):
    # selectinload = 1 query for loans + 1 for members + 1 for books, NOT 1 + 2N.
    stmt = (select(Loan)
            .options(selectinload(Loan.member), selectinload(Loan.book))
            .order_by(Loan.borrowed_at.desc()).limit(50))
    return [
        LoanOut(id=l.id, book_title=l.book.title, member_name=l.member.name, borrowed_at=l.borrowed_at)
        for l in db.scalars(stmt)
    ]
```

### See the N+1 with your own eyes
```bash
SQL_ECHO=1 uv run fastapi dev main.py
curl localhost:8000/v1/loans
```
With `.options(...)` you'll see 3 SELECTs in the log. Delete the `.options(...)` line, call again with 50 loans, and
watch ~101 SELECTs scroll by. That log is the single best N+1 detector you have.

### Prove an index works
```sql
EXPLAIN ANALYZE SELECT * FROM books WHERE author = 'R. K. Narayan';
-- with 100k rows and no index:  Seq Scan on books ... (actual time=0.02..18.4 ms)
-- with ix_books_author:          Index Scan using ix_books_author on books ... (actual time=0.03..0.05 ms)
```
(Generate 100k rows with `INSERT … SELECT … FROM generate_series(1,100000)` as on Day 22.)

### The SQLModel equivalent (for comparison)
```python
from sqlmodel import SQLModel, Field

class Book(SQLModel, table=True):          # one class = Pydantic schema AND table
    id: int | None = Field(default=None, primary_key=True)
    title: str = Field(max_length=200)
    author: str = Field(index=True)
    isbn: str = Field(unique=True, max_length=13)
    copies: int = Field(default=1, ge=0)
```

### Drizzle in 20 lines (TypeScript)
Drizzle is a popular TS ORM: schema in TS, SQL-like query builder, migrations via `drizzle-kit`.
```ts
// src/schema.ts
import { pgTable, integer, varchar, index } from "drizzle-orm/pg-core";
export const books = pgTable("books", {
  id: integer().primaryKey().generatedAlwaysAsIdentity(),
  title: varchar({ length: 200 }).notNull(),
  author: varchar({ length: 120 }).notNull(),
  isbn: varchar({ length: 13 }).notNull().unique(),
  copies: integer().notNull().default(1),
}, (t) => [index("ix_books_author").on(t.author)]);

// src/query.ts
import { drizzle } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { books } from "./schema";
const db = drizzle(process.env.DATABASE_URL!);
const kalam = await db.select().from(books).where(eq(books.author, "A. P. J. Abdul Kalam"));
```
`npx drizzle-kit generate` creates SQL migration files; `npx drizzle-kit migrate` applies them. Same idea as Alembic.

## Today's challenge
**Problem statement:** The Day 21 Library API forgets everything on restart because data lives in a Python dict. The
librarian needs it to survive restarts, handle 100k books, and support schema changes without losing data.

**Must have:**
- Books, members and loans in Postgres via SQLAlchemy 2.x models.
- Alembic with at least 2 migrations: the initial one, and a second that adds `books.published_year` (nullable).
- Borrow with an atomic conditional `UPDATE` and 409 when no copies are left.
- `/v1/loans` and `/v1/members/{id}/loans` with no N+1 (prove it with `SQL_ECHO=1`).
- Indexes on `author`, `loans.book_id`, and `(member_id, borrowed_at)`; `EXPLAIN ANALYZE` before/after in the README.

**Stretch goals:**
- Fuzzy title search with `pg_trgm` + a GIN index, created in an Alembic migration via `op.execute`.
- A pytest suite running against a throwaway Postgres (Docker) that runs `alembic upgrade head` first.
- Port the books table + list endpoint to Hono + Drizzle against the same Neon DB.

## Step-by-step plan
1. Create a Neon branch/database for this project; set `DATABASE_URL=postgresql+psycopg://...` in `.env`.
2. Write `db.py` and `models.py`; run `alembic init`, edit `env.py`, autogenerate, read, upgrade.
3. Port each Day 21 route to use `Session`; keep the same URLs and status codes.
4. Seed 100k books with SQL; time `GET /v1/books?author=...` before and after adding the index.
5. Build `/v1/loans`, turn on `SQL_ECHO`, deliberately cause N+1, then fix it with `selectinload`.
6. Add `published_year` to the model, autogenerate migration #2, review it, upgrade, and test `alembic downgrade -1` then `upgrade head`.
7. Update README with the evidence (query counts, EXPLAIN output).

## Ship it: deploy + push to GitHub
```bash
uv export --no-hashes --format requirements-txt > requirements.txt
git add . && git commit -m "Library API on Postgres with Alembic + indexes"
git push
```
Render service settings:
- Build command: `pip install -r requirements.txt`
- **Pre-deploy command:** `alembic upgrade head` (runs migrations before the new version gets traffic; if your plan lacks pre-deploy, use start command `alembic upgrade head && uvicorn main:app --host 0.0.0.0 --port $PORT`)
- Start command: `uvicorn main:app --host 0.0.0.0 --port $PORT`
- Env var `DATABASE_URL` = your Neon URL with `postgresql+psycopg://` prefix.

README: architecture sentence, migration commands, the index and N+1 evidence, and the live `/docs` link.

## How professionals do it (going deeper)
- **Expand → migrate → contract.** To rename `author` to `author_name` with zero downtime: add the new column, deploy code that writes both, backfill, switch reads, then drop the old column in a later release. Never do a rename in one step on a live system.
- **Dangerous migrations.** `ALTER TABLE … ADD COLUMN … NOT NULL DEFAULT …` is fast in modern Postgres, but adding an index on a big table locks writes — use `CREATE INDEX CONCURRENTLY` (in Alembic: `op.create_index(..., postgresql_concurrently=True)` inside an `autocommit_block()`).
- **Too many indexes** slow writes and waste memory. Check `pg_stat_user_indexes` for indexes with `idx_scan = 0`.
- **Session lifetime = one request.** Sharing a session across requests or threads causes bizarre bugs. FastAPI dependencies with `yield` are the standard pattern.
- **Async?** SQLAlchemy has `AsyncSession` + `create_async_engine("postgresql+psycopg://...")`. Use it when your app does lots of concurrent I/O; sync is simpler and perfectly fine for most CRUD apps.
- **Connection pooling.** Serverless platforms open many connections; use Neon's pooled connection string (PgBouncer) for those.
- **ORM escape hatch.** For complex reports, write SQL with `text()` or Core. "ORM for CRUD, SQL for analytics" is a healthy rule.

## Check yourself
1. Why doesn't Postgres automatically index foreign key columns, and when should you add one?
<details><summary>Answer</summary>Indexes cost write speed and space, and not every FK is queried from the child side. Add one when you filter or join on it (e.g. "all loans of book X") or delete parent rows often (the FK check scans the child table).</details>

2. Autogenerate produced `drop_column('author')` + `add_column('author_name')`. What happens if you run it in production?
<details><summary>Answer</summary>All author data is deleted. Alembic can't detect renames. Replace it with `op.alter_column('books', 'author', new_column_name='author_name')` or an expand/contract sequence.</details>

3. A page lists 100 loans and the log shows 201 queries. Diagnose and fix.
<details><summary>Answer</summary>N+1: one query for loans, then lazy loads for each loan's member and book (2 × 100). Add `.options(selectinload(Loan.member), selectinload(Loan.book))` (or joinedload) so it becomes ~3 queries.</details>

4. Why is `UPDATE books SET copies = copies - 1 WHERE id = :id AND copies > 0` safer than reading copies in Python and writing back?
<details><summary>Answer</summary>The check and the write happen in one atomic statement under a row lock, so two concurrent borrowers can't both see copies = 1 and both succeed. Read-then-write has a race window.</details>

5. Will an index on `(member_id, borrowed_at)` help `WHERE borrowed_at > now() - interval '7 days'`?
<details><summary>Answer</summary>Generally no — B-tree composite indexes are ordered by the leftmost column first, so filtering only on the second column can't seek efficiently. You'd need an index on `borrowed_at`.</details>

6. What does `alembic_version` hold and what goes wrong if someone edits the schema by hand in production?
<details><summary>Answer</summary>It holds the current revision id. Hand edits make the real schema drift from what migrations believe; the next migration may fail or autogenerate will produce wrong diffs. All schema changes should go through migrations.</details>

## Learn more
- SQLAlchemy 2.0 Unified Tutorial: https://docs.sqlalchemy.org/en/20/tutorial/index.html
- SQLAlchemy — Relationship loading techniques (selectinload/joinedload): https://docs.sqlalchemy.org/en/20/orm/queryguide/relationships.html
- Alembic tutorial: https://alembic.sqlalchemy.org/en/latest/tutorial.html
- SQLModel docs: https://sqlmodel.tiangolo.com/
- Drizzle ORM — Get started with PostgreSQL: https://orm.drizzle.team/docs/get-started-postgresql
- PostgreSQL — Using EXPLAIN: https://www.postgresql.org/docs/current/using-explain.html
