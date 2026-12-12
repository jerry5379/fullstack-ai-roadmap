# Day 17 — Next.js 16 App Router: server vs client components, rendering

> **Goal:** understand where each piece of a Next.js 16 app runs — server or browser, build time or request time — and build file-based routes with Server Components, a few Client Components, and Cache Components. · **Time:** ~5 hours · **You will ship:** your coding club's blog, written in Markdown files, on Vercel

## Why this matters in the real world

Hashnode, Notion's public pages, the Nike and Hulu sites, OpenAI's and Vercel's own marketing and docs, and countless Indian startups' websites run on Next.js. A blog post must load fast on a ₹8,000 phone over patchy 4G and be readable by Google. Sending 300 KB of JavaScript just to show text is wasteful; sending plain HTML with zero interactivity is limiting. Next.js with React Server Components lets you choose **per component**: most of the page is rendered on the server and arrives as HTML with no JS cost, and only the interactive bits (a search box, a copy-link button) ship JavaScript. Knowing which code runs where is the difference between a site that scores 100 on Lighthouse and one that leaks secrets into the browser bundle.

## Concepts, explained simply

### Where can rendering happen?

Analogy: a restaurant. **Static (prerendered)** = dishes cooked before opening and kept warm — instant to serve, same for everyone. **Dynamic (request-time)** = cooked when you order — fresh and personal, but you wait. **Client-side** = a DIY kit delivered to your table: you assemble it yourself (the browser runs JS to build the UI).

**The engineer's version:**

| Mode | When HTML is made | Good for |
|---|---|---|
| Prerender (static) | `next build`, or revalidated later | blog posts, docs, marketing |
| Request-time (dynamic) | every request on the server | dashboards, per-user pages, search results |
| Client rendering | in the browser after JS loads | highly interactive widgets |

Next.js 16 with **Cache Components** mixes these inside one page: **Partial Prerendering (PPR)**. At build time it renders everything it can into a *static shell* (HTML + RSC payload) served from a CDN; parts that need request data are wrapped in `<Suspense>` and **stream** in later. Since Next.js 16 caching is **opt-in and explicit** with the `"use cache"` directive — nothing is cached by accident anymore.

### Server Components vs Client Components

Analogy: a newspaper. The printing press (server) prints articles; you can't click a printed article. A crossword with an electronic pen (client) responds to you, but it costs batteries (JavaScript).

```mermaid
flowchart TB
    subgraph Server["Server (build time or request time)"]
      L[layout.tsx<br/>Server Component] --> P[page.tsx<br/>Server Component<br/>reads files / DB / secrets]
      P --> A[Article markdown<br/>Server Component]
    end
    subgraph Browser
      S["PostSearch 'use client'<br/>useState, onChange"]
      C["CopyLinkButton 'use client'<br/>navigator.clipboard"]
    end
    P -- "serializable props only" --> S
    A -- "props" --> C
```

- **Server Components (default in `app/`):** run only on the server. Can be `async`, can read files, query databases and use secret env vars. Their code is **never sent to the browser**. They cannot use state, effects, or browser APIs, and cannot have `onClick`.
- **Client Components (`"use client"` at the top of a file):** prerendered to HTML on the server *and* sent as JS to the browser, where React **hydrates** them (attaches event handlers). They can use `useState`, `useEffect`, event handlers, `window`.

**The engineer's version:** `"use client"` marks a **boundary in the module graph**: that file and everything it imports become part of the client bundle. Props crossing from server to client must be **serializable** (strings, numbers, plain objects, arrays, Dates, Promises — not functions, except Server Functions). A Client Component *can* render Server Components passed in as `children` — that's how you keep most of the tree on the server. Rule of thumb: push `"use client"` as far down the tree (as close to the leaves) as possible. Add `import "server-only"` to modules that must never be bundled for the browser (DB code, secrets) — the build fails if a client file imports them.

### The RSC payload and hydration

When a Server Component renders, React produces the **RSC payload**: a compact description of the rendered tree with holes where Client Components go (plus references to their JS files). The server turns it into HTML for the first load. On client-side navigation (`<Link>`), Next.js fetches only the RSC payload for the new route — not a whole HTML page — and React merges it into the existing UI, preserving client state.

### File-based routing in `app/`

