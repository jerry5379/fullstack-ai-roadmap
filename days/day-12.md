# Day 12 — TypeScript in depth + Zod; Python type hints + Pydantic side by side

> **Goal:** use static types to catch bugs before they run, and runtime validation (Zod / Pydantic) to stop bad data at the door — in both languages, with one shared mental model. · **Time:** ~5 hours · **You will ship:** a job-application form validator (Vite + TS + Zod frontend on Vercel, with a FastAPI + Pydantic backend that enforces the same rules)

## Why this matters in the real world

Naukri, LinkedIn and every campus placement portal accept thousands of applications a day. If the CGPA field accepts `"8.5/10"` in one place and `85` in another, the shortlisting query silently drops good candidates. Razorpay's API rejects a payment request with a precise error for each bad field; that is runtime validation. Inside the codebase, a change from `phone: string` to `phone: { code, number }` would break 40 call sites — TypeScript and Python type checkers find all 40 before a user does. Companies like Airbnb and Stripe have published that moving to TypeScript prevented a large share of production bugs; the Python world did the same with mypy at Dropbox and Instagram.

## Concepts, explained simply

### Two kinds of checking

Analogy: a college exam hall. **Static types** are the seating plan printed before the exam — you can check it on paper without anyone arriving. **Runtime validation** is the invigilator checking each student's hall ticket at the door, because the plan cannot know who will actually show up.

**The engineer's version:** TypeScript types are **erased** at compile time; the JavaScript that runs has no types at all. Python type hints are stored as annotations but **ignored** by the interpreter. So types protect code *you* wrote from code *you* wrote. Anything crossing a trust boundary — HTTP bodies, form inputs, `JSON.parse`, environment variables, LLM output (Day 37) — is `unknown` until a runtime validator proves otherwise.

```mermaid
flowchart LR
    U[Untrusted input<br/>form, HTTP, JSON, env] -->|Zod / Pydantic parse| T[Typed, trusted value]
    T --> C[Your code<br/>checked by tsc / mypy]
    U -. "never pass directly" .-> C
```

### TypeScript's type system: structural, inferred, narrowable

- **Structural typing** ("duck typing, but checked"): a type is compatible if it has the right *shape*, regardless of its name.
- **Inference:** `const n = 5` is already `number`; annotate function boundaries, let the rest be inferred.
- **Unions + narrowing:** `string | number` — then `typeof x === "string"` narrows inside the `if`.
- **Literal types and `as const`:** `"fresher" | "experienced"` is a type with exactly two values.
- **Discriminated unions:** a shared `kind` field lets the compiler know which variant you have, and `never` proves you handled every case.
- **Generics:** functions that work for "any T" without losing which T: `function first<T>(xs: T[]): T | undefined`.
- **Utility types:** `Partial<T>`, `Pick<T, K>`, `Omit<T, K>`, `Record<K, V>`, `ReturnType<F>`.
- **`unknown` vs `any`:** `any` turns the checker off; `unknown` forces you to check before use. Prefer `unknown`.
- **`satisfies`:** check a value against a type while keeping its precise inferred type.

```ts
type Experience =
  | { kind: "fresher"; graduationYear: number }
  | { kind: "experienced"; years: number; lastCompany: string };

function summary(e: Experience): string {
  switch (e.kind) {
    case "fresher": return `Graduating ${e.graduationYear}`;   // e narrowed: has graduationYear
    case "experienced": return `${e.years} yrs at ${e.lastCompany}`;
    default: {
      const unreachable: never = e;     // if someone adds a new kind, this line fails to compile
      return unreachable;
    }
  }
}
```

### Python type hints: same ideas, different spelling

