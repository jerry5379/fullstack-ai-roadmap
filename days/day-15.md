# Day 15 — React fundamentals: components, props, JSX

> **Goal:** think in components — break a UI into small pure functions of props, render lists with stable keys, and understand what React actually does when it "renders". · **Time:** ~5 hours · **You will ship:** a college event listing page (React 19 + Vite + Tailwind v4) on Vercel, fed by a CSV the club secretary edits

## Why this matters in the real world

Instagram, WhatsApp Web, Swiggy, Zepto, Netflix's TV UI and the Airtel Thanks app's web views all use React. The reason isn't fashion: when an app has hundreds of screens built by dozens of teams, you need **reusable pieces with clear inputs**. Swiggy's restaurant card appears on the home page, in search, in offers and in "reorder" — one `RestaurantCard` component, fed different data. Change it once, it changes everywhere. Today's mindset — *UI is a function of data* — is the single most important idea in front-end engineering, and it carries straight into Next.js (Day 17) and React Native.

## Concepts, explained simply

### UI = f(data)

Analogy: a college ID card printer. You don't draw each student's card by hand; you design the template once and feed it a row of data (name, photo, roll number). Change the data, reprint, done.

With plain DOM code (Day 5) you wrote *instructions*: "find this div, change its text, add a class". React lets you write a *description*: "for this data, the screen should look like this". React figures out the minimal DOM changes.

**The engineer's version:** a React component is a function `(props) => UI description`. That description is a tree of plain JS objects (React elements). On each render React compares the new tree with the previous one (**reconciliation**) and applies only the differences to the real DOM (the **commit** phase). Components must be **pure** during render: same props → same output, no side effects like fetching or mutating variables outside.

```mermaid
flowchart LR
    D[Data / props] --> C["Component functions<br/>(pure)"]
    C --> T[New element tree]
    T --> R{Reconcile<br/>diff vs previous tree}
    R --> DOM[Minimal DOM updates]
```

### JSX is just JavaScript

```tsx
const el = <h2 className="title">Hackathon</h2>;
// compiles (with the modern JSX transform) to roughly:
import { jsx } from "react/jsx-runtime";
const el2 = jsx("h2", { className: "title", children: "Hackathon" });
```

Rules that follow from "it's just JS":
- `{ }` embeds any **expression**: `{event.title}`, `{price > 0 ? `₹${price}` : "Free"}`. Not statements (`if`, `for`).
- `class` is `className`, `for` is `htmlFor`, styles are objects: `style={{ color: "red" }}`.
- A component returns **one** root; use a fragment `<>...</>` to group without an extra div.
- Component names start with a **capital letter** (`<EventCard />`); lowercase means an HTML tag.
- Text in `{}` is **escaped** automatically — React protects you from XSS unless you use `dangerouslySetInnerHTML`.

### Props: inputs to a component

Analogy: the order slip you hand to a tailor — measurements, fabric, style. The tailor doesn't change your slip; they produce a shirt from it.

```tsx
type BadgeProps = { label: string; tone?: "blue" | "green" };    // TS documents the "slip"
function Badge({ label, tone = "blue" }: BadgeProps) {          // destructure + default value
  return <span className={tone === "blue" ? "bg-blue-100" : "bg-green-100"}>{label}</span>;
}
<Badge label="Workshop" />
```

**The engineer's version:** props flow **one way**, parent → child, and are read-only. A child that wants to change something calls a function the parent passed down (Day 16). `children` is a special prop holding whatever you nest between the tags — the key to **composition** (`<Card><h3>..</h3></Card>`), which React prefers over inheritance.

### Lists and keys

```tsx
<ul>{events.map((e) => <EventCard key={e.id} event={e} />)}</ul>
```

Analogy: a class photo where everyone holds their roll number. If people shuffle, the photographer still knows who is who. Without numbers, he'd assume "person in position 3 is still person 3".

**The engineer's version:** `key` tells reconciliation which item is which across renders. Keys must be **stable and unique among siblings** — use database ids. Using the array index breaks when the list is reordered, filtered or prepended: React reuses the wrong component instance, so internal state (like a checked box or input text) jumps to the wrong row.

### Conditional rendering

```tsx
{event.seatsLeft === 0 && <Badge label="Full" />}           // render or nothing
{event.price > 0 ? <Price value={event.price} /> : <Badge label="Free" />}
```