```
app/
├── layout.tsx          → wraps every page (html, body, nav); stays mounted across navigations
├── page.tsx            → "/"
├── not-found.tsx       → shown when notFound() is called or no route matches
├── about/page.tsx      → "/about"
└── blog/[slug]/page.tsx → "/blog/anything" (dynamic segment)
```

Only `page.tsx` (and `route.ts`) make a URL public; other files in a folder (components, helpers) are safe to colocate. In Next.js 16, `params` and `searchParams` are **Promises**: `const { slug } = await params`. `generateStaticParams` lists the slugs to prerender at build time; with Cache Components it must return at least one entry.

### `"use cache"`, `cacheLife`, `cacheTag`

Put `"use cache"` at the top of an async function (or component) and Next.js caches its return value; the arguments become part of the cache key. `cacheLife("max")` says "keep this a long time"; `cacheTag("posts")` lets you invalidate it later (Day 18). Cached results become part of the static shell. Anything reading request data (`cookies()`, `headers()`, `searchParams`) or uncached I/O must instead sit inside `<Suspense>` — the dev overlay tells you exactly which component blocks prerendering.

## Live example: build it with me

### 1. Create the app

```bash
npx create-next-app@latest club-blog --yes     # recommended defaults: TS, ESLint, Tailwind v4, App Router, Cache Components
cd club-blog
npm install gray-matter react-markdown remark-gfm zod server-only
npm install -D @tailwindcss/typography
```

Check `next.config.ts` — the defaults already turn on the new model:

```ts
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  cacheComponents: true,        // "use cache" + Partial Prerendering
  partialPrefetching: true,     // prefetch each route's shell (Next 16.3+)
};

export default nextConfig;
```

In `app/globals.css`, keep `@import "tailwindcss";` and add `@plugin "@tailwindcss/typography";` (Tailwind v4 loads plugins from CSS) so `prose` classes style Markdown nicely.

### 2. Content: Markdown files with frontmatter

`content/posts/git-for-hackathons.md`:

```markdown
---
title: "Git for Hackathons: 10 commands that save your team"
date: 2026-12-02
author: "Ananya (2nd year, IT)"
tags: [git, hackathon]
summary: "Branches, rebases and the panic button: how to not lose code at 3 a.m."
---

## Why Git matters at 3 a.m.

Four people, one repo, 24 hours. Here's the workflow we use...

| Command | When |
|---|---|
| `git switch -c feature/login` | start new work |
| `git pull --rebase` | before you push |
```

Add 2–3 more posts (one with `draft: true`).

### 3. The data layer (server-only, cached, validated)

`lib/posts.ts`:

```ts
import "server-only";                                   // build error if a client file imports this
import fs from "node:fs/promises";
import path from "node:path";
import matter from "gray-matter";
import * as z from "zod";
import { cacheLife, cacheTag } from "next/cache";

const POSTS_DIR = path.join(process.cwd(), "content", "posts");
const SLUG = /^[a-z0-9-]+$/;                            // also blocks "../../etc/passwd" tricks

const Frontmatter = z.object({
  title: z.string().min(3),
  date: z.coerce.date().transform((d) => d.toISOString().slice(0, 10)),   // YAML dates → "YYYY-MM-DD"
  author: z.string(),
  tags: z.array(z.string()).default([]),
  summary: z.string().max(200),
  draft: z.boolean().default(false),
});

export type PostMeta = z.infer<typeof Frontmatter> & { slug: string; readingMinutes: number };
export type Post = PostMeta & { content: string };

async function readPost(slug: string): Promise<Post | null> {
  if (!SLUG.test(slug)) return null;
  let raw: string;
  try {
    raw = await fs.readFile(path.join(POSTS_DIR, `${slug}.md`), "utf8");
  } catch {
    return null;                                        // file doesn't exist → caller shows 404
  }
  const { data, content } = matter(raw);
  const fm = Frontmatter.safeParse(data);
  if (!fm.success) throw new Error(`Bad frontmatter in ${slug}.md:\n${z.prettifyError(fm.error)}`);
  const words = content.split(/\s+/).filter(Boolean).length;
  return { ...fm.data, slug, content, readingMinutes: Math.max(1, Math.round(words / 200)) };
}

export async function getAllPosts(): Promise<PostMeta[]> {
  "use cache";                                          // result cached + baked into the static shell
  cacheLife("max");
  cacheTag("posts");
  const slugs = (await fs.readdir(POSTS_DIR))
    .filter((f) => f.endsWith(".md"))
    .map((f) => f.slice(0, -3));
  const posts = (await Promise.all(slugs.map(readPost))).filter((p): p is Post => p !== null && !p.draft);
  return posts
    .toSorted((a, b) => b.date.localeCompare(a.date))   // newest first
    .map(({ content: _content, ...meta }) => meta);     // don't ship full content to the index page
}

export async function getPost(slug: string): Promise<Post | null> {
  "use cache";                                          // slug is part of the cache key
  cacheLife("max");
  cacheTag("posts", `post-${slug}`);
  const post = await readPost(slug);
  return post && !post.draft ? post : null;
}
```

