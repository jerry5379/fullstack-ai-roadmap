# Day 7 — Week-1 project: Hostel expense tracker

> **Goal:** combine HTML, CSS/Tailwind, JavaScript, the DOM and browser storage into one real app with a clean architecture (state → logic → render). · **Time:** ~5 hours · **You will ship:** a hostel room expense tracker with settle-up, saved in localStorage, on Vercel

## Why this matters in the real world

Four people in a hostel room share groceries, the Wi-Fi recharge, the electricity top-up and Friday
pizza. Someone always pays more, nobody remembers who, and friendships suffer over ₹340. Splitwise became
a company on exactly this problem. Your version will be simpler, but its architecture — a single state
object, pure functions that compute from it, a render step that draws it, and persistence that saves it
— is the same architecture behind React apps, Redux, and most frontends you will build.

Today is also about *finishing* something: a working, deployed, documented app — the skill recruiters
look for first.

## Concepts, explained simply

### One source of truth

Keep all your app's data in **one JavaScript object** (the *state*). The screen is just a picture of
that object. Analogy: the room's expense notebook is the truth; the summary written on the whiteboard is
redrawn from the notebook whenever something changes. You never edit the whiteboard directly.

```mermaid
flowchart LR
  A[User action: add expense] --> B[update state object]
  B --> C[save state to localStorage]
  B --> D[derive: balances, totals, settle-up]
  D --> E[render: redraw the screen]
```

**The engineer's version:** this is *unidirectional data flow*. Events never touch the DOM directly;
they call an update function that produces new state, then one `render(state)` redraws. Derived data
(balances, totals) is **computed, not stored** — storing it would create two sources of truth that can
disagree. This is the mental model of React's `useState` + render.

### Modelling the data

Good apps start with good data shapes, not with HTML.

```js
const state = {
  version: 1,                                  // so future code can migrate old saved data
  members: ["Aman", "Bhavya", "Chetan", "Divya"],
  expenses: [
    {
      id: "c1a6…",                             // crypto.randomUUID(): unique, never reused
      date: "2026-12-03",                      // ISO date string: sorts correctly as text
      description: "Wi-Fi recharge",
      category: "Bills",
      amountPaise: 59900,                      // integer paise (Day 5)
      paidBy: "Bhavya",
      splitAmong: ["Aman", "Bhavya", "Chetan", "Divya"],
    },
  ],
};
```

Why IDs instead of array positions? Deleting item 2 shifts every later index; an `id` always points at
the same expense — vital later when the data lives in a database.

### localStorage: the browser's tiny notebook

`localStorage` stores **strings** per website origin, survives reloads and restarts, and is synchronous.
Analogy: a small locker the browser gives each website.

**The engineer's version:** typically ~5 MB per origin, strings only (so `JSON.stringify`/`JSON.parse`),
synchronous (blocks the main thread — fine for small data), not shared across devices or browsers, and
cleared if the user clears site data. Never store secrets or auth tokens there: any script on the page
(including an XSS payload) can read it. For larger structured data browsers offer IndexedDB.

Defensive loading matters: saved data can be missing, corrupted, or from an older version of your app.

### Balances and settle-up: an algorithm

For each expense, the payer is *owed* the full amount, and each person in `splitAmong` *owes* their share.
Sum per person → a balance (positive = should receive, negative = should pay). All balances sum to zero.

To settle with few transfers, repeatedly match the biggest debtor with the biggest creditor and transfer
the smaller of the two amounts — a **greedy** algorithm. For `n` people it needs at most `n − 1`
transfers. (Finding the true minimum number of transfers is an NP-hard problem — a nice example of when
"good enough and fast" beats "perfect".)

### Modules: split files by responsibility

| File | Knows about | Never touches |
|---|---|---|
| `logic.js` | math on plain data | DOM, storage |
| `store.js` | loading/saving state | DOM |
| `main.js` | DOM events + rendering | calculation details |

