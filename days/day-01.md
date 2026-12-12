# Day 1 — How the internet works + terminal + Git

> **Goal:** understand what really happens when you open a website, get fluent in the terminal and Git, and publish your first page. · **Time:** ~5 hours · **You will ship:** a one-page college club website on GitHub Pages

## Why this matters in the real world

When you tap "Order" on Swiggy, your phone looks up an address (DNS), opens a connection (TCP), locks it
(TLS), and sends a short text message (HTTP) to a server in a data centre. Every bug you will ever chase in
a web app — "site is down", "works on my laptop", "SSL error", "it's slow only in Chennai" — lives in one
of those steps. Engineers who know the layers fix outages in minutes; the rest guess.

Git is the other daily tool. Every company — Zomato, Razorpay, Google — keeps its code in Git. Every
change is a commit, every feature is a branch, every release is a merge. And everything you do in this
course you will do from a terminal, because servers have no mouse.

## Concepts, explained simply

### Clients, servers, and the request/response loop

A **server** is just a computer that waits for messages and answers them. A **client** (your browser,
your phone app, a Python script) sends a message and waits for the answer. Analogy: you (client) write a
letter to the college office (server) asking for your marksheet; the office replies with an envelope.

**The engineer's version:** the web is built on HTTP, a request/response protocol. A request has a
*method* (`GET`, `POST`…), a *path* (`/menu`), *headers* (metadata like `Host`, `User-Agent`), and an
optional *body*. A response has a *status code* (`200 OK`, `404 Not Found`, `500 Internal Server Error`),
headers (`Content-Type: text/html`), and a body (the HTML, JSON, image…).

### The four steps behind one URL

```mermaid
sequenceDiagram
    participant B as Browser
    participant D as DNS resolver
    participant S as Server (185.199.108.153)
    B->>D: What is the IP of club.example.org?
    D-->>B: 185.199.108.153
    B->>S: TCP handshake (SYN, SYN-ACK, ACK) on port 443
    B->>S: TLS handshake (check certificate, agree on keys)
    B->>S: GET / HTTP/1.1  Host: club.example.org
    S-->>B: 200 OK + HTML
    B->>S: GET /style.css, GET /logo.png ...
```

1. **DNS** — the internet's phonebook. Names (`github.com`) are for humans; machines route by **IP
   address** (`140.82.112.3`). Your computer asks a *resolver* (often your ISP's or `1.1.1.1`), which
   asks the root servers → `.com` servers → GitHub's own name servers. Answers are **cached** for a time
   called the TTL, which is why a DNS change can take hours to "spread".
2. **TCP** — a reliable pipe. The internet itself loses and reorders packets; TCP numbers every byte,
   re-sends lost ones, and hands them to the app in order. Analogy: a courier who gets a signature for
   every parcel. A **port** is the door number on the machine: 80 for HTTP, 443 for HTTPS, 22 for SSH.
3. **TLS** — encryption plus identity. The server shows a **certificate** signed by a trusted authority
   saying "I really am github.com". Without it, anyone on the café Wi-Fi could read or change your traffic.
   HTTPS = HTTP inside TLS.
4. **HTTP** — the actual conversation. The browser then parses the HTML, finds CSS/JS/images, and makes
   more requests for each.

**The engineer's version:** this is the layered model — link (Wi-Fi/Ethernet) → IP (addressing and
routing, best effort) → TCP (reliability, ordering, congestion control) → TLS (confidentiality,
integrity, authentication) → HTTP (application semantics). HTTP/2 multiplexes many requests on one TCP
connection; HTTP/3 runs over QUIC (on UDP) to avoid TCP's head-of-line blocking. You do not need those
details today, but you should know the layers exist.

### Static sites vs dynamic sites

A **static site** is a folder of files (HTML, CSS, images) that the server hands out unchanged — like a
notice board. A **dynamic site** runs code per request (logins, carts, search). Static sites are fast,
cheap and nearly impossible to hack, which is why GitHub Pages hosts them free. Our club site is static.

