# Day 24 — Authentication & authorization in depth (hashing, sessions, JWT, OAuth)

> **Goal:** understand exactly how passwords, sessions, tokens and "Sign in with Google" work, and implement them correctly in FastAPI (and know the Next.js options). · **Time:** ~5 hours · **You will ship:** login + Google sign-in + roles (student / moderator / admin) for the PYQ site, on Vercel + Neon

## Why this matters in the real world
In 2012 LinkedIn leaked 6.5 million password hashes made with unsalted SHA-1; most were cracked within days. Many
Indian startups have had incidents where an admin endpoint forgot to check the role. Authentication bugs are not
"just bugs" — they are front-page news and legal trouble (India's DPDP Act makes companies accountable for personal data).
Every app you build from now on has users. You must know how to store passwords so a database leak doesn't expose them,
how the browser remembers who you are, and how "Continue with Google" works without the site ever seeing your Google password.

## Concepts, explained simply

### 1. Authentication vs authorization
- **Authentication (authn):** *who are you?* — showing your college ID at the gate.
- **Authorization (authz):** *what are you allowed to do?* — your ID gets you into the library, but not the staff room.
HTTP mirrors this: `401 Unauthorized` really means "unauthenticated"; `403 Forbidden` means "authenticated but not allowed".

### 2. Password hashing: never store the password
Analogy: a meat grinder. You can turn meat into mince, but never mince back into the original cut. When the user logs in,
you grind what they typed and compare the minces.

The engineer's version: a **hash function** is one-way. But plain fast hashes (MD5, SHA-256) are wrong for passwords:
a GPU can try billions per second, and identical passwords give identical hashes. Password hashing needs:
- **A salt:** random bytes per user mixed in, so two users with `password123` get different hashes and precomputed "rainbow tables" are useless.
- **Deliberate slowness + memory cost:** **Argon2id** (winner of the Password Hashing Competition, OWASP's first choice) or **bcrypt** (older, still acceptable, truncates input at 72 bytes). ~50–200 ms per hash is fine for one login, but ruinous for an attacker trying billions.

An Argon2 hash string carries everything needed to verify it:
```
$argon2id$v=19$m=65536,t=3,p=4$c2FsdHNhbHQ$9sTbSlTio3Biev89thdrlKKiCaYsjjYVJxGAL3swxpQ
   algo    ver  memory,iterations,parallelism  salt        hash
```

### 3. Sessions: the cloakroom token
Analogy: at a wedding cloakroom you hand over your bag and get token #47. The token itself is meaningless; the
cloakroom's register says #47 = your bag. Lose the register entry and the token is worthless.

The engineer's version: after login, the server creates a random **session id** (e.g. 32 bytes from `secrets`),
stores `session_id → user_id, expires_at` in a DB/Redis, and sends it in a cookie:
`Set-Cookie: sid=...; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=604800`.
- `HttpOnly`: JavaScript cannot read it, so an XSS bug can't steal it.
- `Secure`: only sent over HTTPS.
- `SameSite=Lax`: not sent on cross-site POSTs, which blocks most CSRF.
Logout = delete the row. Instant revocation is the big advantage of sessions.

### 4. JWT: the signed hall ticket
Analogy: a board-exam hall ticket. It contains your name, roll number and centre, and it's stamped by the board. The
invigilator doesn't phone the board; they check the stamp. But if the board wants to cancel your ticket after printing it,
that's hard — the paper still has a valid stamp until the exam date.

The engineer's version: a JSON Web Token is `base64url(header).base64url(payload).signature`. The payload (`sub`, `role`,
`exp`) is **readable by anyone** — it is signed, not encrypted. The server verifies the signature with its secret (HS256)
or public key (RS256/EdDSA), so no DB lookup is needed. Trade-off: you cannot easily revoke a JWT before `exp`. Hence
short-lived access tokens (5–15 min) + a long-lived **refresh token** that *is* stored server-side and can be revoked.

| | Server sessions | JWT |
|---|---|---|
| Where state lives | server (DB/Redis) | inside the token |
| Revoke instantly | yes, delete row | hard (wait for exp / denylist) |
| Lookup per request | yes (fast with Redis) | no |
| Good for | web apps with one backend | service-to-service, mobile, many APIs |

Most web apps are best served by sessions in HttpOnly cookies. Don't put JWTs in `localStorage` — any XSS can steal them.

### 5. OAuth 2.0 + OpenID Connect: "Sign in with Google"
OAuth lets an app get *limited permission* from Google without seeing your Google password. OpenID Connect (OIDC) adds an
**ID token** that says *who* you are. The flow for web apps is **Authorization Code** (with **PKCE** and a `state` parameter):

```mermaid
sequenceDiagram
    participant U as User's browser
    participant A as PYQ app (backend)
    participant G as Google
    U->>A: click "Sign in with Google"
    A-->>U: 302 redirect to Google (client_id, redirect_uri, scope=openid email, state, code_challenge)
    U->>G: login + consent screen
    G-->>U: 302 back to redirect_uri?code=XYZ&state=...
    U->>A: GET /auth/google/callback?code=XYZ&state=...
    A->>A: check state matches (stops CSRF)
    A->>G: POST /token (code, client_secret, code_verifier)  [server-to-server]
    G-->>A: access_token + id_token (signed JWT: sub, email, email_verified)
    A->>A: verify id_token, find-or-create user by Google "sub", create session
    A-->>U: Set-Cookie: sid=... ; redirect to /dashboard
```
Key points: the browser only ever carries a short-lived **code**; the secret exchange happens server-to-server. Identify users
by Google's stable `sub`, not by email (emails can change).

### 6. Authorization models
- **RBAC (role-based):** user has a role; roles have permissions (`admin` can delete papers).
- **Ownership checks:** a student can edit *their own* upload — check `paper.uploader_id == user.id`. Missing this is "Broken Object Level Authorization", the #1 API vulnerability (Day 25).
- Check permissions **on the server, on every request**. Hiding a button in React is UX, not security.

## Live example: build it with me
```bash
mkdir pyq-auth && cd pyq-auth && uv init --python 3.12
uv add "fastapi[standard]" "pwdlib[argon2]" pyjwt authlib itsdangerous python-dotenv
```

### `auth_core.py` — hashing, sessions, JWT
```python
import os, secrets
from datetime import datetime, timedelta, UTC
import jwt
from pwdlib import PasswordHash

password_hash = PasswordHash.recommended()   # Argon2id with sane parameters

def hash_password(plain: str) -> str:
    return password_hash.hash(plain)

def verify_password(plain: str, hashed: str) -> bool:
    return password_hash.verify(plain, hashed)   # constant-time compare inside

# --- Server-side sessions (in-memory here; use a Postgres/Redis table in the challenge) ---
SESSIONS: dict[str, tuple[int, datetime]] = {}   # sid -> (user_id, expires_at)
SESSION_TTL = timedelta(days=7)

def create_session(user_id: int) -> str:
    sid = secrets.token_urlsafe(32)               # 256 bits of randomness: unguessable
    SESSIONS[sid] = (user_id, datetime.now(UTC) + SESSION_TTL)
    return sid

def user_id_from_session(sid: str | None) -> int | None:
    if not sid or sid not in SESSIONS:
        return None
    user_id, expires = SESSIONS[sid]
    if expires < datetime.now(UTC):
        SESSIONS.pop(sid, None)
        return None
    return user_id

# --- JWT (for the mobile/API client variant) ---
JWT_SECRET = os.environ["JWT_SECRET"]            # generate: python -c "import secrets;print(secrets.token_hex(32))"
JWT_ALG = "HS256"

def create_access_token(user_id: int, role: str) -> str:
    now = datetime.now(UTC)
    claims = {"sub": str(user_id), "role": role, "iat": now, "exp": now + timedelta(minutes=15)}
    return jwt.encode(claims, JWT_SECRET, algorithm=JWT_ALG)

def decode_access_token(token: str) -> dict:
    # algorithms=[...] is mandatory: never let the token choose its own algorithm.
    return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALG])
```

### `main.py` — register, login, roles, Google
```python
import os
from typing import Annotated
from dotenv import load_dotenv
load_dotenv()

from fastapi import FastAPI, Depends, HTTPException, Request, Response, Cookie, status
from fastapi.responses import RedirectResponse
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel, EmailStr, Field
from starlette.middleware.sessions import SessionMiddleware
from authlib.integrations.starlette_client import OAuth
import jwt
from auth_core import (hash_password, verify_password, create_session, user_id_from_session,
                       SESSIONS, create_access_token, decode_access_token)

app = FastAPI(title="PYQ Auth")
# Authlib stores the OAuth `state` + PKCE verifier in this signed cookie during the redirect dance.
app.add_middleware(SessionMiddleware, secret_key=os.environ["SESSION_SECRET"], https_only=False)  # True in prod

# ---- fake users table (Postgres in the challenge) ----
USERS: dict[int, dict] = {}
def find_by_email(email: str) -> dict | None:
    return next((u for u in USERS.values() if u["email"] == email), None)

class Register(BaseModel):
    email: EmailStr
    password: str = Field(min_length=10, max_length=128)   # length beats complexity rules

@app.post("/auth/register", status_code=201)
def register(body: Register):
    if find_by_email(body.email):
        raise HTTPException(409, "Email already registered")
    uid = len(USERS) + 1
    USERS[uid] = {"id": uid, "email": body.email, "pw": hash_password(body.password),
                  "role": "student", "google_sub": None}
    return {"id": uid}

@app.post("/auth/login")
def login(body: Register, response: Response):
    user = find_by_email(body.email)
    # Same message for "no such user" and "wrong password": don't help attackers enumerate emails.
    if user is None or user["pw"] is None or not verify_password(body.password, user["pw"]):
        raise HTTPException(401, "Invalid email or password")
    sid = create_session(user["id"])
    response.set_cookie("sid", sid, httponly=True, secure=os.environ.get("ENV") == "prod",
                        samesite="lax", max_age=7 * 24 * 3600)
    return {"ok": True}

@app.post("/auth/logout")
def logout(response: Response, sid: Annotated[str | None, Cookie()] = None):
    SESSIONS.pop(sid or "", None)                 # instant revocation
    response.delete_cookie("sid")
    return {"ok": True}

# ---- Dependencies: authentication, then authorization ----
def current_user(sid: Annotated[str | None, Cookie()] = None) -> dict:
    uid = user_id_from_session(sid)
    if uid is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not logged in")
    return USERS[uid]

def require_role(*allowed: str):
    def checker(user: Annotated[dict, Depends(current_user)]) -> dict:
        if user["role"] not in allowed:
            raise HTTPException(status.HTTP_403_FORBIDDEN, "Insufficient role")
        return user
    return checker

@app.get("/me")
def me(user: Annotated[dict, Depends(current_user)]):
    return {"id": user["id"], "email": user["email"], "role": user["role"]}

@app.delete("/papers/{paper_id}")
def delete_paper(paper_id: int, user: Annotated[dict, Depends(require_role("moderator", "admin"))]):
    return {"deleted": paper_id, "by": user["email"]}

# ---- JWT variant for API clients (Authorization: Bearer <token>) ----
bearer = HTTPBearer()

@app.post("/auth/token")
def token(body: Register):
    user = find_by_email(body.email)
    if user is None or user["pw"] is None or not verify_password(body.password, user["pw"]):
        raise HTTPException(401, "Invalid email or password")
    return {"access_token": create_access_token(user["id"], user["role"]), "token_type": "bearer"}

@app.get("/api/me")
def api_me(cred: Annotated[HTTPAuthorizationCredentials, Depends(bearer)]):
    try:
        claims = decode_access_token(cred.credentials)
    except jwt.ExpiredSignatureError:
        raise HTTPException(401, "Token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(401, "Invalid token")
    return claims

# ---- Google sign-in (OIDC Authorization Code flow via Authlib) ----
oauth = OAuth()
oauth.register(
    name="google",
    server_metadata_url="https://accounts.google.com/.well-known/openid-configuration",
    client_id=os.environ["GOOGLE_CLIENT_ID"],
    client_secret=os.environ["GOOGLE_CLIENT_SECRET"],
    client_kwargs={"scope": "openid email profile"},
)

@app.get("/auth/google/login")
async def google_login(request: Request):
    redirect_uri = request.url_for("google_callback")   # must match Google Console exactly
    return await oauth.google.authorize_redirect(request, redirect_uri)  # adds state (+nonce)

@app.get("/auth/google/callback", name="google_callback")
async def google_callback(request: Request):
    tok = await oauth.google.authorize_access_token(request)  # checks state, exchanges code, verifies id_token
    info = tok["userinfo"]                                    # claims from the verified ID token
    if not info.get("email_verified"):
        raise HTTPException(400, "Google email not verified")
    user = next((u for u in USERS.values() if u["google_sub"] == info["sub"]), None)
    if user is None:
        uid = len(USERS) + 1
        user = USERS[uid] = {"id": uid, "email": info["email"], "pw": None,
                             "role": "student", "google_sub": info["sub"]}
    resp = RedirectResponse("/me")
    resp.set_cookie("sid", create_session(user["id"]), httponly=True, samesite="lax",
                    secure=os.environ.get("ENV") == "prod")
    return resp
```

`.env` (never commit):
```
JWT_SECRET=...64 hex chars...
SESSION_SECRET=...another random value...
GOOGLE_CLIENT_ID=...apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=...
```
Get Google credentials: Google Cloud Console → APIs & Services → Credentials → Create OAuth client ID (Web), authorized
redirect URI `http://localhost:8000/auth/google/callback`.

Try it:
```bash
uv run fastapi dev main.py
curl -i -c jar.txt -X POST localhost:8000/auth/register -H 'Content-Type: application/json' -d '{"email":"asha@college.edu","password":"correct horse battery"}'
curl -i -c jar.txt -X POST localhost:8000/auth/login    -H 'Content-Type: application/json' -d '{"email":"asha@college.edu","password":"correct horse battery"}'
curl -b jar.txt localhost:8000/me                    # {"id":1,"email":"asha@college.edu","role":"student"}
curl -i -b jar.txt -X DELETE localhost:8000/papers/5 # 403 Insufficient role
```
Then open `http://localhost:8000/auth/google/login` in a browser.

Paste a token from `/auth/token` into jwt.io: you can read the payload without any secret. That's why JWTs must never contain secrets.

### The Next.js side: Better Auth
Since September 2025 the Auth.js (NextAuth) project is maintained by the Better Auth team, which recommends Better Auth
for new projects. If your PYQ site's backend is Next.js itself:
```ts
// lib/auth.ts
import { betterAuth } from "better-auth";
import { Pool } from "pg";
export const auth = betterAuth({
  database: new Pool({ connectionString: process.env.DATABASE_URL }),   // Neon
  emailAndPassword: { enabled: true },
  socialProviders: {
    google: { clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET! },
  },
});

// app/api/auth/[...all]/route.ts
import { auth } from "@/lib/auth";
import { toNextJsHandler } from "better-auth/next-js";
export const { GET, POST } = toNextJsHandler(auth);
```
Run `npx @better-auth/cli migrate` to create its tables. Under the hood it does exactly what you built: hashed passwords,
a sessions table, HttpOnly cookies, and the OAuth code flow. Now you know what the library is doing for you.

## Today's challenge
**Problem statement:** Your PYQ finder (Day 20) lets anyone upload or delete papers. Spam uploads have appeared and someone
deleted the 2024 DBMS paper. Add real accounts and roles.

**Must have:**
- Email + password signup with Argon2id hashing; Google sign-in.
- Server-side sessions stored in a Neon `sessions` table (columns: `id`, `user_id`, `expires_at`, `created_at`), HttpOnly + Secure + SameSite=Lax cookie.
- Roles: `student` (upload), `moderator` (approve/delete any), `admin` (change roles). Enforced on the server.
- Ownership: students can delete only their own uploads (check `uploader_id`).
- Logout that actually deletes the session; "log out of all devices" button.

**Stretch goals:**
- Login rate limiting (5 failures per 15 min per email+IP) → `429`.
- Rehash on login when parameters change (`password_hash.verify_and_update`).
- Refresh-token rotation for the JWT variant, with reuse detection.

## Step-by-step plan
1. Decide architecture: Next.js + Better Auth (all in one) **or** Next.js frontend + FastAPI auth backend. Write the choice and why in the README.
2. Create `users` (`id, email UNIQUE, password_hash NULL, google_sub UNIQUE NULL, role`) and `sessions` tables via a migration (Day 23).
3. Implement register/login/logout; test with curl and the cookie jar.
4. Create the Google OAuth client; add both localhost and production redirect URIs.
5. Write the `current_user` and `require_role` dependencies; protect every write route.
6. Add the ownership check and test it with two student accounts (one must get 403).
7. Manually promote yourself to admin with SQL, then build the role-change endpoint.

## Ship it: deploy + push to GitHub
```bash
git add . && git commit -m "Auth: argon2 passwords, sessions, Google OIDC, roles"
gh repo create pyq-auth --private --source=. --push    # or push to your PYQ repo
vercel env add DATABASE_URL production
vercel env add GOOGLE_CLIENT_ID production
vercel env add GOOGLE_CLIENT_SECRET production
vercel env add BETTER_AUTH_SECRET production            # or SESSION_SECRET/JWT_SECRET for FastAPI
vercel --prod
```
Add `https://your-app.vercel.app/api/auth/callback/google` (Better Auth) or your FastAPI callback URL to the Google client's
authorized redirect URIs. README: auth architecture diagram, roles table, how to create the first admin, and the security choices (cookie flags, hash algorithm).

## How professionals do it (going deeper)
- **Don't roll your own crypto; do understand it.** Use vetted libraries (pwdlib/argon2-cffi, PyJWT, Authlib, Better Auth) or managed providers (Clerk, Auth0, Supabase Auth, Cognito) — but know the flows so you can debug them.
- **JWT pitfalls:** accepting `alg: none`, not pinning `algorithms=[...]`, long expiries, storing in `localStorage`, putting PII in the payload, not checking `aud`/`iss` for third-party tokens.
- **Session fixation:** always issue a *new* session id on login (never reuse one created before login).
- **CSRF:** cookies are sent automatically, so a cross-site form could POST as the user. `SameSite=Lax` blocks most of it; for sensitive actions add a CSRF token or check the `Origin` header.
- **Account linking:** if a Google user's email matches an existing password account, don't silently merge unless the email is verified on both sides — attackers abuse this.
- **MFA and passkeys:** TOTP (authenticator apps) and WebAuthn passkeys are the modern standard; passkeys are phishing-resistant because they're bound to the site's origin.
- **Debugging:** "logged in but still 401" is usually the cookie not being sent: wrong `Domain`, `Secure` on http://localhost, `SameSite=Strict` on a cross-site redirect, or `fetch` without `credentials: "include"` across origins.

## Check yourself
1. Why is SHA-256 a bad choice for storing passwords even with a salt?
<details><summary>Answer</summary>It's designed to be fast; GPUs compute billions per second, so brute-forcing common passwords is cheap. Password hashes (Argon2id/bcrypt) are deliberately slow and memory-hard, making each guess expensive.</details>

2. An attacker steals a JWT with `exp` in 7 days. What can you do, and how would short expiry + refresh tokens have helped?
<details><summary>Answer</summary>With a plain JWT you can only rotate the signing key (logging everyone out) or keep a denylist checked on every request. With 15-minute access tokens the stolen token dies quickly, and the refresh token is stored server-side so you can revoke it.</details>

3. Why does the OAuth flow send a `code` to the browser instead of the access token directly?
<details><summary>Answer</summary>The browser/URL is a leaky place (history, logs, referrers). The short-lived, one-time code is useless without the client secret / PKCE verifier, which only the server has; the real tokens travel server-to-server.</details>

4. What does the `state` parameter protect against?
<details><summary>Answer</summary>Login CSRF: an attacker tricking your browser into completing an OAuth callback with the attacker's code, logging you into the attacker's account. The app checks that the returned state matches the one it stored before redirecting.</details>

5. The React app hides the "Delete" button for students. Is the delete endpoint safe?
<details><summary>Answer</summary>No. Anyone can call the API directly with curl. Authorization must be enforced on the server for every request.</details>

6. Why return the same error for "unknown email" and "wrong password"?
<details><summary>Answer</summary>Different messages let attackers enumerate which emails have accounts, which helps phishing and targeted password guessing.</details>

7. What would happen if you identified Google users by email instead of `sub`?
<details><summary>Answer</summary>Emails can change or be reassigned (e.g. Workspace accounts), so a different person could end up in someone else's account; `sub` is Google's stable, never-reused user id.</details>

## Learn more
- OWASP Password Storage Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html
- OWASP Session Management Cheat Sheet: https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html
- FastAPI — OAuth2 with Password (and hashing), Bearer with JWT tokens: https://fastapi.tiangolo.com/tutorial/security/oauth2-jwt/
- Authlib — FastAPI OAuth client: https://docs.authlib.org/en/latest/oauth2/client/web/fastapi.html
- Google Identity — OpenID Connect: https://developers.google.com/identity/openid-connect/openid-connect
- Better Auth docs (and the Auth.js announcement: https://better-auth.com/blog/authjs-joins-better-auth): https://www.better-auth.com/docs
