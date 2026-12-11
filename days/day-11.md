# Day 11 — Modern JavaScript + how JS runs (event loop, promises)

> **Goal:** understand exactly how a JavaScript engine runs your code — call stack, task queue, microtasks — and write modern, module-based JS that uses that knowledge. · **Time:** ~5 hours · **You will ship:** a Pomodoro study timer + to-do list on Vercel

## Why this matters in the real world

Open the Swiggy or Zomato web app and watch the order tracker: a countdown ticks, the rider's dot moves, new messages arrive, and the page never freezes. All of that runs on **one thread**. JavaScript has no second worker sitting around by default; it juggles everything with an **event loop**. When engineers get this wrong you see the classic bugs: a timer that drifts by 40 seconds after an hour, a button that "does nothing" because a `for` loop is hogging the thread, a `console.log` that prints `undefined` because a promise had not resolved yet. Interviews love event-loop puzzles, but the real reason to learn it is that every performance and "why is this out of order?" bug in the browser and in Node.js comes back to it.

## Concepts, explained simply

### Modern syntax you will use every day

Think of modern JS (ES2015 onward, now yearly "ES2025", "ES2026"...) as the same language with better tools in the box.

- `const` / `let` instead of `var`: block-scoped, and `const` stops you reassigning by mistake.
- Arrow functions `(a, b) => a + b`: short, and they do **not** get their own `this`.
- Destructuring: `const { title, done } = task;` and `const [first, ...rest] = list;`
- Spread: `{ ...task, done: true }` makes a **new** object (very important for React later).
- Optional chaining and nullish coalescing: `user?.address?.city ?? "Unknown"`.
- Template literals: `` `${mins}:${secs}` ``.
- ES modules: `export function x() {}` and `import { x } from "./x.js"`.

**The engineer's version:** `let`/`const` live in a *lexical environment* created per block; they sit in the "temporal dead zone" until their declaration line runs, which is why using them early throws `ReferenceError` instead of quietly giving `undefined` like `var`. ES modules are *strict mode by default*, are evaluated once and cached, and their imports are *live bindings* (read-only views of the exporter's variable).

### Closures: functions that remember

Analogy: a tiffin box packed at home. Even after you leave home, you still have the food that was packed in it. A function created inside another function keeps access to the variables around it, even after the outer function has returned.

```js
function makeCounter() {
  let count = 0;                 // lives in makeCounter's scope
  return () => ++count;          // the arrow function "closes over" count
}
const next = makeCounter();
next(); next();                  // 1, 2 — count survived
```

**The engineer's version:** every function object holds a hidden reference (`[[Environment]]`) to the lexical environment where it was created. As long as the function is reachable, that environment cannot be garbage-collected. This is how private state, event handlers and React hooks all work — and also how memory leaks happen (a forgotten listener keeps a huge array alive).

### One thread, one call stack

Analogy: a single cashier at a kirana shop. She serves one customer at a time. If one customer argues for 10 minutes, the whole queue waits.

The **call stack** is the cashier's current work: every function call pushes a frame, every return pops one. While the stack is busy, *nothing else happens* — no clicks are handled, no screen repaints, no timer callbacks fire.

```js
const start = Date.now();
while (Date.now() - start < 3000) {}   // blocks the only thread for 3 s
console.log("done");                    // the page was frozen until here
```

### The event loop, task queue and microtask queue

The browser (or Node) has helpers outside JavaScript — timers, network, disk. When they finish, they don't interrupt you; they put a callback in a queue. The **event loop** is the rule for picking the next job:

```mermaid
flowchart LR
    A[Run one task to completion<br/>script, click handler, setTimeout cb] --> B{Call stack empty?}
    B -- yes --> C[Drain ALL microtasks<br/>promise .then, await continuations, queueMicrotask]
    C --> D[Render if needed<br/>requestAnimationFrame, style, layout, paint]
    D --> A
```

1. Take **one** task (macrotask) from a task queue and run it until the stack is empty.
2. Run **every** microtask, including microtasks added by microtasks.
3. Maybe render a frame (about every 16.7 ms on a 60 Hz screen).
4. Repeat.