### The terminal: talking to the computer in sentences

The terminal is a text interface to the operating system. Analogy: instead of pointing at things in a shop,
you tell the shopkeeper exactly what you want. It is faster, repeatable, and scriptable.

| Command | Meaning | Example |
|---|---|---|
| `pwd` | print working directory (where am I?) | `pwd` |
| `ls -la` | list files, including hidden ones | `ls -la` |
| `cd` | change directory (`..` = up one, `~` = home) | `cd ~/code` |
| `mkdir -p` | make a folder (and parents) | `mkdir -p club-site/images` |
| `touch` | create an empty file | `touch index.html` |
| `cat` / `less` | print / page through a file | `less README.md` |
| `cp` / `mv` / `rm` | copy / move or rename / delete (no recycle bin!) | `mv old.html index.html` |
| `grep` | search text | `grep -n "title" index.html` |
| `\|` (pipe) | send one command's output into another | `ls \| grep html` |
| `>` / `>>` | write / append output to a file | `echo "hi" > note.txt` |

**The engineer's version:** the terminal runs a **shell** (zsh on macOS, bash on most Linux, PowerShell
on Windows — use WSL2 or Git Bash on Windows for this course). Every program has three streams: stdin,
stdout, stderr. Every program exits with a code: `0` means success, anything else means failure (`echo $?`
shows the last one). CI systems, Docker, and deploy scripts all depend on exit codes. `PATH` is the list of
folders the shell searches when you type a command name (`echo $PATH`, `which git`).

### Git: a time machine for folders

Git takes **snapshots** (commits) of your project. Each commit records *what* changed, *who*, *when*, and
*why* (the message), and points to its parent commit — so history is a chain you can walk back.

```
working folder  --git add-->  staging area  --git commit-->  local repo  --git push-->  GitHub
  (edit files)               ("this goes in               (history on            (shared copy)
                               the next photo")             your laptop)
```

- **Branch** = a movable name pointing at a commit. You make a branch to try something without touching
  `main`. Analogy: photocopying your essay to try a new ending.
- **Merge** = combine a branch back. If both sides changed the same lines differently, Git stops and asks
  you to resolve a **conflict**.
- **Remote** = another copy (usually on GitHub) named `origin`. `push` sends commits, `pull` fetches and
  merges others' commits.
- **`.gitignore`** = files Git must never track: secrets (`.env`), dependencies (`node_modules/`,
  `.venv/`), OS junk (`.DS_Store`), build output.

**The engineer's version:** a commit is identified by a SHA hash of its content plus its parent's hash,
which makes history tamper-evident. A branch is a 41-byte file containing a hash. `HEAD` is "the commit
you are on now". A *fast-forward* merge just moves the branch pointer; a *three-way* merge creates a new
commit with two parents. Because branches are so cheap, professionals branch for every change and merge
through **pull requests** that get reviewed.

## Live example: build it with me

### Part A — watch the internet with Python (side quest, 15 min)

Save this as `peek.py` anywhere and run `python3 peek.py github.com`. It does by hand what your browser
does in every page load.

