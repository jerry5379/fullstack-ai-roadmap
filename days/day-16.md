# Day 16 — React state, hooks, effects, lifting state

> **Goal:** make React apps interactive — understand state as a snapshot, update it immutably, choose where state lives, and use effects only to sync with the outside world. · **Time:** ~5 hours · **You will ship:** a kirana-store cart with GST breakdown (React + Vite on Vercel) talking to a FastAPI catalogue/checkout API

## Why this matters in the real world

Blinkit, Zepto and JioMart carts look simple: tap "+", the count, line total, tax and grand total all update together; refresh the page and your cart is still there; the server re-checks prices at checkout. Behind that are exactly today's ideas: **state** (what's in the cart), **derived values** (totals computed, never stored), **lifted state** (the product list and the cart summary share one source of truth), and **effects** (saving to storage, fetching the catalogue). Most React bugs in real codebases — stale totals, double fetches, flickering lists, "my update didn't show" — come from misunderstanding these four things.

## Concepts, explained simply

### State: a component's memory

A normal variable inside a component is re-created on every render, and changing it doesn't tell React to redraw.

```tsx
function Broken() {
  let qty = 0;                                     // reset to 0 on every render
  return <button onClick={() => { qty++; }}>{qty}</button>;   // always shows 0
}

function Works() {
  const [qty, setQty] = useState(0);               // React stores it between renders
  return <button onClick={() => setQty(qty + 1)}>{qty}</button>;
}
```

Analogy: a shopkeeper's whiteboard. Scribbling in your head (a local variable) doesn't change the board customers see. Writing on the board (`setQty`) does, and everyone looks again (re-render).

**The engineer's version:** `useState` returns the value for *this* render plus a setter. Calling the setter **schedules** a re-render; React then calls your component again and `useState` returns the new value. Hooks are identified by **call order**, which is why the Rules of Hooks say: call them only at the top level of components or custom hooks — never inside `if`, loops or nested functions.

### State is a snapshot (and updates are batched)

```tsx
function handleClick() {
  setQty(qty + 1);
  setQty(qty + 1);
  setQty(qty + 1);           // qty was 0 in THIS render's snapshot → result is 1, not 3
}
function handleClickFixed() {
  setQty((q) => q + 1);      // updater function: receives the latest queued value
  setQty((q) => q + 1);
  setQty((q) => q + 1);      // → 3
}
```

**The engineer's version:** each render is a closure over its own props and state. Event handlers see the values from the render that created them. React batches all setter calls in an event (and since React 18, in timeouts and promises too) into one re-render. When the new value depends on the old, use the updater form.

### Never mutate state — replace it

React decides whether to re-render by comparing the old and new value with `Object.is`. If you mutate an object and pass the *same* object back, React sees no change.

```tsx
cart[id] = cart[id] + 1; setCart(cart);              // ✗ same object → may not re-render
setCart({ ...cart, [id]: (cart[id] ?? 0) + 1 });     // ✓ new object
```

Useful immutable tools: spread `{...obj}`, `[...arr, x]`, `arr.map`, `arr.filter`, `arr.toSorted()`, `structuredClone` for deep copies.

### `useReducer`: when updates have names

When state has several related actions (add, increment, remove, clear), put the logic in one pure function: `(state, action) => newState`. Analogy: a ledger clerk who only accepts slips like "ADD atta" — every change is explicit and traceable. Bonus: a reducer is plain TS, so it's trivially unit-testable with Vitest (Day 14).

### Where should state live? Lift it up

Two siblings that need the same data can't talk to each other directly. Move the state to their **closest common parent** and pass down the value and a callback.

```mermaid
flowchart TB
    App["App<br/>cart state + dispatch"] -->|"cart, onAdd"| PL[ProductList]
    App -->|"cart, onChange"| CP[CartPanel]
    App -->|"bill (derived)"| BS[BillSummary]
    PL -->|"onAdd(id)"| App
```

**The engineer's version:** keep **one source of truth** per piece of data; keep state as *low* as possible (a search box's text lives in `ProductList`, not in `App`) and as *high* as necessary (the cart lives in `App`). Everything computable from existing state is **derived during render** — never `useState` for totals, counts or filtered lists, or they'll drift out of sync.

### Controlled inputs

```tsx
const [query, setQuery] = useState("");
<input value={query} onChange={(e) => setQuery(e.target.value)} />
```