This split makes logic testable in Node (you'll add Vitest on Day 14) and lets you swap storage for an
API later without touching the UI.

## Live example: build it with me

Scaffold with Vite + Tailwind exactly as on Day 4:

```bash
npm create vite@latest room-ledger -- --template vanilla
cd room-ledger && npm install && npm install tailwindcss @tailwindcss/vite
rm -f src/counter.js src/javascript.svg
# create vite.config.js with the tailwindcss() plugin (Day 4); src/style.css = @import "tailwindcss";
```

`src/logic.js` — pure functions only:

```js
// Balance per member, in paise. Positive = should receive, negative = should pay.
export function balances(expenses, members) {
  const bal = Object.fromEntries(members.map((m) => [m, 0]));
  for (const e of expenses) {
    const share = Math.floor(e.amountPaise / e.splitAmong.length);
    let remainder = e.amountPaise - share * e.splitAmong.length;    // leftover paise
    bal[e.paidBy] += e.amountPaise;
    for (const m of e.splitAmong) {
      const extra = remainder > 0 ? 1 : 0;                           // first few absorb 1 paisa each
      remainder -= extra;
      bal[m] -= share + extra;
    }
  }
  return bal;
}

// Greedy settle-up: biggest debtor pays biggest creditor until everyone is at zero.
export function settleUp(bal) {
  const creditors = [], debtors = [];
  for (const [name, amount] of Object.entries(bal)) {
    if (amount > 0) creditors.push({ name, amount });
    else if (amount < 0) debtors.push({ name, amount: -amount });
  }
  creditors.sort((a, b) => b.amount - a.amount);
  debtors.sort((a, b) => b.amount - a.amount);
  const transfers = [];
  let i = 0, j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = Math.min(debtors[i].amount, creditors[j].amount);
    transfers.push({ from: debtors[i].name, to: creditors[j].name, amountPaise: pay });
    debtors[i].amount -= pay;
    creditors[j].amount -= pay;
    if (debtors[i].amount === 0) i++;
    if (creditors[j].amount === 0) j++;
  }
  return transfers;
}

export function totalsByCategory(expenses, month) {        // month like "2026-12"
  const out = {};
  for (const e of expenses) {
    if (month && !e.date.startsWith(month)) continue;
    out[e.category] = (out[e.category] ?? 0) + e.amountPaise;
  }
  return out;
}

export const inr = (paise) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);
```

`src/store.js` — the only file that touches `localStorage`:

```js
const KEY = "room-ledger";
const CURRENT_VERSION = 1;
const EMPTY = { version: CURRENT_VERSION, members: [], expenses: [] };

export function load() {
  const raw = localStorage.getItem(KEY);
  if (!raw) return structuredClone(EMPTY);
  try {
    const data = JSON.parse(raw);
    return migrate(data);
  } catch {
    console.warn("Saved data was corrupted; starting fresh. Raw value:", raw);
    localStorage.setItem(`${KEY}-corrupt-backup`, raw);    // never silently destroy user data
    return structuredClone(EMPTY);
  }
}

// When you change the data shape, bump CURRENT_VERSION and add a step here.
function migrate(data) {
  if (!data.version) {                                     // pre-versioned data stored rupees as floats
    data.expenses = (data.expenses ?? []).map((e) => ({ ...e, amountPaise: Math.round(e.amount * 100) }));
    data.version = 1;
  }
  return data;
}

export function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch (err) {
    alert("Could not save (storage full or blocked). Export your data as CSV now.");  // QuotaExceededError
    throw err;
  }
}
```

`src/main.js` — events update state, then one `render()`:

```js
import "./style.css";
import { balances, settleUp, totalsByCategory, inr } from "./logic.js";
import { load, save } from "./store.js";

let state = load();
const $ = (s) => document.querySelector(s);
const el = (tag, props = {}, ...children) => {           // tiny helper: safe element creation
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};

function update(change) {           // the ONLY way state changes
  change(state);
  save(state);
  render();
}

function render() {
  // Member checkboxes for "split among" + payer select
  $("#paid-by").replaceChildren(...state.members.map((m) => el("option", { value: m, textContent: m })));
  $("#split-among").replaceChildren(...state.members.map((m) =>
    el("label", { className: "mr-3" }, el("input", { type: "checkbox", name: "split", value: m, checked: true }), ` ${m}`)));

  // Expense list, newest first
  const sorted = state.expenses.toSorted((a, b) => b.date.localeCompare(a.date));
  $("#expenses").replaceChildren(...sorted.map((e) => {
    const del = el("button", { type: "button", className: "text-red-600", textContent: "Delete",
                               ariaLabel: `Delete ${e.description}` });
    del.dataset.id = e.id;               // data-id="…": lets the delegated click handler find the expense
    return el("li", { className: "flex justify-between gap-2 border-b py-2" },
      el("span", { textContent: `${e.date} · ${e.description} (${e.category}) — ${e.paidBy} paid` }),
      el("span", { className: "font-semibold", textContent: inr(e.amountPaise) }),
      del);
  }));

  // Derived data — computed fresh every render, never stored
  const bal = balances(state.expenses, state.members);
  $("#balances").replaceChildren(...Object.entries(bal).map(([m, p]) =>
    el("li", { className: p < 0 ? "text-red-700" : "text-green-700",
               textContent: `${m}: ${p < 0 ? "owes" : "gets back"} ${inr(Math.abs(p))}` })));
  $("#settle").replaceChildren(...settleUp(bal).map((t) =>
    el("li", { textContent: `${t.from} → ${t.to}: ${inr(t.amountPaise)}` })));
  const month = new Date().toISOString().slice(0, 7);
  $("#by-category").replaceChildren(...Object.entries(totalsByCategory(state.expenses, month)).map(([c, p]) =>
    el("li", { textContent: `${c}: ${inr(p)}` })));
}

$("#member-form").addEventListener("submit", (e) => {
  e.preventDefault();                                     // stop the page reload
  const name = new FormData(e.target).get("name").trim();
  if (!name || state.members.includes(name)) return;
  update((s) => s.members.push(name));
  e.target.reset();
});

$("#expense-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  const amountPaise = Math.round(Number(f.get("amount")) * 100);
  const splitAmong = f.getAll("split");
  if (!Number.isFinite(amountPaise) || amountPaise <= 0 || splitAmong.length === 0) {
    $("#form-error").textContent = "Enter a positive amount and pick at least one person.";
    return;
  }
  $("#form-error").textContent = "";
  update((s) => s.expenses.push({
    id: crypto.randomUUID(), date: f.get("date"), description: f.get("description").trim(),
    category: f.get("category"), amountPaise, paidBy: f.get("paidBy"), splitAmong,
  }));
  e.target.reset();
});

$("#expenses").addEventListener("click", (e) => {          // event delegation (Day 5)
  const id = e.target.dataset.id;
  if (id && confirm("Delete this expense?")) update((s) => (s.expenses = s.expenses.filter((x) => x.id !== id)));
});

$("#export").addEventListener("click", () => {             // CSV export: the user owns their data
  const rows = [["date", "description", "category", "amount_rupees", "paid_by", "split_among"],
    ...state.expenses.map((e) => [e.date, e.description, e.category, (e.amountPaise / 100).toFixed(2),
                                  e.paidBy, e.splitAmong.join("|")])];
  const csv = rows.map((r) => r.map((v) => `"${String(v).replaceAll('"', '""')}"`).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  el("a", { href: url, download: "room-expenses.csv" }).click();
  URL.revokeObjectURL(url);
});

