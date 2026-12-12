# Day 14 — Testing (pytest + Vitest) + first CI

> **Goal:** write tests that actually catch bugs — unit, parametrized and property-based — in Python and TypeScript, and make GitHub run them on every push. · **Time:** ~5 hours · **You will ship:** a tested and fixed bill splitter + mess-bill calculator, with a green GitHub Actions badge

## Why this matters in the real world

In 2012 a trading firm, Knight Capital, deployed untested code and lost about $440 million in 45 minutes. Closer to home: every UPI app splits bills, every hostel mess divides a monthly bill by attendance, every e-commerce checkout rounds GST. Money bugs are usually *one paisa* bugs — totals that don't add up, rounding that cheats one person, a division by zero when nobody ate in the mess. Companies like Razorpay and Zerodha don't merge a pull request unless an automated pipeline has run thousands of tests on it. Tests are not paperwork; they are the reason engineers can change code on Friday evening without fear.

## Concepts, explained simply

### What a test is

Analogy: a cricket coach's drill. "Bowl this exact ball; the batter should play this exact shot." If the shot changes, something in the technique broke. A test runs your function with a fixed input and asserts the expected output — automatically, in milliseconds, forever.

**The engineer's version:** a test is executable specification. Structure each one as **Arrange–Act–Assert** (set up inputs, call the code, check results). A good test is *fast*, *deterministic* (same result every run), *isolated* (doesn't depend on other tests or the network), and *fails for exactly one reason* with a message that tells you what broke.

### The testing pyramid (and why it's a trophy now)

```mermaid
flowchart TB
    E2E["End-to-end (few)<br/>Playwright drives a real browser"] --> INT
    INT["Integration (some)<br/>API + real DB, components together"] --> UNIT
    UNIT["Unit (many)<br/>pure functions, milliseconds each"]
```

Unit tests are cheap and precise; end-to-end tests are slow but prove the whole thing works. Modern teams lean on integration tests for web apps ("the testing trophy") because most bugs live *between* pieces. Today we focus on unit tests for pure money logic — the place where they give the most value per line.

### Design for testability: pure core, thin shell

On Day 11 we kept the timer logic out of `main.js`. This is why. A **pure function** (output depends only on input, no side effects) is trivial to test. Keep calculations pure; keep input/output (DOM, files, network, `Date.now()`) in a thin outer layer, and pass things like the clock in as parameters.

### Money: never use floats

`0.1 + 0.2 === 0.30000000000000004` in both JS and Python, because binary floating point can't represent 0.1 exactly. Rule used by every payments company: **store money as integer paise** (or `Decimal` in Python). When ₹100 is split 3 ways, you can't give everyone ₹33.333...; someone pays ₹33.34. A fair algorithm — the *largest remainder method* — gives the extra paise one at a time to those with the biggest fractional parts, so the shares always sum exactly to the total.

### Kinds of tests you will write today

- **Example-based:** `split(10000, 3) == [3334, 3333, 3333]`.
- **Parametrized:** one test function, a table of cases (`@pytest.mark.parametrize`, `test.each`).
- **Error cases:** the function must raise/throw on bad input (`pytest.raises`, `expect(...).toThrow`).
- **Property-based:** instead of picking examples, state a rule that must hold for *all* inputs — "shares always sum to the total", "no two shares differ by more than 1 paisa" — and let a library generate hundreds of random inputs, including nasty edge cases, and *shrink* any failure to the smallest example. Python: **Hypothesis**. TS: **fast-check**.
- **Fixtures / setup:** shared test data built fresh for each test (`@pytest.fixture`, `beforeEach`).
- **Mocks:** fake a slow or external dependency (clock, API). Use sparingly; over-mocking tests your mocks, not your code.

### Coverage: a flashlight, not a score

Coverage tells you which lines ran during tests. 0% lines are definitely untested; 100% does not mean correct (a line can run without its result being checked). Use it to find blind spots, and set a floor in CI so it doesn't silently fall.

### Continuous Integration (CI)

Analogy: a building inspector who checks every new floor before the next one goes up. CI is a server (here GitHub Actions) that, on every push or pull request, checks out your code in a clean machine, installs dependencies from the lockfile, and runs the tests. If anything fails, the PR shows a red ✗ and (with branch protection) can't be merged.

**The engineer's version:** a workflow is YAML in `.github/workflows/`. It has triggers (`on:`), **jobs** that run in parallel on fresh VMs (`runs-on: ubuntu-latest`), and **steps** that either run shell commands or use reusable **actions**. Lockfiles (`uv.lock`, `package-lock.json`) make CI install exactly what you tested locally.

## Live example: build it with me

Repo layout (one repo, two projects):