| Idea | TypeScript | Python 3.12+ |
|---|---|---|
| Union | `string \| null` | `str \| None` |
| Literal | `"a" \| "b"` | `Literal["a", "b"]` |
| Generic function | `function first<T>(xs: T[]): T` | `def first[T](xs: list[T]) -> T:` |
| Type alias | `type Id = string` | `type Id = str` |
| Object shape | `interface` / `type {}` | `TypedDict`, `dataclass`, Pydantic `BaseModel` |
| Exhaustiveness | `never` | `typing.assert_never` |
| Checker | `tsc` (TypeScript 7 is the fast native port) | `mypy`, `pyright`, or Astral's `ty` |

**The engineer's version:** Python's typing is *gradual* — unannotated code is treated as `Any`. Run the checker in CI with strict settings on new code. Unlike TS, Python generics are invariant for mutable containers: `list[bool]` is not a `list[int]` for the checker even though `bool` subclasses `int`.

### Zod and Pydantic: one schema, two outputs

Writing a type **and** a validator by hand means two sources of truth that drift apart. Zod and Pydantic flip it: you write the *schema* once and get both the runtime validator **and** the static type.

- Zod 4: `const Schema = z.object({...})`, `type T = z.infer<typeof Schema>`, `Schema.safeParse(data)`.
- Pydantic v2: `class T(BaseModel): ...` is both the type and the validator; `T.model_validate(data)`. Its core is written in Rust (`pydantic-core`), so it is fast.

**Parse, don't validate:** a validator that returns `true/false` leaves you holding the same untrusted value. A *parser* returns a new, typed value (trimmed strings, numbers coerced, defaults filled). Both libraries are parsers.

### Coercion: forms send strings

An HTML form gives you `"8.4"`, never `8.4`. Zod's `z.coerce.number()` and Pydantic's default "lax mode" convert `"8.4"` → `8.4`. Be deliberate: Pydantic lax mode also turns `"true"` into `True`; use `strict=True` on fields where that is dangerous (money, IDs).

## Live example: build it with me

We validate a job application with these rules: name 2–80 chars; valid email; 10-digit Indian mobile starting 6–9; CGPA 0–10 with at most 2 decimals; role from a fixed list; fresher needs graduation year 2024–2030, experienced needs years ≥ 1 and last company; resume link must be `https://`; if role is "ml-intern", portfolio link is required.

### TypeScript + Zod (frontend)

```bash
npm create vite@latest job-form -- --template vanilla-ts
cd job-form
npm install zod
```

`src/schema.ts`:

```ts
import * as z from "zod";

export const ROLES = ["frontend-intern", "backend-intern", "ml-intern"] as const;

const experience = z.discriminatedUnion("kind", [                 // tagged union, fast + precise errors
  z.object({
    kind: z.literal("fresher"),
    graduationYear: z.coerce.number().int().min(2024).max(2030),
  }),
  z.object({
    kind: z.literal("experienced"),
    years: z.coerce.number().int().min(1, "Experienced means at least 1 year"),
    lastCompany: z.string().trim().min(2),
  }),
]);

export const ApplicationSchema = z
  .object({
    name: z.string().trim().min(2, "Name is too short").max(80),
    email: z.email("Enter a valid email"),                          // Zod 4 top-level format
    phone: z.string().regex(/^[6-9]\d{9}$/, "10-digit mobile starting 6-9"),
    cgpa: z.coerce.number().min(0).max(10)
      // not Number.isInteger(n * 100): 8.45 * 100 === 844.9999999999999 in floating point!
      .refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-9, "Max 2 decimal places"),
    role: z.enum(ROLES),
    resumeUrl: z.url({ protocol: /^https$/, error: "Resume link must be https://" }),
    portfolioUrl: z.union([z.url(), z.literal("")]).optional(),      // empty input = not given
    experience,
  })
  .refine((a) => a.role !== "ml-intern" || !!a.portfolioUrl, {      // cross-field rule
    path: ["portfolioUrl"],
    error: "ML interns must share a portfolio / GitHub link",
  });

export type Application = z.infer<typeof ApplicationSchema>;       // static type for free
export type ApplicationInput = z.input<typeof ApplicationSchema>;  // what goes IN (strings allowed)
```