render();
```

`index.html` (body only — keep the Day 4 `<head>` with the viewport meta and `<script type="module" src="/src/main.js">`):

```html
<body class="mx-auto max-w-3xl p-4 text-slate-800">
  <h1 class="text-3xl font-bold">Room Ledger 🧾</h1>

  <section class="mt-6">
    <h2 class="text-xl font-semibold">Roommates</h2>
    <form id="member-form" class="mt-2 flex gap-2">
      <label class="sr-only" for="name">Name</label>
      <input id="name" name="name" required class="flex-1 rounded border p-2" placeholder="Add a roommate">
      <button class="rounded bg-slate-800 px-4 text-white">Add</button>
    </form>
  </section>

  <section class="mt-6">
    <h2 class="text-xl font-semibold">Add expense</h2>
    <form id="expense-form" class="mt-2 grid gap-2 sm:grid-cols-2">
      <input name="description" required placeholder="What for?" class="rounded border p-2" aria-label="Description">
      <input name="amount" type="number" step="0.01" min="0.01" required placeholder="₹ amount" class="rounded border p-2" aria-label="Amount">
      <input name="date" type="date" required class="rounded border p-2" aria-label="Date">
      <select name="category" class="rounded border p-2" aria-label="Category">
        <option>Food</option><option>Bills</option><option>Travel</option><option>Other</option>
      </select>
      <label class="sm:col-span-2">Paid by <select id="paid-by" name="paidBy" class="rounded border p-2"></select></label>
      <fieldset class="sm:col-span-2"><legend>Split among</legend><div id="split-among"></div></fieldset>
      <p id="form-error" class="text-red-700 sm:col-span-2" role="alert"></p>
      <button class="rounded bg-orange-600 p-2 font-semibold text-white sm:col-span-2">Add expense</button>
    </form>
  </section>

  <div class="mt-6 grid gap-6 md:grid-cols-3">
    <section><h2 class="font-semibold">Balances</h2><ul id="balances"></ul></section>
    <section><h2 class="font-semibold">Settle up</h2><ul id="settle"></ul></section>
    <section><h2 class="font-semibold">This month by category</h2><ul id="by-category"></ul></section>
  </div>

  <section class="mt-6">
    <div class="flex items-center justify-between">
      <h2 class="text-xl font-semibold">Expenses</h2>
      <button id="export" type="button" class="rounded border px-3 py-1">Export CSV</button>
    </div>
    <ul id="expenses"></ul>
  </section>