Analogy: the cashier finishes one customer (task). Before calling the next customer, she handles every "quick question" (microtask) people at the counter have — even new ones that pop up. Only then does she look up at the queue again.

**The engineer's version:** promise reactions are *jobs* in the microtask queue (the spec calls them `PromiseJobs`). `await x` is roughly `Promise.resolve(x).then(continueRestOfFunction)`, so the code after an `await` always runs as a microtask, never synchronously. `setTimeout(fn, 0)` is a task with a *minimum* delay (browsers clamp nested timers to ≥4 ms, and background tabs may throttle timers to once per second or slower). A microtask that keeps queueing microtasks starves rendering forever — the page freezes even though "everything is async".

### Promises and async/await

A promise is a receipt for a value that will exist later: *pending* → *fulfilled* or *rejected*, and it settles exactly once.

```js
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function brew() {
  console.log("boiling...");
  await wait(1000);             // function pauses here, thread is FREE
  return "chai ready";
}
brew().then(console.log);
```

Useful combinators: `Promise.all` (all must succeed, fails fast), `Promise.allSettled` (wait for all, never rejects), `Promise.race` (first to settle), `Promise.any` (first to succeed). Always handle rejections: an unhandled rejection crashes a Node process by default.

### Why timers drift (and how to fix it)

`setInterval(tick, 1000)` does **not** mean "exactly every second". It means "queue `tick` roughly every second, if the thread is free". Each delay adds up. Over a 25-minute Pomodoro you can be off by seconds; in a background tab, by minutes. The fix: never *count* ticks. Store the **end time** and on each tick compute `remaining = endTime - Date.now()`. The display may update late, but it is never *wrong*.

### Python comparison: asyncio is the same idea

Python's `asyncio` is also a single-threaded event loop. `await asyncio.sleep(1)` hands control back to the loop exactly like `await wait(1000)`. The big difference: in the browser the loop is always running; in Python you start it with `asyncio.run(main())`.

## Live example: build it with me

First, predict-the-output. Save as `order.js` and run with `node order.js` (Node 22+).

```js
// order.js — which line prints first?
console.log("1 sync start");

setTimeout(() => console.log("6 timeout (task)"), 0);   // goes to the TASK queue

Promise.resolve()
  .then(() => console.log("3 microtask A"))               // MICROTASK queue
  .then(() => console.log("5 microtask C (chained)"));   // queued only after A runs

queueMicrotask(() => console.log("4 microtask B"));

(async () => {
  console.log("2 inside async fn, before await");         // runs synchronously!
  await null;                                              // rest becomes a microtask
  console.log("4.5 after await");
})();

console.log("2.5 sync end");
```

Expected output:

```
1 sync start
2 inside async fn, before await
2.5 sync end
3 microtask A
4 microtask B
4.5 after await
5 microtask C (chained)
6 timeout (task)
```

The timeout with delay `0` comes **last**: all synchronous code, then every microtask, then the next task.

Now the real app. Project layout:

```
pomodoro/
├── index.html
├── main.js        # wires DOM to logic
├── timer.js       # drift-free timer (no DOM inside → testable on Day 14)
└── todos.js       # to-do state + localStorage
```

`timer.js`:

```js
// timer.js — a countdown that never drifts because it computes from an end time.
export function createTimer({ durationMs, onTick, onDone, now = () => Date.now() }) {
  let endAt = null;          // timestamp when the session ends (null = not running)
  let remaining = durationMs;
  let handle = null;

  function tick() {
    remaining = Math.max(0, endAt - now());   // truth comes from the clock, not from counting
    onTick(remaining);
    if (remaining === 0) {
      stop();
      onDone();
    }
  }

  function start() {
    if (handle) return;                        // already running: ignore double clicks
    endAt = now() + remaining;                 // resume from what was left
    tick();                                    // update UI immediately
    handle = setInterval(tick, 250);           // 4x/second keeps display smooth even if late
  }

  function stop() {                            // pause keeps `remaining`
    clearInterval(handle);
    handle = null;
  }

  function reset(newDurationMs = durationMs) {
    stop();
    remaining = newDurationMs;
    onTick(remaining);
  }

  return { start, stop, reset, isRunning: () => handle !== null };
}

export function format(ms) {
  const total = Math.ceil(ms / 1000);                     // 24:59.2 shows as 25:00 → ceil
  const m = String(Math.floor(total / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}
```