`src/main.ts` (wire the schema to a form; the HTML is in `index.html` with matching `name=` attributes):

```ts
import * as z from "zod";
import { ApplicationSchema, type Application } from "./schema";

const form = document.querySelector<HTMLFormElement>("#apply")!;
const API = import.meta.env.VITE_API_URL ?? "http://localhost:8000";

function formToObject(fd: FormData) {
  const raw = Object.fromEntries(fd) as Record<string, string>;   // everything is a string
  const { kind, graduationYear, years, lastCompany, ...rest } = raw;
  return { ...rest, experience: { kind, graduationYear, years, lastCompany } };
}

function showErrors(fieldErrors: Record<string, string[] | undefined>) {
  form.querySelectorAll("[data-error]").forEach((el) => (el.textContent = ""));
  for (const [field, msgs] of Object.entries(fieldErrors)) {
    const el = form.querySelector(`[data-error="${field}"]`);
    if (el && msgs?.length) el.textContent = msgs[0];
  }
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const result = ApplicationSchema.safeParse(formToObject(new FormData(form)));
  if (!result.success) {
    showErrors(z.flattenError(result.error).fieldErrors);        // { email: ["Enter a valid email"], ... }
    return;
  }
  const app: Application = result.data;                          // typed + coerced (cgpa is a number now)
  const res = await fetch(`${API}/applications`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(app),
  });
  const body = await res.json();
  form.querySelector("#status")!.textContent =
    res.ok ? `Submitted! id=${body.id}` : `Server rejected: ${JSON.stringify(body.detail)}`;
});
```

Nested errors (like `experience.years`) appear under `experience` in `flattenError`; for deep forms use `z.treeifyError(result.error)`, and for logs `z.prettifyError(result.error)`.

Quick check in Node (Node 22.18+ runs `.ts` files directly by stripping types):

```bash
node -e 'import("./src/schema.ts").then(({ApplicationSchema:S}) => console.log(S.safeParse({name:"A"}).error.issues.length))'
```

### Python + Pydantic (backend)

```bash
uv init job-api && cd job-api
uv add "fastapi[standard]" "pydantic[email]"
```

`main.py`:

```python
from typing import Annotated, Literal

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import (BaseModel, ConfigDict, EmailStr, Field, HttpUrl,
                      field_validator, model_validator)

Role = Literal["frontend-intern", "backend-intern", "ml-intern"]


class Fresher(BaseModel):
    kind: Literal["fresher"]
    graduation_year: Annotated[int, Field(ge=2024, le=2030, alias="graduationYear")]


class Experienced(BaseModel):
    kind: Literal["experienced"]
    years: Annotated[int, Field(ge=1)]
    last_company: Annotated[str, Field(min_length=2, alias="lastCompany")]


class Application(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")  # trim + reject unknown keys

    name: Annotated[str, Field(min_length=2, max_length=80)]
    email: EmailStr
    phone: Annotated[str, Field(pattern=r"^[6-9]\d{9}$")]
    cgpa: Annotated[float, Field(ge=0, le=10)]
    role: Role
    resume_url: Annotated[HttpUrl, Field(alias="resumeUrl")]
    portfolio_url: Annotated[HttpUrl | None, Field(alias="portfolioUrl")] = None
    # discriminator = Pydantic's discriminated union: looks at `kind` to pick the model
    experience: Annotated[Fresher | Experienced, Field(discriminator="kind")]

    @field_validator("cgpa")
    @classmethod
    def two_decimals(cls, v: float) -> float:
        if round(v, 2) != v:
            raise ValueError("Max 2 decimal places")
        return v

    @field_validator("resume_url")
    @classmethod
    def https_only(cls, v: HttpUrl) -> HttpUrl:
        if v.scheme != "https":
            raise ValueError("Resume link must be https://")
        return v

    @field_validator("portfolio_url", mode="before")
    @classmethod
    def empty_is_none(cls, v: object) -> object:
        return None if v == "" else v           # mirror Zod's z.literal("")

    @model_validator(mode="after")              # cross-field rule, runs after fields are valid
    def ml_needs_portfolio(self) -> "Application":
        if self.role == "ml-intern" and self.portfolio_url is None:
            raise ValueError("ML interns must share a portfolio / GitHub link")
        return self


app = FastAPI(title="Job applications")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["POST"], allow_headers=["*"])
DB: list[Application] = []


@app.post("/applications", status_code=201)
def create(application: Application) -> dict[str, int]:
    # FastAPI already validated the body with Pydantic; invalid → automatic 422 with per-field errors
    DB.append(application)
    return {"id": len(DB)}
```