```
money-math/
├── messbill/            # Python (uv)
│   ├── pyproject.toml
│   ├── src/messbill/__init__.py
│   └── tests/test_messbill.py
├── billsplit/           # TypeScript (Vitest)
│   ├── package.json
│   ├── src/split.ts
│   └── src/split.test.ts
└── .github/workflows/ci.yml
```

### Part A — Python: the buggy version first

```bash
mkdir money-math && cd money-math
uv init --lib messbill && cd messbill
uv add --dev pytest pytest-cov hypothesis
```

`src/messbill/__init__.py` — this is the kind of code students write on Day 8. It has three bugs. Don't fix them yet.

```python
def split_mess_bill(total: float, days_present: dict[str, int]) -> dict[str, float]:
    total_days = sum(days_present.values())
    per_day = total / total_days                       # bug 1: crashes when nobody ate
    return {name: round(days * per_day, 2)             # bug 2: float rupees, shares may not sum to total
            for name, days in days_present.items() if days > 0}   # bug 3: silently drops 0-day students
```

`tests/test_messbill.py`:

```python
import pytest
from hypothesis import given, strategies as st

from messbill import split_mess_bill

def test_equal_attendance_splits_equally():
    # Arrange
    days = {"asha": 30, "ravi": 30}
    # Act
    shares = split_mess_bill(600000, days)              # ₹6,000.00 in paise
    # Assert
    assert shares == {"asha": 300000, "ravi": 300000}

@pytest.mark.parametrize(
    ("total", "days", "expected"),
    [
        (10000, {"a": 1, "b": 1, "c": 1}, {"a": 3334, "b": 3333, "c": 3333}),  # remainder paisa
        (90000, {"a": 20, "b": 10}, {"a": 60000, "b": 30000}),                # proportional
        (500, {"a": 0, "b": 5}, {"a": 0, "b": 500}),                          # 0 days still listed
    ],
    ids=["remainder", "proportional", "zero-days"],
)
def test_known_cases(total, days, expected):
    assert split_mess_bill(total, days) == expected

def test_nobody_ate_raises_clear_error():
    with pytest.raises(ValueError, match="no attendance"):
        split_mess_bill(10000, {"a": 0, "b": 0})

def test_negative_input_rejected():
    with pytest.raises(ValueError):
        split_mess_bill(-1, {"a": 1})

# Property-based: Hypothesis invents hundreds of inputs, including weird ones.
@given(
    total=st.integers(min_value=0, max_value=10**9),
    days=st.dictionaries(st.text(min_size=1, max_size=5), st.integers(0, 31), min_size=1, max_size=40)
          .filter(lambda d: sum(d.values()) > 0),
)
def test_shares_always_sum_to_total(total, days):
    shares = split_mess_bill(total, days)
    assert sum(shares.values()) == total               # nobody loses or gains a paisa
    assert set(shares) == set(days)                    # everyone appears exactly once
    assert all(v >= 0 for v in shares.values())
```

Run it:

```bash
uv run pytest -q
```

You'll see failures like `assert {'a': 3333.33, ...} == {'a': 3334, ...}`, a `ZeroDivisionError` instead of `ValueError`, and Hypothesis printing a **minimal falsifying example** such as `total=1, days={'0': 1, '1': 1}`. Read every failure message — that's the skill.

Now the fix, using integer paise and the largest remainder method:

```python
def split_mess_bill(total: int, days_present: dict[str, int]) -> dict[str, int]:
    """Split `total` paise in proportion to days present. Shares always sum to total."""
    if total < 0 or any(d < 0 for d in days_present.values()):
        raise ValueError("total and days must be non-negative")
    total_days = sum(days_present.values())
    if total_days == 0:
        raise ValueError("no attendance recorded; cannot split the bill")

    # Integer division gives each person their floor share; remember the leftover fraction.
    floors: dict[str, int] = {}
    remainders: list[tuple[int, str]] = []
    for name, days in days_present.items():
        exact_num = total * days                        # exact share = exact_num / total_days
        floors[name] = exact_num // total_days
        remainders.append((exact_num % total_days, name))

    leftover = total - sum(floors.values())             # always < number of people
    # Give 1 paisa to the largest remainders; tie-break by name so results are deterministic.
    for _, name in sorted(remainders, key=lambda r: (-r[0], r[1]))[:leftover]:
        floors[name] += 1
    return floors
```

```bash
uv run pytest -q --cov=messbill --cov-report=term-missing
# ......                                                    [100%]
# Name                       Stmts   Miss  Cover   Missing
# src/messbill/__init__.py      16      0   100%
# 7 passed
```

All integer arithmetic: no float can sneak in, so the sum is exact by construction.

### Part B — TypeScript: Vitest for the bill splitter

```bash
cd .. && mkdir billsplit && cd billsplit
npm init -y && npm pkg set type=module scripts.test="vitest" scripts.test:ci="vitest run --coverage"
npm i -D vitest @vitest/coverage-v8 fast-check typescript
```

