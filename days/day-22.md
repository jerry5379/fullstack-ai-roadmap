# Day 22 — SQL + PostgreSQL in depth (joins, transactions, normalization)

> **Goal:** design a normalized relational schema and write real SQL — joins, aggregates, window functions, transactions — with confidence. · **Time:** ~5 hours · **You will ship:** a College Canteen database on Neon + 10 documented queries + a Python report script

## Why this matters in the real world
Zomato's orders, IRCTC's bookings, your bank balance, hospital patient records — almost all of the money-critical
data in the world lives in relational databases, very often PostgreSQL (Instagram, Zerodha, Swiggy and Razorpay have all
written about running Postgres at scale). Why? Because SQL databases promise that money never disappears halfway
through a transfer and that two people cannot book the last seat. ORMs (Day 23) hide SQL, but every slow page and every
data bug you will debug comes down to the SQL underneath. Engineers who read SQL fluently are rare and valued.

## Concepts, explained simply

### 1. Tables, rows, keys
A table is a spreadsheet with strict rules: every column has a type, and every row must obey constraints.

- **Primary key (PK):** the roll number of a row — unique and never null.
- **Foreign key (FK):** a column that points at another table's PK, like "student_id 17" on an order. The database *refuses* an order for a student that does not exist.
- **Constraints:** `NOT NULL`, `UNIQUE`, `CHECK (price > 0)`. They are the last guard when application code has a bug.

The engineer's version: Postgres stores rows in heap pages (8 KB); constraints are checked on every write; FKs
are enforced with internal triggers, so `ON DELETE` behaviour (`RESTRICT`, `CASCADE`, `SET NULL`) must be chosen deliberately.

### 2. Normalization: store each fact once
Bad design — one giant sheet:

| order_id | student_name | student_phone | item | item_price | qty |
|---|---|---|---|---|---|
| 1 | Asha | 98xxxx | Masala Dosa | 60 | 2 |
| 2 | Asha | 98xxxx | Tea | 15 | 1 |

If Asha changes her phone number you must update many rows; miss one and data contradicts itself (an *update anomaly*).
If the Dosa price changes, old orders' totals change too (wrong history!).

- **1NF:** every cell holds one value (no "Dosa, Tea" in one cell).
- **2NF:** every non-key column depends on the *whole* key (in `order_items(order_id, item_id)`, item name depends only on item_id → move it to `menu_items`).
- **3NF:** no column depends on another non-key column (`student_phone` depends on `student`, not on the order).

One subtle, important exception: `order_items.unit_price` *copies* the price at the time of sale. That is not
duplication — it is a different fact ("what we charged then"). Knowing when to snapshot vs. reference is real design skill.

```mermaid
erDiagram
    students ||--o{ orders : places
    orders ||--|{ order_items : contains
    menu_items ||--o{ order_items : "appears in"
    categories ||--o{ menu_items : groups
    students { int id PK  text name  text roll_no UK  numeric wallet }
    orders { int id PK  int student_id FK  timestamptz placed_at  text status }
    order_items { int order_id FK  int item_id FK  int qty  numeric unit_price }
    menu_items { int id PK  text name  numeric price  int category_id FK  bool available }
    categories { int id PK  text name UK }
```

### 3. Joins: combining tables
Analogy: two class lists — one with roll numbers and names, one with roll numbers and marks. A join lines them up by roll number.

- `INNER JOIN` — only rows that match on both sides (students who ordered).
- `LEFT JOIN` — every row from the left, NULLs where the right has no match (all students, even those who never ordered).
- `FULL JOIN` — everything from both sides. `CROSS JOIN` — every combination (rarely what you want).

### 4. GROUP BY, HAVING, and the order SQL really runs in
You *write* `SELECT … FROM … WHERE … GROUP BY … HAVING … ORDER BY … LIMIT`, but the database *thinks* in this order:
`FROM/JOIN → WHERE → GROUP BY → HAVING → SELECT → ORDER BY → LIMIT`.
That is why you cannot use a `SELECT` alias inside `WHERE`, and why `WHERE` filters rows while `HAVING` filters groups.

