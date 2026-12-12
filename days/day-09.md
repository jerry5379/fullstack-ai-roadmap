# Day 9 — Python in depth: data structures, OOP, files, modules, venv/uv

> **Goal:** choose the right data structure, model a domain with classes, persist data safely to JSON/CSV, and organise code into modules and packages inside a proper environment. · **Time:** ~5 hours · **You will ship:** a college library management CLI that saves to JSON and imports/exports CSV, on GitHub

## Why this matters in the real world

Every backend you will build is: data structures in memory + rules about them + saving them somewhere.
A college library still running on a register (or a 2009 Access database) has the same problems as a
bank: "who has this book?", "is it overdue?", "don't issue the same copy twice", "don't lose data when
the power cuts". Choosing a dict instead of a list can turn a 10-second lookup into an instant one;
writing a file the wrong way can corrupt a year of records. Today's habits — clean classes, one module
per responsibility, atomic writes, isolated environments — are what make code survive in a team.

## Concepts, explained simply

### The four built-in data structures

| Type | Looks like | Think of it as | Lookup by | Use when |
|---|---|---|---|---|
| `list` | `[b1, b2, b3]` | a numbered queue | position, O(1); search by value O(n) | order matters, duplicates OK |
| `tuple` | `("Asha", 2)` | a sealed envelope | position | fixed-shape records, dict keys |
| `dict` | `{"978…": book}` | a phone book | key, **O(1)** average | look things up by ID |
| `set` | `{"CS", "IT"}` | a guest list | membership, **O(1)** | uniqueness, "is X in here?" |

**The engineer's version:** `dict` and `set` are **hash tables**: Python hashes the key to find a slot
directly, so lookups don't scan. That's why keys must be immutable (hashable) — a list can't be a dict key,
a tuple can. Dicts preserve insertion order (guaranteed since 3.7). "O(n)" means time grows with the
number of items; "O(1)" means it doesn't. Searching 50,000 books in a list by ISBN = up to 50,000
comparisons; in a dict = about one. Day 13 goes deep on Big-O.

Comprehensions build collections in one readable expression:

```python
titles = [b.title for b in books if b.available]            # list
by_isbn = {b.isbn: b for b in books}                        # dict
authors = {b.author for b in books}                         # set (unique)
total_fines = sum(b.fine_on(today) for b in books)          # generator: no temporary list
```

The standard library adds `collections.Counter`, `defaultdict`, `deque` (fast queue at both ends),
and `heapq` (priority queue). Know they exist.

### Classes: bundling data with the rules about it

A class is a blueprint; an object is a thing built from it. Analogy: "Book" is the idea on a library
form (title, author, ISBN, borrower); each physical book is an object with its own values. **Methods**
are what you can do with it ("issue", "return").

```python
from dataclasses import dataclass

@dataclass                      # auto-generates __init__, __repr__, __eq__
class Book:
    isbn: str
    title: str
    author: str
    borrower: str | None = None

    @property                   # computed attribute: book.available, no parentheses
    def available(self) -> bool:
        return self.borrower is None
```

**The engineer's version:**
- `self` is the object the method was called on — `book.available` is really `Book.available.fget(book)`.
- **Encapsulation:** rules live next to the data. `Library.issue()` checks availability *and* sets the
  due date, so no other code can issue a book "wrongly".
- **Dunder methods** (`__repr__`, `__eq__`, `__len__`, `__iter__`) plug your objects into Python's
  syntax — `len(library)`, `for b in library`.
- **Composition over inheritance:** a `Library` *has* books (a dict of them) rather than *being* a dict.
  Use inheritance for true "is-a" relationships, such as custom exceptions: `class LibraryError(Exception)`.
- **Domain logic separate from I/O:** the `models` module never prints or reads files. This one rule makes
  code testable and lets you put the same classes behind a web API on Day 21.

### Files: text, encodings, and not losing data

```python
from pathlib import Path
path = Path("library.json")
text = path.read_text(encoding="utf-8")      # always say utf-8 (Windows defaults can differ)
with path.open("w", encoding="utf-8") as f:  # 'with' closes the file even if an error happens
    f.write(text)
```

