# Day 4 — Responsive design + Tailwind CSS

> **Goal:** build layouts that work from a ₹8,000 Android phone to a 27-inch monitor, and learn Tailwind v4 well enough to know what it generates. · **Time:** ~5 hours · **You will ship:** your personal portfolio (you will keep improving it all course), on Vercel

## Why this matters in the real world

Over 70% of Indian web traffic comes from phones, many of them small, slow, and on patchy 4G. Flipkart
famously rebuilt its mobile site (Flipkart Lite) because the desktop-first site was losing users. A
recruiter will open your portfolio link from LinkedIn on their phone, between meetings. If it needs
horizontal scrolling or the text is tiny, you have lost them in five seconds.

Tailwind CSS is used by teams from early startups to large product companies because it keeps styles
next to markup, eliminates dead CSS, and enforces a consistent design scale. You will use it with React
and shadcn/ui from Day 15 onwards.

## Concepts, explained simply

### The viewport and mobile-first thinking

Without `<meta name="viewport" content="width=device-width, initial-scale=1">`, phones pretend to be a
980px-wide desktop and shrink the page — tiny text. With it, CSS pixels match the phone's real width
(~360–430px).

**Mobile-first** means: write the base styles for the smallest screen, then *add* rules as the screen
grows. Analogy: pack a small school bag first with essentials; only when you get a bigger bag do you add
extras. Going the other way (desktop first, then removing things) leads to fighting your own CSS.

**The engineer's version:** media queries apply rules conditionally: `@media (min-width: 48rem) { … }`.
Mobile-first uses `min-width` queries only, so each breakpoint *adds* to the previous. Modern CSS also
has **container queries** (`@container (min-width: 30rem)`) — a component responds to the width of its
parent rather than the screen, which is what you want for reusable cards.

```
  base (phone)      sm ≥40rem      md ≥48rem         lg ≥64rem
  [ stacked  ] ->  [ stacked ] -> [ 2 columns ] -> [ sidebar | 3 cols ]
```

### Fluid everything

Responsive is not just breakpoints. Use relative units and let things flow:
- `max-width: 100%` on images; `aspect-ratio` to reserve space.
- `clamp(min, preferred, max)` for type: `font-size: clamp(2rem, 5vw + 1rem, 4rem)`.
- Grid `repeat(auto-fit, minmax(…))` (Day 3) for card lists.
- Tap targets at least ~44×44px; spacing between links so thumbs don't misfire.
- Respect user settings: `prefers-color-scheme` (dark mode), `prefers-reduced-motion`.

### Tailwind: utility classes

Instead of writing `.hero-title { font-size: 3rem; font-weight: 700; }` in a CSS file, you write
`class="text-5xl font-bold"` directly in HTML. Each class does one thing. Analogy: instead of ordering a
named thali ("Special Thali #3"), you pick each item yourself — dal, two rotis, rice. More words, but you
always know exactly what you are getting, and nothing on the plate goes to waste.

**The engineer's version:** Tailwind scans your source files for class names and generates only the CSS
you use. Variants are prefixes: `md:` (min-width breakpoint), `hover:`, `focus-visible:`, `dark:`,
`@md:` (container query). In **Tailwind v4** configuration moved from `tailwind.config.js` into CSS:

```css
@import "tailwindcss";                          /* everything: preflight reset + utilities */
@theme {                                         /* design tokens -> become utilities AND CSS variables */
  --color-brand-500: oklch(0.65 0.19 45);       /* enables bg-brand-500, text-brand-500, ... */
  --font-display: "Inter", system-ui, sans-serif;   /* enables font-display */
}
@custom-variant dark (&:where(.dark, .dark *)); /* make dark: follow a .dark class instead of the OS */
```

Default breakpoints: `sm` 40rem (640px), `md` 48rem (768px), `lg` 64rem (1024px), `xl` 80rem, `2xl`
96rem. Every theme value is also a CSS variable (`var(--color-brand-500)`), so custom CSS can reuse it.

### "Isn't that just inline styles?"

No. Inline styles cannot do hover, focus, media queries or dark mode; they have the highest specificity
and no design scale (any random `13px` allowed). Utilities are constrained to a scale (`p-4` = 1rem),
support all variants, and dedupe — `p-4` is generated once no matter how many elements use it. The real
trade-off: long class lists. Fix that with **components** (a React component or a template partial),
not with `@apply` everywhere.

## Live example: build it with me

### 1. Create the project (Node 22+ required; Node 26 is the current LTS)