Watch out: `{count && <X/>}` renders a literal `0` when count is 0. Use `{count > 0 && <X/>}`.

### What's new in React 19 that you'll touch

- `ref` is a normal prop for function components (no more `forwardRef` wrapper).
- `<title>` and `<meta>` rendered inside any component are hoisted into `<head>`.
- Actions, `useActionState`, `useOptimistic` and the `use()` API — we'll use these on Days 16–18.
- The **React Compiler** (1.0) can auto-memoize components; you don't need it to learn React.

## Live example: build it with me

### 1. Project setup

```bash
npm create vite@latest campus-events -- --template react-ts
cd campus-events
npm install
npm install tailwindcss @tailwindcss/vite        # Tailwind v4: one Vite plugin, no config file needed
```

`vite.config.ts`:

```ts
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({ plugins: [react(), tailwindcss()] });
```

Replace `src/index.css` with a single line: `@import "tailwindcss";` and delete `src/App.css`.

### 2. Data: the club secretary edits a CSV, Python turns it into JSON

`events.csv` (in the project root):

```csv
id,title,club,category,date,time,venue,price,seats_left,register_url
hack-26,HackSprint 2026,Coding Club,Tech,2026-12-18,09:00,Main Auditorium,0,42,https://example.com/hack
quiz-11,Inter-college Quiz,Quiz Society,Quiz,2026-12-20,14:00,Seminar Hall 2,50,0,https://example.com/quiz
garba-1,Winter Garba Night,Cultural Committee,Cultural,2027-01-09,18:30,Sports Ground,100,120,https://example.com/garba
ml-ws,Intro to ML Workshop,AI Club,Tech,2027-01-11,10:00,Lab 4,0,8,https://example.com/ml
```

`scripts/build_events.py` — the Python side quest. It validates every row so a typo never reaches the website:

```python
# Run: uv run --with pydantic scripts/build_events.py
import csv
import json
import sys
from datetime import date, time
from pathlib import Path

from pydantic import BaseModel, Field, HttpUrl, ValidationError

class Event(BaseModel):
    id: str = Field(pattern=r"^[a-z0-9-]+$")     # used as React key and in URLs
    title: str = Field(min_length=3)
    club: str
    category: str
    date: date                                    # "2026-12-18" → date, "18/12" → error
    time: time
    venue: str
    price: int = Field(ge=0)                      # rupees; 0 = free
    seats_left: int = Field(ge=0)
    register_url: HttpUrl

root = Path(__file__).resolve().parent.parent
events, errors = [], []
with open(root / "events.csv", newline="", encoding="utf-8") as f:
    for line_no, row in enumerate(csv.DictReader(f), start=2):   # row 1 is the header
        try:
            events.append(Event.model_validate(row))
        except ValidationError as e:
            errors.append(f"line {line_no}: {e.errors()[0]['loc'][0]} → {e.errors()[0]['msg']}")

ids = [e.id for e in events]
if len(ids) != len(set(ids)):
    errors.append("duplicate ids found — keys must be unique")
if errors:
    print("\n".join(errors), file=sys.stderr)
    sys.exit(1)                                   # non-zero exit fails CI / the build

events.sort(key=lambda e: (e.date, e.time))
out = root / "src" / "events.json"
out.write_text(json.dumps([e.model_dump(mode="json") for e in events], indent=2))
print(f"wrote {len(events)} events → {out.relative_to(root)}")
```

### 3. Components

`src/types.ts`:

```ts
export type CampusEvent = {
  id: string; title: string; club: string; category: string;
  date: string; time: string; venue: string;
  price: number; seats_left: number; register_url: string;
};
```

`src/components/Badge.tsx`:

```tsx
import type { ReactNode } from "react";

const tones = {                                   // map of allowed tones → Tailwind classes
  blue: "bg-blue-100 text-blue-800",
  green: "bg-green-100 text-green-800",
  red: "bg-red-100 text-red-800",
  gray: "bg-gray-100 text-gray-700",
} as const;

type Props = { children: ReactNode; tone?: keyof typeof tones };

export function Badge({ children, tone = "gray" }: Props) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}
```

`src/components/EventCard.tsx`:

