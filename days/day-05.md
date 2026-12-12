# Day 5 — JavaScript fundamentals + the DOM

> **Goal:** think in JavaScript values, functions and events, and make a page react to the user by changing the DOM. · **Time:** ~5 hours · **You will ship:** a restaurant bill splitter, on GitHub Pages

## Why this matters in the real world

Splitwise, GPay's "split bill", Zomato's group order — all of them are the same core idea: read inputs,
compute, render the result, repeat on every change. JavaScript is the only language every browser runs,
and the DOM is how it touches the page. React (Day 15) is "just" a smarter way to do what you will do by
hand today — so doing it by hand once is how you understand what React saves you from.

Money is also where small bugs cost real rupees. You will meet floating-point errors today and learn the
fix banks and payment companies like Razorpay use: store money as integers in the smallest unit (paise).

## Concepts, explained simply

### Values and types

JavaScript has a few primitive types: `number` (one type for integers and decimals), `string`,
`boolean`, `null` (deliberately empty), `undefined` (never set), `bigint`, `symbol`. Everything else is
an **object** — including arrays and functions.

**The engineer's version:** `number` is an IEEE-754 64-bit float. That means `0.1 + 0.2 === 0.3` is
`false` (it's `0.30000000000000004`) because 0.1 has no exact binary representation — same as 1/3 has
no exact decimal one. Integers are exact up to `Number.MAX_SAFE_INTEGER` (≈9×10¹⁵). So we compute
money in **paise as integers** and only divide by 100 when displaying.

### `const`, `let`, and no `var`

`const` = this name will always point to the same value (the object it points to can still change
inside). `let` = this name may be reassigned. Both are **block-scoped** (live only inside `{ }`). Old
`var` is function-scoped and hoisted in confusing ways; don't use it. Default to `const`.

### Equality and truthiness

`===` compares value *and* type; `==` converts types first (`"0" == 0` is `true`, `"" == 0` is `true`).
Always use `===`. "Falsy" values — `false, 0, "", null, undefined, NaN` — act like false in `if`.
Classic bug: `if (amount)` treats a legitimate `0` as "missing". Use `amount === undefined` or
`Number.isFinite(amount)` when 0 is valid.

### Functions are values

A function is a reusable recipe. Analogy: the recipe card for chai — give it milk, sugar, tea leaves
(arguments), and it gives back chai (return value). In JS you can store recipes in variables and pass
them to other functions:

```js
const prices = [240, 180, 99];
const total = prices.reduce((sum, p) => sum + p, 0);   // arrow function passed as an argument
const expensive = prices.filter((p) => p > 100);        // [240, 180]
const withGst = prices.map((p) => p * 1.05);            // a new array; prices is unchanged
```

**The engineer's version:** functions are first-class objects; closures capture variables from the
scope where they were defined. `map/filter/reduce` return new values instead of mutating — a habit
that makes code easier to reason about and is the foundation of how React state works.

### Objects and arrays are shared by reference

```js
const a = { name: "Riya", paid: 0 };
const b = a;          // b is the SAME object, not a copy
b.paid = 200;
console.log(a.paid);  // 200 — surprise!
const c = { ...a, paid: 300 };   // spread: a shallow copy with one field changed
```

### The DOM: the page as a tree you can edit

The browser turns HTML into a tree of objects. JS can find nodes, read them, change them, and listen
for events. Analogy: the HTML is the blueprint; the DOM is the actual building; JS is the electrician
who can rewire it while people are inside.

```mermaid
flowchart LR
  U[User types in input] --> E[input event fires]
  E --> R[read values from the form]
  R --> C[compute: pure function]
  C --> D[render: update DOM text]
  D --> U
```

**The engineer's version:**
- Find: `document.querySelector(".total")`, `querySelectorAll("li")`.
- Change: `el.textContent = "..."` (safe — treats input as text), `el.classList.toggle("hidden")`,
  `el.hidden = true`, `el.append(child)`. Avoid `innerHTML` with user data (XSS).
- Listen: `el.addEventListener("input", handler)`. Events **bubble** up the tree, so one listener on a
  parent can handle clicks on many children (**event delegation**) — even children added later.
- Each DOM change can trigger layout/paint; batch updates and don't read layout (`offsetHeight`) in a loop
  right after writing.

### Separate logic from the DOM

The most important design idea of the day: keep **pure functions** (inputs → outputs, no DOM) separate
from **rendering** (put outputs on screen). Pure functions are easy to test (Day 14), reuse in Node, and
even port to Python — which we'll do.

## Live example: build it with me

Three files in a folder `bill-splitter/`: `index.html`, `split.js` (pure logic), `app.js` (DOM).

`split.js` — no DOM here, so it also runs in Node:

```js
// All money is integer paise. 1 rupee = 100 paise. Never store rupees as floats.
export function toPaise(rupees) {
  return Math.round(Number(rupees) * 100);   // "180.5" -> 18050
}

export function formatINR(paise) {
  // Intl handles the Indian digit grouping: 1,23,456.00
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }).format(paise / 100);
}

export function splitBill({ itemsPaise, gstPercent, servicePercent, tipPaise, people }) {
  if (!Number.isInteger(people) || people < 1) {
    throw new RangeError("people must be a whole number ≥ 1");
  }
  const subtotal = itemsPaise.reduce((sum, p) => sum + p, 0);
  const service = Math.round((subtotal * servicePercent) / 100);
  const gst = Math.round(((subtotal + service) * gstPercent) / 100);  // GST applies on service charge too
  const total = subtotal + service + gst + tipPaise;

  // Fair split: everyone pays floor(total/people); the leftover paise go one each to the first few.
  const base = Math.floor(total / people);
  const remainder = total - base * people;              // always < people
  const shares = Array.from({ length: people }, (_, i) => base + (i < remainder ? 1 : 0));
  return { subtotal, service, gst, tip: tipPaise, total, shares };
}
```

Quick check in Node before touching the browser (save as `try.mjs`):

```js
import { splitBill, toPaise, formatINR } from "./split.js";
const r = splitBill({ itemsPaise: [toPaise(240), toPaise(180.5), toPaise(99)],
                      gstPercent: 5, servicePercent: 10, tipPaise: toPaise(50), people: 3 });
console.log(r.shares.map(formatINR), formatINR(r.total));
console.log(0.1 + 0.2);   // why we use paise
```

```bash
node try.mjs
# [ '₹216.68', '₹216.67', '₹216.67' ] ₹650.02
# 0.30000000000000004
```

The shares add up to exactly ₹650.02. With floats and `total / 3` you'd get ₹216.67 × 3 = ₹650.01 —
one paisa vanishes. Multiply that by a million transactions and you understand why payment companies
are strict about this.

`index.html`:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Bill Splitter</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 2rem auto; padding: 0 1rem; }
    label { display: block; margin-top: .75rem; font-weight: 600; }
    input { font: inherit; padding: .4rem; width: 100%; box-sizing: border-box; }
    .row { display: flex; gap: .5rem; margin-top: .5rem; }
    .row input:first-child { flex: 2; } .row input { flex: 1; }
    .error { color: #b91c1c; min-height: 1.5em; }
    output { display: block; font-size: 1.5rem; font-weight: 700; margin-top: 1rem; }
  </style>
</head>
<body>
  <h1>Bill Splitter</h1>
  <form id="bill" novalidate>
    <fieldset>
      <legend>Items</legend>
      <div id="items"></div>
      <button type="button" id="add-item">+ Add item</button>
    </fieldset>
    <label for="gst">GST %</label>
    <input id="gst" type="number" min="0" step="0.5" value="5" inputmode="decimal">
    <label for="service">Service charge % (optional — must be voluntary in India)</label>
    <input id="service" type="number" min="0" value="0" inputmode="decimal">
    <label for="tip">Tip (₹)</label>
    <input id="tip" type="number" min="0" value="0" inputmode="decimal">
    <label for="people">People</label>
    <input id="people" type="number" min="1" step="1" value="2" inputmode="numeric">
  </form>
  <p class="error" id="error" role="alert"></p>
  <section aria-live="polite">   <!-- screen readers announce changes here -->
    <p id="breakdown"></p>
    <output id="each"></output>
    <ul id="shares"></ul>
  </section>
  <script type="module" src="app.js"></script>
</body>
</html>
```

`app.js` — reading the DOM, calling the pure function, rendering:

```js
import { splitBill, toPaise, formatINR } from "./split.js";

const $ = (sel) => document.querySelector(sel);       // tiny helper
const form = $("#bill");
const itemsBox = $("#items");

function addItemRow(name = "", price = "") {
  const row = document.createElement("div");
  row.className = "row";
  // createElement + properties instead of innerHTML: user text can never become HTML
  const nameInput = Object.assign(document.createElement("input"), {
    placeholder: "Item", value: name, ariaLabel: "Item name",
  });
  const priceInput = Object.assign(document.createElement("input"), {
    type: "number", min: "0", step: "0.01", placeholder: "₹", value: price,
    ariaLabel: "Item price", className: "price",
  });
  const remove = Object.assign(document.createElement("button"), {
    type: "button", textContent: "✕", className: "remove", ariaLabel: "Remove item",
  });
  row.append(nameInput, priceInput, remove);
  itemsBox.append(row);
}

function readForm() {
  const prices = [...itemsBox.querySelectorAll(".price")]
    .map((input) => input.value.trim())
    .filter((v) => v !== "");                          // ignore empty rows
  const numbers = prices.map(Number);
  if (numbers.some((n) => !Number.isFinite(n) || n < 0)) throw new Error("Prices must be positive numbers");
  return {
    itemsPaise: numbers.map(toPaise),
    gstPercent: Number($("#gst").value) || 0,
    servicePercent: Number($("#service").value) || 0,
    tipPaise: toPaise($("#tip").value || 0),
    people: Number($("#people").value),
  };
}

function render() {
  try {
    const r = splitBill(readForm());
    $("#error").textContent = "";
    $("#breakdown").textContent =
      `Subtotal ${formatINR(r.subtotal)} + service ${formatINR(r.service)} + GST ${formatINR(r.gst)} + tip ${formatINR(r.tip)} = ${formatINR(r.total)}`;
    $("#each").textContent = `${formatINR(r.shares.at(-1))} each`;
    $("#shares").replaceChildren(
      ...r.shares.map((paise, i) => Object.assign(document.createElement("li"), {
        textContent: `Person ${i + 1}: ${formatINR(paise)}`,
      })),
    );
  } catch (err) {
    $("#error").textContent = err.message;            // show the problem, don't crash silently
  }
}

// ONE listener on the form handles every input, including rows added later (event bubbling)
form.addEventListener("input", render);

// Event delegation for remove buttons
itemsBox.addEventListener("click", (event) => {
  if (event.target.matches(".remove")) {
    event.target.closest(".row").remove();
    render();
  }
});

$("#add-item").addEventListener("click", () => addItemRow());

addItemRow("Paneer tikka", "240");
addItemRow("Masala dosa", "180.50");
render();
```

ES modules don't load from `file://`, so serve the folder:

```bash
python3 -m http.server 8080      # open http://localhost:8080
```

### Python side quest — same logic, second language

`split.py` — proof that good logic is language-independent:

```python
def split_bill(items_paise: list[int], gst_percent: float, service_percent: float,
               tip_paise: int, people: int) -> dict:
    if people < 1:
        raise ValueError("people must be >= 1")
    subtotal = sum(items_paise)
    service = round(subtotal * service_percent / 100)
    gst = round((subtotal + service) * gst_percent / 100)
    total = subtotal + service + gst + tip_paise
    base, remainder = divmod(total, people)              # Python gives both at once
    shares = [base + (1 if i < remainder else 0) for i in range(people)]
    return {"total": total, "shares": shares}


print(split_bill([24000, 18050, 9900], 5, 10, 5000, 3))
# {'total': 65002, 'shares': [21668, 21667, 21667]}
```

Same answer. (Careful: Python's `round()` uses banker's rounding — `round(2.5) == 2` — while JS
`Math.round(2.5) === 3`. In real systems, pick one rule and write it down; Python's `decimal` module
lets you choose `ROUND_HALF_UP` explicitly, as you'll see on Day 8.)

## Today's challenge

**Problem statement:** after every group dinner someone does the maths on a phone calculator, forgets
the GST or the tip, and the "I'll pay you later" mess begins. Build a splitter that a group can use at
the table: add items, choose GST/service/tip, number of people, and see an exact per-person amount that
adds up to the bill to the paisa.

**Must have:**
- Add/remove items dynamically; totals update on every keystroke.
- All money in integer paise; shares always sum exactly to the total.
- Validation with friendly messages (negative prices, 0 people) — no `NaN` ever on screen.
- Logic in a pure module (`split.js`) that runs in Node; DOM code separate.
- No `innerHTML` with user input.

**Stretch goals:**
- "Uneven split": tick which people had each item (a drinks-only person shouldn't pay for starters).
- Share button that builds a WhatsApp message with `encodeURIComponent` and `https://wa.me/?text=...`.
- Generate a UPI payment link (`upi://pay?pa=...&am=...`) per person.
- Port the uneven split to Python too and compare outputs on 5 test bills.

## Step-by-step plan

1. Write `split.js` and test it in Node with 3–4 bills you work out by hand (include one with an awkward remainder).
2. Build the static HTML form; no JS yet.
3. Write `render()` with hard-coded inputs; then switch to reading the form.
4. Add the single `input` listener; then the add/remove item rows with delegation.
5. Break it on purpose: empty fields, letters, 0 people, 1,000 people. Fix each case.
6. Write `split.py` and confirm identical results.
7. Commit, push, enable Pages.

## Ship it: deploy + push to GitHub

```bash
cd bill-splitter
git init && printf ".DS_Store\n" > .gitignore
git add -A && git commit -m "Bill splitter: paise-exact split, live DOM updates"
gh repo create bill-splitter --public --source=. --remote=origin --push
gh api -X POST "repos/{owner}/{repo}/pages" -f "source[branch]=main" -f "source[path]=/"
```

Add the live link to your portfolio's project grid (Day 4) and redeploy it.

**README must contain:** live link, screenshot, "why paise" explanation with the `0.1 + 0.2` example,
and how to run the logic in Node and Python.

## How professionals do it (going deeper)

- **Money:** integers in the smallest unit (Stripe and Razorpay APIs take amounts in paise/cents), or a
  decimal type in the database (`NUMERIC` in Postgres). Never `float` for money. Decide the rounding
  rule and the "who gets the extra paisa" rule explicitly.
- **State → render.** We read state from the DOM each time — fine here. Bigger apps keep state in JS
  objects and render from it, so the DOM is never the source of truth. That is exactly React's model.
- **Debugging:** `console.log` is fine; better is a breakpoint — DevTools → Sources → click a line
  number, or write `debugger;` in code. Inspect variables at that moment, step line by line.
- **Common mistakes:** `input.value` is always a **string** (`"2" + 1 === "21"`); forgetting `type="button"`
  on non-submit buttons inside forms; adding a listener inside `render()` so it gets added again and
  again; comparing with `==`.
- **Linting:** ESLint catches unused variables, `==`, and accidental globals before you run anything.
  You'll add it to CI on Day 14.
- **Accessibility:** `aria-live="polite"` announces the result to screen-reader users as it updates;
  `role="alert"` makes errors heard immediately.

## Check yourself

1. Why does `Number("")` give `0` and why is that dangerous in a form?
<details><summary>Answer</summary>JS converts the empty string to 0. An empty "people" field would silently become 0 (or an empty price becomes a ₹0 item) instead of being reported as missing. Check for `""` explicitly before converting.</details>

2. What would `"5" + 1` and `"5" - 1` be, and why?
<details><summary>Answer</summary>`"51"` and `4`. `+` with a string concatenates; `-` only works on numbers, so JS converts `"5"` to 5. This is why you convert input values with `Number()` first.</details>

3. Why does the remove button still work for rows added after the page loaded?
<details><summary>Answer</summary>The listener is on the parent `#items` container (event delegation). Clicks on any child bubble up to it, and we check `event.target.matches(".remove")`, so new rows need no new listeners.</details>

4. A bill of ₹100 split among 3. What does each person pay in our algorithm, and why not ₹33.33 each?
<details><summary>Answer</summary>10000 paise / 3 = 3333 remainder 1, so shares are ₹33.34, ₹33.33, ₹33.33. Three × ₹33.33 = ₹99.99 — one paisa would be lost. Distributing the remainder keeps the sum exact.</details>

5. What would happen if you rendered item names with `li.innerHTML = name` and someone named an item `<img src=x onerror=alert(1)>`?
<details><summary>Answer</summary>The browser would parse it as HTML, create an image that fails to load, and run the `onerror` JavaScript — a cross-site scripting (XSS) bug. `textContent` treats it as plain text.</details>

6. `const shares = []; shares.push(10);` — why is this allowed when `shares` is `const`?
<details><summary>Answer</summary>`const` stops the *name* being reassigned to a different value; it doesn't freeze the array object. Mutating the array's contents is allowed. (`Object.freeze` makes it shallowly immutable.)</details>

## Learn more

- [MDN: JavaScript Guide](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide)
- [javascript.info: The Modern JavaScript Tutorial](https://javascript.info/)
- [MDN: Introduction to the DOM](https://developer.mozilla.org/en-US/docs/Web/API/Document_Object_Model/Introduction)
- [MDN: Event bubbling and delegation](https://developer.mozilla.org/en-US/docs/Learn_web_development/Core/Scripting/Event_bubbling)
- [MDN: Intl.NumberFormat](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/NumberFormat)
- [What Every Programmer Should Know About Floating-Point (floating-point-gui.de)](https://floating-point-gui.de/)
