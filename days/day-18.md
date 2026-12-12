# Day 18 — Data fetching, Server Actions, caching, loading/error states

> **Goal:** fetch data on the server without waterfalls, cache it on purpose with `"use cache"`, mutate it with Server Actions, and give every slow or failing part of the page a proper loading and error state. · **Time:** ~5 hours · **You will ship:** a student tech-news reader with search and "save for later" (Next.js 16 on Vercel), fed by a FastAPI aggregator that merges Hacker News and DEV

## Why this matters in the real world

Inshorts, Google News and Dailyhunt serve the same headlines to millions of people — recomputing them per request would melt their servers, so the shared feed is **cached**. But your "saved" list is personal and must be fresh the instant you tap Save. Every serious web app mixes these: shared cached data, per-user live data, and **mutations** that must invalidate exactly the right cache. Get it wrong and users see stale prices (e-commerce), double-booked seats (ticketing), or a spinner that never ends. Next.js 16's explicit caching model and Server Actions are built for exactly this split.

## Concepts, explained simply

### Fetch on the server, close to the data

On Day 16 the browser fetched products in a `useEffect`: page loads → JS downloads → React renders "Loading…" → fetch starts → data arrives → render again. Two round trips and a blank screen. In a Server Component you simply `await` the data while rendering on the server, which sits in a data centre next to the API, and send finished HTML.

**The engineer's version:** Server Components can be `async`. Avoid **waterfalls** — sequential awaits of independent requests:

```ts
const a = await getA();   // 300 ms
const b = await getB();   // +300 ms = 600 ms total  ✗
const [a2, b2] = await Promise.all([getA(), getB()]);   // ~300 ms total ✓
```

Analogy: making chai and toast. Don't wait for the water to boil before putting bread in the toaster.

### Caching layers (and the one you control)

```mermaid
flowchart LR
    B[Browser<br/>client router cache] --> CDN[CDN edge<br/>static shell / prerendered HTML]
    CDN --> S[Next.js server<br/>'use cache' entries]
    S --> API[(FastAPI / DB / third-party API)]
```

With Cache Components, **nothing is cached unless you write `"use cache"`**. A cached function's result is stored with a lifetime from `cacheLife`:

| Profile | stale (browser) | revalidate (server, in background) | expire |
|---|---|---|---|
| `"seconds"` | 30 s | 1 s | 1 min |
| `"minutes"` | 5 min | 1 min | 1 h |
| `"hours"` | 5 min | 1 h | 1 day |
| `"max"` | 5 min | 30 days | 1 year |

**Stale-while-revalidate:** after `revalidate`, the next visitor still gets the old (stale) copy instantly while a fresh one is computed in the background. After `expire`, visitors wait for fresh data. Analogy: the canteen keeps yesterday's samosas on the counter while a fresh batch fries; only if they're way too old do they make you wait. (Very short lifetimes like `"seconds"` are excluded from the prerendered shell and become dynamic holes.)

### On-demand invalidation: three tools

| API | Where | What it does |
|---|---|---|
| `revalidateTag(tag, "max")` | Server Actions, Route Handlers (e.g. CMS webhook) | marks tagged entries stale; next reads get stale-while-revalidate |
| `updateTag(tag)` | Server Actions only | expires immediately — the user who made the change sees it in the same response (read-your-own-writes) |
| `refresh()` | Server Actions only | re-renders the page's *uncached* data; doesn't touch the cache |

(`revalidatePath("/")` also exists but over-invalidates; prefer tags.)

### Request-time data, Suspense and streaming

`cookies()`, `headers()`, `searchParams` and uncached fetches depend on the request, so they can't be in the prerendered shell. Wrap the component that uses them in `<Suspense fallback={...}>`: the shell (header, search box, skeleton) is served instantly from the CDN and the real content **streams** into the same HTTP response when ready. `loading.tsx` in a route folder is shorthand for "wrap this page in Suspense with this fallback".

### Server Actions: mutations without writing an API

