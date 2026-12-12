# Day 52 — System design 5: databases at scale (EXPLAIN, indexes, replicas, sharding, CAP)

> **Goal:** load 1 million orders into Postgres, find slow queries with `EXPLAIN ANALYZE`, fix them with the right index, set up a read replica and see replication lag, and implement consistent hashing so you understand how sharding really works. · **Time:** ~5 hours · **You will ship:** an `orders-at-scale` repo (Docker Compose primary + replica, data generator, EXPLAIN harness, consistent-hash ring) plus the same dataset on Neon with before/after query plans in the README.

## Why this matters in the real world

Zomato and Swiggy store hundreds of millions of orders. When a restaurant owner opens the partner app and taps "last 30 days", the query must come back in milliseconds, not minutes. During the Big Billion Days, Flipkart's databases take writes from crores of carts while also serving product reads. UPI's switch at NPCI handles thousands of transactions per second, and it can never show you a balance that "forgot" a debit.

Almost every scaling story ends at the database. App servers are stateless and easy to multiply (Day 48). Caches absorb repeated reads (Day 49). But the database holds the *truth*, and truth is hard to copy around without contradictions. Today you learn, in order of preference, the moves an engineer makes as a database grows:

1. **Fix the query** (indexes, rewrites), which is cheap and usually enough.
2. **Scale up** to a bigger machine.
3. **Read replicas** for read-heavy load.
4. **Partition or shard**, which is powerful, expensive in complexity, and comes last.

## Concepts, explained simply

### How a database finds rows: scans vs indexes

A table without an index is a notebook with 10 lakh unsorted lines. To find "every order of customer 4242", you read every line. That's a **sequential scan**.

An **index** is the index at the back of a textbook: sorted keys with page numbers. Postgres's default index is a **B-tree**, a sorted, balanced tree. Finding one key takes about log₂(1,000,000) ≈ 20 comparisons, spread over only 3–4 disk pages, because each B-tree page holds hundreds of keys.

**The engineer's version:**
- **Composite index order matters.** `(customer_id, created_at)` serves `WHERE customer_id = ? ORDER BY created_at DESC LIMIT 10` perfectly: jump to that customer, read the newest 10, stop. It does *not* help `WHERE created_at > ?` alone. That's the "leftmost prefix" rule, the same way a phone book sorted by (surname, first name) can't find all "Rahul"s.
- **Covering index:** `INCLUDE (amount_paise)` stores extra columns in the index, so Postgres can answer from the index alone (an *Index Only Scan*) without visiting the table.
- **Partial index:** `WHERE status = 'pending'` indexes only the 2% of rows you actually search. It's tiny and fast.
- **Indexes aren't free.** Every INSERT/UPDATE must update every index. Indexes cost disk and RAM, and they slow writes. Add them for real queries, not "just in case".
- **Index killers:** a function on the column (`WHERE date(created_at) = ...`), leading wildcards (`LIKE '%paneer'`), implicit type casts, and low-selectivity columns (indexing `status` when 95% of rows are 'delivered').

### Reading EXPLAIN ANALYZE

`EXPLAIN` shows the plan the optimizer *chose*. `EXPLAIN ANALYZE` actually runs the query and shows real timings. Add `BUFFERS` to see how many 8 KB pages it touched.

```
Limit  (cost=0.43..39.60 rows=10 width=45) (actual time=0.031..0.045 rows=10 loops=1)
  ->  Index Scan using idx_orders_customer_created on orders  (... rows=10 loops=1)
        Index Cond: (customer_id = 4242)
        Buffers: shared hit=13
Execution Time: 0.068 ms
```

Read it bottom-up (innermost node first). Check:
1. **Node types:** `Seq Scan` on a big table in a hot query = red flag. `Index Scan` / `Index Only Scan` / `Bitmap Heap Scan` are usually good.
2. **Estimated vs actual rows:** `rows=10` estimated vs `rows=48000` actual means stale statistics. Run `ANALYZE`.
3. **Buffers:** `shared read` came from disk (slow), `shared hit` from memory.
4. **loops:** a node with `loops=10000` inside a Nested Loop multiplies its cost.