### 5. Window functions: aggregates that keep the rows
`GROUP BY` squashes rows into one per group. A window function computes over a group but **keeps every row** —
like writing each student's rank next to their marks without hiding anyone.
`RANK() OVER (PARTITION BY category ORDER BY sold DESC)`, running totals with `SUM(...) OVER (ORDER BY day)`,
and "compare with yesterday" with `LAG(revenue) OVER (ORDER BY day)`.

### 6. Transactions and ACID
Analogy: buying from the canteen with a wallet: deduct ₹60 **and** create the order. If the power goes out between
the two steps, you must not lose ₹60 with no order.

- **Atomicity:** all steps happen or none (`BEGIN … COMMIT`, or `ROLLBACK`).
- **Consistency:** constraints hold before and after (wallet never negative thanks to `CHECK`).
- **Isolation:** concurrent transactions do not see each other's half-done work. Postgres default is `READ COMMITTED`; `REPEATABLE READ` and `SERIALIZABLE` are stricter.
- **Durability:** once `COMMIT` returns, it survives a crash (written to the WAL — write-ahead log — first).

The engineer's version: Postgres uses **MVCC** — every update writes a new row version; readers see a snapshot and
never block writers. Two writers to the *same row* do block: the second waits for the first to commit. `SELECT … FOR UPDATE`
locks rows you intend to change, which is how you prevent two people buying the last samosa.

## Live example: build it with me

### Step 1 — run Postgres
Either use Neon (create a project at neon.tech, copy the connection string) or run locally:
```bash
docker run --name canteen-pg -e POSTGRES_PASSWORD=devpass -p 5432:5432 -d postgres:18
psql "postgresql://postgres:devpass@localhost:5432/postgres"
```

### Step 2 — schema (`schema.sql`)
```sql
CREATE TABLE categories (
  id   int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL UNIQUE
);

CREATE TABLE menu_items (
  id          int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name        text NOT NULL UNIQUE,
  price       numeric(8,2) NOT NULL CHECK (price > 0),   -- never float for money!
  category_id int NOT NULL REFERENCES categories(id),
  available   boolean NOT NULL DEFAULT true
);

CREATE TABLE students (
  id      int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  roll_no text NOT NULL UNIQUE,
  name    text NOT NULL,
  wallet  numeric(10,2) NOT NULL DEFAULT 0 CHECK (wallet >= 0)
);

CREATE TABLE orders (
  id         int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  student_id int NOT NULL REFERENCES students(id) ON DELETE RESTRICT,
  placed_at  timestamptz NOT NULL DEFAULT now(),
  status     text NOT NULL DEFAULT 'placed'
             CHECK (status IN ('placed', 'ready', 'collected', 'cancelled'))
);

CREATE TABLE order_items (
  order_id   int NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item_id    int NOT NULL REFERENCES menu_items(id),
  qty        int NOT NULL CHECK (qty BETWEEN 1 AND 20),
  unit_price numeric(8,2) NOT NULL,                      -- price snapshot at sale time
  PRIMARY KEY (order_id, item_id)                        -- composite key
);
```

### Step 3 — seed data (`seed.sql`)
```sql
INSERT INTO categories (name) VALUES ('South Indian'), ('Snacks'), ('Beverages');
INSERT INTO menu_items (name, price, category_id) VALUES
  ('Masala Dosa', 60, 1), ('Idli Vada', 45, 1), ('Samosa', 15, 2),
  ('Vada Pav', 20, 2), ('Tea', 12, 3), ('Cold Coffee', 50, 3);
INSERT INTO students (roll_no, name, wallet) VALUES
  ('CS001', 'Asha', 500), ('CS002', 'Rohan', 120), ('CS003', 'Meera', 0), ('CS004', 'Kabir', 300);

-- 200 random orders over the last 30 days (generate_series = Postgres loop in SQL)
INSERT INTO orders (student_id, placed_at, status)
SELECT 1 + (random() * 3)::int,
       now() - (random() * interval '30 days'),
       'collected'
FROM generate_series(1, 200);

INSERT INTO order_items (order_id, item_id, qty, unit_price)
SELECT o.id, m.id, 1 + (random() * 2)::int, m.price
FROM orders o
CROSS JOIN LATERAL (SELECT id, price FROM menu_items ORDER BY random() LIMIT 2) m;
```
```bash
psql "$DATABASE_URL" -f schema.sql -f seed.sql
```