```python
"""See the internet's layers with your own eyes: DNS -> TCP -> TLS -> HTTP."""

import socket
import ssl
import sys
import time

host = sys.argv[1] if len(sys.argv) > 1 else "example.com"

# 1. DNS: turn a name into an IP address (like looking up a contact's number)
t0 = time.perf_counter()
ip = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)[0][4][0]
t1 = time.perf_counter()
print(f"DNS   {host} -> {ip}  ({(t1 - t0) * 1000:.0f} ms)")

# 2. TCP: open a reliable two-way pipe to port 443 on that machine
raw = socket.create_connection((ip, 443), timeout=10)
t2 = time.perf_counter()
print(f"TCP   connected to {ip}:443  ({(t2 - t1) * 1000:.0f} ms)")

# 3. TLS: encrypt the pipe and check the certificate really is for `host`
ctx = ssl.create_default_context()
conn = ctx.wrap_socket(raw, server_hostname=host)
t3 = time.perf_counter()
subject = dict(x[0] for x in conn.getpeercert()["subject"])
print(f"TLS   {conn.version()} cert for {subject['commonName']}  ({(t3 - t2) * 1000:.0f} ms)")

# 4. HTTP: send plain text asking for the page, then read the reply
request = f"GET / HTTP/1.1\r\nHost: {host}\r\nConnection: close\r\nUser-Agent: peek.py\r\n\r\n"
conn.sendall(request.encode())
reply = b""
while chunk := conn.recv(4096):      # keep reading until the server closes
    reply += chunk
conn.close()
t4 = time.perf_counter()
head, _, body = reply.partition(b"\r\n\r\n")   # headers and body are split by a blank line
print(f"HTTP  {head.splitlines()[0].decode()}  ({(t4 - t3) * 1000:.0f} ms, {len(body)} body bytes)")
for line in head.decode(errors="replace").splitlines()[1:6]:
    print(f"      {line}")
```

Expected output (numbers will differ):

```
DNS   github.com -> 4.187.247.160  (74 ms)
TCP   connected to 4.187.247.160:443  (10 ms)
TLS   TLSv1.3 cert for github.com  (23 ms)
HTTP  HTTP/1.1 200 OK  (107 ms, 539932 body bytes)
```

Notice the HTTP request is just text with `\r\n` line endings. Try `curl -v https://github.com -o /dev/null`
and `dig github.com` (or `nslookup`) to see the same steps from the command line.

### Part B — one-time setup

```bash
git --version                      # any 2.4x+ is fine
git config --global user.name "Your Name"
git config --global user.email "you@example.com"   # same email as your GitHub account
git config --global init.defaultBranch main
gh --version || echo "install GitHub CLI: https://cli.github.com"
gh auth login                       # choose GitHub.com, HTTPS, login with browser
```

### Part C — the club site, with real Git history

```bash
mkdir -p ~/code/club-site && cd ~/code/club-site
git init                                     # creates the hidden .git folder
printf ".DS_Store\n.env\nnode_modules/\n.venv/\n" > .gitignore
```

