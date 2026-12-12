# Day 6 — Async JavaScript, fetch, JSON, APIs

> **Goal:** understand why the web is asynchronous, use `fetch` + `async/await` correctly (errors, loading, cancellation), and build on a real public API. · **Time:** ~5 hours · **You will ship:** a weather app on the free Open-Meteo API (no key), on Vercel

## Why this matters in the real world

Almost every screen you use is "fetch data, then show it": Swiggy loading restaurants near you, Ola
showing nearby cabs, the IRCTC seat-availability check, a stock price ticker on Zerodha Kite. The hard
parts are never the happy path — they are the slow network in a train, the API that returns an error,
the user who types fast and fires ten requests, the response that arrives out of order. That's what
today is about.

## Concepts, explained simply

### Why "async" exists

JavaScript in the browser runs on **one main thread** — the same thread that paints the page and
responds to clicks. If it waited (blocked) for a 2-second network call, the whole page would freeze.

Analogy: a single waiter in a restaurant. A bad waiter takes your order, walks to the kitchen and
*stands there* until the food is ready, ignoring every other table. A good waiter hands the order to the
kitchen, serves other tables, and comes back when the kitchen rings the bell. JavaScript is the good
waiter: it starts the network request, keeps the page responsive, and runs your code when the response
"rings the bell".

**The engineer's version:** the browser performs I/O (network, timers) outside the JS thread. When the
I/O completes, a callback is queued; the **event loop** runs queued callbacks whenever the call stack
is empty. You'll go deep into the event loop, microtasks and macrotasks on Day 11.

```mermaid
sequenceDiagram
    participant JS as Your code (main thread)
    participant B as Browser network
    participant API as api.open-meteo.com
    JS->>B: fetch(url) — returns a Promise immediately
    Note over JS: keeps running, page stays responsive
    B->>API: GET /v1/forecast?...
    API-->>B: 200 + JSON
    B-->>JS: Promise resolves -> code after await continues
```

### Promises and async/await

A **Promise** is an IOU for a value that will exist later. It is *pending*, then either *fulfilled*
(with a value) or *rejected* (with an error). Analogy: the token you get at a busy dosa counter — not
the dosa, but a promise of one; later your number is called (fulfilled) or they run out of batter
(rejected).

```js
// Promise chain style
fetch(url).then((res) => res.json()).then((data) => show(data)).catch((err) => showError(err));

// async/await style — same thing, reads top to bottom
async function load() {
  try {
    const res = await fetch(url);      // pause THIS function, not the whole page
    const data = await res.json();
    show(data);
  } catch (err) {
    showError(err);
  }
}
```

**The engineer's version:** `await` only works inside `async` functions (or at the top level of
modules). An `async` function always returns a Promise. Independent requests should run in parallel
with `Promise.all([a(), b()])` (fails fast if any fails) or `Promise.allSettled` (wait for all, keep
each result). Awaiting them one by one inside a loop makes them sequential — a common performance bug.

### fetch, HTTP status and the gotcha everyone hits

`fetch` rejects **only on network failure** (offline, DNS error, CORS block). A `404` or `500` is a
*successful* fetch of an error response. You must check `res.ok` (status 200–299) yourself.

```js
const res = await fetch(url);
if (!res.ok) throw new Error(`HTTP ${res.status}`);   // without this, you'd try to show error JSON as weather
```

### JSON

JSON is the text format APIs use: objects `{}`, arrays `[]`, strings, numbers, `true/false`, `null`.
`res.json()` parses it into JS values; `JSON.stringify(value)` goes the other way. JSON has no dates
(they arrive as strings like `"2026-12-12T04:45"`), no `undefined`, no comments.

### APIs, query parameters and CORS

An **API** here means a URL that returns data instead of a page. Options go in the **query string**:
`/v1/forecast?latitude=18.52&longitude=73.86&current=temperature_2m`. Build URLs with `URL` and
`URLSearchParams` so spaces and special characters are encoded (`"New Delhi"` → `New+Delhi`).

**CORS** (Cross-Origin Resource Sharing): by default a page on `your-app.vercel.app` may not read
responses from another origin. The API server must opt in with a header like
`access-control-allow-origin: *`. Open-Meteo sends it, so browsers allow us. When you see a CORS error,
it is the *server's* configuration (or you need your own backend in the middle), not your `fetch` code.

### Races, cancellation and debouncing

If a user types "Pu", "Pun", "Pune", you fire three requests. They may come back in any order — the
answer for "Pu" could arrive last and overwrite "Pune". Two tools fix this:

- **Debounce:** wait until the user stops typing for ~300 ms before fetching.
- **AbortController:** cancel the previous request when a new one starts.

## Live example: build it with me