```tsx
import type { CampusEvent } from "../types";
import { Badge } from "./Badge";

const dateFmt = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short" });

export function EventCard({ event }: { event: CampusEvent }) {
  const full = event.seats_left === 0;
  const fewLeft = !full && event.seats_left <= 10;
  return (
    <article className="flex flex-col gap-2 rounded-xl border border-gray-200 p-4 shadow-sm">
      <div className="flex flex-wrap gap-2">
        <Badge tone="blue">{event.category}</Badge>
        {event.price === 0 ? <Badge tone="green">Free</Badge> : <Badge>₹{event.price}</Badge>}
        {full && <Badge tone="red">Full</Badge>}
        {fewLeft && <Badge tone="red">Only {event.seats_left} seats left</Badge>}
      </div>
      <h3 className="text-lg font-semibold">{event.title}</h3>
      <p className="text-sm text-gray-600">
        {/* "T00:00" stops JS from parsing the date as UTC midnight (which is 5:30 am IST) */}
        <time dateTime={`${event.date}T${event.time}`}>
          {dateFmt.format(new Date(`${event.date}T00:00`))} · {event.time.slice(0, 5)}
        </time>{" "}
        · {event.venue}
      </p>
      <p className="text-sm">by {event.club}</p>
      <a
        href={event.register_url}
        target="_blank"
        rel="noopener noreferrer"
        aria-disabled={full}
        className={`mt-auto rounded-lg px-3 py-2 text-center text-sm font-medium ${
          full ? "pointer-events-none bg-gray-200 text-gray-500" : "bg-blue-600 text-white hover:bg-blue-700"
        }`}
      >
        {full ? "Registrations closed" : "Register"}
      </a>
    </article>
  );
}
```

`src/components/EventSection.tsx` — composition with `children`:

```tsx
import type { ReactNode } from "react";

export function EventSection({ heading, children }: { heading: string; children: ReactNode }) {
  const id = `month-${heading.toLowerCase().replace(/\s+/g, "-")}`;   // ids can't contain spaces
  return (
    <section aria-labelledby={id} className="space-y-4">
      <h2 id={id} className="text-xl font-bold">{heading}</h2>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">{children}</div>
    </section>
  );
}
```

`src/App.tsx` — derive groups from data during render (pure computation, no state needed):

```tsx
import eventsData from "./events.json";
import type { CampusEvent } from "./types";
import { EventCard } from "./components/EventCard";
import { EventSection } from "./components/EventSection";

const events = eventsData as CampusEvent[];      // trusted: validated by build_events.py
const monthFmt = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric" });

function groupByMonth(list: CampusEvent[]): Map<string, CampusEvent[]> {
  const groups = new Map<string, CampusEvent[]>();          // Map keeps insertion order = date order
  for (const e of list) {
    const key = monthFmt.format(new Date(`${e.date}T00:00`));
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  return groups;
}

export default function App() {
  const groups = groupByMonth(events);
  return (
    <main className="mx-auto max-w-5xl space-y-10 p-6">
      <title>Campus Events</title>                           {/* React 19 hoists this into <head> */}
      <header>
        <h1 className="text-3xl font-extrabold">What's on campus</h1>
        <p className="text-gray-600">{events.length} upcoming events from all clubs</p>
      </header>
      {events.length === 0 && <p>No events yet. Check back soon!</p>}
      {[...groups].map(([month, list]) => (
        <EventSection key={month} heading={month}>
          {list.map((e) => <EventCard key={e.id} event={e} />)}
        </EventSection>
      ))}
    </main>
  );
}
```

Run:

```bash
uv run --with pydantic scripts/build_events.py    # → wrote 4 events → src/events.json
npm run dev                                       # http://localhost:5173
```

Now break the CSV on purpose (`date` = `18/12/2026`, or a duplicate id) and rerun the script: you get a line-numbered error and exit code 1. Open React DevTools (browser extension) → Components tab and click an `EventCard` to see its props.

## Today's challenge

**Problem statement:** Every club in your college posts events as WhatsApp forwards and Instagram stories; students miss half of them and the auditorium is booked twice. Build one clean page listing all upcoming events, maintained from a single CSV that any club secretary can edit.

**Must have:**
- Components: `Badge`, `EventCard`, `EventSection`, `App` (plus any you need), all typed props.
- Grouped by month, sorted by date, "Free"/price, "Full", "few seats left" states.
- Python script that validates the CSV and generates `events.json`; build fails on bad data.
- Stable keys from ids; no index keys.
- Responsive grid (1/2/3 columns), semantic HTML (`article`, `time`, headings in order).