Run and poke it:

```bash
uv run fastapi dev main.py          # http://localhost:8000/docs has a generated form + JSON Schema
curl -s -X POST localhost:8000/applications -H 'content-type: application/json' \
  -d '{"name":"Riya","email":"riya@","phone":"98765","cgpa":"8.456","role":"ml-intern",
       "resumeUrl":"http://x.com/cv.pdf","experience":{"kind":"fresher","graduationYear":2031}}' | python3 -m json.tool
```

Expected: HTTP 422 with an entry per problem — `email`, `phone`, `cgpa`, `resumeUrl`, `experience.fresher.graduationYear` — each with a `loc` path and a `msg`. Fix them one by one until you get `{"id": 1}`.

Try it in a REPL too:

```python
from pydantic import ValidationError
from main import Application
try:
    Application.model_validate({"name": "R"})
except ValidationError as e:
    print(e.error_count(), [err["loc"] for err in e.errors()])
print(Application.model_json_schema()["required"])   # JSON Schema generated from the class
```

## Today's challenge

**Problem statement:** Your college placement cell collects internship applications through a Google Form and spends days cleaning it: phone numbers with `+91-` prefixes, CGPA written as percentages, broken resume links. Build a form that rejects bad data *while typing*, and a backend that enforces the same rules even if someone bypasses the form with `curl`.