```bash
node -v                                            # v22 or newer
npm create vite@latest portfolio -- --template vanilla
cd portfolio
npm install
npm install tailwindcss @tailwindcss/vite
rm -f src/counter.js src/javascript.svg            # template demo files we don't need
```

`vite.config.js` (create it):

```js
import { defineConfig } from "vite";
import tailwindcss from "@tailwindcss/vite";   // Tailwind v4's first-party Vite plugin

export default defineConfig({
  plugins: [tailwindcss()],
});
```

`src/style.css` (replace contents):

```css
@import "tailwindcss";
@custom-variant dark (&:where(.dark, .dark *));

@theme {
  --color-brand-500: oklch(0.65 0.19 45);    /* saffron */
  --color-brand-600: oklch(0.57 0.19 45);
  --font-display: "Inter", system-ui, sans-serif;
}

/* Respect users who get motion sickness */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
}
```

`src/main.js` (replace contents):

```js
import "./style.css";   // Vite injects the generated CSS

// Dark-mode toggle: remember the choice, default to the OS setting
const root = document.documentElement;
const saved = localStorage.getItem("theme");
const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
root.classList.toggle("dark", saved ? saved === "dark" : prefersDark);

document.querySelector("#theme-toggle").addEventListener("click", () => {
  const isDark = root.classList.toggle("dark");
  localStorage.setItem("theme", isDark ? "dark" : "light");
});
```

### 2. The page — `index.html`

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Aarav Mehta — Full-stack & AI engineer</title>
  <meta name="description" content="Projects, skills and contact for Aarav Mehta, CS student.">
  <script type="module" src="/src/main.js"></script>
</head>
<body class="bg-white text-slate-800 antialiased dark:bg-slate-950 dark:text-slate-200">
  <!-- Header: stacked on phones, a row from sm upwards -->
  <header class="mx-auto flex max-w-5xl flex-col gap-3 px-4 py-6 sm:flex-row sm:items-center sm:justify-between">
    <a href="/" class="font-display text-xl font-bold">aarav<span class="text-brand-500">.dev</span></a>
    <nav class="flex items-center gap-4 text-sm" aria-label="Main">
      <a class="hover:text-brand-600 focus-visible:outline-2" href="#projects">Projects</a>
      <a class="hover:text-brand-600" href="#contact">Contact</a>
      <button id="theme-toggle" type="button"
              class="rounded-full border border-slate-300 px-3 py-1 dark:border-slate-700"
              aria-label="Toggle dark mode">◐</button>
    </nav>
  </header>

  <main class="mx-auto max-w-5xl px-4">
    <!-- Hero: fluid heading size via clamp() in an arbitrary value -->
    <section class="py-12 md:py-20">
      <p class="font-medium text-brand-600">Hi, I'm Aarav 👋</p>
      <h1 class="mt-2 font-display text-[clamp(2.25rem,6vw,4rem)] leading-tight font-extrabold">
        I build web apps and AI tools that people actually use.
      </h1>
      <p class="mt-4 max-w-prose text-lg text-slate-600 dark:text-slate-400">
        Second-year CS student. Python, TypeScript, React, FastAPI. Currently doing a 60-day build sprint.
      </p>
      <div class="mt-8 flex flex-wrap gap-3">
        <a href="#projects" class="rounded-lg bg-brand-500 px-5 py-3 font-semibold text-white hover:bg-brand-600">See my work</a>
        <a href="/resume.pdf" class="rounded-lg border border-slate-300 px-5 py-3 font-semibold dark:border-slate-700">Resume</a>
      </div>
    </section>

    <!-- Projects: 1 column -> 2 (md) -> 3 (lg) -->
    <section id="projects" class="scroll-mt-8 py-12">
      <h2 class="font-display text-3xl font-bold">Projects</h2>
      <ul class="mt-6 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
        <li class="@container rounded-xl border border-slate-200 p-5 dark:border-slate-800">
          <!-- container query: image beside text only when THIS card is wide enough -->
          <article class="flex flex-col gap-4 @md:flex-row">
            <img src="https://picsum.photos/seed/club/400/260" alt="Screenshot of Byte Club website"
                 class="aspect-[3/2] w-full rounded-lg object-cover @md:w-40" width="400" height="260">
            <div>
              <h3 class="font-semibold">Byte Club website</h3>
              <p class="mt-1 text-sm text-slate-600 dark:text-slate-400">Static site for my college club. Git, GitHub Pages.</p>
              <a class="mt-2 inline-block text-sm font-medium text-brand-600 hover:underline" href="https://github.com/">Code →</a>
            </div>
          </article>
        </li>
        <!-- Day 2 admission form, Day 3 cafe menu ... add each as you build it -->
      </ul>
    </section>

    <section id="contact" class="py-12">
      <h2 class="font-display text-3xl font-bold">Contact</h2>
      <p class="mt-4">Email <a class="text-brand-600 underline" href="mailto:aarav@example.com">aarav@example.com</a>
        · <a class="text-brand-600 underline" href="https://github.com/">GitHub</a>
        · <a class="text-brand-600 underline" href="https://www.linkedin.com/">LinkedIn</a></p>
    </section>
  </main>