`src/split.ts` — split a restaurant bill with GST and optional tip, in paise:

```ts
export type SplitInput = { subtotalPaise: number; gstPercent: number; tipPercent: number; people: number };

const percentOf = (paise: number, pct: number) => Math.round((paise * pct) / 100); // round once, at the edge

export function splitBill({ subtotalPaise, gstPercent, tipPercent, people }: SplitInput): number[] {
  if (!Number.isInteger(subtotalPaise) || subtotalPaise < 0) throw new RangeError("subtotal must be whole paise ≥ 0");
  if (!Number.isInteger(people) || people < 1) throw new RangeError("need at least 1 person");
  if (gstPercent < 0 || tipPercent < 0) throw new RangeError("percentages cannot be negative");

  const total = subtotalPaise + percentOf(subtotalPaise, gstPercent) + percentOf(subtotalPaise, tipPercent);
  const base = Math.floor(total / people);
  const extra = total % people;                       // first `extra` people pay 1 paisa more
  return Array.from({ length: people }, (_, i) => base + (i < extra ? 1 : 0));
}
```

`src/split.test.ts`:

```ts
import { describe, expect, test } from "vitest";
import fc from "fast-check";
import { splitBill } from "./split";

describe("splitBill", () => {
  test("₹1,000 + 5% GST between 4 friends", () => {
    expect(splitBill({ subtotalPaise: 100_000, gstPercent: 5, tipPercent: 0, people: 4 }))
      .toEqual([26_250, 26_250, 26_250, 26_250]);
  });

  test.each([
    // subtotal, people, expected
    [10_000, 3, [3_334, 3_333, 3_333]],
    [1, 2, [1, 0]],
    [0, 5, [0, 0, 0, 0, 0]],
  ])("subtotal %i paise among %i people", (subtotalPaise, people, expected) => {
    expect(splitBill({ subtotalPaise, gstPercent: 0, tipPercent: 0, people })).toEqual(expected);
  });

  test("rejects zero people and fractional paise", () => {
    expect(() => splitBill({ subtotalPaise: 100, gstPercent: 0, tipPercent: 0, people: 0 })).toThrow(RangeError);
    expect(() => splitBill({ subtotalPaise: 10.5, gstPercent: 0, tipPercent: 0, people: 2 })).toThrow(/whole paise/);
  });

  test("property: shares sum to total and differ by at most 1 paisa", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10_000_000 }),       // up to ₹1 lakh
        fc.constantFrom(0, 5, 18, 40),                  // GST slabs since Sept 2025 (nil/5/18/40)
        fc.integer({ min: 0, max: 30 }),
        fc.integer({ min: 1, max: 50 }),
        (subtotalPaise, gstPercent, tipPercent, people) => {
          const shares = splitBill({ subtotalPaise, gstPercent, tipPercent, people });
          const total = subtotalPaise + Math.round(subtotalPaise * gstPercent / 100)
                      + Math.round(subtotalPaise * tipPercent / 100);
          expect(shares.reduce((a, b) => a + b, 0)).toBe(total);
          expect(Math.max(...shares) - Math.min(...shares)).toBeLessThanOrEqual(1);
        },
      ),
    );
  });
});
```

```bash
npm test            # watch mode: re-runs on save — keep it open while coding
npm run test:ci     # one run + coverage table, what CI uses
```

Try breaking it on purpose: change `i < extra` to `i <= extra`, save, and watch the property test fail with a tiny counter-example.

### Part C — GitHub Actions running both

`.github/workflows/ci.yml` at the repo root:

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:                       # every PR gets checked before merge