**The engineer's version:** a `with` block uses a *context manager* — `__enter__`/`__exit__` guarantee
cleanup. JSON maps to Python cleanly (object↔dict, array↔list) but has no dates, so convert with
`date.isoformat()` / `date.fromisoformat()`. CSV is just text with commas; always use the `csv` module
(it handles quotes and commas inside fields like `"Martin, Robert C."`) and open with `newline=""`.

**Atomic writes:** if the program crashes halfway through writing `library.json`, you're left with half
a file and lose everything. Write to `library.tmp` first, then `tmp.replace(path)` — a rename is atomic
on the same filesystem, so the file is always either the old version or the new one.

### Modules, packages and imports

A **module** is a `.py` file. A **package** is a folder of modules (with `__init__.py`). `import
library.models` finds `library/models.py` by searching `sys.path` — the script's folder (or the current
directory with `-m`), then the environment's `site-packages`.

```
library-cli/
├── pyproject.toml
├── library/
│   ├── __init__.py      # marks the package
│   ├── __main__.py      # runs on: python -m library
│   ├── models.py        # Book, Library, LibraryError  (no I/O)
│   └── storage.py       # JSON/CSV load + save          (no printing)
└── books.csv
```

Avoid circular imports (A imports B imports A) by keeping dependencies one-directional:
`__main__ → storage → models`.

### Virtual environments, demystified

A virtual environment is just a folder (`.venv/`) containing a link to a Python interpreter and its own
`site-packages/` where libraries get installed. Analogy: each project gets its own pencil box, so
project A's sharp HB pencil doesn't get swapped for project B's blunt 2B. Without it, all projects share
one global set of packages and version clashes are inevitable.

```bash
python3 -m venv .venv && source .venv/bin/activate   # the classic way (what uv automates)
which python                                         # .../library-cli/.venv/bin/python
python -c "import sys; print(sys.prefix)"            # points inside .venv
```

uv creates and manages `.venv` for you, resolves versions into `uv.lock`, and is far faster than pip.
`uv run` = "sync the venv, then run inside it".

## Live example: build it with me

```bash
uv init --no-package library-cli && cd library-cli
rm main.py && mkdir library && touch library/__init__.py
```

`library/models.py` — the domain, pure Python, no I/O:

```python
"""Domain objects: what a Book and a Library ARE, with no file or terminal code."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta

LOAN_DAYS = 14
FINE_PER_DAY = 2  # rupees


class LibraryError(Exception):
    """Raised when a library rule is broken (e.g. issuing a book that is out)."""


@dataclass
class Book:
    isbn: str
    title: str
    author: str
    borrower: str | None = None
    due: date | None = None

    @property
    def available(self) -> bool:
        return self.borrower is None

    def fine_on(self, today: date) -> int:
        if self.due is None or today <= self.due:
            return 0
        return (today - self.due).days * FINE_PER_DAY      # date - date = timedelta


@dataclass
class Library:
    books: dict[str, Book] = field(default_factory=dict)   # isbn -> Book; never a mutable default!

    def add(self, book: Book) -> None:
        if book.isbn in self.books:                         # O(1) membership test
            raise LibraryError(f"ISBN {book.isbn} already exists")
        self.books[book.isbn] = book

    def get(self, isbn: str) -> Book:
        try:
            return self.books[isbn]
        except KeyError:
            raise LibraryError(f"no book with ISBN {isbn}") from None   # hide the internal KeyError

    def issue(self, isbn: str, member: str, today: date) -> Book:
        book = self.get(isbn)
        if not book.available:
            raise LibraryError(f"'{book.title}' is already issued to {book.borrower}")
        book.borrower, book.due = member, today + timedelta(days=LOAN_DAYS)
        return book

    def return_book(self, isbn: str, today: date) -> int:
        book = self.get(isbn)
        if book.available:
            raise LibraryError(f"'{book.title}' is not issued")
        fine = book.fine_on(today)
        book.borrower, book.due = None, None
        return fine

    def search(self, text: str) -> list[Book]:
        needle = text.casefold()                            # casefold > lower for Unicode
        return [b for b in self.books.values() if needle in b.title.casefold() or needle in b.author.casefold()]

    def overdue(self, today: date) -> list[Book]:
        return sorted((b for b in self.books.values() if b.fine_on(today) > 0), key=lambda b: b.due or today)
```

