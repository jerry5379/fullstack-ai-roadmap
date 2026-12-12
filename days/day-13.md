# Day 13 — Data structures & algorithms you actually use (Python + TS), Big-O

> **Goal:** pick the right data structure by reasoning about Big-O, and implement the four that show up in real products — hash map, trie, heap, BFS — in both Python and TypeScript. · **Time:** ~5 hours · **You will ship:** instant autocomplete over 10,000 product names, on Vercel

## Why this matters in the real world

Type "ami" into BigBasket, Blinkit or Amazon and suggestions appear before your finger lifts. That box searches millions of products in under a few milliseconds, ranked by popularity. Behind it: a **trie** (or its compressed cousins) with precomputed top results per prefix. Flipkart's "top 10 bestsellers right now" is a **heap** over a stream of orders. Google Maps' "fewest changes" route on the metro is **BFS** on a graph. And nearly every backend speed-up you will ever make starts with replacing a list scan by a **hash map** lookup. You don't learn DSA to pass LeetCode; you learn it so a feature that took 900 ms takes 0.2 ms.

## Concepts, explained simply

### Big-O: how cost grows, not how fast it is

Analogy: finding a friend's name in a class register. Reading every line is *linear* — 2× students, 2× time. Opening the register in the middle and halving each time is *logarithmic* — 2× students, one extra step. Knowing their roll number and jumping straight to the row is *constant*.

**The engineer's version:** Big-O describes the upper bound on growth of time (or memory) as input size `n` grows, ignoring constant factors. What matters at `n = 10,000`:

| Big-O | Name | ~steps at n = 10,000 | Example |
|---|---|---|---|
| O(1) | constant | 1 | dict/Map lookup (average) |
| O(log n) | logarithmic | ~14 | binary search, heap push/pop |
| O(n) | linear | 10,000 | scan a list, `x in list` |
| O(n log n) | linearithmic | ~140,000 | good sorting |
| O(n²) | quadratic | 100,000,000 | nested loops over the same list |

Three rules engineers actually use: (1) drop constants and smaller terms; (2) different inputs get different letters — scanning products then orders is O(p + o), not O(n); (3) "amortized O(1)" means usually O(1) with an occasional expensive step averaged out (e.g. a Python list growing its buffer on `append`).

Big-O is not the whole story: an O(n) loop over a contiguous array can beat an O(log n) pointer-chasing tree for small n because of CPU caches. Measure when it matters.

### Hash map: the most useful structure in software

Analogy: a library where the book's title is put through a formula that tells you the exact shelf. No searching.

**The engineer's version:** a hash function turns a key into an integer; `index = hash % capacity` picks a bucket. Collisions are handled by probing (Python's `dict`) or chaining. Average O(1) get/set; worst case O(n) if many keys collide, which is why Python and V8 randomise string hashing per process (defends against "hash flooding" attacks). The table resizes when it fills up — amortized O(1) insert. Python `dict`/`set`, JS `Map`/`Set`. Use a JS `Map` (not a plain object) when keys are dynamic: no prototype keys like `"constructor"`, any key type, and `size` is O(1).

Typical wins: "have I seen this before?" (set), counting (Counter / Map), grouping, indexing by id, and the two-sum pattern.

### Trie: a tree of prefixes

Analogy: a dictionary's thumb-index tabs — first letter, then the second letter inside it, and so on. Everyone sharing a prefix shares the same path.

```
          (root)
          /    \
         a      m
         |      |
         m      i
        / \     |
       u   l    l
       |   |    k   → "milk"
       l   a    
           → "amla"   "amul…"
```

**The engineer's version:** each node maps a character to a child. Finding all words with prefix `p` costs O(|p|) to walk down, independent of how many products exist. To return the *best* k suggestions instantly, store a small sorted list of the top-k items at every node during insert. Query becomes O(|p| + k). Trade-off: more memory and slower inserts, for constant-ish reads — the right trade for read-heavy search boxes.

### Heap: always know the biggest (or smallest) fast

Analogy: a hospital emergency queue. Patients don't leave in arrival order; the most critical one is always next, and inserting a new patient doesn't require re-sorting everyone.