### Step 4 — the 10 queries (`queries.sql`)
```sql
-- Q1. Menu with category names (INNER JOIN)
SELECT m.name, m.price, c.name AS category
FROM menu_items m JOIN categories c ON c.id = m.category_id
ORDER BY c.name, m.price;

-- Q2. Every student and how many orders they placed, including zero (LEFT JOIN + COUNT of right side)
SELECT s.name, COUNT(o.id) AS orders
FROM students s LEFT JOIN orders o ON o.student_id = s.id
GROUP BY s.id, s.name
ORDER BY orders DESC;

-- Q3. Revenue per day for the last 7 days
SELECT date_trunc('day', o.placed_at)::date AS day,
       SUM(oi.qty * oi.unit_price)          AS revenue
FROM orders o JOIN order_items oi ON oi.order_id = o.id
WHERE o.placed_at >= now() - interval '7 days' AND o.status <> 'cancelled'
GROUP BY day ORDER BY day;

-- Q4. Items that sold more than 40 units (HAVING filters groups)
SELECT m.name, SUM(oi.qty) AS units
FROM order_items oi JOIN menu_items m ON m.id = oi.item_id
GROUP BY m.name
HAVING SUM(oi.qty) > 40
ORDER BY units DESC;

-- Q5. Best seller in each category (window function RANK)
SELECT category, item, units FROM (
  SELECT c.name AS category, m.name AS item, SUM(oi.qty) AS units,
         RANK() OVER (PARTITION BY c.name ORDER BY SUM(oi.qty) DESC) AS rnk
  FROM order_items oi
  JOIN menu_items m ON m.id = oi.item_id
  JOIN categories c ON c.id = m.category_id
  GROUP BY c.name, m.name
) ranked
WHERE rnk = 1;

-- Q6. Daily revenue with running total and change vs previous day (SUM OVER, LAG)
WITH daily AS (                                     -- CTE: a named sub-query
  SELECT o.placed_at::date AS day, SUM(oi.qty * oi.unit_price) AS revenue
  FROM orders o JOIN order_items oi ON oi.order_id = o.id
  GROUP BY day
)
SELECT day, revenue,
       SUM(revenue) OVER (ORDER BY day)    AS running_total,
       revenue - LAG(revenue) OVER (ORDER BY day) AS change_vs_prev
FROM daily ORDER BY day;

-- Q7. Students who never ordered a beverage (NOT EXISTS anti-join)
SELECT s.name FROM students s
WHERE NOT EXISTS (
  SELECT 1 FROM orders o
  JOIN order_items oi ON oi.order_id = o.id
  JOIN menu_items m ON m.id = oi.item_id
  JOIN categories c ON c.id = m.category_id
  WHERE o.student_id = s.id AND c.name = 'Beverages'
);

-- Q8. Busiest hour of the day
SELECT EXTRACT(HOUR FROM placed_at) AS hour, COUNT(*) AS orders
FROM orders GROUP BY hour ORDER BY orders DESC LIMIT 3;

-- Q9. Average order value per student, only students above the overall average
WITH totals AS (
  SELECT o.id, o.student_id, SUM(oi.qty * oi.unit_price) AS total
  FROM orders o JOIN order_items oi ON oi.order_id = o.id GROUP BY o.id
)
SELECT s.name, ROUND(AVG(t.total), 2) AS avg_order
FROM totals t JOIN students s ON s.id = t.student_id
GROUP BY s.name
HAVING AVG(t.total) > (SELECT AVG(total) FROM totals);

-- Q10. Items never ordered (LEFT JOIN ... WHERE right IS NULL)
SELECT m.name FROM menu_items m
LEFT JOIN order_items oi ON oi.item_id = m.id
WHERE oi.item_id IS NULL;
```