**Stretch goals:**
- Hide past events (compare with today's date at build time in Python, not in render).
- A `ClubLogo` component using `children`/composition with an image fallback.
- Run `build_events.py` automatically before `vite build` (`"prebuild"` script in `package.json`).
- Add Vitest + React Testing Library and test that a full event shows "Registrations closed".

## Step-by-step plan

1. Scaffold with Vite, add Tailwind v4, confirm a utility class works.
2. Write `events.csv` with at least 10 real-looking events across 3 months.
3. Write and run `build_events.py`; break the CSV twice to see errors.
4. Sketch the page on paper and draw boxes around components before coding.
5. Build `Badge` → `EventCard` → `EventSection` → `App`, checking each in the browser.
6. Inspect props in React DevTools; try an index key + reorder the CSV to see why ids matter.
7. Check mobile layout in DevTools device mode; deploy.

## Ship it: deploy + push to GitHub

```bash
git init && git add . && git commit -m "Campus events page"
gh repo create campus-events --public --source=. --push
vercel --prod
```

In `package.json` add `"prebuild": "python3 scripts/build_events.py"` only if your build machine has Python and Pydantic; otherwise commit the generated `events.json` (simplest for today). README: live URL, "How to add an event" instructions for non-coders (edit CSV → run script → push), component tree diagram.

## How professionals do it (going deeper)

- **Component boundaries:** split when a piece is reused, when it has its own clear responsibility, or when a file gets hard to read. Don't split every `<div>`.
- **Props design:** pass data objects (`event`) for domain components and small primitives for generic UI (`Badge`). Avoid boolean soup (`<Button primary large outline>`); use a `variant` union.
- **Derive, don't store:** anything computable from props (groups, counts, labels) should be computed during render, not copied into state.
- **Purity bugs:** mutating props or a module-level array during render (`events.sort()` in a component sorts the shared import!) — copy first: `[...events].sort()` or `toSorted()`. React's StrictMode renders components twice in development to surface these.
- **Dates and time zones:** `new Date("2026-12-18")` is UTC midnight; in India that displays as the 18th at 5:30, but in the US as the 17th. Use date-only strings carefully, or a library like `date-fns`/Temporal (shipping in modern browsers).
- **Debugging:** React DevTools for props and the component tree; the "Highlight updates" option shows what re-renders; console warnings like "Each child in a list should have a unique key" are real bugs, not noise.

## Check yourself

1. Why must component names start with a capital letter?
<details><summary>Answer</summary>JSX compiles lowercase tags to string element types (`"div"`, HTML elements) and capitalised tags to variable references (your component function). `<eventCard>` would be treated as an unknown HTML tag.</details>

2. What goes wrong if you use the array index as `key` and the user deletes the first item?
<details><summary>Answer</summary>Every remaining item's key shifts by one, so React thinks item 0 changed content and the last item was removed. Component state (input text, expanded/collapsed) stays attached to positions, ending up on the wrong items, and more DOM is updated than needed.</details>

3. `{seatsLeft && <Badge>Hurry!</Badge>}` shows a stray `0` on the page. Why?
<details><summary>Answer</summary>`0 && x` evaluates to `0`, and React renders numbers. Use a boolean: `{seatsLeft > 0 && ...}`.</details>

4. Why is calling `events.sort(...)` inside `App` a bug even though the page looks fine?
<details><summary>Answer</summary>`sort` mutates the imported array — shared module state — during render, breaking purity. Other components see a reordered array, and repeated renders do work with side effects. Use `toSorted()` or sort a copy.</details>

5. Is React's virtual DOM "faster than the DOM"?
<details><summary>Answer</summary>No — it adds work. Its value is letting you write declarative code while React computes a small set of DOM changes; direct, hand-optimised DOM updates can be faster but are much harder to keep correct.</details>

6. Why validate the CSV in Python at build time instead of checking each field in `EventCard`?
<details><summary>Answer</summary>Validate once at the boundary: bad data fails the build with a clear line number, and components can trust their typed props instead of being littered with defensive checks.</details>

## Learn more

- [React — Quick Start](https://react.dev/learn)
- [React — Thinking in React](https://react.dev/learn/thinking-in-react)
- [React — Rendering lists (keys)](https://react.dev/learn/rendering-lists)
- [React 19 release post](https://react.dev/blog/2024/12/05/react-19)
- [Tailwind CSS — Installing with Vite](https://tailwindcss.com/docs/installation/using-vite)
- [Vite — Getting started](https://vite.dev/guide/)