React state is the single source of truth for the input's value; you can validate, transform or reset it from code.

### Effects: syncing with things outside React

Analogy: an effect is a standing instruction to an assistant: "whenever the cart changes, write it in the notebook". It runs *after* React has updated the screen.

```tsx
useEffect(() => {
  localStorage.setItem("cart", JSON.stringify(cart));   // sync to an external system
}, [cart]);                                              // re-run only when cart changes
```

**The engineer's version:** `useEffect(setup, deps)` runs `setup` after commit when any dependency changed (`Object.is` comparison). The function `setup` returns is the **cleanup**, run before the next setup and on unmount — use it to abort fetches, clear timers, remove listeners. In development, StrictMode mounts → unmounts → mounts each component once to prove your cleanup works; that's why you see effects run twice locally.

**You probably don't need an effect** to: compute derived data (do it in render), respond to a user event (do it in the event handler), or reset state when a prop changes (use a `key`). Effects are for *external* systems: network, storage, timers, subscriptions, browser APIs. In Next.js (Day 18) most data fetching moves to the server and needs no effect at all.

### Custom hooks: reuse stateful logic

A function whose name starts with `use` and calls other hooks. `useProducts()` below hides fetching, loading and errors behind one line. Each component calling it gets its *own* state — hooks share logic, not data.

## Live example: build it with me

### 1. The Python API (catalogue + authoritative checkout)

```bash
mkdir kirana && cd kirana && mkdir api && cd api
uv init --app . && uv add "fastapi[standard]"
```

`api/main.py`:

```python
import os
from typing import Literal

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

GstRate = Literal[0, 5, 18, 40]                      # slabs since Sept 2025; item rates here are illustrative

class Product(BaseModel):
    id: str
    name: str
    unit: str
    price_paise: int = Field(gt=0)                   # price before GST, in paise
    gst_rate: GstRate
    stock: int = Field(ge=0)

PRODUCTS = {p.id: p for p in [
    Product(id="atta5", name="Wheat Atta", unit="5 kg", price_paise=27_500, gst_rate=5, stock=20),
    Product(id="milk1", name="Toned Milk", unit="1 L", price_paise=5_600, gst_rate=0, stock=40),
    Product(id="butter", name="Butter", unit="100 g", price_paise=5_800, gst_rate=5, stock=15),
    Product(id="bisc", name="Glucose Biscuits", unit="800 g", price_paise=9_000, gst_rate=5, stock=30),
    Product(id="deterg", name="Detergent Powder", unit="1 kg", price_paise=12_500, gst_rate=18, stock=12),
    Product(id="cola", name="Cola", unit="750 ml", price_paise=4_000, gst_rate=40, stock=24),
]}

class CartLine(BaseModel):
    id: str
    qty: int = Field(gt=0, le=50)

class Bill(BaseModel):
    subtotal: int
    cgst: int
    sgst: int
    total: int

app = FastAPI(title="Kirana API")
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.environ.get("ALLOWED_ORIGINS", "http://localhost:5173").split(","),
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)

@app.get("/api/products")
def list_products() -> list[Product]:
    return list(PRODUCTS.values())

@app.post("/api/checkout")
def checkout(lines: list[CartLine]) -> Bill:
    # The server recomputes everything: never trust prices or totals sent by a browser.
    subtotal = gst = 0
    for line in lines:
        p = PRODUCTS.get(line.id)
        if p is None:
            raise HTTPException(422, f"unknown product {line.id}")
        if line.qty > p.stock:
            raise HTTPException(409, f"only {p.stock} × {p.name} in stock")
        taxable = p.price_paise * line.qty
        subtotal += taxable
        gst += round(taxable * p.gst_rate / 100)     # per-line rounding, like a real invoice
    cgst = gst // 2                                  # intra-state sale: split equally CGST/SGST
    return Bill(subtotal=subtotal, cgst=cgst, sgst=gst - cgst, total=subtotal + gst)
```

```bash
uv run fastapi dev main.py      # http://localhost:8000/docs
```

### 2. The React app

```bash
cd .. && npm create vite@latest web -- --template react-ts
cd web && npm install && npm install tailwindcss @tailwindcss/vite
```

(Add the Tailwind plugin to `vite.config.ts` and `@import "tailwindcss";` to `src/index.css` exactly as on Day 15.) Create `web/.env.development` with `VITE_API_URL=http://localhost:8000`.

