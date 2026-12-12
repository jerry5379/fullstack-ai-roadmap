# Day 2 — HTML in depth (semantic, forms, accessibility)

> **Goal:** write HTML that machines, search engines and screen-reader users all understand, and build forms that validate themselves. · **Time:** ~5 hours · **You will ship:** an online admission form for a tuition teacher, on GitHub Pages

## Why this matters in the real world

IRCTC, CoWIN, college admission portals, bank KYC — the most important pages on the Indian internet are
*forms*. When a form is badly built, people cannot use it with a screen reader, cannot fill it on a cheap
phone, or submit garbage that breaks the back office. India has millions of people with visual
impairments; government sites are legally expected to follow accessibility guidelines (GIGW, based on
WCAG). Good HTML is free accessibility, free SEO, and fewer bugs — before you write a single line of CSS
or JavaScript.

## Concepts, explained simply

### HTML is meaning, not looks

HTML describes *what things are*: this is a heading, this is a list, this is a button. CSS (Day 3)
decides how they look. Analogy: a textbook has chapters, headings, numbered steps and a glossary. You
could print it all in one font and it would still *be* a textbook because the structure is there.

**The engineer's version:** the browser parses HTML into the **DOM** (Document Object Model), a tree of
nodes. From the DOM it also builds an **accessibility tree** that screen readers (NVDA, VoiceOver,
TalkBack) read. Each element has an implicit **role** (`<button>` → role "button", `<nav>` → role
"navigation"). If you use `<div onclick>` instead of `<button>`, the accessibility tree says "generic" —
blind users cannot find it, keyboard users cannot Tab to it.

```
<body>
 ├─ <header>  role=banner
 │   └─ <h1>  role=heading level 1
 ├─ <nav>     role=navigation
 ├─ <main>    role=main
 │   ├─ <h2>
 │   └─ <form> role=form (when it has a name)
 └─ <footer>  role=contentinfo
```

### Semantic elements you will use every day

| Element | Use it for |
|---|---|
| `<header>`, `<footer>` | page or section intro/outro |
| `<nav>` | a block of main navigation links |
| `<main>` | the unique main content (one per page) |
| `<section>` | a themed group with a heading |
| `<article>` | self-contained content (a blog post, a product card) |
| `<h1>`…`<h6>` | headings in order — never skip levels for styling |
| `<ul>/<ol>/<li>` | lists; screen readers announce "list, 5 items" |
| `<a href>` vs `<button>` | link = go somewhere; button = do something |
| `<figure>/<figcaption>`, `<img alt>` | images with meaning; `alt=""` for decorative ones |
| `<table>`, `<th scope>` | real tabular data only, never layout |

### Forms: the browser does more than you think

A form collects named values and sends them somewhere. Analogy: a paper admission form with labelled
boxes; the clerk reads "Name: ___" because the label is printed right next to the box.

**The engineer's version:** each control has a `name`; on submit the browser builds a body of
`name=value` pairs. With `method="post"` and the default `enctype`, it is
`application/x-www-form-urlencoded`: `student_name=Asha+Patil&grade=9&subjects=maths&subjects=science`.
Checkboxes sharing a name send repeated keys. Unchecked boxes send nothing. `enctype="multipart/form-data"`
is needed for files.

Key building blocks:

- `<label for="id">` linked to `<input id="id">` — clicking the label focuses the input, and screen
  readers announce the label. The single most important accessibility rule for forms.
- `<fieldset>` + `<legend>` — groups related controls ("Preferred batch") so the group has a name.
- Input **types** give the right phone keyboard and free validation: `email`, `tel`, `number`, `date`,
  `url`. Plus `inputmode="numeric"` for digits-only keyboards.
- **Constraint validation**: `required`, `minlength`, `maxlength`, `min`, `max`, `pattern`. The browser
  blocks submit and shows a message. CSS can style `:invalid` / `:user-invalid`.
- `autocomplete` tokens (`name`, `tel`, `email`, `postal-code`) let phones auto-fill — huge on mobile.

### Client-side validation is a courtesy, not security