**The engineer's version:** a binary heap is a complete binary tree stored in an array: children of index `i` are `2i+1` and `2i+2`; parent is `(i-1)//2`. Min-heap invariant: parent ≤ children. `push` and `pop` are O(log n) (sift up/down); peek is O(1). For **top-k of n items**, keep a *min*-heap of size k: if a new item beats the smallest of your k, replace it. Cost O(n log k) and O(k) memory — works on infinite streams. Python has `heapq`; JavaScript has no built-in heap, so you write one (below).

### BFS: shortest path when every step costs the same

Analogy: a rumour spreading in a hostel. First your roommates hear it (1 hop), then their friends (2 hops)... The first time the rumour reaches someone is via the shortest chain.

**The engineer's version:** breadth-first search explores a graph level by level using a FIFO queue and a `visited` set. On an unweighted graph the first time you reach a node is along a shortest path. Time O(V + E), memory O(V). Record each node's parent to rebuild the path. Weighted edges (travel minutes) need Dijkstra — which is BFS with a heap instead of a queue. Never use a Python list's `pop(0)` as a queue (O(n)); use `collections.deque`.

## Live example: build it with me

### Step 1 — generate 10,000 realistic product names (Python)

```python
# gen_products.py — run: python3 gen_products.py  → products.json
import json
import random

random.seed(42)                                   # same data every run = reproducible benchmarks
brands = ["Amul", "Tata", "Aashirvaad", "Britannia", "Haldiram's", "Parle", "MDH", "Fortune",
          "Nestle", "Dabur", "Patanjali", "Mother Dairy", "Saffola", "Everest", "Maggi", "Lijjat"]
items = ["Milk", "Butter", "Paneer", "Atta", "Salt", "Tea", "Biscuits", "Bhujia", "Ghee", "Honey",
         "Oats", "Masala", "Noodles", "Papad", "Curd", "Cheese", "Rusk", "Sugar", "Dal", "Rice"]
variants = ["Classic", "Gold", "Lite", "Premium", "Organic", "Family Pack", "Spicy", "Original"]
sizes = ["100 g", "200 g", "500 g", "1 kg", "5 kg", "250 ml", "500 ml", "1 L"]

names: set[str] = set()                           # a set dedupes for free, O(1) per check
while len(names) < 10_000:
    names.add(f"{random.choice(brands)} {random.choice(items)} "
              f"{random.choice(variants)} {random.choice(sizes)}")

products = [{"id": i, "name": n, "popularity": random.randint(1, 100_000)}
            for i, n in enumerate(sorted(names))]
with open("products.json", "w") as f:
    json.dump(products, f)
print(f"wrote {len(products)} products")
```

### Step 2 — the four structures in Python