`src/lib/cart.ts` — pure logic, no React:

```ts
export type Product = { id: string; name: string; unit: string; price_paise: number; gst_rate: number; stock: number };
export type Cart = Record<string, number>;          // productId → quantity

export type CartAction =
  | { type: "add"; id: string }
  | { type: "set"; id: string; qty: number }
  | { type: "clear" };

export function cartReducer(cart: Cart, action: CartAction): Cart {
  switch (action.type) {
    case "add":
      return { ...cart, [action.id]: (cart[action.id] ?? 0) + 1 };
    case "set": {
      const next = { ...cart };                                   // copy first, then change the copy
      if (action.qty > 0) next[action.id] = action.qty;
      else delete next[action.id];                                // qty 0 = remove the line
      return next;
    }
    case "clear":
      return {};
  }
}

export function computeBill(products: Product[], cart: Cart) {
  let subtotal = 0, gst = 0;
  const lines = products
    .filter((p) => cart[p.id])
    .map((p) => {
      const qty = cart[p.id]!;
      const taxable = p.price_paise * qty;
      const lineGst = Math.round((taxable * p.gst_rate) / 100);   // same rule as the server
      subtotal += taxable; gst += lineGst;
      return { ...p, qty, taxable, lineGst };
    });
  const cgst = Math.floor(gst / 2);
  return { lines, subtotal, cgst, sgst: gst - cgst, total: subtotal + gst };
}

export const rupees = (paise: number) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);
```

`src/hooks/useProducts.ts` — a custom hook wrapping an effect with proper cleanup:

```ts
import { useEffect, useState } from "react";
import type { Product } from "../lib/cart";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; products: Product[] };

export function useProducts(apiUrl: string): State {
  const [state, setState] = useState<State>({ status: "loading" });

  useEffect(() => {
    const controller = new AbortController();               // lets cleanup cancel the request
    fetch(`${apiUrl}/api/products`, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<Product[]>;
      })
      .then((products) => setState({ status: "ready", products }))
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;               // unmounted / StrictMode re-run: ignore
        setState({ status: "error", message: err instanceof Error ? err.message : String(err) });
      });
    return () => controller.abort();                         // cleanup
  }, [apiUrl]);                                              // refetch only if the URL changes

  return state;
}
```

`src/App.tsx` — the cart is lifted here; everything else is derived:

```tsx
import { useEffect, useReducer, useState } from "react";
import { cartReducer, computeBill, rupees, type Cart, type Product } from "./lib/cart";
import { useProducts } from "./hooks/useProducts";

const API = import.meta.env.VITE_API_URL as string;
const STORAGE_KEY = "kirana.cart.v1";

function loadCart(): Cart {                                  // lazy initialiser: runs once, not every render
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}"); } catch { return {}; }
}

export default function App() {
  const productsState = useProducts(API);
  const [cart, dispatch] = useReducer(cartReducer, undefined, loadCart);
  const [checkoutMsg, setCheckoutMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {                                          // sync cart → localStorage
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cart));
  }, [cart]);

  if (productsState.status === "loading") return <p className="p-6">Loading products…</p>;
  if (productsState.status === "error")
    return <p role="alert" className="p-6 text-red-700">Could not load products: {productsState.message}</p>;

  const { products } = productsState;
  const bill = computeBill(products, cart);                  // derived during render — never stored

  async function checkout() {                                // event handler, not an effect
    setSubmitting(true);
    setCheckoutMsg(null);
    try {
      const res = await fetch(`${API}/api/checkout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bill.lines.map((l) => ({ id: l.id, qty: l.qty }))),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(typeof body.detail === "string" ? body.detail : "Checkout failed");
      if (body.total !== bill.total) console.warn("client/server totals differ", body.total, bill.total);
      setCheckoutMsg(`Order placed! Paid ${rupees(body.total)}`);
      dispatch({ type: "clear" });
    } catch (e) {
      setCheckoutMsg(e instanceof Error ? e.message : "Checkout failed");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto grid max-w-5xl gap-6 p-6 md:grid-cols-[2fr_1fr]">
      <ProductList products={products} cart={cart} onAdd={(id) => dispatch({ type: "add", id })} />
      <aside className="space-y-4 rounded-xl border p-4">
        <h2 className="text-lg font-bold">Your cart</h2>
        {bill.lines.length === 0 && <p className="text-gray-500">Cart is empty</p>}
        {bill.lines.map((l) => (
          <div key={l.id} className="flex items-center justify-between gap-2">
            <span>{l.name}</span>
            <input
              type="number" min={0} max={l.stock} value={l.qty} aria-label={`Quantity of ${l.name}`}
              className="w-16 rounded border px-1"
              onChange={(e) => dispatch({ type: "set", id: l.id, qty: Math.min(l.stock, Number(e.target.value)) })}
            />
            <span>{rupees(l.taxable)}</span>
          </div>
        ))}
        <dl className="space-y-1 border-t pt-2 text-sm">
          <Row label="Subtotal" value={bill.subtotal} />
          <Row label="CGST" value={bill.cgst} />
          <Row label="SGST" value={bill.sgst} />
          <Row label="Total" value={bill.total} strong />
        </dl>
        <button
          disabled={submitting || bill.lines.length === 0}
          onClick={checkout}
          className="w-full rounded-lg bg-green-600 py-2 font-medium text-white disabled:opacity-50"
        >
          {submitting ? "Placing order…" : "Checkout"}
        </button>
        {checkoutMsg && <p role="status">{checkoutMsg}</p>}
      </aside>
    </main>
  );
}