### Read replicas and replication lag

A **replica** is a copy of the database that continuously replays the primary's write-ahead log (WAL). All writes go to the primary, and reads can go to replicas.

Analogy: the head office (primary) keeps the master register. Branch offices (replicas) get photocopies of each new page a moment later. You can ask any branch for information, but a branch might not have the page written 2 seconds ago.

```mermaid
flowchart LR
  App -->|INSERT/UPDATE| P[(Primary)]
  P -- WAL stream --> R1[(Replica 1)]
  P -- WAL stream --> R2[(Replica 2)]
  App -->|SELECT reports, history| R1
  App -->|SELECT| R2
```

**The engineer's version:** streaming replication is usually *asynchronous*: the primary commits without waiting for replicas. Lag is normally milliseconds but grows under heavy writes or long queries. That breaks **read-your-writes**: a user places an order, the app reads from a replica, and "Your orders" doesn't show it. Fixes: read from the primary for a few seconds after a user writes ("sticky primary"); route specific queries (checkout, balances) to the primary always; or use synchronous replication for critical data, which makes writes slower. Replicas also give you **failover**: if the primary dies, promote a replica. Managed services (RDS, Cloud SQL, Neon) automate this.

### Partitioning and sharding

- **Partitioning** splits one big table into pieces *inside one database*: for example `orders_2026_11`, `orders_2026_12` by month. Queries for November only touch November, and dropping old data is an instant `DROP` instead of a slow `DELETE`. Postgres supports this natively (`PARTITION BY RANGE`).
- **Sharding** splits data across *many database servers*. Each shard holds a subset of customers. You pick a **shard key** (say `customer_id`), and a router decides which server owns each key.

A good shard key: (1) most queries include it, so they hit one shard; (2) it spreads load evenly; (3) it never changes. `customer_id` for a food app works well for "my orders". It works poorly for "restaurant's orders today", which then needs a *scatter-gather* across every shard or a second copy of the data keyed by restaurant. **Hot shards** happen when one key is huge, such as a celebrity account or a cloud-kitchen chain with 10,000 orders an hour.

### Consistent hashing

The naive router is `shard = hash(key) % N`. Change N from 3 to 4 and about **75% of keys move**, a massive data migration. **Consistent hashing** places servers and keys on a circle (a ring). Each key belongs to the first server clockwise from it. Add a server and it takes over only the keys between itself and its neighbour, about 1/N of them. **Virtual nodes** (each server appears at 100+ points) smooth out the load. Cassandra, DynamoDB, Discord's message storage, and many caches use this idea.

### CAP and PACELC

When the network between two data centres breaks (a **P**artition), a replicated system must choose:
- **C**onsistency: refuse to answer, or block, rather than return possibly stale data, **or**
- **A**vailability: answer anyway, possibly stale or conflicting.

You can't have both *during a partition*. UPI chooses **C**: if your bank's link to NPCI is broken, the payment fails or stays "pending" rather than risking a double spend. A social media like-counter chooses **A**: showing 1,203 likes instead of 1,204 harms nobody.