`library/storage.py` — the only module that touches files:

```python
"""Saving and loading. The only module that knows about files."""

from __future__ import annotations

import csv
import json
from dataclasses import asdict
from datetime import date
from pathlib import Path

from library.models import Book, Library


def save(library: Library, path: Path) -> None:
    rows = []
    for book in library.books.values():
        row = asdict(book)                                     # dataclass -> dict
        row["due"] = book.due.isoformat() if book.due else None   # date -> "2026-12-26"
        rows.append(row)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(rows, indent=2, ensure_ascii=False), encoding="utf-8")
    tmp.replace(path)  # atomic rename: never a half-written file


def load(path: Path) -> Library:
    library = Library()
    if not path.exists():
        return library
    for row in json.loads(path.read_text(encoding="utf-8")):
        due = date.fromisoformat(row["due"]) if row["due"] else None
        library.add(Book(**{**row, "due": due}))              # ** unpacks dict into keyword args
    return library


def import_csv(library: Library, path: Path) -> int:
    with path.open(newline="", encoding="utf-8") as f:
        count = 0
        for row in csv.DictReader(f):  # each row is a dict keyed by the header line
            library.add(Book(isbn=row["isbn"].strip(), title=row["title"].strip(), author=row["author"].strip()))
            count += 1
    return count


def export_csv(library: Library, path: Path) -> None:
    with path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.writer(f)
        writer.writerow(["isbn", "title", "author", "borrower", "due"])
        for b in library.books.values():
            writer.writerow([b.isbn, b.title, b.author, b.borrower or "", b.due or ""])
```

`library/__main__.py` — the CLI layer (argparse subcommands + `match`):

```python
"""Command-line interface: `python -m library <command> ...`"""

from __future__ import annotations

import argparse
import sys
from datetime import date
from pathlib import Path

from library import storage
from library.models import Book, LibraryError

DB = Path("library.json")


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="library", description="College library manager")
    p.add_argument("--today", type=date.fromisoformat, default=date.today(), help="pretend date (for testing)")
    sub = p.add_subparsers(dest="command", required=True)
    add = sub.add_parser("add", help="add a book")
    for name in ("isbn", "title", "author"):
        add.add_argument(name)
    issue = sub.add_parser("issue", help="issue a book to a member")
    issue.add_argument("isbn")
    issue.add_argument("member")
    sub.add_parser("return", help="return a book").add_argument("isbn")
    sub.add_parser("search", help="search title/author").add_argument("text")
    sub.add_parser("overdue", help="list overdue books")
    sub.add_parser("import", help="import books from CSV").add_argument("csv_path", type=Path)
    sub.add_parser("export", help="export all books to CSV").add_argument("csv_path", type=Path)
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    lib = storage.load(DB)
    try:
        match args.command:
            case "add":
                lib.add(Book(args.isbn, args.title, args.author))
                print(f"Added '{args.title}'.")
            case "issue":
                book = lib.issue(args.isbn, args.member, args.today)
                print(f"Issued '{book.title}' to {book.borrower}, due {book.due}.")
            case "return":
                fine = lib.return_book(args.isbn, args.today)
                print(f"Returned. Fine: ₹{fine}" if fine else "Returned on time.")
            case "search":
                for b in lib.search(args.text):
                    status = "available" if b.available else f"issued to {b.borrower} (due {b.due})"
                    print(f"{b.isbn}  {b.title} — {b.author}  [{status}]")
            case "overdue":
                for b in lib.overdue(args.today):
                    print(f"{b.title}: {b.borrower}, due {b.due}, fine ₹{b.fine_on(args.today)}")
            case "import":
                print(f"Imported {storage.import_csv(lib, args.csv_path)} books.")
            case "export":
                storage.export_csv(lib, args.csv_path)
                print(f"Wrote {args.csv_path}.")
    except LibraryError as err:
        print(f"error: {err}", file=sys.stderr)       # errors to stderr
        return 1                                       # non-zero exit code = failure
    storage.save(lib, DB)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
```

