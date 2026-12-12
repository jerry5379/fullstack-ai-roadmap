# Day 19 — UI engineering: shadcn/ui, accessibility, dark mode, Lighthouse

> **Goal:** build interfaces that look professional, work for everyone (keyboard, screen reader, low vision, slow phones) and prove it with measurements — using shadcn/ui, Tailwind v4 design tokens, `next-themes` and Lighthouse. · **Time:** ~5 hours · **You will ship:** your redesigned portfolio (from Day 4) on Next.js 16 + shadcn/ui with dark mode, scoring 90+ in all four Lighthouse categories

## Why this matters in the real world

Recruiters open your portfolio on a phone between meetings; if it takes 6 seconds or the text is grey-on-grey, they close it. India has one of the largest populations of people with visual impairments in the world, and many use screen readers like TalkBack and NVDA; the Rights of Persons with Disabilities Act and government guidelines (GIGW) require accessible public websites, and the EU's Accessibility Act applies to many products sold there since 2025. Companies like Flipkart, Zomato and the GOV.UK team have dedicated design-system and accessibility engineers. "UI engineering" is not decoration: it is performance, inclusion and trust, and it is measurable.

## Concepts, explained simply

### Design systems and design tokens

Analogy: a school uniform code. Not every student designs their own shirt; there's a fixed colour, a fixed set of sizes, and rules for when to wear the blazer. That's why the school looks consistent.

**The engineer's version:** a design system is a set of **tokens** (colours, spacing, radii, fonts as named variables), **components** (Button, Card, Dialog) built only from tokens, and **rules** for using them. Change `--primary` once and every button, link and focus ring updates. In Tailwind v4, tokens are CSS variables declared with `@theme` (or mapped via `@theme inline`), so utilities like `bg-primary` read `var(--primary)` — which can change under `.dark`.

### shadcn/ui: components you own

Most UI libraries are a dependency you can't edit. shadcn/ui is different: the CLI **copies the component source into your repo** (`components/ui/button.tsx`). You own it, edit it, and it's styled with Tailwind. Under the hood the interactive components are built on headless, accessibility-first primitives (Radix UI or Base UI) that already handle focus management, keyboard navigation and ARIA for dialogs, menus and tabs — the hardest parts to get right yourself.

Two helpers you'll see everywhere:
- `cn(...classes)` = `clsx` (conditional classes) + `tailwind-merge` (later class wins: `cn("p-2", "p-4")` → `"p-4"`).
- `cva` (class-variance-authority) defines **variants**: `buttonVariants({ variant: "outline", size: "sm" })`.

### Accessibility (a11y) fundamentals

Analogy: a building with a ramp, Braille lift buttons and clear signs isn't a "special" building — it's a well-designed one, and parents with prams use the ramp too.

**The engineer's version (WCAG 2.2, level AA is the usual target):**

1. **Semantic HTML first.** `<button>` is focusable, keyboard-activatable and announced as a button for free; a `<div onClick>` is none of those. Landmarks (`header`, `nav`, `main`, `footer`) let screen-reader users jump around. Headings in order (`h1` → `h2` → `h3`).
2. **First rule of ARIA:** don't use ARIA if a native element does the job. ARIA changes what's *announced*, never behaviour.
3. **Everything works with a keyboard.** Tab order follows the DOM; focus is always **visible** (`focus-visible:ring-2`); no keyboard traps; a "Skip to content" link.
4. **Contrast:** body text ≥ 4.5:1 against its background, large text and UI components ≥ 3:1. Check *both* themes.
5. **Names for everything:** every input has a `<label>`, every icon-only button has an accessible name (`aria-label` or `sr-only` text), every meaningful image has `alt` (decorative images: `alt=""`).
6. **Respect user settings:** `prefers-reduced-motion`, `prefers-color-scheme`, browser zoom to 200% without breaking layout.

### Dark mode without the flash