`todos.js`:

```js
// todos.js — immutable updates + persistence. Pure functions are easy to test.
const KEY = "pomodoro.todos.v1";              // version the key so you can migrate later

export function load(storage = localStorage) {
  try {
    return JSON.parse(storage.getItem(KEY)) ?? [];
  } catch {
    return [];                                 // corrupted JSON should not crash the app
  }
}

export const save = (todos, storage = localStorage) =>
  storage.setItem(KEY, JSON.stringify(todos));

export const add = (todos, title) =>
  title.trim()
    ? [...todos, { id: crypto.randomUUID(), title: title.trim(), done: false, pomodoros: 0 }]
    : todos;

export const toggle = (todos, id) =>
  todos.map((t) => (t.id === id ? { ...t, done: !t.done } : t));

export const credit = (todos, id) =>          // +1 pomodoro to the active task
  todos.map((t) => (t.id === id ? { ...t, pomodoros: t.pomodoros + 1 } : t));

export const remove = (todos, id) => todos.filter((t) => t.id !== id);
```

`index.html`:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Pomodoro + To-do</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 2rem auto; padding: 0 1rem; }
    #clock { font-size: 4rem; font-variant-numeric: tabular-nums; text-align: center; }
    li.done span { text-decoration: line-through; opacity: .6; }
    li.active { outline: 2px solid tomato; }
  </style>
</head>
<body>
  <h1>Study timer</h1>
  <p id="clock" aria-live="polite">25:00</p>
  <p>
    <button id="start">Start</button>
    <button id="pause">Pause</button>
    <button id="reset">Reset</button>
    <label><input type="radio" name="mode" value="25" checked /> Focus 25</label>
    <label><input type="radio" name="mode" value="5" /> Break 5</label>
  </p>
  <form id="new-todo">
    <label for="title">New task</label>
    <input id="title" required placeholder="Revise DBMS unit 3" />
    <button>Add</button>
  </form>
  <ul id="list"></ul>
  <script type="module" src="./main.js"></script>
</body>
</html>
```

`main.js`:

```js
// main.js — the only file that touches the DOM.
import { createTimer, format } from "./timer.js";
import * as T from "./todos.js";

const $ = (sel) => document.querySelector(sel);
let todos = T.load();
let activeId = todos.find((t) => !t.done)?.id ?? null;
let minutes = 25;

const timer = createTimer({
  durationMs: minutes * 60_000,
  onTick: (ms) => {
    $("#clock").textContent = format(ms);
    document.title = `${format(ms)} · Pomodoro`;     // visible even in another tab
  },
  onDone: () => {
    if (minutes === 25 && activeId) setTodos(T.credit(todos, activeId));
    alert(minutes === 25 ? "Focus done. Take a break!" : "Break over. Back to work!");
  },
});

function setTodos(next) {          // single place where state changes → save → render
  todos = next;
  T.save(todos);
  render();
}

function render() {
  const list = $("#list");
  list.replaceChildren(...todos.map((t) => {
    const li = document.createElement("li");
    li.className = `${t.done ? "done" : ""} ${t.id === activeId ? "active" : ""}`;
    li.innerHTML = `<input type="checkbox" ${t.done ? "checked" : ""} aria-label="done">
      <span></span> <small>🍅×${t.pomodoros}</small>
      <button data-act="focus">Focus</button> <button data-act="del">Delete</button>`;
    li.querySelector("span").textContent = t.title;     // textContent = no HTML injection
    li.dataset.id = t.id;
    return li;
  }));
}