```python
# dsa.py — run: python3 dsa.py
import heapq
import json
import time
from collections import Counter, deque
from dataclasses import dataclass, field

K = 8  # suggestions to show

@dataclass(slots=True)                            # slots = smaller nodes, faster attribute access
class Node:
    children: dict[str, "Node"] = field(default_factory=dict)
    top: list[tuple[int, str]] = field(default_factory=list)   # (popularity, name), best first

class Trie:
    def __init__(self) -> None:
        self.root = Node()

    def insert(self, name: str, popularity: int) -> None:          # O(L · K log K)
        node = self.root
        for ch in name.lower():
            node = node.children.setdefault(ch, Node())
            node.top.append((popularity, name))
            node.top.sort(reverse=True)                              # K is tiny, so this is cheap
            del node.top[K:]                                         # keep only the best K

    def suggest(self, prefix: str) -> list[str]:                     # O(L + K)
        node = self.root
        for ch in prefix.lower():
            node = node.children.get(ch)
            if node is None:
                return []                                            # no product has this prefix
        return [name for _, name in node.top]

def linear_suggest(products: list[dict], prefix: str) -> list[str]:  # O(n log n) per keystroke
    p = prefix.lower()
    hits = [x for x in products if x["name"].lower().startswith(p)]
    return [x["name"] for x in sorted(hits, key=lambda x: -x["popularity"])[:K]]

def top_k(stream, k: int) -> list[tuple[int, str]]:                  # O(n log k), O(k) memory
    heap: list[tuple[int, str]] = []                                 # MIN-heap of the best k so far
    for count, name in stream:
        if len(heap) < k:
            heapq.heappush(heap, (count, name))
        elif count > heap[0][0]:                                     # beats the weakest of the top k
            heapq.heapreplace(heap, (count, name))                   # pop + push in one O(log k)
    return sorted(heap, reverse=True)

def bfs_path(graph: dict[str, list[str]], start: str, goal: str) -> list[str] | None:
    parent: dict[str, str | None] = {start: None}                    # doubles as the visited set
    q = deque([start])
    while q:
        node = q.popleft()                                           # O(1), unlike list.pop(0)
        if node == goal:                                             # rebuild path via parents
            path = []
            while node is not None:
                path.append(node)
                node = parent[node]
            return path[::-1]
        for nxt in graph.get(node, []):
            if nxt not in parent:
                parent[nxt] = node
                q.append(nxt)
    return None

def two_sum_budget(prices: dict[str, int], budget: int) -> tuple[str, str] | None:
    seen: dict[int, str] = {}                                        # price → item, O(n) total
    for item, price in prices.items():
        if budget - price in seen:
            return seen[budget - price], item
        seen[price] = item
    return None

if __name__ == "__main__":
    products = json.load(open("products.json"))
    trie = Trie()
    t0 = time.perf_counter()
    for p in products:
        trie.insert(p["name"], p["popularity"])
    print(f"built trie in {(time.perf_counter() - t0) * 1000:.0f} ms")

    runs = 1000
    for label, fn in [("linear", lambda q: linear_suggest(products, q)), ("trie  ", trie.suggest)]:
        t0 = time.perf_counter()
        for _ in range(runs):                                        # repeat: one run is too fast to time
            res = fn("amul p")
        per_query_ms = (time.perf_counter() - t0) * 1000 / runs
        print(f"{label}: {per_query_ms:.4f} ms per query → {res[:2]}")

    per_brand = Counter(p["name"].split()[0] for p in products)     # hash map counting, O(n)
    print("most listed:", per_brand.most_common(2))
    print("bestsellers:", top_k(((p["popularity"], p["name"]) for p in products), 3))

    campus = {"Gate": ["Library", "Canteen"], "Library": ["Lab"], "Canteen": ["Hostel", "Lab"],
              "Lab": ["Auditorium"], "Hostel": ["Auditorium"], "Auditorium": []}
    print("route:", bfs_path(campus, "Gate", "Auditorium"))
    print("gift pair:", two_sum_budget({"pen": 40, "mug": 250, "diary": 160, "book": 210}, 410))
```

Expected shape of output (numbers and product names vary by machine and data):

```
built trie in 75 ms
linear: 0.4642 ms per query → ['Amul Paneer Premium 250 ml', 'Amul Paneer Gold 500 g']
trie  : 0.0003 ms per query → ['Amul Paneer Premium 250 ml', 'Amul Paneer Gold 500 g']
most listed: [('Maggi', 653), ('Everest', 651)]
bestsellers: [(99995, 'Dabur Milk Family Pack 500 g'), (99986, 'MDH Biscuits Premium 1 L'), (99980, 'Everest Butter Premium 1 kg')]
route: ['Gate', 'Library', 'Lab', 'Auditorium']
gift pair: ('mug', 'diary')
```

Same answers, roughly a thousand times faster per keystroke — paid for once at build time. That is the whole lesson in one line.

### Step 3 — TypeScript versions (used by the web app)

```bash
npm create vite@latest autocomplete -- --template vanilla-ts
cd autocomplete && cp ../products.json public/
```

`src/dsa.ts`:

