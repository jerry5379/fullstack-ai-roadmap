# Day 8 — Python fundamentals (uv, types, control flow, functions)

> **Goal:** set up Python the modern way with uv, and understand how Python thinks — objects, names, types, control flow and functions — well enough to write clean, correct programs. · **Time:** ~5 hours · **You will ship:** a mess-bill calculator CLI for a hostel, on GitHub with a one-click Codespaces link

## Why this matters in the real world

Python runs the backends of Instagram and parts of Swiggy and Zerodha, nearly all of AI/ML (PyTorch,
the OpenAI and Anthropic SDKs), most data pipelines, and a huge amount of DevOps automation. In this course
it's your language for APIs (FastAPI), AI apps, scripts and infrastructure glue.

The mess bill is a real headache: every hostel mess has a daily rate, fixed costs (cook's salary, gas,
rent) and students who go home for a week and want a rebate. Someone computes it in Excel every month,
makes a mistake, and 200 students argue. A small, correct program fixes that.

## Concepts, explained simply

### Installing Python the modern way: uv

There are many ways to install Python and they fight each other ("works on my machine"). **uv** (by
Astral) is one fast tool that installs Python versions, creates virtual environments, manages
dependencies and runs your code. Analogy: instead of buying a stove, gas, utensils and groceries from
five shops, you get one well-stocked kitchen kit.

```bash
# macOS / Linux / WSL
curl -LsSf https://astral.sh/uv/install.sh | sh
# Windows PowerShell
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"

uv --version
uv python install          # installs the latest stable CPython if you don't have one
uv python list             # shows what's available/installed
```

**The engineer's version:** `uv init` creates a project with `pyproject.toml` (the standard project
manifest), `.python-version` (which interpreter), and on first run a `.venv/` (an isolated environment)
and `uv.lock` (exact versions of every dependency, for reproducible installs). `uv run file.py` makes sure
the environment matches the lockfile, then runs your code inside it — no manual "activate" needed.
`uv add httpx` adds a dependency and updates both files. Commit `pyproject.toml`, `uv.lock` and
`.python-version`; never commit `.venv/`.

### How Python runs your code

You write `.py` text → CPython compiles it to **bytecode** (cached in `__pycache__/`) → the CPython
virtual machine executes it line by line. No separate compile step, which is why Python feels
interactive. Try the REPL: `uv run python`, then type expressions.

### Names point to objects

In Python, **everything is an object** (numbers, strings, functions, classes) and variables are **names**
stuck on objects like sticky notes, not boxes holding values.

```python
a = [1, 2, 3]
b = a            # a second sticky note on the SAME list
b.append(4)
print(a)         # [1, 2, 3, 4]
print(a is b)    # True  — same object
print(a == [1, 2, 3, 4])   # True — equal value (different question!)
```

**The engineer's version:** objects have an identity (`id()`), a type, and a value. Some types are
**mutable** (list, dict, set) and some **immutable** (int, float, str, tuple, frozenset). "Changing" an
immutable object really creates a new one and moves the name. This is the same reference behaviour you
saw in JS objects on Day 5.

### Types: dynamic, strong, and hinted

- **Dynamic**: a name can point to any type over time.
- **Strong**: Python won't silently mix types — `"5" + 1` is a `TypeError` (JS would give `"51"`).
- **Type hints** (`def f(x: int) -> str:`) are not checked when the program runs, but tools like mypy,
  pyright and your editor read them to catch bugs early. Modern Python code is written with hints.

Numbers worth knowing:
- `int` has **unlimited size**: `2 ** 200` just works.
- `float` is the same IEEE-754 double as JS: `0.1 + 0.2 == 0.3` is `False`.
- `decimal.Decimal("0.1")` is exact decimal arithmetic — use it (or integer paise) for money.
- `7 / 2 == 3.5`, `7 // 2 == 3` (floor division), `7 % 2 == 1`, `divmod(7, 2) == (3, 1)`.

### Control flow

```python
days = 27
if days == 0:
    status = "away all month"
elif days < 15:
    status = "partial"
else:
    status = "regular"

for name in ["Asha", "Rohan"]:          # loop over any iterable
    print(name)

for i, name in enumerate(["Asha", "Rohan"], start=1):
    print(i, name)

while (line := input("> ")) != "":       # walrus: assign + test in one expression
    print("got", line)

match command.split():                  # structural pattern matching (3.10+)
    case ["add", name, days]:
        ...
    case ["quit" | "exit"]:
        ...
    case _:
        print("unknown command")
```

Indentation *is* the syntax — there are no braces. Use 4 spaces (your editor and `ruff format` handle it).