`books.csv`:

```
isbn,title,author
9780262046305,Introduction to Algorithms,Cormen
9781492056355,Fluent Python,Luciano Ramalho
9780132350884,Clean Code,Robert C. Martin
```

Run a full story (`--today` lets us time-travel to test fines):

```bash
uv run python -m library import books.csv
uv run python -m library add 9788173711466 "Wings of Fire" "A. P. J. Abdul Kalam"
uv run python -m library --today 2026-12-01 issue 9781492056355 "Asha (CS-2)"
uv run python -m library issue 9781492056355 Rohan
uv run python -m library search python
uv run python -m library --today 2026-12-20 overdue
uv run python -m library --today 2026-12-20 return 9781492056355
uv run python -m library export out.csv
```

Expected output:

```
Imported 3 books.
Added 'Wings of Fire'.
Issued 'Fluent Python' to Asha (CS-2), due 2026-12-15.
error: 'Fluent Python' is already issued to Asha (CS-2)
9781492056355  Fluent Python — Luciano Ramalho  [issued to Asha (CS-2) (due 2026-12-15)]
Fluent Python: Asha (CS-2), due 2026-12-15, fine ₹10
Returned. Fine: ₹10
Wrote out.csv.
```

Open `library.json` to see exactly what was saved. Run `echo $?` after the failed `issue` — it prints `1`.

## Today's challenge

**Problem statement:** your college library tracks 8,000 books and 1,500 students in a paper register.
Librarians can't answer "who has *Fluent Python*?" without flipping pages, overdue fines are guessed, and
the same copy sometimes gets issued twice. Build a CLI that is fast, never corrupts its data, and can
bulk-import the existing catalogue from a spreadsheet export (CSV).

**Must have:**
- `models.py` (no I/O), `storage.py` (no printing), `__main__.py` (CLI) — one-direction imports.
- Books stored in a `dict` keyed by ISBN; members tracked (add a `Member` dataclass with a borrow limit of 3).
- Commands: add, issue, return (with fine), search, overdue, import CSV, export CSV, plus `members`.
- Atomic JSON saves; dates round-trip correctly; errors go to stderr with exit code 1.
- Type hints throughout; `ruff check` and `mypy` clean.

**Stretch goals:**
- Multiple copies per title (`Title` has many `Copy` objects with their own barcode).
- A reservation queue per title using `collections.deque`; returning a book notifies the next person.
- Import reports bad rows (missing ISBN, duplicates) with line numbers instead of stopping at the first.
- Generate 50,000 fake books and time `search` vs an ISBN lookup with `time.perf_counter()`.

## Step-by-step plan

1. Sketch the classes on paper: fields, methods, and which rules each method enforces.
2. Write `models.py`; exercise it in the REPL (`uv run python`, `from library.models import *`).
3. Write `storage.py`; save, open the JSON file, load it back, compare with `==` (dataclasses compare by value).
4. Write the CLI; run the full story above.
5. Kill it mid-save on purpose: add `time.sleep(5)` before `tmp.replace` and press Ctrl+C. `library.json` is intact.
6. Add `Member` and the borrow limit; add the `members` command.
7. `uv add --dev ruff mypy`; make both pass; write the README; push.

## Ship it: deploy + push to GitHub

```bash
printf "library.json\nout.csv\n*.tmp\n" >> .gitignore    # real member data stays out of Git
git add -A && git commit -m "Library CLI: dataclasses, dict index, atomic JSON, CSV import/export"
gh repo create library-cli --public --source=. --remote=origin --push
```

Commit a small `sample_books.csv`, but never a real `library.json` with students' names — that's
personal data. Add the Day 8 devcontainer so it opens in Codespaces too.