### 4. Layout, home page and a Client Component for search

`app/layout.tsx`:

```tsx
import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Coding Club Blog", template: "%s · Coding Club" },   // pages fill %s
  description: "Notes, tutorials and hackathon stories from our college coding club.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en">
      <body className="mx-auto max-w-3xl px-4 py-8 text-gray-900">
        <header className="mb-10 flex items-center justify-between">
          <Link href="/" className="text-xl font-bold">&lt;CodingClub /&gt;</Link>
          <nav className="flex gap-4 text-sm"><Link href="/">Posts</Link><Link href="/about">About</Link></nav>
        </header>
        {children}
      </body>
    </html>
  );
}
```

`app/page.tsx` — a Server Component that reads data directly; no `useEffect`, no API route:

```tsx
import { getAllPosts } from "@/lib/posts";
import { PostSearch } from "@/components/post-search";

export default async function HomePage() {
  const posts = await getAllPosts();                     // runs on the server (cached at build time)
  return (
    <main>
      <h1 className="mb-2 text-3xl font-extrabold">Latest posts</h1>
      <p className="mb-6 text-gray-600">{posts.length} posts by club members</p>
      <PostSearch posts={posts} />                       {/* plain objects cross the boundary */}
    </main>
  );
}
```

`components/post-search.tsx` — the only interactive part, so the only JS shipped for this page beyond React itself:

```tsx
"use client";                                            // boundary: this file runs in the browser too

import { useState } from "react";
import Link from "next/link";
import type { PostMeta } from "@/lib/posts";             // type-only import: erased, so server-only isn't pulled in

export function PostSearch({ posts }: { posts: PostMeta[] }) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = needle
    ? posts.filter((p) => `${p.title} ${p.tags.join(" ")} ${p.summary}`.toLowerCase().includes(needle))
    : posts;

  return (
    <>
      <input
        value={q} onChange={(e) => setQ(e.target.value)} type="search"
        placeholder="Search posts or tags…" aria-label="Search posts"
        className="mb-6 w-full rounded-lg border px-3 py-2"
      />
      <ul className="space-y-6">
        {shown.map((p) => (
          <li key={p.slug}>
            <Link href={`/blog/${p.slug}`} className="text-xl font-semibold hover:underline">{p.title}</Link>
            <p className="text-sm text-gray-500">
              {p.date} · {p.author} · {p.readingMinutes} min read
            </p>
            <p>{p.summary}</p>
          </li>
        ))}
        {shown.length === 0 && <li>No posts match “{q}”.</li>}
      </ul>
    </>
  );
}
```

### 5. The dynamic post route

`app/blog/[slug]/page.tsx`:

```tsx
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { getAllPosts, getPost } from "@/lib/posts";
import { CopyLinkButton } from "@/components/copy-link-button";

export async function generateStaticParams() {           // prerender every post at build time
  const posts = await getAllPosts();
  return posts.map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: PageProps<"/blog/[slug]">): Promise<Metadata> {
  const { slug } = await params;                         // params is a Promise in Next.js 16
  const post = await getPost(slug);
  return post ? { title: post.title, description: post.summary } : { title: "Post not found" };
}

export default async function PostPage({ params }: PageProps<"/blog/[slug]">) {
  const { slug } = await params;
  const post = await getPost(slug);
  if (!post) notFound();                                 // renders app/not-found.tsx

  return (
    <article className="prose prose-slate max-w-none">
      <h1>{post.title}</h1>
      <p className="text-sm text-gray-500">
        {post.date} · {post.author} · {post.readingMinutes} min read <CopyLinkButton />
      </p>
      {/* react-markdown builds React elements (no dangerouslySetInnerHTML), raw HTML is ignored by default */}
      <Markdown remarkPlugins={[remarkGfm]}>{post.content}</Markdown>
    </article>
  );
}
```