### Functions

A function is a named, reusable piece of logic with inputs (parameters) and an output (`return`).

```python
def student_bill(days_eaten: int, rate: Decimal, fixed_share: Decimal = Decimal(0)) -> Decimal:
    """Docstring: explain WHAT and WHY, shown by help() and your editor."""
    return days_eaten * rate + fixed_share

student_bill(27, Decimal("95"))                          # positional
student_bill(days_eaten=27, rate=Decimal("95"))          # keyword — clearer at call sites
```

**The engineer's version:** arguments are passed by *object reference* (the function gets a new name for
the same object). Default values are evaluated **once**, when the function is defined — so
`def add(item, bucket=[])` shares one list across all calls (a famous bug; use `bucket=None` then create
the list inside). Functions without `return` return `None`. Keep functions **pure** where you can
(output depends only on input, no printing or file I/O inside) — the same principle as Day 5.

### Errors are exceptions

Python signals problems by **raising exceptions**; you handle them with `try/except`. Catch the
*specific* exception you expect (`ValueError`), never a bare `except:` that also swallows typos and
Ctrl+C.

```python
try:
    days = int("twenty")
except ValueError as err:
    print(f"Not a number: {err}")
```

### `if __name__ == "__main__":`

When you run a file directly, Python sets `__name__` to `"__main__"`. When another file *imports* it,
`__name__` is the module name. This guard means "run `main()` only when executed directly", so tests and
other modules can import your functions without side effects.

## Live example: build it with me

```bash
uv init --no-package mess-bill        # creates main.py, pyproject.toml, .python-version, .gitignore, git repo
cd mess-bill
mv main.py mess_bill.py
uv add --dev ruff mypy                # dev tools: linter/formatter + type checker
```

`mess_bill.py`:

```python
"""Hostel mess-bill calculator.

Usage:
    uv run mess_bill.py --rate 95 --fixed 18000 --days 30
Then type one student per line:  name days_eaten   (blank line to finish)
"""

import argparse
from decimal import ROUND_HALF_UP, Decimal

PAISA = Decimal("0.01")  # money is rounded to paise, never left as a float


def rupees(value: Decimal) -> str:
    """Format Decimal('1234.5') as '₹1,234.50'."""
    return f"₹{value.quantize(PAISA, rounding=ROUND_HALF_UP):,}"


def split_fixed(fixed: Decimal, students: int) -> Decimal:
    """Fixed costs (cook salary, gas, rent) are shared equally."""
    if students <= 0:
        raise ValueError("need at least one student")
    return fixed / students


def student_bill(days_eaten: int, rate: Decimal, fixed_share: Decimal, month_days: int) -> Decimal:
    """Bill = days actually eaten * daily rate + equal share of fixed costs."""
    if not 0 <= days_eaten <= month_days:            # chained comparison, reads like maths
        raise ValueError(f"days eaten must be between 0 and {month_days}, got {days_eaten}")
    return days_eaten * rate + fixed_share


def parse_line(line: str) -> tuple[str, int]:
    """'Asha Patil 27' -> ('Asha Patil', 27). Names may contain spaces."""
    *name_parts, days_text = line.split()            # star-unpacking: everything but the last word
    if not name_parts:
        raise ValueError("expected: <name> <days>")
    return " ".join(name_parts), int(days_text)      # int() raises ValueError on 'abc'


def main() -> None:
    parser = argparse.ArgumentParser(description="Split a hostel mess bill fairly.")
    parser.add_argument("--rate", type=Decimal, required=True, help="cost of one day's meals, in rupees")
    parser.add_argument("--fixed", type=Decimal, default=Decimal(0), help="fixed monthly costs to split equally")
    parser.add_argument("--days", type=int, default=30, help="days in this month")
    args = parser.parse_args()

    students: list[tuple[str, int]] = []
    print("Enter: <name> <days eaten>   (empty line to finish)")
    while True:
        line = input("> ").strip()
        if not line:
            break
        try:
            name, days = parse_line(line)
            if not 0 <= days <= args.days:
                raise ValueError(f"days must be 0..{args.days}")
        except ValueError as err:
            print(f"  skipped: {err}")               # bad line? explain and keep going
            continue
        students.append((name, days))

    if not students:
        print("No students entered.")
        return

    share = split_fixed(args.fixed, len(students))
    total = Decimal(0)
    print(f"\n{'Name':<20}{'Days':>5}{'Bill':>14}")    # f-string alignment: < left, > right
    print("-" * 39)
    for name, days in students:
        bill = student_bill(days, args.rate, share, args.days)
        total += bill
        print(f"{name:<20}{days:>5}{rupees(bill):>14}")
    print("-" * 39)
    print(f"{'Total collected':<25}{rupees(total):>14}")


if __name__ == "__main__":
    main()
```