Folder `weather/` with `index.html`, `api.js` (pure data functions), `app.js` (UI). No build step.

`api.js`:

```js
const GEO_URL = "https://geocoding-api.open-meteo.com/v1/search";
const FORECAST_URL = "https://api.open-meteo.com/v1/forecast";

// One place to handle HTTP errors for every request
async function getJSON(url, { signal } = {}) {
  const res = await fetch(url, { signal });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));            // Open-Meteo sends {"reason": "..."}
    throw new Error(body.reason ?? `HTTP ${res.status}`);
  }
  return res.json();
}

export async function findCities(name, { signal } = {}) {
  const url = new URL(GEO_URL);
  url.search = new URLSearchParams({ name, count: "5", language: "en", format: "json" });
  const data = await getJSON(url, { signal });
  return data.results ?? [];                                     // no matches => no "results" key at all
}

export async function getWeather({ latitude, longitude }, { signal } = {}) {
  const url = new URL(FORECAST_URL);
  url.search = new URLSearchParams({
    latitude, longitude,
    current: "temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m",
    daily: "temperature_2m_max,temperature_2m_min,precipitation_probability_max,weather_code",
    timezone: "auto",                                            // dates in the city's local time
    forecast_days: "5",
  });
  return getJSON(url, { signal });
}

// WMO weather codes -> words (subset; see the Open-Meteo docs for all)
const CODES = { 0: "Clear sky ☀️", 1: "Mainly clear 🌤️", 2: "Partly cloudy ⛅", 3: "Overcast ☁️",
  45: "Fog 🌫️", 51: "Light drizzle 🌦️", 61: "Light rain 🌧️", 63: "Rain 🌧️", 65: "Heavy rain 🌧️",
  80: "Rain showers 🌦️", 95: "Thunderstorm ⛈️" };
export const describe = (code) => CODES[code] ?? `Code ${code}`;
```

Try it in Node first (Node 22+ has `fetch` built in):

```js
// try.mjs
import { findCities, getWeather, describe } from "./api.js";
const cities = await findCities("Kochi");
console.log(cities.map((c) => `${c.name}, ${c.admin1}, ${c.country_code}`));
const w = await getWeather(cities.find((c) => c.country_code === "IN"));
console.log(w.current.temperature_2m, w.current_units.temperature_2m, describe(w.current.weather_code));
```

```bash
node try.mjs
# [ 'Kochi, Kochi, JP', 'Kochi, Kerala, IN', 'Kōchi, Shizuoka, JP', ... ]
# 27.3 °C Partly cloudy ⛅
```

Notice: the **first** "Kochi" is in Japan. Real data is ambiguous — so our UI shows a list of matches
(you can also pass `countryCode: "IN"` to the geocoding API).