`components/copy-link-button.tsx`:

```tsx
"use client";
import { useState } from "react";

export function CopyLinkButton() {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="ml-2 rounded border px-2 py-0.5 text-xs"
      onClick={async () => {
        await navigator.clipboard.writeText(window.location.href);   // browser-only API → client component
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? "Copied!" : "Copy link"}
    </button>
  );
}
```

`app/not-found.tsx`: `export default function NotFound() { return <h1 className="text-2xl">That post doesn't exist (yet).</h1>; }`

### 6. Run, build, and read the output

```bash
npm run dev            # http://localhost:3000
npm run build && npm start
```

The build prints a route table. Your home page and every `/blog/<slug>` should be marked as prerendered (static or partially prerendered), because all data came from cached functions. Now experiment:

1. Put `const ua = (await headers()).get("user-agent")` (from `next/headers`) in `HomePage` and save: the dev overlay reports a **blocking route** — request data outside `<Suspense>`. Move it into a small component wrapped in `<Suspense>` and the error disappears. Remove it afterwards.
2. In `post-search.tsx`, import `getAllPosts` (a value, not a type): the build fails because of `server-only`. That's the guard working.
3. DevTools → Network → JS: notice there's no Markdown library in the browser bundle — `react-markdown` only ran on the server.

### Python side quest: a production smoke test

```python
# scripts/smoke.py — uv run --with httpx scripts/smoke.py https://club-blog.vercel.app
import asyncio
import re
import sys

import httpx

async def main(base: str) -> int:
    async with httpx.AsyncClient(base_url=base, follow_redirects=True, timeout=15) as client:
        home = await client.get("/")
        home.raise_for_status()
        slugs = sorted(set(re.findall(r'href="/blog/([a-z0-9-]+)"', home.text)))
        if not slugs:
            print("no post links found on the home page")
            return 1
        pages = await asyncio.gather(*(client.get(f"/blog/{s}") for s in slugs))   # concurrent, like Day 10
        failures = [(s, r.status_code) for s, r in zip(slugs, pages)
                    if r.status_code != 200 or "<title>" not in r.text]
        for slug, r in zip(slugs, pages):
            print(f"{r.status_code}  /blog/{slug}  cache={r.headers.get('x-vercel-cache', '-')}")
        print("OK" if not failures else f"FAILED: {failures}")
        return 1 if failures else 0

sys.exit(asyncio.run(main(sys.argv[1])))
```

The `x-vercel-cache: HIT` header proves the page came straight from Vercel's CDN.

## Today's challenge

**Problem statement:** Your coding club's knowledge lives in WhatsApp chats that new members never see. Build a fast, searchable blog where any member can publish by adding a Markdown file through a GitHub pull request — no CMS, no database, no login.

**Must have:**
- Home page listing posts (newest first, drafts hidden) with client-side search.
- `/blog/[slug]` with prerendered pages, per-post `<title>`/description, 404 for unknown slugs.
- Frontmatter validated with Zod; bad frontmatter fails the build with a clear message.
- Data functions `server-only` and cached with `"use cache"`; only two small Client Components.
- `/about` page; responsive, readable typography.
- Python smoke test run against the deployed URL.

**Stretch goals:**
- `/tags/[tag]` pages with `generateStaticParams` from all tags.
- `app/sitemap.ts` and `app/feed.xml/route.ts` (RSS) for SEO.
- Syntax highlighting on the server (e.g. `rehype-pretty-code`) so no highlighter JS ships.
- A GitHub Action that runs `npm run build` on every PR so broken frontmatter can't be merged.

## Step-by-step plan