### Step 5 — a transaction from Python (psycopg 3)
```bash
uv init canteen && cd canteen && uv add "psycopg[binary]" python-dotenv
```
`buy.py`:
```python
import os
from decimal import Decimal
import psycopg
from dotenv import load_dotenv

load_dotenv()  # reads DATABASE_URL from .env (never commit .env)

def buy(roll_no: str, item_name: str, qty: int) -> int:
    """Deduct wallet and create an order atomically. Returns the new order id."""
    with psycopg.connect(os.environ["DATABASE_URL"]) as conn:   # one transaction per `with`
        with conn.cursor() as cur:
            # FOR UPDATE locks the student's row so two parallel purchases can't both spend the same ₹.
            cur.execute("SELECT id, wallet FROM students WHERE roll_no = %s FOR UPDATE", (roll_no,))
            student = cur.fetchone()
            if student is None:
                raise ValueError("no such student")
            cur.execute("SELECT id, price FROM menu_items WHERE name = %s AND available", (item_name,))
            item = cur.fetchone()
            if item is None:
                raise ValueError("item not available")
            cost: Decimal = item[1] * qty
            if student[1] < cost:
                raise ValueError(f"insufficient wallet: has {student[1]}, needs {cost}")
            # %s placeholders = parameters sent separately from SQL. NEVER use f-strings here (SQL injection, Day 25).
            cur.execute("UPDATE students SET wallet = wallet - %s WHERE id = %s", (cost, student[0]))
            cur.execute("INSERT INTO orders (student_id) VALUES (%s) RETURNING id", (student[0],))
            order_id = cur.fetchone()[0]
            cur.execute(
                "INSERT INTO order_items (order_id, item_id, qty, unit_price) VALUES (%s, %s, %s, %s)",
                (order_id, item[0], qty, item[1]),
            )
        # leaving the `with conn` block commits; an exception inside rolls EVERYTHING back
    return order_id

if __name__ == "__main__":
    print("order", buy("CS002", "Masala Dosa", 2))   # Rohan: 120 -> 0
    try:
        buy("CS002", "Tea", 1)                      # wallet is now 0
    except ValueError as e:
        print("refused:", e)                         # refused: insufficient wallet: has 0.00, needs 12.00
```

Prove atomicity: temporarily add `raise RuntimeError("power cut")` after the `UPDATE`. Run it, then check
`SELECT wallet FROM students WHERE roll_no='CS002'` — the money is still there because the whole transaction rolled back.

## Today's challenge
**Problem statement:** The canteen uncle runs on a paper notebook. He doesn't know what sells, students argue about
wallet balances, and at lunch rush two students sometimes pay for the last plate of biryani. Build the database that
fixes this and answer his business questions with SQL.

**Must have:**
- The 5-table normalized schema with PKs, FKs, `CHECK`, `UNIQUE` and `numeric` money.
- Seed data (at least 200 orders) and all 10 queries in `queries.sql`, each with a comment saying what business question it answers.
- `buy.py` with a transaction and `FOR UPDATE`.
- A `stock` column on `menu_items` with `CHECK (stock >= 0)`; buying decrements it inside the same transaction.

**Stretch goals:**
- Open two `psql` windows, run `BEGIN; SELECT … FOR UPDATE` in one, and watch the second block. Write what you observed in the README.
- A `daily_sales` **view** and a materialized view refreshed nightly.
- A `report.py` that prints Q5 and Q6 as a nicely formatted table (use `rich`).

## Step-by-step plan
1. Create a Neon project (or the Docker container) and put the URL in `.env` as `DATABASE_URL`.
2. Draw the ER diagram on paper; check each table against 1NF/2NF/3NF.
3. Run `schema.sql`; try inserting bad data (negative price, unknown category) and read the errors.
4. Run `seed.sql`, then each query one at a time; change it and predict the output before running.
5. For Q5/Q6, first run the inner query alone to see the rows the window function sees.
6. Write `buy.py`, test the happy path, then the insufficient-wallet path, then the forced-crash rollback.
7. Add `stock`, update `buy.py`, and write the two-terminal locking experiment up in the README.