```ts
const K = 8;
type Entry = { popularity: number; name: string };

class TrieNode {
  children = new Map<string, TrieNode>();   // Map: any char key, no prototype surprises
  top: Entry[] = [];
}

export class Trie {
  private root = new TrieNode();

  insert(name: string, popularity: number): void {
    let node = this.root;
    for (const ch of name.toLowerCase()) {               // for...of iterates code points, not UTF-16 units
      let next = node.children.get(ch);
      if (!next) node.children.set(ch, (next = new TrieNode()));
      node = next;
      node.top.push({ popularity, name });
      node.top.sort((a, b) => b.popularity - a.popularity);
      if (node.top.length > K) node.top.length = K;      // truncate in place
    }
  }

  suggest(prefix: string): string[] {
    let node: TrieNode | undefined = this.root;
    for (const ch of prefix.toLowerCase()) {
      node = node.children.get(ch);
      if (!node) return [];
    }
    return node.top.map((e) => e.name);
  }
}

// JS has no built-in heap, so here is a generic binary min-heap.
export class MinHeap<T> {
  private a: T[] = [];
  private less: (x: T, y: T) => boolean;             // "is x higher priority than y?"
  constructor(less: (x: T, y: T) => boolean) { this.less = less; }   // plain field: Vite's erasableSyntaxOnly forbids `constructor(private ...)`
  get size() { return this.a.length; }
  peek(): T | undefined { return this.a[0]; }

  push(x: T): void {
    const a = this.a;
    a.push(x);
    let i = a.length - 1;
    while (i > 0) {                                      // sift up: swap with parent while smaller
      const p = (i - 1) >> 1;
      if (!this.less(a[i]!, a[p]!)) break;
      [a[i], a[p]] = [a[p]!, a[i]!];
      i = p;
    }
  }

  pop(): T | undefined {
    const a = this.a;
    if (a.length === 0) return undefined;
    const top = a[0];
    const last = a.pop()!;
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      for (;;) {                                         // sift down: swap with the smaller child
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < a.length && this.less(a[l]!, a[m]!)) m = l;
        if (r < a.length && this.less(a[r]!, a[m]!)) m = r;
        if (m === i) break;
        [a[i], a[m]] = [a[m]!, a[i]!];
        i = m;
      }
    }
    return top;
  }
}

export function topK(items: Entry[], k: number): Entry[] {
  const h = new MinHeap<Entry>((x, y) => x.popularity < y.popularity);
  for (const it of items) {
    if (h.size < k) h.push(it);
    else if (it.popularity > h.peek()!.popularity) { h.pop(); h.push(it); }
  }
  const out: Entry[] = [];
  while (h.size) out.push(h.pop()!);
  return out.reverse();                                  // best first
}

export function bfsPath(graph: Record<string, string[]>, start: string, goal: string): string[] | null {
  const parent = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {      // index pointer = O(1) dequeue (no shift())
    const node = queue[head]!;
    if (node === goal) {
      const path: string[] = [];
      for (let n: string | null = node; n !== null; n = parent.get(n) ?? null) path.push(n);
      return path.reverse();
    }
    for (const next of graph[node] ?? []) {
      if (!parent.has(next)) { parent.set(next, node); queue.push(next); }
    }
  }
  return null;
}
```

`src/main.ts`:

```ts
import { Trie } from "./dsa";

const input = document.querySelector<HTMLInputElement>("#q")!;
const list = document.querySelector<HTMLUListElement>("#suggestions")!;
const stats = document.querySelector<HTMLParagraphElement>("#stats")!;

const products: { name: string; popularity: number }[] = await (await fetch("/products.json")).json();
const t0 = performance.now();
const trie = new Trie();
for (const p of products) trie.insert(p.name, p.popularity);
stats.textContent = `Indexed ${products.length} products in ${(performance.now() - t0).toFixed(0)} ms`;

input.addEventListener("input", () => {                  // no debounce needed: a query is ~microseconds
  const t = performance.now();
  const hits = input.value.trim() ? trie.suggest(input.value.trimStart()) : [];
  list.replaceChildren(...hits.map((name) => {
    const li = document.createElement("li");
    li.setAttribute("role", "option");
    li.textContent = name;
    return li;
  }));
  stats.textContent = `${hits.length} suggestions in ${(performance.now() - t).toFixed(3)} ms`;
});
```

`index.html` body: `<label for="q">Search products</label><input id="q" role="combobox" aria-controls="suggestions" autocomplete="off"><ul id="suggestions" role="listbox"></ul><p id="stats"></p><script type="module" src="/src/main.ts"></script>`

Run: `npm run dev`, type `amul p`, `tata`, `x`. Building the index takes a few hundred ms once; every keystroke after that is far below one frame (16 ms).

## Today's challenge

**Problem statement:** A neighbourhood grocery chain moved online with 10,000 SKUs. Their search box filters the whole list on every keystroke and stutters on cheap Android phones, so customers give up and call the store. Build an autocomplete that feels instant and ranks popular items first.

**Must have:**
- Trie with precomputed top-8 per prefix, in TS for the app and in Python for benchmarking.
- Benchmark table in the README: linear scan vs trie per query, and build time, in both languages.
- Keyboard support: ↑/↓ to move, Enter to choose, Esc to close (`aria-activedescendant`).
- A written Big-O analysis (time and memory) for insert and suggest.

**Stretch goals:**
- Match the start of *any* word ("paneer" finds "Amul Paneer…"): insert every word-suffix of the name.
- "Trending now" panel using the heap's `topK` over simulated orders.
- Typo tolerance: if no hits, BFS over the trie allowing one edit (insert/delete/replace).
- Move index building into a Web Worker so the main thread never blocks.