Analogy: instead of filling a form, posting it to an office and waiting for a reply letter (build an endpoint, `fetch` it, parse JSON, update state), you hand the form to a clerk who updates the register *and* hands you the updated page in one trip.

**The engineer's version:** a function marked `"use server"` becomes an RPC endpoint. Pass it to `<form action={fn}>` and React posts the `FormData` to it (works even before JS loads — progressive enhancement). Inside it you mutate data, set cookies, and call `updateTag`/`revalidateTag`; Next.js returns the re-rendered UI in the **same** response. Security: every Server Action is a public POST endpoint. **Validate every input and check authorization inside it**, exactly like an API route. Never trust a hidden input.

### Optimistic UI

`useOptimistic` shows the expected result immediately (star turns gold) while the action is in flight, and automatically falls back to the real server state when it finishes — or reverts if it fails. Instagram's like button works this way.

### Error boundaries

`error.tsx` (a Client Component) catches errors thrown while rendering its route segment and shows a fallback with a `retry()` button that re-fetches and re-renders. In production, server error messages are replaced by a generic message plus a `digest` id you can find in server logs — so you never leak stack traces or secrets.

## Live example: build it with me

### 1. FastAPI aggregator (Python)

```bash
mkdir technews && cd technews && mkdir news-api && cd news-api
uv init --app . && uv add "fastapi[standard]" httpx
```

`news-api/main.py`:

```python
import asyncio
from datetime import datetime
from typing import Literal

import httpx
from fastapi import FastAPI, Query
from pydantic import BaseModel

class Story(BaseModel):
    id: str
    title: str
    url: str
    source: Literal["hn", "devto"]
    points: int
    comments: int
    author: str
    published: datetime
    discussion_url: str

app = FastAPI(title="Student tech-news aggregator")
client = httpx.AsyncClient(timeout=8, headers={"User-Agent": "student-technews/1.0"})

async def from_hn(q: str) -> list[Story]:
    params = {"query": q, "tags": "story", "hitsPerPage": 30} if q else {"tags": "front_page", "hitsPerPage": 30}
    r = await client.get("https://hn.algolia.com/api/v1/search", params=params)
    r.raise_for_status()
    out = []
    for h in r.json()["hits"]:
        discussion = f"https://news.ycombinator.com/item?id={h['objectID']}"
        out.append(Story(
            id=f"hn-{h['objectID']}", title=h.get("title") or "(untitled)",
            url=h.get("url") or discussion,                     # "Ask HN" posts have no external URL
            source="hn", points=h.get("points") or 0, comments=h.get("num_comments") or 0,
            author=h.get("author") or "?", published=h["created_at"], discussion_url=discussion))
    return out

async def from_devto(q: str) -> list[Story]:
    params = {"per_page": 30, "top": 7}
    if q:
        params["tag"] = q.lower().replace(" ", "")            # DEV filters by tag, not full text
    r = await client.get("https://dev.to/api/articles", params=params)
    r.raise_for_status()
    return [Story(
        id=f"devto-{a['id']}", title=a["title"], url=a["url"], source="devto",
        points=a.get("positive_reactions_count", 0), comments=a.get("comments_count", 0),
        author=a["user"]["name"], published=a["published_at"], discussion_url=a["url"])
        for a in r.json()]

@app.get("/api/news")
async def news(q: str = Query("", max_length=50)) -> list[Story]:
    # Fetch both sources concurrently; one failing source must not break the whole feed.
    results = await asyncio.gather(from_hn(q), from_devto(q), return_exceptions=True)
    stories: list[Story] = []
    for res in results:
        if isinstance(res, Exception):
            print(f"source failed: {res!r}")                   # shows up in logs; feed degrades gracefully
        else:
            stories.extend(res)
    if not stories and all(isinstance(r, Exception) for r in results):
        raise RuntimeError("all news sources are down")        # → 500, Next.js error.tsx takes over
    seen: set[str] = set()                                     # dedupe the same link from both sites (Day 13)
    unique: list[Story] = []
    for story in stories:
        if story.url not in seen:                              # O(1) set lookup
            seen.add(story.url)
            unique.append(story)
    return sorted(unique, key=lambda s: s.points, reverse=True)[:40]
```