Run it (you can pipe input instead of typing — handy for testing):

```bash
printf 'Asha Patil 30\nRohan 22\nbad\nMeera 31\nKabir 0\n\n' | uv run mess_bill.py --rate 95 --fixed 18000
```

Expected output:

```
Enter: <name> <days eaten>   (empty line to finish)
>   skipped: expected: <name> <days>
>   skipped: days must be 0..30

Name                 Days          Bill
---------------------------------------
Asha Patil             30     ₹8,850.00
Rohan                  22     ₹8,090.00
Kabir                   0     ₹6,000.00
---------------------------------------
Total collected              ₹22,940.00
```

Check the maths: fixed ₹18,000 ÷ 3 = ₹6,000 each; Asha 30 × ₹95 + ₹6,000 = ₹8,850. ✔

Quality tools — run them like a professional before every commit:

```bash
uv run ruff format .        # consistent formatting
uv run ruff check .         # bugs and bad patterns
uv run mypy mess_bill.py    # type errors; try changing a hint to str and watch it complain
uv run mess_bill.py --help  # argparse wrote this help page for you
```

Explore in the REPL to build intuition:

```python
>>> from mess_bill import student_bill, split_fixed   # works thanks to the __main__ guard
>>> from decimal import Decimal
>>> 0.1 + 0.2, Decimal("0.1") + Decimal("0.2")
(0.30000000000000004, Decimal('0.3'))
>>> split_fixed(Decimal(1000), 3)
Decimal('333.3333333333333333333333333')
>>> student_bill(40, Decimal(95), Decimal(0), 30)
ValueError: days eaten must be between 0 and 30, got 40
```

## Today's challenge

**Problem statement:** the hostel mess secretary computes every student's bill in a spreadsheet each
month. Students who go home get a rebate; fixed costs are split; mistakes cause fights. Build a CLI the
secretary can run in 2 minutes that prints a correct, readable bill for every student.

**Must have:**
- `uv` project with `pyproject.toml`, `uv.lock`, `.python-version` committed.
- Inputs: daily rate, fixed costs, days in month, and each student's days eaten.
- Money in `Decimal`, displayed to the paisa with Indian grouping via `,`.
- Invalid lines are explained and skipped; the program never crashes with a traceback on bad input.
- Pure calculation functions separated from input/output, with type hints and docstrings.
- `ruff check` and `mypy` pass with zero errors.

**Stretch goals:**
- Rebate rule: students away ≥ 7 consecutive days (with leave approval) pay only 50% of the fixed share.
  Redistribute the difference fairly among the rest.
- Rounding: make the printed bills add up *exactly* to the collected total (distribute leftover paise —
  you did this in JS on Day 5).
- Read students from a CSV file with `--input students.csv` (preview of Day 9).
- Use `match` to support commands like `undo` and `list` while entering students.

## Step-by-step plan

1. Install uv; run `uv python install` and `uv run python -c "import sys; print(sys.version)"`.
2. Spend 20 minutes in the REPL with the snippets above: names vs objects, `Decimal`, `//`, `%`, f-strings.
3. `uv init --no-package mess-bill`; write `student_bill` and `split_fixed` first; test them in the REPL.
4. Add `parse_line` and try 10 awkward inputs (`"A 5"`, `"Mary Ann Joseph 12"`, `"x"`, `"y -3"`).
5. Add `main()` with argparse and the input loop; pipe test input with `printf`.
6. Run ruff and mypy; fix everything they report and understand each message.
7. Write the README, add the devcontainer (below), push, and open it in Codespaces to confirm it works.

## Ship it: deploy + push to GitHub

A CLI isn't "deployed" to a URL; it's shipped as a repo anyone can run in one click. Add
`.devcontainer/devcontainer.json` so GitHub Codespaces sets everything up:

```json
{
  "name": "mess-bill",
  "image": "mcr.microsoft.com/devcontainers/python:3",
  "postCreateCommand": "curl -LsSf https://astral.sh/uv/install.sh | sh && ~/.local/bin/uv sync",
  "customizations": { "vscode": { "extensions": ["ms-python.python", "charliermarsh.ruff"] } }
}
```

```bash
git add -A && git commit -m "Mess-bill CLI with Decimal money, validation, type hints"
gh repo create mess-bill --public --source=. --remote=origin --push
gh codespace create --repo "$(gh repo view --json nameWithOwner -q .nameWithOwner)"   # optional: test it
```

