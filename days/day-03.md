# Day 3 — CSS in depth: box model, Flexbox, Grid

> **Goal:** understand how the browser decides every pixel — cascade, box model, Flexbox and Grid — so layouts stop being trial and error. · **Time:** ~5 hours · **You will ship:** a cafe menu page with dish cards, on GitHub Pages

## Why this matters in the real world

Open Zomato or Swiggy: a grid of restaurant cards, each card a flex row of photo + text, a sticky header,
a filter bar that wraps on small screens. That is Flexbox and Grid, nothing more exotic. Engineers who
understand the box model and the cascade build UIs in minutes; those who don't pile on `!important` and
magic margins until nobody can change anything. Tailwind and component libraries (Days 4 and 19)
generate CSS for you — but when they misbehave, you debug *CSS*.

## Concepts, explained simply

### The cascade: who wins when rules disagree?

Many rules can target the same element. The browser picks a winner. Analogy: school rules — the
principal's rule beats the class teacher's, a specific rule ("Class 9B may leave at 1 pm") beats a
general one ("students leave at 2 pm"), and if two equal rules conflict, the one announced later wins.

**The engineer's version:** the cascade sorts declarations by: (1) origin and importance (`!important`
user-agent/user/author), (2) **cascade layers** (`@layer`), (3) **specificity**, (4) order of appearance.
Specificity is a triple (IDs, classes/attributes/pseudo-classes, elements):

| Selector | Specificity |
|---|---|
| `p` | (0,0,1) |
| `.card p` | (0,1,1) |
| `.card.featured h3` | (0,2,1) |
| `#menu .card` | (1,1,0) |
| `style="..."` attribute | beats all selectors |

Rule of thumb: style with classes, keep specificity low and flat, avoid IDs and `!important` in CSS.
Some properties (like `color`, `font-family`) are **inherited** by children; others (like `border`,
`padding`) are not.

### The box model: every element is a box

Every element is a rectangle made of four layers: content → padding (inner cushion) → border → margin
(outer space). Analogy: a framed photo — the photo, the mount board, the frame, and the gap to the next
frame on the wall.

```
+--------------------- margin ---------------------+
|  +------------------ border -----------------+   |
|  |  +-------------- padding --------------+  |   |
|  |  |            content (width)          |  |   |
|  |  +-------------------------------------+  |   |
|  +-------------------------------------------+   |
+--------------------------------------------------+
```

**The engineer's version:** by default (`box-sizing: content-box`) `width` means *content only*, so
`width: 300px; padding: 20px; border: 1px` renders 342px wide. Nearly every codebase sets
`*, *::before, *::after { box-sizing: border-box; }` so `width` includes padding and border. Vertical
margins between blocks **collapse** (20px + 30px → 30px gap), which surprises everyone once. Elements are
`display: block` (full width, stack vertically), `inline` (flow in text, ignore width/height), or
`inline-block`; `display: flex` and `display: grid` change how their *children* are laid out.

### Units that make sense

`px` is fixed. `rem` is relative to the root font size (usually 16px) — use it for spacing and type so
everything scales if the user enlarges text. `%` is relative to the parent. `vw/vh` relative to the
viewport (`dvh` handles mobile address bars). `fr` is a Grid fraction of free space. `ch` ≈ width of
"0", great for readable line lengths (`max-width: 65ch`).

### Flexbox: arranging things in one line

Flexbox lays children out along one axis (a row or a column) and shares space between them. Analogy:
people sitting on a bench — you can push them to one end, spread them out evenly, or let one person take
all the extra room.

```
display:flex; justify-content: space-between; align-items: center
[Logo]                [Menu] [Cart]       <- main axis (row) ->
```

**The engineer's version:** the container has a **main axis** (`flex-direction`) and a **cross axis**.
`justify-content` distributes along the main axis, `align-items` along the cross axis, `gap` adds space
between items. Each item has `flex: <grow> <shrink> <basis>`; `flex: 1` means "grow to share free space
equally". `flex-wrap: wrap` lets items flow onto new lines. A classic bug: long words or images refusing
to shrink — fix with `min-width: 0` on the flex item, because flex items default to `min-width: auto`.

### Grid: arranging things in rows AND columns

Grid is a 2-D layout: you define the tracks, then place items. Analogy: a chessboard or an egg tray.

```css
.menu { display: grid; grid-template-columns: repeat(auto-fill, minmax(16rem, 1fr)); gap: 1.5rem; }
```