Create `index.html`:

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Byte Club — VJTI Coding Club</title>
  <meta name="description" content="Weekly coding sessions, hackathons and talks at VJTI.">
  <style>
    body { font-family: system-ui, sans-serif; max-width: 48rem; margin: 2rem auto; padding: 0 1rem; line-height: 1.6; }
    header { border-bottom: 3px solid #f97316; }
    .event { background: #fff7ed; padding: 1rem; border-radius: 8px; margin: 1rem 0; }
  </style>
</head>
<body>
  <header>
    <h1>Byte Club</h1>
    <p>The coding club of VJTI. Beginners welcome.</p>
  </header>
  <main>
    <h2>What we do</h2>
    <ul>
      <li>Saturday build sessions (Lab 3, 4–6 pm)</li>
      <li>Monthly mini-hackathon</li>
      <li>Talks by alumni working at product companies</li>
    </ul>
    <h2>Next event</h2>
    <div class="event">
      <strong>Intro to Git</strong> — Sat 10 Jan, 4 pm, Lab 3
    </div>
    <h2>Join</h2>
    <p>Mail <a href="mailto:byteclub@example.org">byteclub@example.org</a> or meet us after class.</p>
  </main>
  <footer><small>&copy; 2027 Byte Club</small></footer>
</body>
</html>
```

```bash
open index.html                    # macOS; Linux: xdg-open index.html; WSL: explorer.exe index.html
git status                         # index.html and .gitignore are "untracked"
git add .gitignore index.html      # stage them
git commit -m "Add club home page"
git log --oneline                  # a1b2c3d Add club home page
```

Now practise a branch and merge, exactly like a team would:

```bash
git switch -c add-team             # create + move to a new branch
# edit index.html: add a <h2>Team</h2> section with 3 names
git diff                           # see exactly what changed, line by line
git commit -am "Add team section"  # -a stages already-tracked files
git switch main                    # the Team section "disappears" — it lives on the branch
git merge add-team                 # fast-forward: main now includes it
git branch -d add-team             # delete the merged branch
git log --oneline --graph
```

Create a conflict on purpose so it never scares you again:

```bash
git switch -c new-time
sed -i.bak 's/4 pm/5 pm/' index.html && rm index.html.bak
git commit -am "Move event to 5 pm"
git switch main
sed -i.bak 's/4 pm/3 pm/' index.html && rm index.html.bak
git commit -am "Move event to 3 pm"
git merge new-time                 # CONFLICT (content): Merge conflict in index.html
```

Open `index.html`. Git marked both versions:

```
<<<<<<< HEAD
      <strong>Intro to Git</strong> — Sat 10 Jan, 3 pm, Lab 3
=======
      <strong>Intro to Git</strong> — Sat 10 Jan, 5 pm, Lab 3
>>>>>>> new-time
```

Keep the line you want, delete the markers, then `git add index.html && git commit` (Git pre-fills the
message). `git branch -d new-time`. You have just done what every engineer does weekly.

## Today's challenge

**Problem statement:** your college's coding/robotics/drama club has no website. Notices go out on
WhatsApp and get lost; freshers cannot find when or where you meet. Build a one-page site the club can
link from Instagram bio and the notice board.

**Must have:**
- `index.html` with: club name, what you do, next 2 events (date, time, venue), how to join, contact.
- Correct `<title>`, `<meta name="description">`, `lang="en"` and viewport meta tag.
- At least 5 meaningful commits, made on at least 2 branches that you merged.
- A `.gitignore` and a `README.md`.
- Live on GitHub Pages at `https://<you>.github.io/club-site/`.

**Stretch goals:**
- Add `peek.py` to a `tools/` folder and record its output for your live URL in the README.
- Add a favicon and an Open Graph image (`<meta property="og:image">`) so the WhatsApp link preview looks good.
- Make a pull request from a branch with `gh pr create`, then merge it with `gh pr merge`.

## Step-by-step plan

1. Install Git and GitHub CLI; run the `git config` and `gh auth login` commands above.
2. Run `peek.py` against three sites; write down which step is slowest and why.
3. Create the folder, `.gitignore`, and first `index.html`; commit.
4. For each section (events, team, join), create a branch, commit, switch to `main`, merge.
5. Create and resolve one merge conflict deliberately.
6. Write `README.md` (what it is, live link, how to edit an event).
7. Push to GitHub and enable Pages (next section). Open the live URL on your phone.
8. Change an event time, commit, push, and watch the live site update within a minute or two.

## Ship it: deploy + push to GitHub

```bash
# create the GitHub repo from this folder, set it as "origin", and push main
gh repo create club-site --public --source=. --remote=origin --push

# turn on GitHub Pages, serving the root of the main branch
gh api -X POST "repos/{owner}/{repo}/pages" -f "source[branch]=main" -f "source[path]=/"

gh api "repos/{owner}/{repo}/pages" --jq .html_url      # prints your live URL
gh browse                                                 # opens the repo in your browser
```

(You can also do it by clicking: repo → **Settings → Pages → Build and deployment → Deploy from a branch →
main / root → Save**.) The first build takes a minute; check the **Actions** tab if it does not appear.

From now on, shipping a change is:

```bash
git add -A && git commit -m "Update next event" && git push
```

**Secrets:** a static site has none — and that is the point. Anything in this repo is public. Never commit
passwords or API keys; that is what `.gitignore` and `.env` files are for (used from Day 6 onwards).

**README must contain:** one-line description, live link, how to update an event (which file, which
section), and a screenshot.

## How professionals do it (going deeper)

- **Small, atomic commits with good messages.** "Fix event date" beats "changes". Many teams use
  Conventional Commits (`feat:`, `fix:`, `docs:`) so release notes can be generated automatically.
- **Never commit directly to `main` in a team.** Branch → push → pull request → review → merge. Turn on
  branch protection so CI must pass first (you will set this up on Day 14).
- **Undo safely.** `git restore file` discards uncommitted edits; `git revert <sha>` makes a new commit
  that undoes an old one (safe on shared branches); `git reset` rewrites history (only on your own
  unpushed work). `git reflog` can rescue almost any "I lost my commit" panic.
- **Leaked a secret?** Deleting it in a new commit is not enough — it is still in history. Rotate
  (revoke) the key immediately, then clean history if needed. GitHub push protection blocks many known
  key formats; keep it on.
- **Debugging "site not loading":** walk the layers. `dig name` (DNS?) → `curl -v https://name` (TCP/TLS
  handshake? status code?) → browser DevTools Network tab (which file failed?). A 404 on GitHub Pages
  usually means wrong branch/folder or a file named `Index.html` — URLs are case-sensitive on Linux servers.
- **Caching:** browsers and CDNs cache files. If your change "isn't showing", hard-refresh
  (Ctrl/Cmd+Shift+R) before you assume the deploy failed.

## Check yourself

1. You type `club.example.org` and get "DNS_PROBE_FINISHED_NXDOMAIN". Which of the four steps failed, and what does it tell you?
<details><summary>Answer</summary>DNS. The resolver could not find any record for that name, so the browser never got an IP address and never tried TCP. Check the spelling or the DNS records at your domain provider — the server itself is irrelevant at this point.</details>

2. Why does HTTPS need a certificate if the connection is already encrypted?
<details><summary>Answer</summary>Encryption alone only means nobody in the middle can read the data — but you could be encrypting your data straight to an attacker. The certificate, signed by a trusted authority, proves the server owns the domain name, so you know who is at the other end.</details>

3. What is the difference between `git add` and `git commit`?
<details><summary>Answer</summary>`git add` puts changes into the staging area — choosing what goes into the next snapshot. `git commit` records the staged changes as a permanent snapshot with a message. Staging lets you commit only part of your edits, keeping each commit focused.</details>

4. You accidentally committed `.env` with a real password and pushed it. You add `.env` to `.gitignore` and delete the file in a new commit. Are you safe?
<details><summary>Answer</summary>No. The password is still in the earlier commit, which anyone can view. `.gitignore` only stops *untracked* files from being added. You must revoke/rotate the password immediately; cleaning the history is secondary.</details>

5. What happens if you run `git merge feature` when `main` has no new commits since `feature` branched off?
<details><summary>Answer</summary>A fast-forward: Git simply moves the `main` pointer forward to the tip of `feature`. No merge commit is created because there is nothing to combine.</details>

6. Your Pages site shows the old event date after you pushed. List three things to check, in order.
<details><summary>Answer</summary>(1) Did the push actually reach GitHub (`git status` says "up to date with origin/main", commit visible on github.com)? (2) Did the Pages deployment finish (Actions tab)? (3) Is it browser/CDN cache (hard refresh, or open in a private window)?</details>

7. Why is `rm` in the terminal more dangerous than deleting in Finder/Explorer?
<details><summary>Answer</summary>`rm` deletes immediately with no recycle bin. If the file was committed to Git you can get it back with `git restore`; otherwise it is gone. This is one more reason to commit often.</details>

## Learn more

- [MDN: How the web works](https://developer.mozilla.org/en-US/docs/Learn_web_development/Getting_started/Web_standards/How_the_web_works)
- [Pro Git book (free, official)](https://git-scm.com/book/en/v2)
- [GitHub Docs: Configuring a publishing source for GitHub Pages](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
- [GitHub CLI manual](https://cli.github.com/manual/)
- [The Missing Semester: The Shell (MIT)](https://missing.csail.mit.edu/2020/course-shell/)
- [Cloudflare Learning Center: What is DNS?](https://www.cloudflare.com/learning/dns/what-is-dns/)