```bash
uv run fastapi dev main.py
curl -s "localhost:8000/api/news?q=python" | python3 -c "import json,sys; d=json.load(sys.stdin); print(len(d), d[0]['title'])"
```

### 2. Next.js app

```bash
cd .. && npx create-next-app@latest web --yes && cd web
npm install zod server-only
echo 'NEWS_API_URL=http://localhost:8000' > .env.local      # server-only (no NEXT_PUBLIC_ prefix)
```

`lib/news.ts` — shared, cached data:

```ts
import "server-only";
import { cacheLife, cacheTag } from "next/cache";

export type Story = {
  id: string; title: string; url: string; source: "hn" | "devto";
  points: number; comments: number; author: string; published: string; discussion_url: string;
};

export async function getStories(q: string): Promise<Story[]> {
  "use cache";                          // q is part of the cache key: "" and "rust" are separate entries
  cacheLife("minutes");                 // news changes often; serve stale for a bit, refresh in background
  cacheTag("news");
  const res = await fetch(`${process.env.NEWS_API_URL}/api/news?q=${encodeURIComponent(q)}`);
  if (!res.ok) throw new Error(`News API responded ${res.status}`);
  return res.json();
}
```

`lib/saved.ts` — per-reader data in an httpOnly cookie (no login or database yet; that's Days 22–24):

```ts
import "server-only";
import { cookies } from "next/headers";
import * as z from "zod";

export const SavedStory = z.object({
  id: z.string().regex(/^(hn|devto)-\d+$/),
  title: z.string().min(1).max(300),
  url: z.url({ protocol: /^https?$/ }),         // blocks javascript: URLs smuggled in via the form
});
export type SavedStory = z.infer<typeof SavedStory>;

export const COOKIE = "saved_stories";
export const MAX_SAVED = 25;                     // cookies are limited to ~4 KB

export function parseSaved(raw: string | undefined): SavedStory[] {
  if (!raw) return [];
  try {
    const result = z.array(SavedStory).safeParse(JSON.parse(raw));
    return result.success ? result.data : [];  // tampered cookie → start fresh, don't crash
  } catch {
    return [];
  }
}

export async function getSaved(): Promise<SavedStory[]> {
  return parseSaved((await cookies()).get(COOKIE)?.value);   // request-time data: never cached
}
```

`app/actions.ts` — Server Actions:

```ts
"use server";

import { cookies } from "next/headers";
import { updateTag } from "next/cache";
import { COOKIE, MAX_SAVED, SavedStory, parseSaved } from "@/lib/saved";

export async function toggleSave(formData: FormData): Promise<void> {
  // Treat formData as hostile: anyone can POST to this action with anything.
  const story = SavedStory.parse(JSON.parse(String(formData.get("story") ?? "null")));
  const jar = await cookies();
  const saved = parseSaved(jar.get(COOKIE)?.value);
  const next = saved.some((s) => s.id === story.id)
    ? saved.filter((s) => s.id !== story.id)
    : [story, ...saved].slice(0, MAX_SAVED);
  jar.set(COOKIE, JSON.stringify(next), {
    httpOnly: true,                              // page JS can't read it (limits XSS damage)
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 60 * 60 * 24 * 180,                  // 6 months
    path: "/",
  });
  // Setting a cookie makes Next.js re-render the current page with the new value automatically.
}

export async function refreshNews(): Promise<void> {
  updateTag("news");                             // expire now; this user sees fresh stories immediately
}
```

`components/save-button.tsx` — optimistic toggle:

```tsx
"use client";

import { useOptimistic } from "react";
import { toggleSave } from "@/app/actions";
import type { SavedStory } from "@/lib/saved";

export function SaveButton({ story, saved }: { story: SavedStory; saved: boolean }) {
  const [optimisticSaved, setOptimisticSaved] = useOptimistic(saved);
  return (
    <form
      action={async (formData) => {
        setOptimisticSaved(!optimisticSaved);    // flip instantly; React reverts if the action throws
        await toggleSave(formData);              // server updates the cookie and re-renders the page
      }}
    >
      <input type="hidden" name="story" value={JSON.stringify(story)} />
      <button
        aria-pressed={optimisticSaved}
        className="rounded border px-2 py-1 text-sm"
      >
        {optimisticSaved ? "★ Saved" : "☆ Save for later"}
      </button>
    </form>
  );
}
```

`app/page.tsx` — static shell + streamed, per-request feed:

```tsx
import { Suspense } from "react";
import { getStories } from "@/lib/news";
import { getSaved } from "@/lib/saved";
import { refreshNews } from "@/app/actions";
import { SaveButton } from "@/components/save-button";

export default function Home({ searchParams }: PageProps<"/">) {
  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
      <h1 className="text-3xl font-extrabold">Tech news for students</h1>
      {/* Plain GET form: works with zero JS, puts ?q= in the URL so results are shareable */}
      <div className="flex gap-2">
        <form action="/" className="flex flex-1 gap-2">
          <input name="q" placeholder="python, react, ai…" aria-label="Search topic" className="flex-1 rounded border px-3 py-2" />
          <button className="rounded bg-blue-600 px-4 text-white">Search</button>
        </form>
        <form action={refreshNews}><button className="h-full rounded border px-3">↻ Refresh</button></form>
      </div>
      <Suspense fallback={<FeedSkeleton />}>
        <Feed searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Feed({ searchParams }: Pick<PageProps<"/">, "searchParams">) {
  const { q } = await searchParams;                              // request-time data → inside Suspense
  const query = typeof q === "string" ? q.trim().slice(0, 50) : "";
  const [stories, saved] = await Promise.all([getStories(query), getSaved()]);   // parallel, no waterfall
  const savedIds = new Set(saved.map((s) => s.id));

  if (stories.length === 0) return <p>No stories for “{query}”. Try another topic.</p>;
  return (
    <ol className="space-y-4">
      {stories.map((s) => (
        <li key={s.id} className="rounded-lg border p-4">
          <a href={s.url} target="_blank" rel="noopener noreferrer" className="font-semibold hover:underline">{s.title}</a>
          <p className="text-sm text-gray-500">
            {s.source === "hn" ? "Hacker News" : "DEV"} · {s.points} points ·{" "}
            <a href={s.discussion_url} className="underline">{s.comments} comments</a> · {s.author}
          </p>
          <div className="mt-2">
            <SaveButton story={{ id: s.id, title: s.title, url: s.url }} saved={savedIds.has(s.id)} />
          </div>
        </li>
      ))}
    </ol>
  );
}

function FeedSkeleton() {
  return (
    <ol className="space-y-4" aria-busy="true" aria-label="Loading stories">
      {Array.from({ length: 6 }, (_, i) => <li key={i} className="h-20 animate-pulse rounded-lg bg-gray-100" />)}
    </ol>
  );
}
```

`app/saved/page.tsx` plus `app/saved/loading.tsx` (route-level Suspense):

```tsx
// app/saved/page.tsx
import { getSaved } from "@/lib/saved";
import { SaveButton } from "@/components/save-button";

export default async function SavedPage() {
  const saved = await getSaved();                  // reads cookies → request time; loading.tsx covers it
  return (
    <main className="mx-auto max-w-3xl space-y-4 p-6">
      <h1 className="text-2xl font-bold">Saved for later ({saved.length})</h1>
      {saved.length === 0 && <p>Nothing saved yet.</p>}
      <ul className="space-y-3">
        {saved.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-4">
            <a href={s.url} target="_blank" rel="noopener noreferrer" className="hover:underline">{s.title}</a>
            <SaveButton story={s} saved />
          </li>
        ))}
      </ul>
    </main>
  );
}

// app/saved/loading.tsx
export default function Loading() {
  return <p className="p-6" aria-busy="true">Loading your saved stories…</p>;
}
```

`app/error.tsx`:

```tsx
"use client";                                      // error boundaries must be Client Components

// Don't name this component `Error`: it would shadow the global Error used in `instanceof` below.
export default function NewsError({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error && "digest" in error ? String(error.digest) : undefined;
  return (
    <main role="alert" className="mx-auto max-w-3xl space-y-3 p-6">
      <h2 className="text-xl font-bold">Couldn’t load the news right now.</h2>
      <p className="text-gray-600">The news service may be down. {digest && <small>Ref: {digest}</small>}</p>
      <button onClick={() => retry()} className="rounded bg-blue-600 px-4 py-2 text-white">Try again</button>
    </main>
  );
}
```

Add a link to `/saved` in `app/layout.tsx`. Run both servers (`uv run fastapi dev main.py` and `npm run dev`) and try:

1. Load `/`: the heading and search box appear instantly, the skeleton flashes, stories stream in.
2. Reload: stories come from the `"use cache"` entry (check the FastAPI terminal — no new request).
3. Save three stories: the star flips instantly (optimistic), `/saved` shows them, DevTools → Application → Cookies shows `saved_stories` as HttpOnly.
4. Stop FastAPI and search a *new* topic: `error.tsx` appears; restart FastAPI and click **Try again**.
5. Click ↻ Refresh: the FastAPI terminal shows a fresh request (`updateTag`).

## Today's challenge

**Problem statement:** Engineering students want to stay current (new frameworks, AI releases, internship-relevant tech) but doom-scroll Twitter for it. Build a focused reader that merges good sources, lets them search by topic, and keeps a "save for later" list for the hostel Wi-Fi hour.

**Must have:**
- FastAPI aggregator with concurrent fetching, graceful degradation and URL dedupe.
- Home page: static shell + `<Suspense>`-streamed feed; search via `?q=`; refresh via Server Action + `updateTag`.
- `getStories` cached with `"use cache"`, `cacheLife`, `cacheTag`; `getSaved` never cached.
- Save/unsave Server Action that validates input with Zod and stores in an httpOnly cookie; optimistic button.
- `/saved` page with `loading.tsx`; `error.tsx` with `retry()`.

**Stretch goals:**
- Topic chips (AI, Web, Python, DSA) as `<Link href="/?q=ai" prefetch>`.
- Pagination with `?page=` and an aggregator `page` parameter.
- A "Read" checkmark stored alongside saves; export saved list as Markdown.
- A Route Handler `app/api/revalidate/route.ts` that calls `revalidateTag("news", "max")` when called with a secret token (how CMS webhooks work).

## Step-by-step plan

1. Build the FastAPI aggregator; inspect raw HN and DEV responses with `curl` first.
2. Create the Next.js app; write `lib/news.ts`; render a plain list without Suspense and read the blocking-route message in the dev overlay.
3. Wrap the feed in `<Suspense>` with a skeleton; confirm the shell appears instantly.
4. Add the search form; confirm `?q=` changes results and that results are cached per query.
5. Write `lib/saved.ts` and the `toggleSave` action; add the plain (non-optimistic) form first, then `useOptimistic`.
6. Build `/saved` with `loading.tsx`; add `error.tsx`; test failure and retry.
7. Deploy the API, then the web app with `NEWS_API_URL`; test in production.

## Ship it: deploy + push to GitHub

```bash
cd technews
git init && git add . && git commit -m "Student tech-news reader"
gh repo create student-technews --public --source=. --push
```

On Vercel create two projects from this repo:

- **news-api** — Root Directory `news-api/` (FastAPI is auto-detected from `main.py`).
- **web** — Root Directory `web/`; env var `NEWS_API_URL=https://<news-api>.vercel.app` for Production and Preview.

Never prefix `NEWS_API_URL` with `NEXT_PUBLIC_` — the browser never needs it; only server code calls the API. README: live URL, the cache table (what's cached, for how long, what invalidates it), a sequence diagram of "click Save", and how to run both services locally.

## How professionals do it (going deeper)

- **Decide caching per piece of data**, not per page: "same for everyone and OK to be 1 minute old" → `"use cache"`; "personal or must be live" → request time inside Suspense. Write it down in the README; future you will forget.
- **Tags over paths.** Tag by entity (`product-42`, `posts`) so a mutation invalidates exactly what changed. CMSs call a revalidate Route Handler via webhook.
- **`use cache` storage:** by default entries live in server memory, which is per-instance and short-lived on serverless; `"use cache: remote"` uses a shared cache handler (e.g. Redis) when the hit rate justifies the network hop (Day 49).
- **Server Actions are endpoints:** validate with Zod, authenticate and authorize inside each one (Day 24), rate-limit expensive ones (Day 50). Don't put long jobs in them — enqueue background work (Day 51).
- **Error UX:** distinguish *expected* errors (validation, "not found" — return them as values or call `notFound()`) from *unexpected* ones (throw → `error.tsx`). Log with the `digest` so support can find the server trace.
- **Common mistakes:** sequential awaits of independent data; caching something that reads cookies (personal data leaking across users — Next.js prevents reading `cookies()` inside `"use cache"` for this reason); putting a secret in `NEXT_PUBLIC_*`; trusting hidden inputs; forgetting `rel="noopener noreferrer"` on external links.

## Check yourself

1. Why is `getSaved()` not wrapped in `"use cache"` like `getStories()`?
<details><summary>Answer</summary>It depends on the requesting user's cookie. A shared cache would either fail (Next.js forbids `cookies()` inside `"use cache"`) or worse, serve one student's saved list to another. Personal data stays request-time.</details>

2. What's the difference between `updateTag("news")` and `revalidateTag("news", "max")`?
<details><summary>Answer</summary>`updateTag` (Server Actions only) expires the entry immediately so the current user sees fresh data in the same response. `revalidateTag` with a profile marks it stale; the next visitors get the stale copy instantly while fresh data is generated in the background.</details>

3. What would happen if the `<Suspense>` around `<Feed>` were removed?
<details><summary>Answer</summary>`Feed` reads `searchParams` and cookies (request-time data) outside a boundary, so Next.js can't produce a static shell: it reports a blocking-route error in dev and the build. Without the boundary nothing on the page could be shown until all data arrived.</details>

4. An attacker POSTs to the `toggleSave` action with `url: "javascript:alert(document.cookie)"`. What happens?
<details><summary>Answer</summary>`SavedStory.parse` rejects it because the URL protocol must be http or https; the action throws and nothing is stored. Without that validation, the saved page would render a clickable XSS link.</details>

5. Why does `/api/news` use `asyncio.gather(..., return_exceptions=True)`?
<details><summary>Answer</summary>Without it, the first source to fail raises and the whole endpoint fails even though the other source succeeded. With it, failures come back as values, so the feed degrades to one source instead of going blank.</details>

6. The search form uses a plain `<form action="/">` instead of `onChange` + state. What do you gain?
<details><summary>Answer</summary>It works without JS, the query lives in the URL (shareable, back button works, bookmarkable), and results are rendered and cached on the server per query instead of filtering in the browser.</details>

## Learn more

- [Next.js — Fetching data](https://nextjs.org/docs/app/getting-started/fetching-data)
- [Next.js — Caching](https://nextjs.org/docs/app/getting-started/caching) and [Revalidating](https://nextjs.org/docs/app/getting-started/revalidating)
- [Next.js — Mutating data (Server Functions)](https://nextjs.org/docs/app/getting-started/mutating-data)
- [Next.js — `error.js` file convention](https://nextjs.org/docs/app/api-reference/file-conventions/error)
- [React — `useOptimistic`](https://react.dev/reference/react/useOptimistic)
- [HN Search API (Algolia)](https://hn.algolia.com/api)