## Step-by-step plan

1. Run `gen_products.py`; open `products.json` and check the shape.
2. Write `dsa.py`; run it and record the benchmark numbers.
3. Scaffold the Vite app, copy `products.json` into `public/`.
4. Write `dsa.ts`; check results match Python for 5 prefixes (same data, same ranking).
5. Write `main.ts` and the HTML; test on your phone over LAN (`npm run dev -- --host`).
6. Add keyboard navigation; test with only the keyboard.
7. Measure memory: DevTools → Memory → heap snapshot before and after building the trie.
8. Write the README analysis, then deploy.

## Ship it: deploy + push to GitHub

```bash
git init && git add . && git commit -m "Instant product autocomplete with a trie"
gh repo create instant-autocomplete --public --source=. --push
vercel --prod          # Vite preset, build: npm run build, output: dist
```

No secrets today. README: live URL, the benchmark table, Big-O analysis, one paragraph on the memory-vs-speed trade-off.

## How professionals do it (going deeper)

- **Precompute for reads.** Search, feeds and leaderboards do heavy work at write/index time so reads are cheap. This "move work off the hot path" idea comes back in caching (Day 49) and queues (Day 51).
- **At real scale:** Elasticsearch/OpenSearch "completion suggester" uses finite-state transducers (compressed tries); Redis has sorted sets (skip lists) for leaderboards; Postgres uses B-trees for `LIKE 'amul%'` prefix search with the right operator class and `pg_trgm` for fuzzy search.
- **Normalise text** before indexing: lowercase, Unicode NFC, strip accents, transliteration for Hindi/Hinglish queries ("doodh" → milk) — often bigger wins than algorithm choice.
- **Measure, don't guess.** Python: `timeit`, `cProfile`, `tracemalloc`. Browser: Performance panel. Benchmarks must warm up, repeat, and use realistic data.
- **Common mistakes:** `x in some_list` inside a loop (hidden O(n²)); `list.pop(0)` / `array.shift()` as a queue; sorting the full list to take top 10; using an object as a map with user-provided keys (`"__proto__"`); forgetting that recursion depth on deep tries can overflow (iterate instead).

## Check yourself

1. Why is a dict lookup "O(1) average" but O(n) worst case?
<details><summary>Answer</summary>If many keys hash to the same bucket, a lookup must probe through all of them. Good hash functions and randomised hashing make that astronomically unlikely in practice, so the average stays constant.</details>

2. Suggest costs O(L + K). Why doesn't the number of products appear?
<details><summary>Answer</summary>We walk L nodes for the prefix and read a precomputed list of K items. The work to rank all matching products was done at insert time, so query time is independent of n.</details>

3. For top-10 out of 10 million sales events, why a min-heap of size 10 rather than sorting?
<details><summary>Answer</summary>Sorting is O(n log n) and needs all items in memory. The heap is O(n log 10) ≈ O(n), needs only 10 slots, and works on a stream that never ends.</details>

4. What goes wrong if BFS forgets the `visited` set on a graph with cycles?
<details><summary>Answer</summary>Nodes are enqueued again and again; the queue grows forever (or exponentially), and the search may never finish.</details>

5. Your trie uses 60 MB for 10,000 names. Name two ways to cut memory.
<details><summary>Answer</summary>Store product ids instead of full names in `top`; compress single-child chains into one edge (radix tree); cap trie depth (prefixes beyond ~15 chars rarely matter); store `top` only at nodes where it differs from the parent.</details>

6. Why might a linear scan be perfectly fine for 200 items?
<details><summary>Answer</summary>200 string checks take microseconds; Big-O is about growth. Simpler code with no index build or memory cost wins until n or query rate is large enough to matter.</details>

## Learn more

- [Python docs — `heapq`](https://docs.python.org/3/library/heapq.html)
- [Python docs — `collections` (deque, Counter)](https://docs.python.org/3/library/collections.html)
- [Python docs — Time complexity of operations on built-in types](https://docs.python.org/3/library/time-complexity.html)
- [MDN — `Map`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Map)
- [Visualgo — animated data structures and algorithms](https://visualgo.net/en)
- [CP-Algorithms — Breadth-first search](https://cp-algorithms.com/graph/breadth-first-search.html)