That one line says: "make as many columns as fit, each at least 16rem, share leftover space equally" —
a responsive card grid with **no media queries**. **The engineer's version:** `grid-template-columns/rows`
define tracks; `fr` divides free space; `minmax()` sets bounds; `auto-fill` vs `auto-fit` differ in
whether empty tracks are kept; `grid-template-areas` lets you name regions (`"header header" "side
main"`). Use Grid for page/section layout and card grids; Flexbox for a row of things inside a card.

### Modern CSS worth knowing in 2026

- **Custom properties** (`--brand: #7c2d12;` then `color: var(--brand)`) — themes and dark mode.
- **Nesting** — `.card { & h3 { … } }` works natively in all current browsers.
- **`:has()`** — the "parent selector": `.card:has(.badge-veg)` styles a card that contains a veg badge.
- **Container queries** (`@container`) — a card adapts to *its own* width, not the screen's.
- **`clamp()`** — `font-size: clamp(1.5rem, 4vw, 3rem)` for fluid type.

## Live example: build it with me

We build "Chai & Chapter", a cafe menu with a sticky header, category filter chips and a card grid. Then
a small Python script generates the cards from data, so the owner edits a JSON file, not HTML.

`index.html`:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Menu — Chai & Chapter, Pune</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <header class="site-header">
    <h1 class="logo">Chai &amp; Chapter</h1>
    <nav class="chips" aria-label="Menu categories">
      <a href="#chai">Chai</a><a href="#snacks">Snacks</a><a href="#meals">Meals</a>
    </nav>
  </header>
  <main>
    <section id="snacks" aria-labelledby="snacks-title">
      <h2 id="snacks-title">Snacks</h2>
      <div class="menu">
        <article class="card">
          <img src="https://picsum.photos/seed/vadapav/600/400" alt="Vada pav with green chutney" width="600" height="400">
          <div class="card-body">
            <div class="card-title">
              <h3>Vada Pav</h3><span class="badge veg">Veg</span>
            </div>
            <p>Spiced potato fritter in a soft pav, with dry garlic chutney.</p>
            <p class="price">₹40</p>
          </div>
        </article>
        <!-- more cards ... (generated by build_menu.py below) -->
      </div>
    </section>
  </main>
</body>
</html>
```

`style.css` — read every comment:

```css
/* 1. Sensible defaults */
*, *::before, *::after { box-sizing: border-box; }     /* width includes padding + border */
:root {
  --brand: #7c2d12;            /* custom properties: change the theme in one place */
  --bg: #fffbf5;
  --card: #ffffff;
  --radius: 12px;
  --space: 1rem;
}
body { margin: 0; font-family: system-ui, sans-serif; background: var(--bg); color: #1f2937; line-height: 1.5; }
img { max-width: 100%; height: auto; display: block; }  /* images never overflow, no inline gap */

/* 2. Sticky header: Flexbox in one row */
.site-header {
  position: sticky; top: 0; z-index: 10;
  display: flex; flex-wrap: wrap;                        /* wrap chips under logo on small screens */
  justify-content: space-between; align-items: center;
  gap: var(--space);
  padding: var(--space) calc(var(--space) * 1.5);
  background: var(--brand); color: white;
}
.logo { margin: 0; font-size: clamp(1.25rem, 3vw, 1.75rem); }
.chips { display: flex; gap: .5rem; }
.chips a {
  color: white; text-decoration: none;
  padding: .35rem .9rem; border: 1px solid rgb(255 255 255 / .5); border-radius: 999px;
}
.chips a:hover, .chips a:focus-visible { background: rgb(255 255 255 / .15); }

main { max-width: 72rem; margin: 0 auto; padding: var(--space); }

/* 3. The card grid: responsive with zero media queries */
.menu {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(16rem, 1fr));
  gap: 1.5rem;
}

/* 4. The card: a vertical flex column so the price sits at the bottom */
.card {
  display: flex; flex-direction: column;
  background: var(--card); border-radius: var(--radius); overflow: hidden;   /* clip image corners */
  box-shadow: 0 1px 3px rgb(0 0 0 / .1);
  transition: transform .15s ease, box-shadow .15s ease;
}
.card:hover { transform: translateY(-3px); box-shadow: 0 8px 20px rgb(0 0 0 / .12); }
.card img { aspect-ratio: 3 / 2; object-fit: cover; }                    /* same shape, no stretching */
.card-body { display: flex; flex-direction: column; flex: 1; padding: var(--space); }
.card-title { display: flex; justify-content: space-between; align-items: baseline; gap: .5rem; }
.card-title h3 { margin: 0; min-width: 0; }                             /* allow long names to wrap */
.price { margin-top: auto; font-weight: 700; font-size: 1.15rem; color: var(--brand); }  /* push to bottom */