Browser validation helps honest users. Anyone can open DevTools, delete `required`, or send a request
with `curl`. **The server must validate everything again.** Remember this sentence for the rest of your
career.

### Accessibility (a11y) in four habits

1. Every input has a visible `<label>`. Placeholder text is not a label (it disappears when you type).
2. Everything works with the keyboard: Tab, Shift+Tab, Enter, Space. Never remove the focus outline
   without replacing it.
3. Errors are announced in text, not only colour. Link the hint/error with `aria-describedby`.
4. Use native elements first. The first rule of ARIA: if a native HTML element does the job, use it.

## Live example: build it with me

We build `admission.html` for "Sharma Maths & Science Classes" and a small Python receiver that shows
exactly what the browser sends.

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Admission form — Sharma Classes</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 40rem; margin: 2rem auto; padding: 0 1rem; }
    label, legend { font-weight: 600; display: block; margin-top: 1rem; }
    input, select, textarea { font: inherit; padding: .5rem; width: 100%; box-sizing: border-box; }
    fieldset label { font-weight: 400; display: inline; }
    fieldset input { width: auto; }
    .hint { color: #555; font-size: .9rem; margin: .25rem 0 0; }
    input:user-invalid { border: 2px solid #b91c1c; }        /* only after the user touched it */
    button { margin-top: 1.5rem; padding: .75rem 1.5rem; font: inherit; }
    :focus-visible { outline: 3px solid #2563eb; outline-offset: 2px; }
  </style>
</head>
<body>
  <header>
    <h1>Sharma Maths &amp; Science Classes</h1>
    <p>Admissions open for 2027–28 · Classes 8 to 10</p>
  </header>

  <main>
    <h2 id="form-title">Admission form</h2>
    <!-- action = where the data goes; change to your form service URL when live -->
    <form action="http://localhost:8000/admit" method="post" aria-labelledby="form-title">

      <label for="student_name">Student's full name</label>
      <input id="student_name" name="student_name" required minlength="2" maxlength="80"
             autocomplete="name">

      <label for="grade">Class (2027–28)</label>
      <select id="grade" name="grade" required>
        <option value="">Choose a class</option>  <!-- empty value => "required" fails -->
        <option>8</option><option>9</option><option>10</option>
      </select>

      <label for="phone">Parent's mobile number</label>
      <input id="phone" name="phone" type="tel" inputmode="numeric" required
             pattern="[6-9][0-9]{9}" autocomplete="tel-national" aria-describedby="phone-hint">
      <p id="phone-hint" class="hint">10 digits, starting with 6, 7, 8 or 9. No +91.</p>

      <label for="email">Parent's email (optional)</label>
      <input id="email" name="email" type="email" autocomplete="email">

      <label for="dob">Date of birth</label>
      <input id="dob" name="dob" type="date" required min="2010-01-01" max="2016-12-31">

      <fieldset>
        <legend>Subjects</legend>
        <input type="checkbox" id="maths" name="subjects" value="maths" checked>
        <label for="maths">Maths</label>
        <input type="checkbox" id="science" name="subjects" value="science">
        <label for="science">Science</label>
      </fieldset>

      <fieldset>
        <legend>Preferred batch</legend>
        <input type="radio" id="morning" name="batch" value="morning" required>
        <label for="morning">Morning (7–9 am)</label>
        <input type="radio" id="evening" name="batch" value="evening">
        <label for="evening">Evening (5–7 pm)</label>
      </fieldset>

      <label for="notes">Anything we should know?</label>
      <textarea id="notes" name="notes" rows="3" maxlength="500"></textarea>

      <label>
        <input type="checkbox" name="consent" value="yes" required style="width:auto">
        I agree to be contacted on WhatsApp about this admission.
      </label>

      <button type="submit">Submit admission request</button>
    </form>
  </main>

  <footer><p>Shop 4, Gokul Complex, Thane · <a href="tel:+919800000000">Call us</a></p></footer>
</body>
</html>
```

Now the receiver, `receiver.py` (standard library only — no install needed):

```python
"""A tiny form receiver: shows exactly what the browser sends when a form is submitted."""

from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import parse_qs


class FormHandler(BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length", 0))      # how many bytes the body has
        raw = self.rfile.read(length).decode("utf-8")
        print("\n--- raw body ---\n" + raw, flush=True)
        fields = parse_qs(raw, keep_blank_values=True)            # 'a=1&a=2' -> {'a': ['1', '2']}
        for name, values in fields.items():
            print(f"{name:>12}: {values}", flush=True)
        # Server-side validation: never trust the browser
        errors = [f for f in ("student_name", "phone", "grade") if not fields.get(f, [""])[0].strip()]
        status = 400 if errors else 200
        message = f"Missing: {', '.join(errors)}" if errors else "Thank you! We will call you within 2 days."
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(f"<!doctype html><title>Admission</title><p>{message}</p>".encode())


if __name__ == "__main__":
    print("Listening on http://localhost:8000 — submit the form to see what arrives")
    HTTPServer(("localhost", 8000), FormHandler).serve_forever()
```

Run it:

```bash
python3 receiver.py                      # terminal 1
open admission.html                      # or double-click it; fill and submit
```

Expected server output:

```
--- raw body ---
student_name=Asha+Patil&grade=9&phone=9876543210&email=&dob=2012-05-14&subjects=maths&subjects=science&batch=evening&notes=&consent=yes
student_name: ['Asha Patil']
       grade: ['9']
    subjects: ['maths', 'science']
```

Now prove the "never trust the browser" rule — bypass all HTML validation:

```bash
curl -i -X POST localhost:8000/admit -d 'student_name=&phone=abc'
# HTTP/1.0 400 Bad Request ... Missing: student_name, phone, grade
```

## Today's challenge

**Problem statement:** Mrs Sharma runs a tuition class from a small shop. Admissions happen over phone
calls and WhatsApp; she loses numbers, mixes up batches, and parents send incomplete details. She wants
one link she can share that collects clean, complete data — and parents with low vision (and grandparents
on old Android phones) must be able to fill it.

**Must have:**
- Semantic page structure: `header`, `main`, `footer`, one `h1`, ordered headings.
- Form with at least: name, class (select), phone with `pattern`, date of birth with `min`/`max`,
  subjects (checkboxes in a `fieldset`), batch (radio group), consent checkbox.
- Every control has a linked `<label>`; hints connected with `aria-describedby`.
- Fully usable with keyboard only (try it: unplug the mouse).
- A `receiver.py` that validates on the server side and returns 400 on bad data.
- A "thank you" page `thanks.html`.

**Stretch goals:**
- Lighthouse Accessibility score 100 (Chrome DevTools → Lighthouse).
- Add a `<details>` FAQ section (fees, timings) — interactive with zero JavaScript.
- Make `receiver.py` append each submission to `admissions.csv` using the `csv` module.
- Test with a real screen reader (VoiceOver: Cmd+F5 on macOS; NVDA on Windows; TalkBack on Android).

## Step-by-step plan

1. Sketch the form on paper: list each field, its type, and its rule (required? format?).
2. Write the page skeleton with semantic elements; validate it at validator.w3.org (paste the HTML).
3. Add fields one by one, each with label + `id` + `name`. Submit after each to see the body change.
4. Add constraints; try to submit bad data and read the browser's messages.
5. Tab through the whole form; fix anything you cannot reach or cannot see focus on.
6. Write `receiver.py`; prove with `curl` that server validation catches what the browser would not.
7. Run Lighthouse → Accessibility; fix every issue it lists.
8. Decide where real submissions go (below), commit, push, enable Pages.

## Ship it: deploy + push to GitHub

GitHub Pages serves static files only — it cannot run `receiver.py`. For the live site, point the form's
`action` at a hosted form backend (Formspree, Getform, Basin, or a Google Form — check each pricing page)
or keep it as a demo that posts to your local receiver. On Day 21 you will build your own API.

```bash
mkdir admission-form && cd admission-form
git init
# add admission.html (rename to index.html so it is the home page), thanks.html, receiver.py, README.md
printf ".DS_Store\n.env\n__pycache__/\nadmissions.csv\n" > .gitignore   # never publish applicants' data
git add -A && git commit -m "Accessible admission form with server-side validation demo"
gh repo create admission-form --public --source=. --remote=origin --push
gh api -X POST "repos/{owner}/{repo}/pages" -f "source[branch]=main" -f "source[path]=/"
```

Note `admissions.csv` in `.gitignore`: it contains children's names and parents' phone numbers. Personal
data must never land in a public repo (India's DPDP Act takes this seriously, and so should you).

**README must contain:** live link, screenshot, list of fields and their validation rules, Lighthouse
accessibility score, and how to run `receiver.py` locally.

## How professionals do it (going deeper)

- **Validate on both sides with the same rules.** Teams share a schema (Zod in TS, Pydantic in Python —
  Day 12) so browser and server cannot drift apart.
- **Phone numbers and names are messy.** Real people have one-word names, names with dots ("A. R.
  Rahman"), and numbers typed with spaces or +91. Normalise on the server (strip spaces, drop +91) rather
  than rejecting.
- **Don't break autofill or paste.** Blocking paste on "confirm email" or OTP fields annoys users and adds
  no security.
- **Error messages:** say what is wrong and how to fix it ("Enter 10 digits, e.g. 9876543210"), place them
  next to the field, and move focus to the first error on submit.
- **Common bugs:** a `<button>` inside a form defaults to `type="submit"` (use `type="button"` for
  non-submit buttons); duplicate `id`s break label linking; a radio group missing a shared `name` lets
  users pick both options.
- **Spam:** public forms get bots. Real systems add a honeypot field, rate limiting, or a CAPTCHA such as
  Cloudflare Turnstile — on the server side.
- **Debugging:** DevTools → Network tab → click the request → **Payload** shows exactly what was sent;
  DevTools → Elements → **Accessibility** pane shows each element's computed role and name.

## Check yourself

1. Why is `<div onclick="submit()">Submit</div>` worse than `<button type="submit">Submit</button>`?
<details><summary>Answer</summary>The div has no button role, is not focusable with Tab, does not respond to Enter/Space, and does not submit the form or trigger validation. The button gives all of that for free and is announced as "button" by screen readers.</details>

2. A user ticks Maths and Science (both `name="subjects"`). What does the request body contain? What if they tick neither?
<details><summary>Answer</summary>`subjects=maths&subjects=science` — the key repeats. If neither is ticked, `subjects` does not appear in the body at all, so the server must treat "missing" as an empty list.</details>

3. Your phone field has `pattern="[6-9][0-9]{9}"`. Is your database safe from bad phone numbers?
<details><summary>Answer</summary>No. Anyone can bypass the browser (DevTools, curl, a bot). The pattern improves the experience for honest users; the server must validate again before storing.</details>

4. What happens to screen-reader users if you use only `placeholder="Phone"` and no label?
<details><summary>Answer</summary>Support is inconsistent and the placeholder disappears once typing starts, so users (including sighted ones with memory or attention difficulties) lose the context. Always use a real `<label>`.</details>

5. Why does `type="tel"` with `inputmode="numeric"` matter on a phone even though it validates nothing by itself?
<details><summary>Answer</summary>It shows the numeric keypad instead of the full keyboard, which is faster and reduces typos. `type="tel"` does no format validation, which is why we add `pattern`.</details>

6. You put the form on GitHub Pages with `action="/admit"`. What happens on submit, and why?
<details><summary>Answer</summary>GitHub Pages returns an error (405 or 404) because it only serves static files — there is no program at `/admit` to accept a POST. You need a backend or a form service.</details>

## Learn more

- [MDN: Web forms — working with user data](https://developer.mozilla.org/en-US/docs/Learn_web_development/Extensions/Forms)
- [MDN: Client-side form validation](https://developer.mozilla.org/en-US/docs/Learn_web_development/Extensions/Forms/Form_validation)
- [web.dev: Learn Accessibility](https://web.dev/learn/accessibility)
- [W3C WAI: Forms tutorial](https://www.w3.org/WAI/tutorials/forms/)
- [W3C Markup Validation Service](https://validator.w3.org/)
- [Python docs: http.server](https://docs.python.org/3/library/http.server.html)