Three themes: light, dark, and "system" (follow the OS). The naive approach — read `localStorage` in a `useEffect` and add `class="dark"` — causes a **flash of the wrong theme** because the effect runs after first paint. `next-themes` injects a tiny blocking script into `<head>` that sets the class *before* paint. Because that script changes `<html>` before React hydrates, you add `suppressHydrationWarning` to `<html>` (it only applies one level deep). Tailwind v4 needs to know dark mode is class-based: `@custom-variant dark (&:is(.dark *));` (shadcn's init adds this).

```mermaid
sequenceDiagram
    participant B as Browser
    participant H as <head> script (next-themes)
    participant R as React hydration
    B->>H: parse HTML
    H->>B: read localStorage/OS → set class="dark" on <html>
    B->>B: first paint (already correct theme)
    B->>R: hydrate; toggle button becomes interactive
```

### Lighthouse and Core Web Vitals

Lighthouse (built into Chrome DevTools) loads your page in a simulated mid-range phone on slow 4G and scores four categories. Performance is mostly driven by:

- **LCP — Largest Contentful Paint:** when the biggest above-the-fold element (hero image/heading) appears. Good: ≤ 2.5 s.
- **CLS — Cumulative Layout Shift:** how much things jump around while loading. Good: ≤ 0.1. Fix by giving images/embeds dimensions and using `next/font`.
- **TBT — Total Blocking Time** (lab) / **INP — Interaction to Next Paint** (field): how long the main thread is blocked. Fix by shipping less JS (Server Components!).

**Lab vs field:** Lighthouse is a lab test on one simulated device. Real users' data (CrUX, Vercel Speed Insights) is the truth. Use the lab to debug, the field to judge.

## Live example: build it with me

### 1. Project + shadcn/ui

```bash
npx create-next-app@latest portfolio --yes
cd portfolio
npx shadcn@latest init                     # detects Next.js + Tailwind v4; writes components.json, lib/utils.ts, theme tokens
npx shadcn@latest add button card badge input textarea label
npm install next-themes lucide-react
```

Open `app/globals.css` after `init`: you'll see `@custom-variant dark (&:is(.dark *));`, `:root { --background: …; --primary: …; }`, a `.dark { … }` block overriding the same variables, and `@theme inline { --color-primary: var(--primary); … }` mapping them to Tailwind utilities. Change `--primary` in both blocks to your brand colour and every component follows.

### 2. Theme provider + toggle

`components/theme-provider.tsx`:

```tsx
"use client";
import { ThemeProvider as NextThemesProvider } from "next-themes";
import type { ComponentProps } from "react";

export function ThemeProvider({ children, ...props }: ComponentProps<typeof NextThemesProvider>) {
  return <NextThemesProvider {...props}>{children}</NextThemesProvider>;
}
```

`components/theme-toggle.tsx` — no hydration mismatch, because both icons are rendered and CSS decides which is visible:

```tsx
"use client";
import { Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { Button } from "@/components/ui/button";

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="Toggle dark mode"                          // icon-only button needs a name
      onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}
    >
      <Sun className="size-5 dark:hidden" aria-hidden="true" />
      <Moon className="hidden size-5 dark:block" aria-hidden="true" />
    </Button>
  );
}
```

`app/layout.tsx`:

```tsx
import type { Metadata } from "next";
import { Geist } from "next/font/google";                    // self-hosted at build: no layout shift, no Google request
import { ThemeProvider } from "@/components/theme-provider";
import { ThemeToggle } from "@/components/theme-toggle";
import "./globals.css";

const geist = Geist({ subsets: ["latin"], display: "swap" });

export const metadata: Metadata = {
  title: "Riya Sharma — Full-stack & AI developer",
  description: "CS student building fast, accessible web apps and AI tools. Projects, skills and contact.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body className={`${geist.className} bg-background text-foreground antialiased`}>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
          {/* First focusable element: lets keyboard users skip the nav */}
          <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:rounded focus:bg-background focus:px-3 focus:py-2 focus:ring-2 focus:ring-ring">
            Skip to content
          </a>
          <header className="mx-auto flex max-w-4xl items-center justify-between p-4">
            <span className="font-semibold">Riya Sharma</span>
            <nav aria-label="Main" className="flex items-center gap-4 text-sm">
              <a href="#projects" className="rounded hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Projects</a>
              <a href="#contact" className="rounded hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">Contact</a>
              <ThemeToggle />
            </nav>
          </header>
          <main id="main" className="mx-auto max-w-4xl space-y-16 p-4">{children}</main>
        </ThemeProvider>
      </body>
    </html>
  );
}
```

### 3. The page, built from shadcn components

`app/page.tsx`:

```tsx
import Image from "next/image";
import Link from "next/link";
import { Code } from "lucide-react";                     // lucide dropped brand logos, so use a generic icon
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { ContactForm } from "@/components/contact-form";

const projects = [
  { title: "Kirana Cart", desc: "React cart with GST breakdown and a FastAPI checkout.", tags: ["React", "FastAPI"], live: "https://example.com", code: "https://github.com/you/kirana-cart" },
  { title: "Instant Autocomplete", desc: "Trie-based search over 10,000 products in < 1 ms.", tags: ["TypeScript", "DSA"], live: "https://example.com", code: "https://github.com/you/instant-autocomplete" },
  { title: "Tech News Reader", desc: "Next.js 16 with Server Actions, streaming and caching.", tags: ["Next.js", "Python"], live: "https://example.com", code: "https://github.com/you/student-technews" },
];

export default function Home() {
  return (
    <>
      <section aria-labelledby="hero" className="flex flex-col-reverse items-start gap-8 sm:flex-row sm:items-center">
        <div className="space-y-4">
          <h1 id="hero" className="text-4xl font-bold tracking-tight">I build fast, accessible web apps.</h1>
          <p className="max-w-prose text-lg text-muted-foreground">
            3rd-year CS student. Python + TypeScript, React, FastAPI, and a growing interest in AI systems.
          </p>
          <div className="flex gap-3">
            <Link href="#projects" className={buttonVariants()}>See projects</Link>
            <a href="/resume.pdf" className={buttonVariants({ variant: "outline" })}>Résumé (PDF)</a>
          </div>
        </div>
        <Image
          src="/me.jpg" alt="Riya smiling, holding a laptop"     // describe what matters, not "image of"
          width={160} height={160}                             // reserves space → no layout shift (CLS)
          loading="eager" fetchPriority="high"                 // above the fold → don't lazy-load (LCP); `priority` is deprecated in Next 16
          className="rounded-full"
        />
      </section>

      <section id="projects" aria-labelledby="projects-heading" className="space-y-6">
        <h2 id="projects-heading" className="text-2xl font-semibold">Projects</h2>
        <ul className="grid gap-6 sm:grid-cols-2">
          {projects.map((p) => (
            <li key={p.title}>
              <Card className="h-full">
                <CardHeader>
                  <CardTitle><h3>{p.title}</h3></CardTitle>
                  <CardDescription>{p.desc}</CardDescription>
                </CardHeader>
                <CardContent className="flex flex-wrap gap-2">
                  {p.tags.map((t) => <Badge key={t} variant="secondary">{t}</Badge>)}
                </CardContent>
                <CardFooter className="gap-3">
                  <a href={p.live} className={buttonVariants({ size: "sm" })}>
                    Live demo<span className="sr-only"> of {p.title}</span>  {/* unique link names */}
                  </a>
                  <a href={p.code} className={buttonVariants({ size: "sm", variant: "outline" })}>
                    <Code aria-hidden="true" /> Code<span className="sr-only"> for {p.title}</span>
                  </a>
                </CardFooter>
              </Card>
            </li>
          ))}
        </ul>
      </section>

      <section id="contact" aria-labelledby="contact-heading" className="space-y-4">
        <h2 id="contact-heading" className="text-2xl font-semibold">Contact</h2>
        <ContactForm />
      </section>
    </>
  );
}
```

`components/contact-form.tsx` — accessible errors with `useActionState` (the Server Action could email you via Resend or save to a DB later):

```tsx
"use client";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

type State = { ok: boolean; errors: { email?: string; message?: string } };

async function submit(_prev: State, fd: FormData): Promise<State> {
  const email = String(fd.get("email") ?? "");
  const message = String(fd.get("message") ?? "");
  const errors: State["errors"] = {};
  if (!/^\S+@\S+\.\S+$/.test(email)) errors.email = "Enter a valid email address.";
  if (message.trim().length < 10) errors.message = "Message must be at least 10 characters.";
  if (Object.keys(errors).length) return { ok: false, errors };
  // TODO Day 25: move this into a Server Action that validates again and sends an email.
  return { ok: true, errors: {} };
}

export function ContactForm() {
  const [state, action, pending] = useActionState(submit, { ok: false, errors: {} });
  return (
    <form action={action} noValidate className="max-w-md space-y-4">
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input
          id="email" name="email" type="email" autoComplete="email" required
          aria-invalid={!!state.errors.email}                       // screen readers announce "invalid"
          aria-describedby={state.errors.email ? "email-error" : undefined}
        />
        {state.errors.email && <p id="email-error" className="text-sm text-destructive">{state.errors.email}</p>}
      </div>
      <div className="space-y-2">
        <Label htmlFor="message">Message</Label>
        <Textarea
          id="message" name="message" rows={4} required
          aria-invalid={!!state.errors.message}
          aria-describedby={state.errors.message ? "message-error" : undefined}
        />
        {state.errors.message && <p id="message-error" className="text-sm text-destructive">{state.errors.message}</p>}
      </div>
      <Button type="submit" disabled={pending}>{pending ? "Sending…" : "Send message"}</Button>
      <p role="status" aria-live="polite" className="text-sm">{state.ok ? "Thanks! I'll reply within 2 days." : ""}</p>
    </form>
  );
}
```

Add `@media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; } }` at the end of `globals.css`.

### 4. Measure: Lighthouse, then automate it with Python

Manual: `npm run build && npm start`, open Chrome DevTools → Lighthouse → Mobile → Analyze (always test a production build, in an Incognito window so extensions don't skew results).

Automated with a Python wrapper around the Lighthouse CLI:

```python
# scripts/lh_check.py — uv run scripts/lh_check.py https://your-site.vercel.app /  /#projects
import json
import subprocess
import sys
import tempfile
from pathlib import Path

THRESHOLD = 0.90
CATEGORIES = ["performance", "accessibility", "best-practices", "seo"]

def audit(url: str) -> dict[str, float]:
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "report.json"
        subprocess.run(
            ["npx", "--yes", "lighthouse", url, "--quiet", "--output=json", f"--output-path={out}",
             f"--only-categories={','.join(CATEGORIES)}", "--chrome-flags=--headless=new"],
            check=True,                                   # raise if Lighthouse itself fails
        )
        report = json.loads(out.read_text())
    return {c: report["categories"][c]["score"] for c in CATEGORIES}

def main(base: str, paths: list[str]) -> int:
    failed = False
    for path in paths or ["/"]:
        scores = audit(base.rstrip("/") + path)
        line = "  ".join(f"{c}={s * 100:.0f}" for c, s in scores.items())
        bad = [c for c, s in scores.items() if s < THRESHOLD]
        print(f"{path:<12} {line}  {'FAIL ' + ','.join(bad) if bad else 'ok'}")
        failed |= bool(bad)
    return 1 if failed else 0

if __name__ == "__main__":
    sys.exit(main(sys.argv[1], sys.argv[2:]))
```

Expected output once you've fixed issues:

```
/            performance=97  accessibility=100  best-practices=100  seo=100  ok
```

Lighthouse scores vary run to run (network, CPU); run 3 times and look at the median.

## Today's challenge

**Problem statement:** Your Day 4 portfolio was a good start, but it has no dark mode, inconsistent spacing, and you've never checked it with a keyboard or a screen reader. Internship season is near. Rebuild it as a production-quality site that you'd be proud to share in a cold email to a recruiter.

**Must have:**
- Next.js 16 + shadcn/ui components, brand colour via tokens, light/dark/system theme with no flash.
- Hero, projects (at least the Day 11–18 apps with live + code links), skills, contact form with accessible errors.
- Keyboard-only walkthrough works: skip link, visible focus, logical order, no traps.
- Lighthouse ≥ 90 in all four categories on mobile for the home page, in **both** themes.
- `lh_check.py` output pasted in the README.

**Stretch goals:**
- Screen-reader test with VoiceOver (macOS/iOS) or NVDA (Windows) or TalkBack (Android); note 3 fixes.
- `@axe-core/playwright` test in CI that fails on accessibility violations.
- Vercel Speed Insights for field data; OG image with `app/opengraph-image.tsx`.
- Projects pulled from your GitHub API (cached with `"use cache"` + `cacheLife("days")`).

## Step-by-step plan

1. Create the app, run `shadcn init`, add components; set your brand colour in both theme blocks.
2. Add `ThemeProvider` and the toggle; reload in dark mode — no flash.
3. Build the hero and projects with `Card`, `Badge`, `buttonVariants`.
4. Add the contact form; submit empty and listen with a screen reader to how errors are announced.
5. Unplug your mouse: tab through everything; fix any invisible focus or wrong order.
6. Check contrast in both themes (DevTools → inspect text → contrast ratio).
7. `npm run build && npm start`, run Lighthouse; fix the top opportunities one by one; re-run.
8. Deploy; run `lh_check.py` against production.

## Ship it: deploy + push to GitHub

```bash
git add . && git commit -m "Portfolio v2: shadcn/ui, dark mode, a11y, Lighthouse 90+"
gh repo create portfolio-v2 --public --source=. --push
vercel --prod
uv run scripts/lh_check.py https://<your-site>.vercel.app /
```

If your contact form later sends email, the provider key (e.g. `RESEND_API_KEY`) goes in Vercel env vars and is used only in a Server Action — never `NEXT_PUBLIC_`. README: live URL, screenshot in both themes, Lighthouse scores, an "Accessibility" section listing what you tested and with which tools.

## How professionals do it (going deeper)

- **Accessibility is tested three ways:** automated (axe, Lighthouse — catches roughly a third of issues), manual keyboard pass, and real assistive-technology testing. Automated 100 ≠ accessible.
- **Design systems scale with tokens:** large teams (Atlassian, GitHub Primer, Flipkart) keep tokens in one source and generate CSS/iOS/Android values from it. shadcn's CSS variables are a small version of this.
- **Performance budget:** decide limits (e.g. < 100 KB JS on the home page, LCP < 2 s on 4G) and check them in CI; regressions are caught when they're small.
- **Images are usually the LCP problem:** use `next/image` (responsive sizes, modern formats, lazy by default), mark the hero `loading="eager"` (or `preload`), never ship a 4 MB phone photo.
- **Common mistakes:** removing focus outlines (`outline: none`) without a replacement; placeholder text instead of labels; colour as the only signal (red border with no message); `aria-label` on non-interactive divs; dark themes with pure `#000` and low-contrast grey text; testing Lighthouse on `npm run dev` (dev builds are unoptimised).
- **Debugging:** DevTools → Elements → Accessibility pane shows the accessibility tree and computed name of any element; Rendering tab can emulate `prefers-color-scheme` and `prefers-reduced-motion`; Performance panel's LCP marker shows which element is the LCP.

## Check yourself

1. Why does `next-themes` need `suppressHydrationWarning` on `<html>`?
<details><summary>Answer</summary>Its head script adds the theme class to `<html>` before React hydrates, so the server-rendered attributes differ from the DOM. The flag tells React this one-level difference is intentional.</details>

2. What does shadcn/ui's "you own the code" model trade off?
<details><summary>Answer</summary>Pro: full control, no fighting a library's API, easy customisation. Con: you don't get automatic upgrades/bug fixes — you re-run the CLI or patch components yourself, and your copies can drift from upstream.</details>

3. An icon-only button with `<Moon />` inside fails Lighthouse accessibility. Why, and what's the fix?
<details><summary>Answer</summary>It has no accessible name, so screen readers announce just "button". Add `aria-label="Toggle dark mode"` (or visually hidden text) and mark the SVG `aria-hidden`.</details>

4. Your CLS is 0.25. Name two likely causes on a portfolio page.
<details><summary>Answer</summary>Images without width/height (content jumps when they load) and web fonts swapping with different metrics. Use `next/image` with dimensions and `next/font`, and reserve space for embeds.</details>

5. Lighthouse gives 100 accessibility. Can a blind user still be unable to send you a message?
<details><summary>Answer</summary>Yes. Automated tools can't judge whether error messages are announced at the right time, whether focus moves sensibly, or whether labels make sense. Only manual and screen-reader testing confirm it.</details>

6. Why should "Live demo" links include hidden text like "of Kirana Cart"?
<details><summary>Answer</summary>Screen-reader users often list all links on a page; three identical "Live demo" links are indistinguishable out of context. The `sr-only` text gives each a unique accessible name without cluttering the visual design.</details>

## Learn more

- [shadcn/ui — Installation for Next.js](https://ui.shadcn.com/docs/installation/next)
- [shadcn/ui — Dark mode with Next.js](https://ui.shadcn.com/docs/dark-mode/next)
- [Tailwind CSS — Dark mode](https://tailwindcss.com/docs/dark-mode)
- [W3C — WCAG 2.2 quick reference](https://www.w3.org/WAI/WCAG22/quickref/)
- [Chrome for Developers — Lighthouse overview](https://developer.chrome.com/docs/lighthouse/overview)
- [web.dev — Core Web Vitals](https://web.dev/articles/vitals)