.badge { font-size: .75rem; padding: .1rem .5rem; border-radius: 4px; border: 1px solid; }
.badge.veg { color: #15803d; }
.badge.nonveg { color: #b91c1c; }

/* 5. :has() — highlight bestseller cards without extra classes on the card */
.card:has(.badge.best) { outline: 2px solid gold; }
```

Python side quest — `build_menu.py` generates cards from `menu.json` so the owner never touches HTML:

```python
"""Generate menu cards from menu.json and inject them into index.html."""

import json
from html import escape            # ALWAYS escape text you put into HTML
from pathlib import Path

CARD = """      <article class="card">
        <img src="{img}" alt="{alt}" width="600" height="400" loading="lazy">
        <div class="card-body">
          <div class="card-title"><h3>{name}</h3><span class="badge {kind}">{label}</span></div>
          <p>{desc}</p>
          <p class="price">₹{price}</p>
        </div>
      </article>"""


def render(dish: dict) -> str:
    veg = dish["veg"]
    return CARD.format(
        img=escape(dish["img"]), alt=escape(dish["name"]), name=escape(dish["name"]),
        desc=escape(dish["desc"]), price=int(dish["price"]),
        kind="veg" if veg else "nonveg", label="Veg" if veg else "Non-veg",
    )


def main() -> None:
    dishes = json.loads(Path("menu.json").read_text(encoding="utf-8"))
    by_section: dict[str, list[str]] = {}
    for dish in dishes:
        by_section.setdefault(dish["section"], []).append(render(dish))
    sections = "\n".join(
        f'    <section id="{s.lower()}"><h2>{escape(s)}</h2>\n    <div class="menu">\n'
        + "\n".join(cards) + "\n    </div></section>"
        for s, cards in by_section.items()
    )
    page = Path("template.html").read_text(encoding="utf-8").replace("<!-- MENU -->", sections)
    Path("index.html").write_text(page, encoding="utf-8")
    print(f"Wrote index.html with {len(dishes)} dishes in {len(by_section)} sections")


if __name__ == "__main__":
    main()
```

`menu.json` looks like `[{"section": "Snacks", "name": "Vada Pav", "desc": "...", "price": 40, "veg":
true, "img": "https://picsum.photos/seed/vadapav/600/400"}, ...]`. Copy `index.html` to `template.html`,
replace the `<main>` contents with `<!-- MENU -->`, then:

```bash
python3 build_menu.py         # Wrote index.html with 12 dishes in 3 sections
python3 -m http.server 8080   # open http://localhost:8080
```

Why `escape()`? If a dish is called `Fish <script>alert(1)</script>`, unescaped it would *run code* in
every visitor's browser. That is XSS — you will meet it properly on Day 25.

## Today's challenge

**Problem statement:** a small cafe near your college prints menus that go out of date every time a
price changes; customers ask "is this veg?" for every item. The owner wants a QR code on each table
linking to a menu page that looks good on any phone and that he can update by editing one file.

**Must have:**
- At least 3 sections and 12 dishes, each card with image, name, veg/non-veg badge, description, price.
- Card grid with Grid `auto-fill/minmax` — 1 column on phones, 3–4 on laptops, no media queries.
- Card internals with Flexbox; prices aligned at the bottom even when descriptions differ in length.
- Sticky header with category links that jump to sections.
- Theme colours in custom properties; `box-sizing: border-box` everywhere.
- Generated from `menu.json` by `build_menu.py`.

**Stretch goals:**
- "Bestseller" badge styled using `.card:has(.badge.best)`.
- `scroll-margin-top` on sections so the sticky header doesn't cover headings after jumping.
- Generate a QR code PNG of your live URL with the `qrcode` Python package.
- A print stylesheet (`@media print`) that prints a clean one-page menu without images.

## Step-by-step plan

1. Write the HTML for one card with real content. No CSS yet — check it reads sensibly unstyled.
2. Add the reset (`box-sizing`, `img` rules) and custom properties.
3. Style one card: flex column, image `aspect-ratio`, `margin-top: auto` on the price.
4. Put 4 copies in a `.menu` grid; resize the window from 320px to 1440px and watch columns change.
5. Build the sticky header with Flexbox and `flex-wrap`.
6. Move data into `menu.json`, write `build_menu.py`, regenerate.
7. Use DevTools (right-click → Inspect): the box-model diagram, the Flexbox/Grid overlay badges, and
   the Computed tab to see which rule won.
8. Commit, push, enable Pages, scan the QR code with your phone.

## Ship it: deploy + push to GitHub

```bash
mkdir cafe-menu && cd cafe-menu && git init
# add index.html, template.html, style.css, menu.json, build_menu.py, README.md
printf ".DS_Store\n__pycache__/\n" > .gitignore
git add -A && git commit -m "Cafe menu: grid of dish cards generated from menu.json"
gh repo create cafe-menu --public --source=. --remote=origin --push
gh api -X POST "repos/{owner}/{repo}/pages" -f "source[branch]=main" -f "source[path]=/"
```

Updating a price is now: edit `menu.json` → `python3 build_menu.py` → `git commit -am "Price update" &&
git push`. (On Day 10 you'll learn to make GitHub Actions run the build for you.)

**README must contain:** live link, phone + desktop screenshots, how to update the menu, and a short
"layout decisions" note (why Grid for the page, Flexbox inside cards).

## How professionals do it (going deeper)

- **Low specificity architecture.** Teams use one-class selectors (BEM like `.card__title`, CSS Modules,
  or utility classes like Tailwind) so any rule can be overridden predictably. `@layer reset, base,
  components, utilities;` makes the order explicit.
- **Design tokens.** Colours, spacing and radii live in variables (or a Tailwind theme), never as random
  hex codes in 40 files.
- **Layout shift (CLS).** Always give images `width`/`height` or `aspect-ratio` so the page does not jump
  while images load — Google measures this as a Core Web Vital.
- **Debugging method:** Inspect the element → check the Styles panel for crossed-out rules (lost the
  cascade) → check Computed → toggle the Grid/Flex overlay. "Why is there a horizontal scrollbar?" →
  in the console run `[...document.querySelectorAll('*')].filter(e => e.scrollWidth > innerWidth)`.
- **Common mistakes:** using `height` on text containers (content overflows — use `min-height`);
  fixed pixel widths on cards; forgetting `min-width: 0` on flex children with long text; using margins
  on children instead of `gap` on the parent.
- **Performance:** CSS is render-blocking. Keep it small, avoid huge `@import` chains, and lazy-load
  below-the-fold images with `loading="lazy"`.

## Check yourself

1. A card has `width: 300px; padding: 20px; border: 2px solid`. How wide is it with `content-box`, and with `border-box`?
<details><summary>Answer</summary>`content-box`: 300 + 40 + 4 = 344px. `border-box`: exactly 300px; the content area shrinks to 256px.</details>

2. `#menu p { color: red }` and `.card .desc { color: green }` both match a paragraph. Which colour wins, and why?
<details><summary>Answer</summary>Red. Specificity (1,0,1) beats (0,2,0) — one ID outranks any number of classes. This is why we avoid IDs for styling.</details>

3. Why does `repeat(auto-fill, minmax(16rem, 1fr))` give a responsive layout without media queries?
<details><summary>Answer</summary>The browser computes how many 16rem columns fit in the container, creates that many, and `1fr` stretches them to share leftover space. When the container shrinks, fewer columns fit, so cards wrap automatically.</details>

4. Three cards sit in a grid row; one has a longer description. How do you make all prices line up at the bottom?
<details><summary>Answer</summary>Grid items stretch to the row height by default. Make each card a flex column, let the body `flex: 1`, and give the price `margin-top: auto` so it absorbs the free space above it.</details>

5. What would happen if `build_menu.py` did not call `escape()` and the owner typed `Chai <b>Special</b>`?
<details><summary>Answer</summary>The text would be interpreted as HTML — "Special" would turn bold. Harmless here, but a `<script>` tag would execute in every visitor's browser (XSS). Escaping turns `<` into `&lt;` so it shows as text.</details>

6. Two blocks have `margin-bottom: 24px` and `margin-top: 16px`. What is the gap between them?
<details><summary>Answer</summary>24px — vertical margins between blocks collapse to the larger one. (This doesn't happen inside flex or grid containers, which is one reason `gap` is more predictable.)</details>

## Learn more

- [MDN: The box model](https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Styling_basics/Box_model)
- [MDN: Cascade, specificity and inheritance](https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Styling_basics/Handling_conflicts)
- [CSS-Tricks: A Complete Guide to Flexbox](https://css-tricks.com/snippets/css/a-guide-to-flexbox/)
- [CSS-Tricks: A Complete Guide to CSS Grid](https://css-tricks.com/snippets/css/complete-guide-grid/)
- [web.dev: Learn CSS](https://web.dev/learn/css)
- [Flexbox Froggy](https://flexboxfroggy.com/) and [Grid Garden](https://cssgridgarden.com/) (games for practice)