// Event delegation: ONE listener on the list handles every row, even future rows.
$("#list").addEventListener("click", (e) => {
  const id = e.target.closest("li")?.dataset.id;
  if (!id) return;
  if (e.target.type === "checkbox") setTodos(T.toggle(todos, id));
  if (e.target.dataset.act === "del") setTodos(T.remove(todos, id));
  if (e.target.dataset.act === "focus") { activeId = id; render(); }
});

$("#new-todo").addEventListener("submit", (e) => {
  e.preventDefault();
  setTodos(T.add(todos, $("#title").value));
  $("#title").value = "";
});

$("#start").onclick = () => timer.start();
$("#pause").onclick = () => timer.stop();
$("#reset").onclick = () => timer.reset();
document.querySelectorAll("input[name=mode]").forEach((r) =>
  r.addEventListener("change", () => { minutes = Number(r.value); timer.reset(minutes * 60_000); }));

render();
```

Run it. ES modules do not load from `file://`, so serve the folder:

```bash
cd pomodoro
python3 -m http.server 5173      # or: npx serve .
# open http://localhost:5173
```

Test the drift fix: start the timer, switch to another tab for 2 minutes, come back. The clock should show exactly 2 minutes less.

### Python side quest: the same event loop in asyncio

```python
# order.py — run with: uv run order.py  (or python3 order.py)
import asyncio

async def worker(name: str, delay: float) -> str:
    print(f"{name} started")
    await asyncio.sleep(delay)        # yields to the loop, like `await wait(ms)` in JS
    print(f"{name} finished after {delay}s")
    return name

async def main() -> None:
    # gather ≈ Promise.all: run concurrently, total time ≈ the slowest one (2s), not 3.5s
    results = await asyncio.gather(worker("tea", 2), worker("toast", 1), worker("egg", 0.5))
    print("all done:", results)        # order of results matches order of arguments

asyncio.run(main())                    # starts the event loop; JS browsers do this for you
```

## Today's challenge

**Problem statement:** Engineering students preparing for semester exams waste time on their phones between topics. Generic Pomodoro apps are full of ads and lose your task list. Build a clean, offline-friendly Pomodoro timer joined to a to-do list, where each finished 25-minute session credits a tomato to the task you were focusing on.

**Must have:**
- Drift-free countdown computed from an end timestamp (test it with a background tab).
- Focus/Break modes, start / pause / reset; time shown in the tab title.
- To-dos: add, complete, delete, choose the active task; persisted in `localStorage`.
- Code split into ES modules; DOM touched only in `main.js`.
- No `innerHTML` with user text (use `textContent`).

**Stretch goals:**
- Auto-switch Focus → Break → Focus and a "long break" after 4 sessions.
- Browser notification via the Notifications API (ask permission on click, not on load).
- Use a Web Worker or `AbortController` to clean up listeners; show today's total focus minutes.
- Keyboard shortcuts: Space to start/pause, `N` to focus the new-task box.

## Step-by-step plan

1. Create the folder and the four files above; run `order.js` first and explain each line of output to yourself.
2. Write `timer.js`; in the browser console run `createTimer({durationMs: 5000, onTick: console.log, onDone: () => console.log("done")}).start()`.
3. Write `todos.js`; try `add([], "x")` in the console via `import("./todos.js")`.
4. Write `index.html` and `main.js`; serve with `python3 -m http.server`.
5. Do the background-tab drift test; then try a version with `let seconds = 1500; setInterval(() => seconds--, 1000)` and compare after 5 minutes in a background tab.
6. Refresh the page and confirm tasks survive. Put bad JSON into localStorage from DevTools and confirm the app still loads.
7. Add one stretch goal, commit, deploy.

## Ship it: deploy + push to GitHub

```bash
cd pomodoro
git init && git add . && git commit -m "Pomodoro timer + to-do"
gh repo create pomodoro-todo --public --source=. --push
npm i -g vercel          # once
vercel                   # preview deploy; accept defaults (no build step, output = .)
vercel --prod            # production URL
```