**README must contain:** the command list with examples, the data model (classes and fields), the file
format of `library.json`, design decisions (why dict by ISBN, why atomic writes, why three modules), and
how to run it with uv.

## How professionals do it (going deeper)

- **Layered architecture.** Domain (models) ← services/use cases ← adapters (CLI, HTTP API, database).
  On Day 21 you'll put a FastAPI layer on top of this exact `Library` class; on Day 23 swap `storage.py`
  for PostgreSQL. If the layers are clean, nothing else changes.
- **JSON files don't scale to many writers.** Two librarians saving at once means one overwrites the
  other (a *lost update*). Databases solve this with transactions and locking (Day 22).
- **Validation at the boundary.** CSV and JSON from outside are untrusted. Pydantic (Day 12) validates
  and converts types in one step; we do it by hand today.
- **Packaging.** For a tool people install (`uv tool install library-cli`), use `uv init --package`
  with a `src/` layout and a `[project.scripts]` entry point. Apps and scripts can stay simple.
- **Dataclass options:** `@dataclass(frozen=True)` for immutable value objects, `slots=True` for less
  memory when you have millions of objects.
- **Debugging imports:** `ModuleNotFoundError: library` usually means you ran from the wrong directory.
  Print `sys.path` and check `python -c "import library; print(library.__file__)"`.
- **Common mistakes:** opening CSV without `newline=""` (blank lines on Windows); forgetting
  `encoding="utf-8"` (names like "Ramalho" are fine, but "José" or Devanagari break); mutable class
  attributes shared by all instances; catching `KeyError` too broadly and hiding bugs.

## Check yourself

1. Why is `books` a `dict[str, Book]` instead of a `list[Book]`? When would a list be the better choice?
<details><summary>Answer</summary>Most operations look up a book by ISBN; a dict does that in O(1) average time, a list needs an O(n) scan. A list is better when order matters and you mostly iterate (e.g. a history log), or for small collections where simplicity wins.</details>

2. What would go wrong if `Library` used `books: dict = {}` as a plain class-level default instead of `field(default_factory=dict)`?
<details><summary>Answer</summary>Every `Library` instance would share the same dict, so books added to one library would appear in all of them. (`@dataclass` actually refuses mutable defaults and raises a `ValueError` to protect you — hence `default_factory`.)</details>

3. The program crashes while writing `library.json` directly with `write_text`. What can the file look like afterwards, and how does our approach prevent that?
<details><summary>Answer</summary>Truncated or empty — `write_text` first empties the file, then writes. We write the complete data to `library.tmp` and then rename it over the original; the rename is atomic, so readers see either the complete old file or the complete new one.</details>

4. Why can a `tuple` be a dict key but a `list` cannot?
<details><summary>Answer</summary>Dict keys must be hashable, and their hash must never change. Tuples (of immutable items) are immutable, so their hash is stable; lists can change after insertion, which would break the hash table, so lists are unhashable.</details>

5. Why does `models.py` raise `LibraryError` instead of printing "Book not available"?
<details><summary>Answer</summary>The model doesn't know who is calling it — a CLI, a web API, a test. Raising lets each caller decide how to present the problem (print to stderr, return HTTP 409, assert in a test). Printing would hard-wire the model to the terminal.</details>

6. You `pip install requests` globally, and project A needs `requests 2.28` while project B needs `2.34`. What breaks, and how do virtual environments fix it?
<details><summary>Answer</summary>Only one version can be installed globally, so one project breaks. Each virtual environment has its own `site-packages`, so A and B each get the version their lockfile specifies.</details>

## Learn more

- [Python tutorial: Data structures](https://docs.python.org/3/tutorial/datastructures.html)
- [Python tutorial: Classes](https://docs.python.org/3/tutorial/classes.html)
- [Python docs: dataclasses](https://docs.python.org/3/library/dataclasses.html)
- [Python tutorial: Modules and packages](https://docs.python.org/3/tutorial/modules.html)
- [Python docs: pathlib](https://docs.python.org/3/library/pathlib.html)
- [uv documentation: Projects concept (venv, lockfile)](https://docs.astral.sh/uv/concepts/projects/)