## Ship it: deploy + push to GitHub
```bash
psql "$NEON_DATABASE_URL" -f schema.sql -f seed.sql     # load into Neon (use the pooled or direct URL from the dashboard)
echo ".env" >> .gitignore
git init && git add . && git commit -m "Canteen DB: schema, seed, 10 queries, transactional buy"
gh repo create canteen-db --public --source=. --push
```
Neon connection strings need `sslmode=require` (Neon includes it). Check Neon's pricing page for free-tier limits.
README: ER diagram (paste the Mermaid block — GitHub renders it), each query + its sample output, how to run, and the locking experiment notes.

## How professionals do it (going deeper)
- **Money is `numeric`, never `float`.** `0.1 + 0.2 != 0.3` in floating point. Many companies store paise as `bigint` instead.
- **Use `timestamptz`.** Store instants in UTC with time zone; convert to IST only for display.
- **Constraints in the DB, not just in code.** Code has bugs, admins run manual SQL, and other services write to the same DB. Constraints are the only rule everyone obeys.
- **`EXPLAIN ANALYZE`** shows how Postgres executed a query (seq scan vs index scan, row estimates). You'll use it heavily on Days 23 and 52.
- **Isolation anomalies are real.** Under `READ COMMITTED`, "read balance, then update with computed value" can lose updates. Fixes: `UPDATE … SET wallet = wallet - x` (atomic), `SELECT … FOR UPDATE`, or `SERIALIZABLE` with retry on serialization failure.
- **Keep transactions short.** Never call an external API (payment gateway, email) while holding row locks.
- **Denormalize on purpose, later.** Analytics systems (ClickHouse, BigQuery) use wide denormalized tables for speed; transactional systems stay normalized.

## Check yourself
1. Why does `COUNT(o.id)` in Q2 give 0 for students with no orders but `COUNT(*)` would give 1?
<details><summary>Answer</summary>The LEFT JOIN produces one row per orderless student with all order columns NULL. `COUNT(*)` counts rows (1); `COUNT(o.id)` counts non-null values of o.id (0).</details>

2. Why can't you write `WHERE revenue > 1000` when `revenue` is a `SUM` alias in the same query?
<details><summary>Answer</summary>WHERE runs before GROUP BY and SELECT, so the aggregate doesn't exist yet. Use `HAVING SUM(...) > 1000`, or wrap the query in a CTE/subquery and filter outside.</details>

3. What happens if `buy.py` crashes after the `UPDATE students` but before inserting the order?
<details><summary>Answer</summary>The connection closes without COMMIT, so Postgres rolls back the whole transaction. The wallet deduction never becomes visible to anyone. That is atomicity.</details>

4. Why do we copy `unit_price` into `order_items` instead of always joining to `menu_items.price`?
<details><summary>Answer</summary>Prices change. An order must remember what was actually charged then; joining to the current price would rewrite history and break past invoices and reports.</details>

5. Two students try to buy the last samosa at the same moment. Without `FOR UPDATE` and without the `CHECK (stock >= 0)`, what could happen?
<details><summary>Answer</summary>Both read stock = 1, both decide it's available, both write stock = 0 and both get an order: you sold two samosas you didn't have (a race condition / lost update). The lock serializes them; the CHECK makes the second write fail even if the code is wrong.</details>

6. How is a window function different from GROUP BY?
<details><summary>Answer</summary>GROUP BY collapses each group into one output row. A window function computes a value over a set of related rows (partition/frame) but returns every original row with the value attached.</details>

## Learn more
- PostgreSQL official tutorial: https://www.postgresql.org/docs/current/tutorial.html
- PostgreSQL — Window Functions tutorial: https://www.postgresql.org/docs/current/tutorial-window.html
- PostgreSQL — Transaction Isolation: https://www.postgresql.org/docs/current/transaction-iso.html
- psycopg 3 documentation: https://www.psycopg.org/psycopg3/docs/
- Neon docs (connect from any app): https://neon.com/docs/get-started/connect-neon
- Use The Index, Luke (free book on SQL performance): https://use-the-index-luke.com/