function Row({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className={`flex justify-between ${strong ? "text-base font-bold" : ""}`}>
      <dt>{label}</dt><dd>{rupees(value)}</dd>
    </div>
  );
}

function ProductList({ products, cart, onAdd }: { products: Product[]; cart: Cart; onAdd: (id: string) => void }) {
  const [query, setQuery] = useState("");                      // local state: only this list cares
  const visible = products.filter((p) => p.name.toLowerCase().includes(query.toLowerCase()));
  return (
    <section className="space-y-3">
      <input
        value={query} onChange={(e) => setQuery(e.target.value)}
        placeholder="Search atta, milk…" aria-label="Search products"
        className="w-full rounded-lg border px-3 py-2"
      />
      <ul className="grid gap-3 sm:grid-cols-2">
        {visible.map((p) => {
          const inCart = cart[p.id] ?? 0;
          return (
            <li key={p.id} className="rounded-xl border p-3">
              <p className="font-semibold">{p.name} <span className="text-gray-500">· {p.unit}</span></p>
              <p>{rupees(p.price_paise)} <small className="text-gray-500">+ {p.gst_rate}% GST</small></p>
              <button
                disabled={inCart >= p.stock} onClick={() => onAdd(p.id)}
                className="mt-2 rounded bg-blue-600 px-3 py-1 text-white disabled:opacity-50"
              >
                {inCart ? `Add another (${inCart})` : "Add"}
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
```

Run both (two terminals):

```bash
cd api && uv run fastapi dev main.py
cd web && npm run dev
```

Add 2 atta + 1 cola: subtotal ₹590.00, GST = ₹27.50 (5% of 550) + ₹16.00 (40% of 40) = ₹43.50 → CGST ₹21.75, SGST ₹21.75, total ₹633.50. Refresh: cart survives. Stop the API and reload: you see the error state.

## Today's challenge

**Problem statement:** Sharma Uncle's kirana store wants WhatsApp customers to build their order on a simple web page instead of sending voice notes. He needs a correct GST breakdown on every order and can't afford wrong totals or orders for out-of-stock items.

**Must have:**
- Product list with search, add-to-cart, quantity edit, remove (qty 0), clear cart.
- Cart in a reducer lifted to `App`; bill **derived** (no `useState` for totals).
- Cart persisted in `localStorage` with a lazy initialiser; corrupted storage doesn't crash.
- `useProducts` custom hook with loading / error / ready states and an abortable fetch.
- Server recomputes the bill and rejects unknown ids and quantities over stock.
- Vitest tests for `cartReducer` and `computeBill` (reuse Day 14's setup).

**Stretch goals:**
- MRP-inclusive pricing (back-calculate taxable value from MRP) — how real kirana bills work.
- Group the bill by GST slab, as on a tax invoice.
- "Undo remove" using a history stack in the reducer.
- Optimistic checkout with React 19's `useOptimistic`, rolling back on server error.

## Step-by-step plan

1. Build and run the FastAPI app; test `/api/checkout` from `/docs` with a valid and an over-stock cart.
2. Write `cart.ts` and test the reducer and bill math with Vitest before any UI.
3. Write `useProducts`; render a raw `<pre>{JSON.stringify(state)}</pre>` first.
4. Build `ProductList` with local search state; then lift the cart into `App`.
5. Add the cart panel and bill; check the numbers by hand for one order.
6. Add localStorage sync; open DevTools → Application → Local Storage and watch it change.
7. Wire checkout; break it on purpose (stop API, request 99 cola) and check messages.
8. Deploy API and web; set env vars; test the live pair.

## Ship it: deploy + push to GitHub

```bash
cd kirana
git init && git add . && git commit -m "Kirana cart with GST"
gh repo create kirana-cart --public --source=. --push
```

Two Vercel projects from the same repo:

1. **API:** New Project → Root Directory `api/`. Vercel detects FastAPI (`main.py` with `app`). Env var `ALLOWED_ORIGINS=https://<your-web>.vercel.app`.
2. **Web:** New Project → Root Directory `web/`, framework Vite. Env var `VITE_API_URL=https://<your-api>.vercel.app`.

Redeploy the API after you know the web URL so CORS allows it. README: both URLs, the component/state diagram, a worked GST example, and how to run both locally.

## How professionals do it (going deeper)

- **Data fetching libraries:** production React apps rarely hand-roll `useEffect` fetches; they use TanStack Query or SWR (caching, deduping, retries, refetch on focus) — or move fetching to the server with Next.js (Day 18).
- **State categories:** server state (products — cached copy of the backend), client UI state (search text, open dialogs), URL state (filters/pagination in `?query=` so links are shareable), form state. Each has its best tool; mixing them causes most "stale data" bugs.
- **Avoid effect chains** ("when A changes set B, when B changes set C"): compute in render or do it all in the event handler.
- **Stale closures:** an interval callback created once sees the first render's state forever; use the updater form or include dependencies (and let ESLint's `react-hooks/exhaustive-deps` rule guide you).
- **Performance:** first make it correct. Re-renders are cheap; measure with React DevTools Profiler before reaching for `memo`, `useMemo` or `useCallback` — and with the React Compiler enabled they're mostly automatic.
- **Security:** the server is the source of truth for prices, stock and totals; the client bill is a preview.

## Check yourself

1. Why does `setQty(qty + 1)` called three times in one click only add 1?
<details><summary>Answer</summary>`qty` is a constant snapshot for that render. All three calls compute `0 + 1`. Use `setQty(q => q + 1)` so each update receives the latest queued value.</details>

2. What's wrong with `const [total, setTotal] = useState(0)` updated in an effect whenever `cart` changes?
<details><summary>Answer</summary>It's redundant state: it can drift out of sync and causes an extra render with a stale total first. Compute `total` directly from `cart` during render.</details>

3. Why is the cart in `App` but the search text in `ProductList`?
<details><summary>Answer</summary>Several components (list, cart panel, bill) need the cart, so it lives at their common parent. Only the product list uses the search text, so keeping it local avoids re-rendering unrelated parts and keeps `App` simple.</details>

4. What would happen without `return () => controller.abort()` if `apiUrl` changed quickly twice?
<details><summary>Answer</summary>Two requests race; whichever resolves last wins, possibly the older one, showing stale products. Aborting the previous request on cleanup prevents that race (and avoids setting state after unmount).</details>

5. In development your fetch effect runs twice. Is that a bug?
<details><summary>Answer</summary>No — StrictMode intentionally mounts, unmounts and remounts to check your cleanup. With proper cleanup (abort), behaviour is correct; production runs it once.</details>

6. A hacker edits the JS to send `{id: "atta5", qty: 1}` with a fake total of ₹1. What happens?
<details><summary>Answer</summary>Nothing harmful: the server ignores client totals and recomputes from its own prices and stock. Only ids and quantities are accepted, and both are validated.</details>

## Learn more

- [React — State: a component's memory](https://react.dev/learn/state-a-components-memory)
- [React — Sharing state between components](https://react.dev/learn/sharing-state-between-components)
- [React — You might not need an effect](https://react.dev/learn/you-might-not-need-an-effect)
- [React — `useReducer` reference](https://react.dev/reference/react/useReducer)
- [Vercel — Deploy a FastAPI app](https://vercel.com/docs/frameworks/backend/fastapi)
- [FastAPI — CORS](https://fastapi.tiangolo.com/tutorial/cors/)