</body>
</html>
```

```bash
npm run dev          # VITE ready -> http://localhost:5173  (edits reload instantly)
npm run build        # dist/assets/index-xxxx.css  ~8 kB — only classes you used
```

Open DevTools → toggle the device toolbar (Cmd/Ctrl+Shift+M) and drag from 320px to 1440px. Watch the
header become a row at `sm`, the grid go 1 → 2 → 3 columns, and the project card switch to a row once
the *card* (not the screen) passes 28rem.

### 3. Python side quest — check your site for broken links

```python
"""check_links.py — find broken links on a page. Usage: python3 check_links.py https://your.site"""

import sys
from html.parser import HTMLParser
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin
from urllib.request import Request, urlopen


class LinkCollector(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.links: set[str] = set()

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        for name, value in attrs:
            if value and ((tag == "a" and name == "href") or (tag == "img" and name == "src")):
                self.links.add(value)


def status(url: str) -> int | str:
    req = Request(url, method="HEAD", headers={"User-Agent": "link-checker/1.0"})
    try:
        with urlopen(req, timeout=10) as resp:
            return resp.status
    except HTTPError as err:          # server answered with 4xx/5xx
        return err.code
    except URLError as err:           # DNS failure, refused connection, timeout...
        return f"error: {err.reason}"


def main(page: str) -> None:
    html = urlopen(Request(page, headers={"User-Agent": "link-checker/1.0"}), timeout=10).read().decode()
    collector = LinkCollector()
    collector.feed(html)
    for link in sorted(collector.links):
        if link.startswith(("mailto:", "tel:", "#")):
            continue                  # not web pages
        url = urljoin(page, link)     # turn "/resume.pdf" into a full URL
        code = status(url)
        flag = "OK " if code == 200 else "BAD"
        print(f"{flag} {code}  {url}")


if __name__ == "__main__":
    main(sys.argv[1])
```

Some sites reject `HEAD` (405) — a robust checker retries with `GET`. Add that as a stretch goal.

## Today's challenge

**Problem statement:** you need a portfolio a recruiter can open on a phone from a LinkedIn message and
understand in 30 seconds: who you are, what you built, how to contact you. It will grow with every
project in this course, so it must be easy to extend.

**Must have:**
- Mobile-first layout that never scrolls horizontally from 320px to 1920px.
- Hero, projects (at least the 3 you've built), skills, contact sections.
- Project grid: 1 → 2 → 3 columns; at least one container-query component.
- Custom brand colour and font via `@theme`; dark mode toggle that remembers the choice.
- Visible focus styles; `prefers-reduced-motion` respected.
- Deployed on Vercel; `check_links.py` reports no broken links.

**Stretch goals:**
- `check_links.py`: fall back to GET on 405; check links concurrently (you'll learn async on Day 10).
- Add Open Graph tags + a `og.png` so the LinkedIn preview looks professional.
- Lighthouse (mobile) ≥ 95 on Performance, Accessibility, Best Practices, SEO.
- Connect a custom domain (check your registrar's pricing; `.dev`/`.me` are popular).

## Step-by-step plan

1. Scaffold with Vite, add Tailwind, confirm a `text-brand-500` heading turns saffron.
2. Write the content first (plain HTML, no classes). Good content beats good styling.
3. Style at 360px width first. Only then add `sm:`/`md:`/`lg:` variants, one breakpoint at a time.
4. Add the projects grid and the container-query card.
5. Add dark mode: `dark:` classes, the toggle script, test both states.
6. Keyboard-test: Tab through everything; every focused element must be visible.
7. `npm run build && npm run preview` — test the production build, not just the dev server.
8. Deploy to Vercel, then run `python3 check_links.py https://<your>.vercel.app`.

## Ship it: deploy + push to GitHub

```bash
git init && git add -A && git commit -m "Portfolio: Vite + Tailwind v4, responsive, dark mode"
gh repo create portfolio --public --source=. --remote=origin --push

npm i -g vercel          # or use "npx vercel" each time
vercel login
vercel                   # first run: links the folder to a new Vercel project; detects Vite
                         # (build: npm run build, output: dist). First deploy goes to production.
vercel --prod            # later production deploys from your machine
```

Better: in the Vercel dashboard, **Add New → Project → Import** your GitHub repo. Then every `git push`
to `main` deploys to production and every other branch/PR gets its own **preview URL** — that is how
real teams review UI changes. Vite only exposes env vars prefixed `VITE_` to browser code; anything
shipped to the browser is public, so never put secrets there.

`.gitignore` from the template already excludes `node_modules` and `dist`; add `.vercel` and `.env*`.

**README must contain:** live URL, screenshot (phone + desktop), tech stack, how to run locally
(`npm install && npm run dev`), and Lighthouse scores.

## How professionals do it (going deeper)

- **Design system first.** Real teams define tokens (colours, spacing, radii, type scale) in `@theme`,
  then build components. Random arbitrary values like `mt-[13px]` everywhere are a code smell.
- **Components, not copy-paste.** When the same 12 classes appear on 6 buttons, make a component (Day 15)
  — not a giant `@apply` stylesheet, which brings back the problems Tailwind solved.
- **Class sorting & linting:** `prettier-plugin-tailwindcss` sorts classes consistently so diffs stay clean.
- **Dynamic class names break.** Tailwind scans source text, so `` `text-${color}-500` `` is never
  generated. Write full class names (`isError ? "text-red-500" : "text-green-600"`).
- **Test on real devices.** Chrome's device mode doesn't emulate a slow CPU or a notch accurately. Use
  Lighthouse's mobile throttling and borrow a cheap Android phone.
- **Images are the biggest performance cost.** Serve modern formats (AVIF/WebP), the right size
  (`srcset`/`sizes`), and lazy-load below the fold.
- **Debugging "my class does nothing":** is the file covered by Tailwind's source detection? Is the
  class spelled correctly (the VS Code Tailwind IntelliSense extension catches it)? Is another utility
  with a variant overriding it? Inspect the element and look for the rule in Styles.

## Check yourself

1. A phone shows your page as a zoomed-out desktop site with tiny text. What's missing?
<details><summary>Answer</summary>The viewport meta tag `<meta name="viewport" content="width=device-width, initial-scale=1">`. Without it, mobile browsers assume a ~980px layout width and scale the page down.</details>

2. `class="grid grid-cols-3 md:grid-cols-1"` — what happens on a phone, and why is this backwards?
<details><summary>Answer</summary>Phones get 3 columns (squashed) and tablets/desktops get 1. Tailwind is mobile-first: unprefixed classes apply to all sizes and `md:` applies from 48rem *up*. It should be `grid-cols-1 md:grid-cols-3`.</details>

3. Why might a container query be better than a media query for a project card?
<details><summary>Answer</summary>The same card might appear in a wide main column and a narrow sidebar on the same screen. A media query only knows the screen width; a container query reacts to the space the card actually has.</details>

4. You write `` `bg-${status}-500` `` in JS and the colour never appears. Why?
<details><summary>Answer</summary>Tailwind generates CSS by scanning source files for complete class names. A string built at runtime never appears literally, so the class is never generated. Map statuses to full class names instead.</details>

5. Why does `npm run build` output only a few kB of CSS when Tailwind has thousands of utilities?
<details><summary>Answer</summary>Tailwind generates only the classes it finds in your source files; unused utilities are never emitted.</details>

6. What would happen if you put an API key in a `VITE_API_KEY` env var for your portfolio?
<details><summary>Answer</summary>Vite inlines `VITE_` variables into the JavaScript bundle at build time, so anyone can read the key in DevTools or the downloaded JS. Browser code can never keep secrets; secret calls must go through a server.</details>

## Learn more

- [Tailwind CSS: Installing with Vite](https://tailwindcss.com/docs/installation/using-vite)
- [Tailwind CSS: Responsive design](https://tailwindcss.com/docs/responsive-design)
- [Tailwind CSS: Theme variables (@theme)](https://tailwindcss.com/docs/theme)
- [MDN: Responsive design](https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/CSS_layout/Responsive_Design)
- [Vite: Getting started](https://vite.dev/guide/)
- [Vercel CLI: vercel deploy](https://vercel.com/docs/cli/deploy)