Or import the repo on vercel.com → New Project; every push to `main` redeploys. No secrets are needed today. README must contain: live URL, screenshot, a short "How the timer avoids drift" paragraph, and the event-loop diagram above in your own words.

## How professionals do it (going deeper)

- **Long tasks kill responsiveness.** Chrome flags any task over 50 ms as a "long task" and Google's INP metric (Interaction to Next Paint) measures how fast the page responds. Break heavy loops into chunks with `await scheduler.yield()` (where supported) or `setTimeout`, or move them to a Web Worker.
- **`requestAnimationFrame` for animation, timers for logic.** rAF runs right before paint and pauses in hidden tabs — perfect for smooth progress rings, wrong for timekeeping.
- **Error handling with async:** wrap `await` in `try/catch`, and add `window.addEventListener("unhandledrejection", ...)` to report forgotten rejections to your error tracker (Sentry on Day 34).
- **Cancellation:** `AbortController` cancels `fetch` and can remove many listeners at once (`addEventListener(type, fn, { signal })`).
- **Node.js event loop** has extra phases (timers, poll, check) and `process.nextTick`, which runs even before promise microtasks. Do not mix `nextTick` tricks into app code.
- **Common mistakes:** `forEach` with an `async` callback does not wait (use `for...of` with `await` or `Promise.all(list.map(...))`); forgetting `return` inside `.then`; comparing floats of milliseconds for equality; storing `Date` objects in JSON (they come back as strings).
- **Debugging:** DevTools → Performance panel shows tasks, microtasks and long tasks as coloured blocks; the Sources panel can pause on caught/uncaught exceptions including promise rejections.

## Check yourself

1. Why does `setTimeout(fn, 0)` run after a `Promise.resolve().then(fn2)` created later in the same script?
<details><summary>Answer</summary>The timeout callback is a task; the `.then` callback is a microtask. After the current task (the script) finishes, the engine drains all microtasks before taking the next task, so `fn2` runs first regardless of creation order.</details>

2. What would happen if a microtask kept scheduling another microtask forever?
<details><summary>Answer</summary>The microtask queue never empties, so the loop never reaches the render step or the next task. The page freezes completely — no paint, no clicks — even though no single function runs "forever".</details>

3. Your countdown uses `seconds--` inside `setInterval(..., 1000)`. Why is it wrong after the tab has been in the background?
<details><summary>Answer</summary>Background tabs throttle timers, so fewer callbacks run than seconds pass. Counting callbacks undercounts elapsed time. Computing `endAt - Date.now()` always reflects real time.</details>

4. In `async function f() { console.log("a"); await null; console.log("b"); }` — is `"a"` logged synchronously when `f()` is called?
<details><summary>Answer</summary>Yes. An async function runs synchronously until its first `await`. Only the code after the `await` is deferred as a microtask.</details>

5. Why does `todos.forEach(async (t) => await saveToServer(t))` followed by `console.log("all saved")` lie?
<details><summary>Answer</summary>`forEach` ignores the promises the callback returns, so it finishes immediately and the log runs before any save completes. Use `await Promise.all(todos.map(saveToServer))` or a `for...of` loop with `await`.</details>

6. What is a closure, and how could one cause a memory leak?
<details><summary>Answer</summary>A function plus the scope it was created in. If an event listener closes over a large array and the listener is never removed, the array can never be garbage-collected.</details>

7. Why is `li.querySelector("span").textContent = t.title` safer than putting `t.title` inside `innerHTML`?
<details><summary>Answer</summary>`textContent` treats the string as plain text. With `innerHTML`, a title like `<img src=x onerror=alert(1)>` would be parsed as HTML and run script (XSS).</details>

## Learn more

- [MDN — JavaScript execution model (event loop, jobs, agents)](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Execution_model)
- [MDN — Using promises](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Using_promises)
- [javascript.info — Event loop: microtasks and macrotasks](https://javascript.info/event-loop)
- [web.dev — Optimize long tasks](https://web.dev/articles/optimize-long-tasks)
- [Python docs — asyncio](https://docs.python.org/3/library/asyncio.html)