In the README add a badge/link: `https://codespaces.new/<your-user>/mess-bill` — anyone clicking it gets a
cloud VS Code with Python and uv ready. (Replit can also import GitHub repos — check their current plans.)
Codespaces has a free monthly quota for personal accounts; check GitHub's billing page, and stop
codespaces you're not using.

uv's default `.gitignore` already excludes `.venv` and `__pycache__`. No secrets are used today.

**README must contain:** what problem it solves, an example run (copy the output above), how to run
locally (`uv run mess_bill.py --rate 95 --fixed 18000`), the billing rules in plain words, and the
Codespaces link.

## How professionals do it (going deeper)

- **One tool, locked dependencies.** Teams commit `uv.lock` so CI, colleagues and production install
  identical versions. `uv sync --locked` fails if the lockfile is out of date — use it in CI.
- **Type hints everywhere new.** Large Python codebases (Instagram, Dropbox) adopted gradual typing
  because it catches whole classes of bugs before runtime. Run a type checker in CI.
- **Ruff** replaced a pile of older tools (flake8, isort, black for many teams) with one very fast tool.
- **Money:** `Decimal` with explicit rounding, or integers in paise. Decide where rounding happens (per
  line or on the total) and document it — accountants will ask.
- **CLI conventions:** print results to stdout, errors to stderr, exit with non-zero codes on failure
  (`sys.exit(1)`), support `--help`. Then your tool works in scripts and CI.
- **Debugging:** read the traceback **bottom-up** — the last line is the error, the lines above show
  the call chain. Use `breakpoint()` to drop into the debugger at any line (`n` next, `s` step,
  `p var` print, `c` continue).
- **Common mistakes:** mutable default arguments; `except:` swallowing everything; comparing floats with
  `==`; shadowing built-ins (`list = [...]`, `sum = 0`) and then wondering why `sum()` breaks.

## Check yourself

1. `a = [1, 2]; b = a; b += [3]` — what is `a`? And with `a = (1, 2); b = a; b += (3,)`?
<details><summary>Answer</summary>Lists are mutable and `+=` extends in place, so `a` is `[1, 2, 3]`. Tuples are immutable, so `b += (3,)` creates a new tuple and rebinds `b`; `a` stays `(1, 2)`.</details>

2. Why does `def add(x, items=[]): items.append(x); return items` misbehave on the second call?
<details><summary>Answer</summary>The default list is created once when the function is defined and reused on every call, so items from earlier calls remain. Use `items: list | None = None` and create a new list inside when it's `None`.</details>

3. Type hints say `days: int`, but you call `student_bill("27", ...)`. Does Python stop you at runtime?
<details><summary>Answer</summary>No — hints aren't enforced at runtime. `"27" * Decimal(95)` raises a `TypeError` at that point. A type checker (mypy) would have flagged the wrong argument type before running.</details>

4. What would happen if you deleted the `if __name__ == "__main__":` guard and imported `student_bill` from another file?
<details><summary>Answer</summary>Importing runs the module top to bottom, so `main()` would run — parsing command-line args and waiting for input — just because you imported a function.</details>

5. Why does `uv run` not need you to "activate" a virtual environment?
<details><summary>Answer</summary>uv finds the project's `.venv`, syncs it with `uv.lock` if needed, and runs the command using that environment's interpreter directly. Activation only modifies your shell's PATH as a convenience; it isn't required.</details>

6. Your teammate's script works on their laptop but fails on yours with `ModuleNotFoundError`. What files would make the setup reproducible?
<details><summary>Answer</summary>`pyproject.toml` (declared dependencies), `uv.lock` (exact resolved versions) and `.python-version` (interpreter version). With those committed, `uv sync` (or `uv run`) recreates the same environment.</details>

7. Why is `except Exception:` around your entire `main()` usually a bad idea?
<details><summary>Answer</summary>It hides real bugs (typos, wrong types) behind a generic message and makes debugging hard. Catch the specific exceptions you expect at the place you can handle them; let unexpected ones crash loudly with a traceback.</details>

## Learn more

- [uv documentation: Working on projects](https://docs.astral.sh/uv/guides/projects/)
- [The Python Tutorial (official)](https://docs.python.org/3/tutorial/)
- [Python docs: decimal — Decimal fixed-point arithmetic](https://docs.python.org/3/library/decimal.html)
- [Python docs: argparse tutorial](https://docs.python.org/3/howto/argparse.html)
- [Ruff documentation](https://docs.astral.sh/ruff/)
- [mypy: Type hints cheat sheet](https://mypy.readthedocs.io/en/stable/cheat_sheet_py3.html)