`index.html`:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Mausam — weather for any city</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 36rem; margin: 2rem auto; padding: 0 1rem; }
    input { font: inherit; width: 100%; padding: .6rem; box-sizing: border-box; }
    #matches button { display: block; width: 100%; text-align: left; padding: .5rem; font: inherit; }
    .status { min-height: 1.5em; color: #555; } .status.error { color: #b91c1c; }
    .now { font-size: 3rem; font-weight: 700; margin: .5rem 0; }
    .days { display: grid; grid-template-columns: repeat(auto-fit, minmax(6rem, 1fr)); gap: .5rem; padding: 0; list-style: none; }
    .days li { background: #f1f5f9; border-radius: 8px; padding: .5rem; text-align: center; }
  </style>
</head>
<body>
  <h1>Mausam</h1>
  <label for="city">Search a city</label>
  <input id="city" autocomplete="off" placeholder="e.g. Pune, Shillong, Kochi">
  <div id="matches"></div>
  <p id="status" class="status" role="status"></p>
  <section id="result" hidden aria-live="polite">
    <h2 id="place"></h2>
    <p class="now" id="temp"></p>
    <p id="details"></p>
    <ul class="days" id="days"></ul>
  </section>
  <script type="module" src="app.js"></script>
</body>
</html>
```

`app.js`:

```js
import { findCities, getWeather, describe } from "./api.js";

const $ = (s) => document.querySelector(s);
let controller = null;     // the AbortController of the request in flight
let timer = null;          // debounce timer

function setStatus(text, isError = false) {
  $("#status").textContent = text;
  $("#status").classList.toggle("error", isError);
}

// Every new search cancels the previous one, so old answers can't overwrite new ones
function freshSignal() {
  controller?.abort();
  controller = new AbortController();
  return controller.signal;
}

async function search(name) {
  const signal = freshSignal();
  setStatus("Searching…");
  try {
    const cities = await findCities(name, { signal });
    if (cities.length === 0) return setStatus(`No place called "${name}".`, true);
    setStatus("");
    $("#matches").replaceChildren(...cities.map((c) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = [c.name, c.admin1, c.country].filter(Boolean).join(", ");
      btn.addEventListener("click", () => showWeather(c));
      return btn;
    }));
  } catch (err) {
    if (err.name === "AbortError") return;          // we cancelled it on purpose — not an error
    setStatus(`Could not search: ${err.message}`, true);
  }
}

async function showWeather(city) {
  const signal = freshSignal();
  $("#matches").replaceChildren();
  setStatus(`Loading weather for ${city.name}…`);
  try {
    const w = await getWeather(city, { signal });
    const unit = w.current_units.temperature_2m;
    $("#place").textContent = `${city.name}, ${city.admin1 ?? city.country}`;
    $("#temp").textContent = `${Math.round(w.current.temperature_2m)}${unit}`;
    $("#details").textContent =
      `${describe(w.current.weather_code)} · feels like ${Math.round(w.current.apparent_temperature)}${unit}` +
      ` · humidity ${w.current.relative_humidity_2m}% · wind ${w.current.wind_speed_10m} km/h`;
    const fmt = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric" });
    $("#days").replaceChildren(...w.daily.time.map((day, i) => {
      const li = document.createElement("li");
      // "2026-12-12" alone parses as UTC midnight; adding a time makes it local midnight
      li.textContent = `${fmt.format(new Date(`${day}T00:00`))} · ${Math.round(w.daily.temperature_2m_max[i])}° / ` +
        `${Math.round(w.daily.temperature_2m_min[i])}° · ☔ ${w.daily.precipitation_probability_max[i]}%`;
      return li;
    }));
    $("#result").hidden = false;
    setStatus("");
    localStorage.setItem("lastCity", JSON.stringify(city));   // reopen last city next visit
  } catch (err) {
    if (err.name === "AbortError") return;
    setStatus(`Could not load weather: ${err.message}`, true);
  }
}

// Debounce: only search 350 ms after the user stops typing
$("#city").addEventListener("input", (e) => {
  clearTimeout(timer);
  const name = e.target.value.trim();
  if (name.length < 2) return $("#matches").replaceChildren();
  timer = setTimeout(() => search(name), 350);
});

const last = localStorage.getItem("lastCity");
if (last) showWeather(JSON.parse(last));
```

```bash
python3 -m http.server 8080        # open http://localhost:8080, type "Shillong"
```

Now open DevTools → Network, set throttling to **Slow 4G**, and type quickly: you'll see earlier requests
marked *(canceled)*. Set it to **Offline** and search: you see the friendly error, not a frozen page.

### Python side quest — the same API from Python

```python
"""weather.py — python3 weather.py Shillong"""
import json
import sys
from urllib.parse import urlencode
from urllib.request import urlopen


def get(url: str, **params: str) -> dict:
    with urlopen(f"{url}?{urlencode(params)}", timeout=10) as resp:   # raises HTTPError on 4xx/5xx
        return json.load(resp)


name = sys.argv[1] if len(sys.argv) > 1 else "Pune"
geo = get("https://geocoding-api.open-meteo.com/v1/search", name=name, count="1", countryCode="IN")
if not geo.get("results"):
    sys.exit(f"No Indian city called {name}")
city = geo["results"][0]
w = get("https://api.open-meteo.com/v1/forecast", latitude=str(city["latitude"]),
        longitude=str(city["longitude"]), current="temperature_2m,weather_code", timezone="auto")
print(f"{city['name']}, {city.get('admin1')}: {w['current']['temperature_2m']}°C")
```

Same HTTP, same JSON — the browser is just one more client. On Day 10 you'll do this properly with
`httpx` and `async`.

## Today's challenge

**Problem statement:** a farmer's cooperative in your district wants a dead-simple weather page that
field workers can open on cheap phones over patchy networks: search their village or town, see now +
5 days with rain probability, and never see a blank or frozen screen.

**Must have:**
- City search with debounce; shows multiple matches to choose from.
- Current weather + 5-day forecast with rain probability.
- Clear loading, empty ("no such place") and error states; `res.ok` checked.
- Stale requests cancelled with `AbortController`.
- Remembers the last city (`localStorage`).
- Deployed on Vercel.

**Stretch goals:**
- "Use my location" button with `navigator.geolocation` (needs HTTPS — Vercel gives you that).
- Fetch weather for 3 saved cities in parallel with `Promise.allSettled`, showing each one's error separately.
- Show hourly rain for the next 12 hours as a simple bar chart made of `<div>`s.
- Cache responses in `sessionStorage` for 10 minutes to save requests.

## Step-by-step plan

1. Read the Open-Meteo docs page; build a URL by hand and open it in the browser to see the JSON.
2. Write `api.js`; test with `node try.mjs`, including a nonsense city and an invalid latitude.
3. Build the HTML with all states (loading, error, result) visible, then hide them.
4. Wire search → matches → weather. Handle `AbortError` separately from real errors.
5. Add debounce; watch the Network tab to confirm fewer requests.
6. Test with throttling and offline mode.
7. Deploy (below), then test on your phone over mobile data.

## Ship it: deploy + push to GitHub

```bash
cd weather
git init && printf ".DS_Store\n.vercel\n.env*\n" > .gitignore
git add -A && git commit -m "Weather app: Open-Meteo, debounce, abort, error states"
gh repo create weather-app --public --source=. --remote=origin --push
vercel             # static folder: no build needed; first deploy is production
```

Or import the repo in the Vercel dashboard so every push deploys automatically. Open-Meteo needs no API
key. If you later use an API that *does* need a key, the key must not be in browser code — you'll put it
behind a server function (Day 18) and set it with `vercel env add`.

Open-Meteo's free tier is for non-commercial use with fair limits — check their terms and pricing page
before using it in a commercial product.

**README must contain:** live link, screenshot, the API endpoints used, and a short note on how you
handle errors, races and loading.

## How professionals do it (going deeper)

- **Timeouts:** `fetch` has no default timeout. Use `AbortSignal.timeout(8000)`, or combine it with your
  own signal via `AbortSignal.any([signal, AbortSignal.timeout(8000)])`.
- **Retries with backoff** for transient failures (network blips, 429, 503) — but never blindly retry
  non-idempotent requests like "place order" (Day 27 covers idempotency keys).
- **Validate API responses.** APIs change. Production code validates JSON shape (Zod, Day 12) instead of
  trusting `data.results[0].latitude` to exist.
- **Don't call third-party APIs straight from the browser when you need a key, caching or rate limits.**
  Put a thin backend in between (a "BFF" — backend for frontend).
- **Libraries:** React apps typically use TanStack Query or framework data loaders (Next.js, Day 18) that
  handle caching, deduping, retries and races for you — now you know what they solve.
- **Debugging:** Network tab → click a request → Headers (status, URL, CORS headers), Response (raw
  JSON), Timing (DNS/TCP/TLS/waiting). "Copy as cURL" lets you replay a request in the terminal.

## Check yourself

1. An API returns `404` with JSON `{"error": "not found"}`. Does `await fetch(url)` throw? What does your code show if you skip the `res.ok` check?
<details><summary>Answer</summary>No — fetch only rejects on network-level failures. Without checking `res.ok`, you parse the error JSON and try to read `data.current.temperature_2m`, which throws a confusing `TypeError: cannot read properties of undefined` far from the real cause.</details>

2. What is wrong with `for (const c of cities) { results.push(await getWeather(c)); }` for 5 cities?
<details><summary>Answer</summary>Requests run one after another, so total time is the sum of all five. They're independent, so use `await Promise.all(cities.map(getWeather))` (or `allSettled`) to run them concurrently.</details>

3. The user types "Pune" quickly. Without debounce or abort, how can the screen end up showing results for "Pu"?
<details><summary>Answer</summary>Each keystroke fires a request; responses can arrive in any order. If the "Pu" request is slowest, it finishes last and overwrites the "Pune" results. Aborting the previous request (or ignoring stale responses) prevents it.</details>

4. You call a different weather API and see "blocked by CORS policy" in the console, but `curl` works fine. Why?
<details><summary>Answer</summary>CORS is enforced by browsers only. The server isn't sending `Access-Control-Allow-Origin` for your site's origin, so the browser refuses to let your JS read the response. curl doesn't apply CORS. Fix it on the server side or proxy through your own backend.</details>

5. Why do we return early on `AbortError` instead of showing it?
<details><summary>Answer</summary>We aborted that request deliberately because a newer one started. It's expected behaviour, not a failure — showing "Could not load" would confuse the user.</details>

6. What happens to the page while `await fetch(...)` is waiting 3 seconds on a slow network?
<details><summary>Answer</summary>Nothing freezes. `await` pauses only that async function; the main thread keeps handling scrolling, typing and painting. The function resumes when the response arrives.</details>

## Learn more

- [MDN: Using the Fetch API](https://developer.mozilla.org/en-US/docs/Web/API/Fetch_API/Using_Fetch)
- [MDN: async function](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/async_function)
- [MDN: Cross-Origin Resource Sharing (CORS)](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS)
- [MDN: AbortController](https://developer.mozilla.org/en-US/docs/Web/API/AbortController)
- [Open-Meteo: Weather Forecast API docs](https://open-meteo.com/en/docs)
- [Open-Meteo: Geocoding API docs](https://open-meteo.com/en/docs/geocoding-api)