**Must have:**
- Zod schema with all rules above; `type Application = z.infer<...>`; no hand-written duplicate interface.
- Field-level error messages next to each input, shown on submit and on blur.
- Pydantic model with identical rules; FastAPI returns 422 with field paths.
- A table in your README listing each rule and where it is enforced (client / server / both).
- `tsc --noEmit` passes with `"strict": true`; `uv add --dev mypy && uv run mypy main.py` passes (the checker must run inside the project env so it can see Pydantic's types).

**Stretch goals:**
- Accept `+91 98765 43210` by normalising with `.transform()` / a `mode="before"` validator.
- Generate the TS types from the FastAPI OpenAPI schema (`openapi-typescript`) and compare with `z.infer`.
- Map the server's 422 `loc` paths back onto the same error slots in the form.

## Step-by-step plan

1. Scaffold the Vite app; turn on `"strict": true` and `"noUncheckedIndexedAccess": true` in `tsconfig.json`.
2. Write `schema.ts`; in a scratch file, hover over `Application` in your editor to see the inferred type.
3. Write the form HTML with one `<span data-error="field">` per input; write `main.ts`.
4. Scaffold the FastAPI app; write the Pydantic model; open `/docs` and submit invalid JSON.
5. Send the same five bad payloads to both sides; confirm the same fields fail.
6. Run the type checkers; deliberately rename a field in one place and read the errors.
7. Deploy the frontend; set `VITE_API_URL` once the backend is hosted (Day 21 covers Render properly).

## Ship it: deploy + push to GitHub

```bash
# monorepo: job-form/ (Vite) and job-api/ (FastAPI) in one repo
git init && git add . && git commit -m "Job application validator: Zod + Pydantic"
gh repo create job-application-validator --public --source=. --push
cd job-form && vercel --prod        # framework auto-detected as Vite, output dir dist/
```

In the Vercel dashboard set the project root to `job-form/` and add the env var `VITE_API_URL` (Settings → Environment Variables). Only variables prefixed `VITE_` reach browser code, and anything that reaches the browser is public — never put secrets there. Vercel can also run FastAPI as a Python function; check its FastAPI docs if you want both on one platform. README: live URL, rule table, how to run both apps locally, a screenshot of errors.

## How professionals do it (going deeper)

- **Validate at the edges, trust in the middle.** Parse once where data enters (route handler, form submit, message consumer, config load). Inside, pass typed objects; don't re-validate everywhere.
- **Client validation is UX, server validation is security.** Anyone can skip your JS with `curl`. The server must enforce every rule; the client copy just gives fast feedback.
- **Share contracts.** Teams avoid drift by generating one side from the other: OpenAPI → TS types (`openapi-typescript`, `orval`), or JSON Schema from Zod (`z.toJSONSchema()`) and Pydantic (`model_json_schema()`).
- **Env vars are input too.** Parse `process.env` with Zod and settings with `pydantic-settings` at startup so a missing `DATABASE_URL` fails at boot, not at 3 a.m.
- **`any` is contagious.** One `any` from a JSON parse spreads through every value derived from it. Lint with `@typescript-eslint/no-explicit-any`; in Python run mypy with `--strict` on new modules.
- **Common mistakes:** using `as Application` to "cast" an unvalidated object (a lie to the compiler); forgetting that `z.number()` rejects `"8.5"` from forms (use `z.coerce`); `Field(alias=...)` without `populate_by_name` when you also construct models in Python code; floats for money (use integer paise or `Decimal`).

## Check yourself

1. TypeScript says `cgpa: number`, yet at runtime `cgpa` is `"8.5"`. How is that possible?
<details><summary>Answer</summary>Types are erased; the compiler trusted an unchecked boundary — probably `JSON.parse` or `FormData` cast with `as`. Only a runtime parser such as Zod makes the type true.</details>

2. What does "parse, don't validate" buy you over a function `isValid(x): boolean`?
<details><summary>Answer</summary>A parser returns a new value whose type encodes the guarantees (trimmed, coerced, defaults filled). After `isValid`, you still hold an `unknown`-ish value and must remember it was checked; the type system can't help.</details>

3. Why is `unknown` safer than `any` for `JSON.parse` results?
<details><summary>Answer</summary>`unknown` forbids property access until you narrow or parse it, so you can't accidentally use unvalidated data; `any` silently allows everything.</details>

4. What happens if you add a third variant `{ kind: "student-researcher" }` to `Experience` but forget to update `summary()`?
<details><summary>Answer</summary>The `default` branch now receives the new variant, which isn't assignable to `never`, so `tsc` reports a compile error exactly where the handling is missing.</details>

5. Your frontend validates perfectly. Why must FastAPI still validate?
<details><summary>Answer</summary>The client is under the user's control; requests can be sent directly with curl, an old cached bundle, or a malicious script. The server is the only place rules are guaranteed.</details>

6. Pydantic turns `"true"` into `True` for a `bool` field. When is that a problem and how do you stop it?
<details><summary>Answer</summary>When the input should be exact (flags with security meaning, IDs, money) and silent coercion hides client bugs. Use `Field(strict=True)` or `ConfigDict(strict=True)`.</details>

## Learn more

- [TypeScript Handbook](https://www.typescriptlang.org/docs/handbook/intro.html)
- [Zod documentation (v4)](https://zod.dev/)
- [Pydantic documentation](https://docs.pydantic.dev/latest/)
- [Python typing — mypy cheat sheet](https://mypy.readthedocs.io/en/stable/cheat_sheet_py3.html)
- [FastAPI — Request body and validation](https://fastapi.tiangolo.com/tutorial/body/)
- [Alexis King — Parse, don't validate](https://lexi-lambda.github.io/blog/2019/11/05/parse-don-t-validate/)