**PACELC** adds what CAP leaves out: **E**lse (when there's no partition), you still trade **L**atency against **C**onsistency. Synchronous replication across Mumbai and Hyderabad is consistent but adds round-trip latency to every write. Asynchronous replication is fast but lets replicas lag. Postgres with async replicas is "PC/EL"-ish. DynamoDB lets you choose per read (eventual vs strongly consistent). Spanner and CockroachDB pay latency for consistency.

## Live example: build it with me

You need Docker and `uv`. We pin **Postgres 17**. Postgres 18 is current and everything here applies to it, but the 18 Docker image moved its data directory, and the replica command below uses the 17 layout.

```bash
mkdir orders-at-scale && cd orders-at-scale
uv init --python 3.12 && uv add "psycopg[binary]"
```

### 1. Primary + streaming replica

```bash
# init-replication.sh — runs once, when the primary is first created
cat > init-replication.sh <<'EOF'
#!/bin/bash
set -e
psql -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
  -c "CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD 'replpass';"
echo "host replication replicator all scram-sha-256" >> "$PGDATA/pg_hba.conf"
EOF
```

```yaml
# compose.yaml
services:
  primary:
    image: postgres:17
    environment:
      POSTGRES_PASSWORD: secret          # demo only; real secrets come from env/secret manager
      POSTGRES_DB: shop
    command: ["postgres", "-c", "wal_level=replica", "-c", "max_wal_senders=10",
              "-c", "shared_buffers=256MB"]
    ports: ["5432:5432"]
    volumes: ["./init-replication.sh:/docker-entrypoint-initdb.d/init-replication.sh:ro"]
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U postgres -d shop"]
      interval: 2s
      retries: 30
  replica:
    image: postgres:17
    user: postgres
    environment:
      PGPASSWORD: replpass
    depends_on:
      primary: { condition: service_healthy }
    ports: ["5433:5432"]
    entrypoint: ["bash", "-c"]
    command:
      - |
        D=/var/lib/postgresql/replica
        if [ ! -s "$$D/PG_VERSION" ]; then
          # copy the primary's data and write standby settings (-R); -X stream = include WAL
          until pg_basebackup -h primary -U replicator -D "$$D" -R -X stream; do sleep 2; done
        fi
        chmod 700 "$$D"
        exec postgres -D "$$D"
```

```bash
docker compose up -d
docker compose exec primary psql -U postgres -d shop -c \
  "SELECT client_addr, state, sync_state FROM pg_stat_replication;"
#  client_addr | state     | sync_state
#  172.18.0.3  | streaming | async
```

### 2. Generate 1,000,000 orders (seconds, in SQL)

```sql
-- seed.sql — run: docker compose exec -T primary psql -U postgres -d shop < seed.sql
DROP TABLE IF EXISTS orders, customers;
CREATE TABLE customers (id bigint PRIMARY KEY, name text NOT NULL, city text NOT NULL);
CREATE TABLE orders (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id   bigint NOT NULL REFERENCES customers(id),
  restaurant_id int    NOT NULL,
  status        text   NOT NULL,
  amount_paise  int    NOT NULL,
  created_at    timestamptz NOT NULL
);
INSERT INTO customers
SELECT g, 'cust_' || g, (ARRAY['Mumbai','Pune','Delhi','Bengaluru','Chennai','Kolkata'])[1 + g % 6]
FROM generate_series(1, 100000) AS g;

INSERT INTO orders (customer_id, restaurant_id, status, amount_paise, created_at)
SELECT 1 + floor(random() * 100000)::int,
       1 + floor(random() * 5000)::int,
       CASE WHEN random() < 0.02 THEN 'pending'          -- ~2% pending
            WHEN random() < 0.05 THEN 'cancelled' ELSE 'delivered' END,
       5000 + floor(random() * 150000)::int,             -- ₹50 to ₹1,550, in paise
       now() - random() * interval '365 days'
FROM generate_series(1, 1000000);
ANALYZE;   -- refresh planner statistics after a bulk load
SELECT pg_size_pretty(pg_total_relation_size('orders')) AS orders_size, count(*) FROM orders;
```

### 3. An EXPLAIN harness in Python

```python
# explain.py — run: uv run explain.py   (or DATABASE_URL=... for Neon)
import os

import psycopg

DSN = os.environ.get("DATABASE_URL", "postgresql://postgres:secret@localhost:5432/shop")

QUERIES = {
    "customer's last 10 orders":
        "SELECT * FROM orders WHERE customer_id = 4242 ORDER BY created_at DESC LIMIT 10",
    "restaurant 30-day revenue":
        "SELECT date_trunc('day', created_at) AS day, count(*), sum(amount_paise) FROM orders "
        "WHERE restaurant_id = 77 AND created_at >= now() - interval '30 days' GROUP BY 1",
    "stuck pending orders":
        "SELECT id, customer_id FROM orders WHERE status = 'pending' "
        "AND created_at < now() - interval '1 hour' ORDER BY created_at LIMIT 50",
    "orders on one day (bad)":
        "SELECT count(*) FROM orders WHERE date(created_at) = current_date - 3",
}


def scans(node: dict) -> list[str]:
    """Walk the plan tree and list every scan with its table or index."""
    found = []
    if "Scan" in node["Node Type"]:
        found.append(f"{node['Node Type']}({node.get('Index Name') or node.get('Relation Name')})")
    for child in node.get("Plans", []):
        found += scans(child)
    return found


with psycopg.connect(DSN) as conn:
    for name, sql in QUERIES.items():
        # psycopg returns the JSON plan already parsed into Python lists and dicts
        plan = conn.execute("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + sql).fetchone()[0][0]
        print(f"{name:28s} {plan['Execution Time']:9.2f} ms   {', '.join(scans(plan['Plan']))}")
```

```bash
uv run explain.py      # BEFORE indexes (illustrative numbers; yours will differ, the plan types won't)
# customer's last 10 orders       41.80 ms   Parallel Seq Scan(orders)
# restaurant 30-day revenue        38.95 ms   Parallel Seq Scan(orders)
# stuck pending orders             45.10 ms   Parallel Seq Scan(orders)
# orders on one day (bad)          60.22 ms   Parallel Seq Scan(orders)
```

### 4. Fix them, one index per real query

```sql
-- indexes.sql. CONCURRENTLY = no long write lock on a live table (can't run inside a transaction)
CREATE INDEX CONCURRENTLY idx_orders_customer_created
  ON orders (customer_id, created_at DESC);                       -- equality first, then sort
CREATE INDEX CONCURRENTLY idx_orders_restaurant_created
  ON orders (restaurant_id, created_at) INCLUDE (amount_paise);   -- covering: index-only scan
CREATE INDEX CONCURRENTLY idx_orders_pending
  ON orders (created_at) WHERE status = 'pending';                -- partial: ~2% of rows
CREATE INDEX CONCURRENTLY idx_orders_created ON orders (created_at);
VACUUM ANALYZE orders;   -- updates the visibility map so index-only scans can skip the table
```

Rewrite the bad query so it can use an index. Never wrap the indexed column in a function:

```sql
SELECT count(*) FROM orders
WHERE created_at >= current_date - 3 AND created_at < current_date - 2;   -- a sargable range
```

```bash
docker compose exec -T primary psql -U postgres -d shop < indexes.sql
uv run explain.py      # AFTER (swap the 4th query for the range version; illustrative)
# customer's last 10 orders        0.07 ms   Index Scan(idx_orders_customer_created)
# restaurant 30-day revenue         0.35 ms   Index Only Scan(idx_orders_restaurant_created)
# stuck pending orders              0.12 ms   Index Scan(idx_orders_pending)
# orders on one day (range)         0.60 ms   Index Only Scan(idx_orders_created)
docker compose exec primary psql -U postgres -d shop -c "\di+ idx_orders_*"   # index sizes
```

From ~40 ms to ~0.1 ms is a few hundred times faster. At 1,000 requests per second, that's the difference between needing 40 CPU cores and needing a fraction of one.

### 5. Replicas: route reads, observe lag, break read-your-writes

```python
# replica_demo.py — run: uv run replica_demo.py
import time
import psycopg

primary = psycopg.connect("postgresql://postgres:secret@localhost:5432/shop", autocommit=True)
replica = psycopg.connect("postgresql://postgres:secret@localhost:5433/shop", autocommit=True)

print("replica is read-only standby:", replica.execute("SELECT pg_is_in_recovery()").fetchone()[0])
try:
    replica.execute("INSERT INTO customers VALUES (999999, 'x', 'Pune')")
except psycopg.errors.ReadOnlySqlTransaction as e:
    print("write on replica refused:", e.diag.message_primary)

misses = 0
for i in range(200):
    oid = primary.execute(
        "INSERT INTO orders (customer_id, restaurant_id, status, amount_paise, created_at) "
        "VALUES (4242, 1, 'pending', 19900, now()) RETURNING id").fetchone()[0]
    # read immediately from the replica: has the WAL been replayed yet?
    if replica.execute("SELECT 1 FROM orders WHERE id = %s", (oid,)).fetchone() is None:
        misses += 1
print(f"read-your-writes misses on replica: {misses}/200")
lag = replica.execute("SELECT now() - pg_last_xact_replay_timestamp()").fetchone()[0]
print("current replay lag:", lag)
```

On an idle laptop you may see zero or only a handful of misses, because lag is usually sub-millisecond. Now generate heavy writes in another terminal (re-run the 1M-row `INSERT` from `seed.sql` on the primary) and run the demo again. Misses and lag jump. That is why "after placing an order, read it from the primary" is a real rule in production code.

### 6. Sharding: consistent hashing in 40 lines

```python
# consistent_hash.py — run: python consistent_hash.py
import bisect
import hashlib
from collections import Counter


def h(key: str) -> int:
    # md5 here is for SPREAD, not security: fast and stable across machines and Python runs
    return int.from_bytes(hashlib.md5(key.encode()).digest()[:8], "big")


class HashRing:
    def __init__(self, nodes: list[str], vnodes: int = 150):
        self.vnodes = vnodes
        self._points: list[int] = []      # sorted positions on the ring
        self._owner: dict[int, str] = {}  # position -> node name
        for n in nodes:
            self.add(n)

    def add(self, node: str) -> None:
        for i in range(self.vnodes):      # each node appears at many points, which smooths the spread
            p = h(f"{node}#{i}")
            bisect.insort(self._points, p)
            self._owner[p] = node

    def remove(self, node: str) -> None:
        for i in range(self.vnodes):
            p = h(f"{node}#{i}")
            self._points.remove(p)
            del self._owner[p]

    def get(self, key: str) -> str:
        # first point clockwise from the key's hash; wrap around past the end (% len)
        i = bisect.bisect(self._points, h(key)) % len(self._points)
        return self._owner[self._points[i]]


keys = [f"customer:{i}" for i in range(100_000)]

before = {k: h(k) % 3 for k in keys}           # naive: shard = hash % N
after = {k: h(k) % 4 for k in keys}
print(f"mod-N   3 -> 4 shards: {sum(before[k] != after[k] for k in keys) / len(keys):6.1%} of keys move")

ring = HashRing(["db-a", "db-b", "db-c"])
before = {k: ring.get(k) for k in keys}
print("ring load before:", dict(Counter(before.values())))
ring.add("db-d")
after = {k: ring.get(k) for k in keys}
print(f"ring    3 -> 4 shards: {sum(before[k] != after[k] for k in keys) / len(keys):6.1%} of keys move (ideal 25%)")
print("ring load after: ", dict(Counter(after.values())))
assert all(after[k] == "db-d" for k in keys if before[k] != after[k])  # keys only move TO the new node
```

```
mod-N   3 -> 4 shards:  75.1% of keys move
ring load before: {'db-b': 35917, 'db-c': 32676, 'db-a': 31407}
ring    3 -> 4 shards:  26.1% of keys move (ideal 25%)
ring load after:  {'db-b': 26721, 'db-d': 26081, 'db-c': 23899, 'db-a': 23299}
```

Try `vnodes=1` and watch the load become badly lopsided. Then try `vnodes=500`.

## Today's challenge

**Problem statement:** A cloud-kitchen startup in Bengaluru has 1M orders a year and growing. The partner dashboard takes 4 seconds to load, customers' "My orders" page times out at lunch peak, and the CTO wants to know whether they "need sharding". Your job: prove with measurements what's slow and why, fix it, and write a one-page scaling plan that says what to do now, at 10× and at 100×.

**Must have:**
- The 1M-row dataset, the EXPLAIN harness, and before/after timings and plan types for at least 4 queries.
- Every index justified by a query. Show index sizes and measure the INSERT slowdown they cause (time 10,000 inserts before and after).
- The replica demo with your own read-your-writes miss counts under idle and heavy write load.
- `consistent_hash.py` with your own results for vnodes = 1, 150, and 500.
- The dataset on Neon with the same plans, plus a README paragraph on CAP/PACELC for this business.

**Stretch goals:**
- Convert `orders` to monthly range partitions and show partition pruning in EXPLAIN.
- Put PgBouncer (transaction pooling) in front of the primary and load test 500 connections.
- Implement a `get_n(key, 2)` method on the ring for replication to the next distinct node.
- Use `pg_stat_statements` to find the top 5 queries by total time.

## Step-by-step plan

1. Start the Compose stack and confirm `pg_stat_replication` shows `streaming`.
2. Run `seed.sql` (about 10–30 s) and check the table size.
3. Run `explain.py` and paste the BEFORE output. For each query, read the full text plan with `EXPLAIN (ANALYZE, BUFFERS)` in psql.
4. Add the indexes one at a time and re-run after each, so you can say which index fixed what.
5. Measure the write cost: time 10,000 single-row inserts with and without the 4 indexes.
6. Run `replica_demo.py` idle and under load.
7. Run and modify `consistent_hash.py`.
8. Create a Neon project, run `seed.sql` + `indexes.sql` there (`psql "$DATABASE_URL" -f seed.sql`), and re-run `explain.py` with `DATABASE_URL` set.
9. Write the scaling plan in the README.

## Ship it: deploy + push to GitHub

```bash
printf ".venv/\n.env\n" > .gitignore
git init && git add . && git commit -m "1M orders: EXPLAIN, indexes, replica lag, consistent hashing"
gh repo create orders-at-scale --public --source=. --push
```

For Neon, create a project in the console and copy the pooled connection string into a local `.env` as `DATABASE_URL=...`. Never commit it. Check Neon's pricing page for storage limits (1M orders is roughly 100–150 MB with indexes). Neon also offers read replicas (computes on the same storage), and you can compare their lag with your Docker replica. The README must include the before/after table, the three key plans (as text), the replica results, the hashing results, and the scaling plan.

## How professionals do it (going deeper)

- **Find slow queries from data, not guesses:** `pg_stat_statements` (top total time), `auto_explain` for queries above a threshold, slow-query logs, APM traces (Day 34). Optimise the query with the biggest *total* time (calls × mean), not the single slowest one.
- **N+1 queries** from ORMs (Day 23) are the most common real-world "slow database". The fix is a join or `selectinload`, not an index.
- **Connection limits:** each Postgres connection is a process (several MB). Serverless functions and many replicas can exhaust `max_connections`. Use PgBouncer or your provider's pooler.
- **Online migrations:** `CREATE INDEX CONCURRENTLY`, add nullable columns first, backfill in batches, then add constraints with `NOT VALID` + `VALIDATE`. Locking a 100M-row table at noon is a classic outage.
- **Before sharding,** try (in order): query and index fixes, caching, read replicas, vertical scaling (machines with 100+ cores and TBs of RAM exist), partitioning, splitting by feature (a separate DB for analytics, Day 53). Many large Indian startups ran on a single well-tuned Postgres or MySQL primary far longer than you'd guess.
- **When you do shard,** use proven tooling: Citus (Postgres), Vitess (MySQL, used by YouTube and Slack), or a distributed SQL database (CockroachDB, YugabyteDB, Spanner), instead of hand-rolling routers. Plan for resharding, cross-shard transactions (avoid them or use sagas), and global unique IDs (UUIDv7/Snowflake instead of per-shard sequences).
- **OLTP vs OLAP:** dashboards scanning millions of rows belong in an analytics store (ClickHouse, BigQuery, DuckDB) fed by CDC, not on the primary that takes orders.

## Check yourself

1. Why does `(customer_id, created_at DESC)` make "last 10 orders of a customer" fast, while `(created_at, customer_id)` doesn't?
<details><summary>Answer</summary>With customer_id first, all of a customer's rows sit together in the index, already sorted by time. Postgres seeks to that customer and reads 10 entries. With created_at first, one customer's rows are scattered across the whole time range, so Postgres would have to scan most of the index.</details>

2. EXPLAIN shows `rows=12` estimated but `rows=250000` actual, and a Nested Loop. What probably happened, and what do you do first?
<details><summary>Answer</summary>The statistics are stale or misleading (for example after a bulk load), so the planner picked a plan that's good for 12 rows and terrible for 250k. Run `ANALYZE` (maybe raise the statistics target for skewed columns) and re-check the plan.</details>

3. A user places an order and immediately sees an empty "My orders" page, but it appears after a refresh. Explain, and give two fixes.
<details><summary>Answer</summary>The write went to the primary and the read went to an asynchronous replica that hadn't replayed the WAL yet (replication lag). Fixes: read from the primary for that user for a few seconds after a write (session stickiness, or a "last write LSN" check), or always read critical pages from the primary. Synchronous replication is a heavier third option.</details>

4. You shard by `customer_id`. What happens to the query "all orders for restaurant 77 today"?
<details><summary>Answer</summary>It has to scatter to every shard and gather the results, so its latency is the slowest shard's and the load multiplies by the shard count. Common fixes: maintain a second copy of the data keyed by restaurant_id (a separate table or service fed by events), or serve such queries from an analytics store.</details>

5. Going from 3 to 4 shards with `hash % N` moves ~75% of keys. Why does consistent hashing move only ~25%?
<details><summary>Answer</summary>With modulo, changing N changes the result for most keys. On a ring, the new node takes over only the arcs just before its own points. Every other key keeps the same "next node clockwise", so only about 1/N of the keys move, and all of them move to the new node.</details>

6. During a network partition between the bank and NPCI, should a UPI payment succeed? Use CAP to explain.
<details><summary>Answer</summary>No. Payments need Consistency: approving without being able to confirm the debit risks double spends or money appearing from nowhere. The system sacrifices Availability, so the payment fails or stays pending and is reconciled later. A like-counter can choose Availability because a stale count is harmless.</details>

7. Why doesn't adding 10 more indexes make everything faster?
<details><summary>Answer</summary>Each index adds work to every INSERT/UPDATE/DELETE, takes disk and memory (pushing hot data out of cache), and gives the planner more options to get wrong. Unused indexes are pure cost. Check `pg_stat_user_indexes.idx_scan` and drop them.</details>

## Learn more

- [PostgreSQL docs: Using EXPLAIN](https://www.postgresql.org/docs/current/using-explain.html) and [Indexes](https://www.postgresql.org/docs/current/indexes.html)
- [Use The Index, Luke!](https://use-the-index-luke.com/), a free book on SQL indexing
- [PostgreSQL docs: Streaming replication and hot standby](https://www.postgresql.org/docs/current/warm-standby.html)
- [Designing Data-Intensive Applications](https://dataintensive.net/), chapters on replication, partitioning, and consistency
- [The System Design Primer: Database section](https://github.com/donnemartin/system-design-primer#database)
- [Neon docs: Read replicas](https://neon.com/docs/introduction/read-replicas)