jobs:
  python:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: messbill
    steps:
      - uses: actions/checkout@v6
      # setup-uv's README pins a full commit SHA (supply-chain safety); the comment says which version
      - uses: astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951 # v10.4.2
      - run: uv sync --locked          # fail if uv.lock is out of date with pyproject.toml
      - run: uv run pytest --cov=messbill --cov-fail-under=90

  typescript:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: billsplit
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v6
        with:
          node-version: lts/*
          cache: npm
          cache-dependency-path: billsplit/package-lock.json
      - run: npm ci                     # exact install from the lockfile
      - run: npm run test:ci
```

The two jobs run in parallel on separate machines. Push, then open the **Actions** tab to watch.

## Today's challenge

**Problem statement:** Your hostel's mess secretary calculates each student's monthly share in Excel and is off by a few rupees every month; arguments follow. Your Day 5 bill splitter has a known rounding bug too. Make both calculations provably correct, and make it impossible to merge a change that breaks them.

**Must have:**
- Integer-paise implementations in Python and TS with input validation.
- At least: 3 example tests, 1 parametrized table, 2 error tests, 1 property test — per language.
- Coverage ≥ 90% enforced in CI.
- Workflow with two parallel jobs, triggered on push and PR; status badge in the README.
- Branch protection on `main` requiring the checks to pass.

**Stretch goals:**
- Port your actual Day 5 and Day 8 code here instead of the samples, and write a "bugs found" section.
- Mutation testing (`mutmut` for Python, Stryker for TS): how many deliberate bugs do your tests catch?
- Add a third job running `ruff check` and `tsc --noEmit`; run Python tests on a matrix of 3.12 and 3.13.

## Step-by-step plan

1. Create the repo layout; write the buggy Python version and the tests; run and read every failure.
2. Fix the Python code until green; check `--cov-report=term-missing` for missed lines.
3. Set up the TS project; write tests first for the splitter (TDD: red → green → refactor).
4. Break each function deliberately once and confirm a test catches it.
5. Add `ci.yml`, commit, push, watch the run; make one test fail on a branch and open a PR to see the red ✗.
6. Turn on branch protection (Settings → Rules → Rulesets → require status checks).
7. Add the badge and README.

## Ship it: deploy + push to GitHub

```bash
cd money-math
git init && git add . && git commit -m "Tested mess-bill + bill-split math with CI"
gh repo create money-math --public --source=. --push
gh run watch                     # follow the CI run from your terminal
```

Badge for the README (replace `<you>`):

```markdown
![CI](https://github.com/<you>/money-math/actions/workflows/ci.yml/badge.svg)
```

No secrets needed. If a later job needs one, store it in Settings → Secrets and variables → Actions and read it as `${{ secrets.NAME }}` — it is masked in logs. README: badge, how to run tests locally for each project, the rounding rule in plain words, and one example of a bug the property test found.

## How professionals do it (going deeper)

- **Test behaviour, not implementation.** Assert on outputs and observable effects. Tests that check private details break on every refactor and get deleted.
- **Fast feedback loop:** watch mode locally, the full suite in CI, and `pytest -x --lf` (stop at first failure, rerun last failures) while debugging.
- **Flaky tests are bugs.** Usual causes: real time (`Date.now()` — inject a clock or use `vi.useFakeTimers()`), random data without a seed, network calls, test order dependence. Quarantine and fix them; never just "re-run until green".
- **Property tests in production codebases** guard parsers, serializers, money and scheduling code; Hypothesis keeps a database of past failures and replays them.
- **CI hygiene:** pin action versions (major tags or full SHAs), install from lockfiles, cache dependencies, keep pipelines under ~10 minutes so people don't skip them. Day 31 goes deep on matrices, environments and deploys.
- **Common mistakes:** asserting `0.1 + 0.2 == 0.3` (use paise, `Decimal`, or `pytest.approx`/`toBeCloseTo` for real floats); tests with no assertions; catching too broad an exception; a test that passes even when the code is deleted (always see it fail first).

## Check yourself

1. Why does the fixed mess-bill function use integer division and remainders instead of `round(days * per_day)`?
<details><summary>Answer</summary>Rounding each share independently can make the sum differ from the total by a paisa or more. Floors plus distributing the leftover paise guarantees the sum is exact, and integers avoid float representation errors.</details>

2. What does a property test find that example tests usually miss?
<details><summary>Answer</summary>Edge cases you didn't think of: 1 paisa among many people, empty strings as names, huge numbers, everyone with 0 days but one. It also shrinks failures to a minimal reproducible example.</details>

3. Your coverage is 100% but users still hit a bug. How?
<details><summary>Answer</summary>Coverage only shows lines executed, not that results were checked or that all input combinations were tried. A line can run in a test whose assertions don't cover the buggy behaviour.</details>

4. What would happen in CI if you ran `npm install` instead of `npm ci`?
<details><summary>Answer</summary>`npm install` may resolve newer versions within your ranges and rewrite the lockfile, so CI might test different code than you ran locally. `npm ci` installs exactly the lockfile and fails if it's out of sync.</details>

5. A test passes locally but fails in CI only on Mondays. Name a likely cause and fix.
<details><summary>Answer</summary>The code or test depends on the real current date/time zone (CI runs in UTC). Inject the clock or use fake timers and a fixed timezone in tests.</details>

6. Why should you see a new test fail before making it pass?
<details><summary>Answer</summary>It proves the test can detect the bug. A test that never failed might not be running, might assert nothing, or might be checking the wrong thing.</details>

## Learn more

- [pytest documentation — Get started](https://docs.pytest.org/en/stable/getting-started.html)
- [Hypothesis documentation](https://hypothesis.readthedocs.io/en/latest/)
- [Vitest guide](https://vitest.dev/guide/)
- [fast-check documentation](https://fast-check.dev/)
- [GitHub Actions — Workflow syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax)
- [uv — Using uv in GitHub Actions](https://docs.astral.sh/uv/guides/integration/github/)