</body>
```

```bash
npm run dev     # add 4 roommates, 5 expenses, reload the page: data is still there
```

Check the logic in Node with the numbers from a real week (Aman ₹1,200 groceries for 4; Bhavya ₹599
Wi-Fi for 4; Chetan ₹850 pizza for Aman, Chetan, Divya):

```
{ Aman: 46691, Bhavya: 14925, Chetan: 11692, Divya: -73308 }   // sums to 0
Divya → Aman ₹466.91 · Divya → Bhavya ₹149.25 · Divya → Chetan ₹116.92
```

### Python side quest — analyse the export

```python
"""report.py — python3 report.py room-expenses.csv"""
import csv
import sys
from collections import Counter, defaultdict
from decimal import Decimal

by_person: Counter[str] = Counter()
by_category: defaultdict[str, Decimal] = defaultdict(Decimal)

with open(sys.argv[1], newline="", encoding="utf-8") as f:
    for row in csv.DictReader(f):
        amount = Decimal(row["amount_rupees"])           # exact, unlike float
        by_person[row["paid_by"]] += amount
        by_category[row["category"]] += amount

print("Who paid the most:")
for name, total in by_person.most_common():
    print(f"  {name:<10} ₹{total:>10,.2f}")
print("By category:", {c: f"₹{v:,.2f}" for c, v in sorted(by_category.items())})
```

## Today's challenge

**Problem statement:** your hostel room (or flat) argues about money every month. Build the room's
shared ledger: add roommates, log expenses with who paid and who shares, see who owes whom, and settle in
the fewest transfers.

**Must have:**
- Add roommates and expenses (description, amount, date, category, payer, split among).
- Balances that always sum to zero, and a settle-up list.
- Delete with confirmation; data persists across reloads via `localStorage` with a `version` field.
- Corrupted/missing storage never crashes the app.
- CSV export; logic in `logic.js` with no DOM code.
- Responsive, keyboard-accessible, deployed on Vercel.

**Stretch goals:**
- Edit an expense; filter by month and category.
- Import CSV (parse it, validate each row, show which rows failed and why).
- "Mark settled" which records a settlement as a special expense so history is kept.
- Sync across devices — you can't with localStorage alone; write down why, and what you'd need (you'll
  build it on Day 23).

## Step-by-step plan

1. Write the data model on paper; write `logic.js`; test it in Node with a hand-checked example.
2. Build the HTML form and lists with Tailwind; no JS behaviour yet.
3. Write `store.js`; test `load()` with nothing saved, with valid JSON, and with garbage
   (`localStorage.setItem("room-ledger", "{oops")` in the console).
4. Write `update()` and `render()`; wire the roommate form, then the expense form.
5. Add delete (event delegation), then CSV export; run `report.py` on the export.
6. Test on your phone size; Tab through everything.
7. Write the README, deploy, and share the link with your roommates for real use.

## Ship it: deploy + push to GitHub

```bash
git init && git add -A && git commit -m "Room Ledger: expenses, balances, settle-up, localStorage"
gh repo create room-ledger --public --source=. --remote=origin --push
vercel            # Vite detected: build "npm run build", output "dist"
vercel --prod     # for later releases, or connect the repo in the dashboard for auto-deploys
```

No secrets in this app. Note in the README that data lives only in the user's browser — clearing browser
data deletes it, and that's why CSV export exists.

**README must contain:** live link, screenshots, the data model, the settle-up algorithm explained in
3–4 lines, limitations (single device), and how to run locally. Add the project to your portfolio.

## How professionals do it (going deeper)

- **State management at scale:** Redux, Zustand and React's `useReducer` formalise exactly your
  `update(change)` function — every change goes through one door, which makes bugs reproducible.
- **Immutability:** we mutate `state` inside `update` for simplicity. Libraries prefer returning new
  objects (`{ ...s, expenses: [...s.expenses, e] }`) so they can detect changes by reference and enable
  undo/redo.
- **Schema versioning/migrations** are a database concept you just met in miniature. Every long-lived
  app changes its data shape; never assume old data looks like new data (Day 23: Alembic migrations).
- **Performance:** re-rendering everything is fine for hundreds of items. At thousands, use keyed diffing
  (what React does) or virtualised lists.
- **Data ownership:** offering export builds trust and is increasingly a legal expectation (data
  portability).
- **Common bugs:** forgetting `e.preventDefault()` on submit (page reloads, nothing saved); comparing
  dates as `Date` objects across time zones (we use ISO `YYYY-MM-DD` strings); floating-point money;
  storing derived balances and having them drift out of sync.

## Check yourself

1. Why do we compute balances in `render()` instead of storing them in `state`?
<details><summary>Answer</summary>Balances are derived from expenses. Storing them creates a second source of truth that can disagree after an edit or delete bug. Computing them each time guarantees they always match the expenses.</details>

2. What happens if a user edits `localStorage` by hand to `{"members": 5}` and reloads?
<details><summary>Answer</summary>`JSON.parse` succeeds, but `members.map` would crash in render because 5 isn't an array. Our `load()` only handles parse errors, so a robust version must also validate the shape (e.g. with Zod on Day 12) and fall back safely.</details>

3. Why use `crypto.randomUUID()` instead of the array index as an expense ID?
<details><summary>Answer</summary>Indexes change when items are deleted or re-sorted, so a delete button could remove the wrong item. A UUID stays attached to the same expense forever and will also work as a database key later.</details>

4. Could you store a user's login token in localStorage? Why is that risky?
<details><summary>Answer</summary>Technically yes, but any JavaScript running on the page — including injected code from an XSS bug or a compromised third-party script — can read it and steal the session. Production apps usually use `HttpOnly` cookies, which JS cannot read (Day 24).</details>

5. Four roommates: balances are +300, +100, −250, −150. How many transfers does the greedy algorithm produce, and what are they?
<details><summary>Answer</summary>Three: −250 pays +300 (250); −150 pays +300 the remaining 50; −150 pays +100 the remaining 100. That's n−1 = 3, which is also the minimum here.</details>

6. You change `amountPaise` to `amount: { value, currency }` in version 2. What must you add, and what happens to existing users if you don't?
<details><summary>Answer</summary>A migration step in `migrate()` that converts version-1 data to the new shape and sets `version: 2`. Without it, existing users load old data that the new code misreads — crashes or `NaN` balances.</details>

## Learn more

- [MDN: Window.localStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage)
- [MDN: Storage quotas and eviction criteria](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria)
- [MDN: FormData](https://developer.mozilla.org/en-US/docs/Web/API/FormData)
- [MDN: JavaScript modules](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Modules)
- [Vercel: Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite)
- [Python docs: csv module](https://docs.python.org/3/library/csv.html)