1. `create-next-app` with defaults; run it; open `next.config.ts` and `app/` to see what's there.
2. Write 3–4 Markdown posts with frontmatter.
3. Write `lib/posts.ts`; temporarily `console.log(await getAllPosts())` in `page.tsx` (the log appears in the terminal, not the browser — proof it's server code).
4. Build the layout and home page; then add `PostSearch` as a Client Component.
5. Build the dynamic route with `generateStaticParams`, `generateMetadata`, `notFound()`.
6. Do the three experiments in section 6 and write down what you saw.
7. `npm run build` and read the route table; fix anything not prerendered.
8. Deploy; run the smoke test against production.

## Ship it: deploy + push to GitHub

```bash
git add . && git commit -m "Coding club blog"        # create-next-app already ran git init
gh repo create club-blog --public --source=. --push
vercel --prod                                        # or import the repo on vercel.com
uv run --with httpx scripts/smoke.py https://<your-app>.vercel.app
```

No secrets needed today. If you add any later, server-only env vars go in Vercel → Settings → Environment Variables; **only** variables prefixed `NEXT_PUBLIC_` are inlined into browser code. README: live URL, "How to publish a post" (fork → add `content/posts/x.md` → PR), a diagram of which components are server vs client, and the build's route table.

## How professionals do it (going deeper)

- **Default to Server Components;** reach for `"use client"` only for state, effects, event handlers or browser APIs. Wrap third-party client-only widgets in a tiny client file rather than marking a whole page client.
- **Keep secrets server-side:** database clients, API keys and admin logic live in `server-only` modules. A leaked key in a client bundle is public forever.
- **Explicit caching:** with Cache Components nothing is cached unless you say so. Pair every `"use cache"` with a `cacheLife`, tag data you'll need to invalidate, and remember arguments are the cache key (don't pass huge objects).
- **Content at scale:** larger sites use a headless CMS (Sanity, Contentful, Payload) and call `revalidateTag` from a webhook when an editor publishes (Day 18), instead of rebuilding.
- **Common mistakes:** putting `"use client"` in `layout.tsx` (the whole app becomes client-rendered); passing functions or class instances as props to Client Components; reading `window` in a Server Component; forgetting `await params`; trusting a URL `slug` as a file path.
- **Debugging:** server `console.log` shows in the terminal / Vercel function logs, client logs in the browser console; the Next.js dev overlay explains prerender errors with fixes; `next build` output tells you what's static.

## Check yourself

1. Why can't a Server Component have an `onClick` handler?
<details><summary>Answer</summary>Its code never reaches the browser — only its rendered output does. An event handler is a function that must run in the browser, so it has to live in a Client Component.</details>

2. You add `"use client"` to `app/page.tsx`. What changes?
<details><summary>Answer</summary>The page and everything it imports become client modules: they ship JS, can't be `async`, can't read files or secrets, and `getAllPosts` (marked `server-only`) breaks the build. You lose the zero-JS benefit for that whole subtree.</details>

3. Why is `import type { PostMeta } from "@/lib/posts"` allowed in a Client Component but `import { getAllPosts }` is not?
<details><summary>Answer</summary>Type-only imports are erased at compile time, so no code from `lib/posts.ts` (and its `server-only` import) enters the client bundle. A value import would pull the module into the client graph.</details>

4. What would an attacker try with `/blog/..%2F..%2F.env` and how does the code stop it?
<details><summary>Answer</summary>Path traversal: making the server read a file outside `content/posts` (like `.env`). The `SLUG` regex allows only `a-z0-9-`, so any slug containing dots or slashes returns null → 404.</details>

5. With Cache Components on, what happens if a component reads `cookies()` outside any `<Suspense>`?
<details><summary>Answer</summary>Next.js can't finish the static shell, so it reports a blocking-route error in dev/build. Wrap that component in `<Suspense>` (it streams at request time) or restructure so the cookie read happens deeper in the tree.</details>

6. Client Components are "prerendered on the server" too. So why ship their JS at all?
<details><summary>Answer</summary>Server HTML gives a fast first paint, but the browser needs the component's JS to hydrate it — attach event handlers and run state updates. Without JS the button would be visible but dead.</details>

## Learn more

- [Next.js — Server and Client Components](https://nextjs.org/docs/app/getting-started/server-and-client-components)
- [Next.js — Caching (Cache Components)](https://nextjs.org/docs/app/getting-started/caching)
- [Next.js — `generateStaticParams`](https://nextjs.org/docs/app/api-reference/functions/generate-static-params)
- [Next.js 16 release post](https://nextjs.org/blog/next-16)
- [React — Server Components reference](https://react.dev/reference/rsc/server-components)
- [Tailwind CSS — Install with Next.js](https://tailwindcss.com/docs/installation/framework-guides/nextjs)
