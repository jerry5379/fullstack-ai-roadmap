# Day 54 — System design 7: reliability and security architecture (threat modelling, least privilege, secrets, backups, DR)

> **Goal:** think like an attacker and like a disaster, then design the defences: a STRIDE threat model, least-privilege database roles, secrets that never touch Git, and a timed backup-and-restore drill that proves your RPO and RTO. · **Time:** ~5 hours · **You will ship:** a `clinicqueue-security` repo on GitHub with a threat model, role SQL, secret scanning in CI, and an automated restore drill with its measured results.

## Why this matters in the real world

In 2023–24, several Indian health and government data leaks made headlines: patient records, vaccination data, and KYC documents left in open storage buckets or exposed through over-privileged APIs. In most of these cases nothing clever happened. A database was reachable from the internet, a key was committed to GitHub, or one service account could read everything. Bots scan GitHub for AWS keys within **minutes** of a push.

On the reliability side, data loss rarely comes from a meteor hitting the data centre. It comes from an engineer running `DELETE` without a `WHERE` on production, a bad migration, ransomware, or a cloud account being closed. GitLab lost six hours of production data in 2017 when an engineer deleted the wrong directory. Then they found that *five* backup methods had been silently failing. Their public postmortem is required reading.

Banks regulated by the RBI, and anyone handling health data under India's DPDP Act 2023, must show documented controls: access reviews, encryption, backups, and tested disaster recovery. Today you build the habits those audits look for.

## Concepts, explained simply

### Threat modelling: ask "what can go wrong?" before attackers do

A threat model is a structured way to list how your system can be attacked, *before* building or shipping it.

Analogy: before a school annual day, the organisers walk the venue and ask: where can someone sneak in? Where could a crowd get crushed? What if the power fails? They don't wait for something to happen first.

The four questions (Adam Shostack's framework):
1. What are we building? (Draw a data-flow diagram with **trust boundaries**.)
2. What can go wrong? (Use **STRIDE**.)
3. What are we going to do about it?
4. Did we do a good job? (Review, test, repeat.)

```mermaid
flowchart LR
  subgraph Internet [Untrusted: Internet]
    P[Patient browser]
    Att[Attacker]
  end
  subgraph Edge [Trust boundary: TLS + WAF]
    LB[Load balancer]
  end
  subgraph App [Private network]
    API[ClinicQueue API]
    W[Worker]
  end
  subgraph Data [Restricted]
    DB[(Postgres: patient data)]
    S3[(Object storage: reports)]
    SM[Secrets manager]
  end
  P --> LB --> API --> DB
  API --> S3
  API -. fetch at boot .-> SM
  W --> DB
```

**STRIDE**, one letter per kind of threat, applied to ClinicQueue:

| Threat | Means | ClinicQueue example | Mitigation |
|---|---|---|---|
| **S**poofing | Pretending to be someone | Attacker books under another patient's phone | OTP login, session security (Day 24) |
| **T**ampering | Changing data you shouldn't | Editing another patient's appointment via the ID in the URL (IDOR) | Authorization check on *every* object, row-level security |
| **R**epudiation | "I never did that" | A receptionist deletes bookings and denies it | Append-only audit log with who/what/when |
| **I**nformation disclosure | Data leaks | Public storage bucket with lab reports; verbose error pages | Private buckets + signed URLs, generic errors, encryption |
| **D**enial of service | Making it unavailable | Bot floods `/book` at 9 a.m. | Rate limits (Day 50), WAF, autoscaling, queues |
| **E**levation of privilege | Gaining more power | SQL injection via the app's DB user, which can `DROP` tables | Parameterised queries + a DB user with only the rights it needs |

Rank threats by **likelihood × impact** and fix the top ones first. A threat model is a living document, updated when the architecture changes.

### Least privilege and defence in depth

**Least privilege:** every person, service, and key gets the *minimum* access needed, for the *shortest* time.

Analogy: a hospital ward boy's ID card opens the ward and the supply room, not the pharmacy safe. If he loses the card, the damage is limited.

**Defence in depth:** several independent layers, so one failure isn't a breach. With TLS, auth, an authorization check, a least-privilege DB user, encryption at rest, network isolation, and audit logs, an attacker who gets past one layer still meets the next.

**The engineer's version:**
- Database: separate roles for **migrations** (DDL), the **app** (DML on specific tables, no DROP/TRUNCATE), **read-only** analytics, and **humans** (named accounts, time-boxed, logged). Never let the app connect as the superuser.
- Cloud IAM: a policy per service ("may `GetObject` on `s3://clinic-reports/*`"), no `*:*` wildcards, no long-lived access keys. Use workload identity, and in CI use **OIDC federation**: GitHub Actions gets short-lived cloud credentials per run.
- Network: the database is not on the public internet. Allow only the app's private network or IP allowlist. Admin access goes through a bastion, SSM, or a VPN.
- People: SSO + MFA everywhere, quarterly access reviews, and off-boarding on the same day someone leaves.

### Secrets management

A **secret** is anything that grants access: DB passwords, API keys (Razorpay, OpenAI), JWT signing keys, OAuth client secrets.

The maturity ladder:
1. ❌ Hard-coded in source, then pushed to GitHub. Assume it's stolen within minutes.
2. `.env` file (git-ignored) for local development only.
3. Platform environment variables (Render, Vercel, Fly), set in the dashboard. Fine for small apps.
4. **Secrets manager** (AWS Secrets Manager, GCP Secret Manager, HashiCorp Vault/OpenBao, Doppler, Infisical): central, encrypted, access-controlled, audited, and supports **rotation**.
5. **No secret at all:** workload identity / OIDC / IAM database auth with short-lived tokens. The best kind of secret is one that doesn't exist.

If a secret leaks: **rotate first** (revoke the old key and issue a new one), *then* clean Git history. Deleting the commit doesn't un-leak it, because forks, caches, and bots already have it.

### Backups: the 3-2-1 rule and the restore you never tested

- **3-2-1:** 3 copies of data, on 2 different media or services, 1 off-site (another region *and* ideally another account, so a compromised or closed account can't delete both).
- **Logical backups** (`pg_dump`): portable SQL or archive; slower for huge DBs; a point-in-time snapshot of one moment.
- **Physical backups + WAL archiving** (pgBackRest, WAL-G, managed services): file-level copy plus every change since, which enables **Point-In-Time Recovery (PITR)**: "restore to 10:41:59, one second before the bad DELETE".
- **Immutable backups:** object lock or WORM storage, so ransomware or an angry insider can't delete them.
- **Encrypt backups.** A backup is a complete copy of your most sensitive data.
- **A backup you haven't restored is not a backup.** It's a hope. Schedule restore drills.

### RPO, RTO, and DR strategies

- **RPO (Recovery Point Objective):** how much data you can afford to lose, measured in time. Nightly backups mean RPO = 24 h. WAL archiving every minute means RPO ≈ 1 min.
- **RTO (Recovery Time Objective):** how long you can afford to be down. "Restore a 50 GB dump takes 40 minutes" means your RTO can't be 10 minutes.

Analogy: RPO is how many pages of your notes you'd lose if your bag were stolen (since your last photocopy). RTO is how long until you can study again.

| DR strategy | How | RPO / RTO | Cost |
|---|---|---|---|
| Backup & restore | Rebuild from backups in another region | Hours / hours | $ |
| Pilot light | Data replicated, minimal infra idle in another region | Minutes / tens of minutes | $$ |
| Warm standby | A scaled-down full copy running in another region | Seconds–minutes / minutes | $$$ |
| Multi-site active-active | Full traffic in 2+ regions | ≈0 / ≈0 | $$$$ (and conflict-resolution complexity) |

Choose per system: a payments ledger needs near-zero RPO. A PYQ site can lose a day of uploads.

## Live example: build it with me

You'll set up a clinic DB, lock it down with roles, add secret scanning, and run a timed, verified restore drill. You need Docker, `uv`, and Postgres client tools on your machine (`brew install libpq` or `sudo apt install postgresql-client`). They must be the same major version as the server or newer.

```bash
mkdir clinicqueue-security && cd clinicqueue-security
uv init --python 3.12 && uv add "psycopg[binary]" pydantic-settings
docker run -d --name clinicdb -e POSTGRES_PASSWORD=devonly -p 5432:5432 postgres:17
export ADMIN_URL=postgresql://postgres:devonly@localhost:5432/postgres
```

### 1. Seed data

```sql
-- seed.sql — psql "$ADMIN_URL" -c "CREATE DATABASE clinic" && psql "${ADMIN_URL%/*}/clinic" -f seed.sql
CREATE TABLE patients (id bigint PRIMARY KEY, name text NOT NULL, phone text NOT NULL);
CREATE TABLE appointments (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  patient_id bigint NOT NULL REFERENCES patients(id),
  doctor text NOT NULL, slot timestamptz NOT NULL, status text NOT NULL DEFAULT 'booked');
CREATE TABLE audit_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(), actor text NOT NULL, action text NOT NULL, detail jsonb);
INSERT INTO patients SELECT g, 'Patient ' || g, '+9198' || lpad(g::text, 8, '0')
FROM generate_series(1, 50000) g;
INSERT INTO appointments (patient_id, doctor, slot)
SELECT 1 + floor(random() * 50000)::int, (ARRAY['Dr. Rao','Dr. Iyer','Dr. Khan'])[1 + g % 3],
       now() + (g % 2000) * interval '15 minutes'
FROM generate_series(1, 200000) g;
```

### 2. Least-privilege roles

```sql
-- roles.sql — run as the admin on the clinic DB. Passwords here are LOCAL DEMO values only.
CREATE ROLE clinic_migrator LOGIN PASSWORD 'mig-demo';  -- CI migrations only (owns tables)
CREATE ROLE clinic_app      LOGIN PASSWORD 'app-demo';  -- the running API
CREATE ROLE clinic_readonly LOGIN PASSWORD 'ro-demo';   -- analytics / support

REVOKE ALL ON DATABASE clinic FROM PUBLIC;              -- nobody connects by default
GRANT CONNECT ON DATABASE clinic TO clinic_migrator, clinic_app, clinic_readonly;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO clinic_app, clinic_readonly;
GRANT ALL ON SCHEMA public TO clinic_migrator;
ALTER TABLE patients OWNER TO clinic_migrator;
ALTER TABLE appointments OWNER TO clinic_migrator;
ALTER TABLE audit_log OWNER TO clinic_migrator;

-- The app: exactly what the code needs. No DELETE on appointments (cancel = UPDATE status).
GRANT SELECT, INSERT ON patients TO clinic_app;
GRANT SELECT, INSERT, UPDATE (status) ON appointments TO clinic_app;   -- column-level!
GRANT INSERT ON audit_log TO clinic_app;                               -- append-only audit
GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO clinic_app;

GRANT SELECT ON ALL TABLES IN SCHEMA public TO clinic_readonly;
-- tables the migrator creates in future are automatically readable by readonly:
ALTER DEFAULT PRIVILEGES FOR ROLE clinic_migrator IN SCHEMA public
  GRANT SELECT ON TABLES TO clinic_readonly;
```

```bash
APP=postgresql://clinic_app:app-demo@localhost:5432/clinic
psql "$APP" -c "SELECT count(*) FROM appointments"                      # works
psql "$APP" -c "UPDATE appointments SET status='cancelled' WHERE id=1"  # works
psql "$APP" -c "UPDATE appointments SET doctor='Dr. Evil' WHERE id=1"   # ERROR: permission denied
psql "$APP" -c "DELETE FROM audit_log"                                  # ERROR: permission denied
psql "$APP" -c "DROP TABLE patients"                                    # ERROR: must be owner
```

That last line is the point: if an attacker finds SQL injection in your API, they act as `clinic_app` and *cannot* drop tables, rewrite history, or erase the audit trail.

### 3. Secrets: typed settings that refuse to leak

```python
# settings.py
from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8")
    database_url: SecretStr          # required: the app refuses to start without it
    razorpay_key_secret: SecretStr
    environment: str = "dev"


settings = Settings()
print(settings)                       # database_url=SecretStr('**********') ...  <- safe to log
url = settings.database_url.get_secret_value()  # explicit, greppable, reviewable
```

In production, the platform or a secrets manager injects these environment variables, so the code doesn't change. If you fetch from AWS Secrets Manager or GCP Secret Manager directly at boot, cache the value in memory and re-fetch on an authentication failure, so rotation works without a redeploy.

Block secrets from entering Git at all:

```yaml
# .pre-commit-config.yaml   (pip install pre-commit && pre-commit install)
repos:
  - repo: https://github.com/gitleaks/gitleaks
    rev: v8.30.1          # run `pre-commit autoupdate` to move to the newest tag
    hooks:
      - id: gitleaks
```

```yaml
# .github/workflows/security.yml
name: security
on: [push, pull_request]
jobs:
  secrets-and-deps:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with: { fetch-depth: 0 }                 # scan full history, not just the last commit
      - uses: gitleaks/gitleaks-action@v2
        env: { GITHUB_TOKEN: "${{ secrets.GITHUB_TOKEN }}" }
      - uses: astral-sh/setup-uv@v7
      - run: |                                   # known-vulnerable dependencies fail the build
          uv export --format requirements-txt --no-hashes > /tmp/req.txt
          uvx pip-audit -r /tmp/req.txt
```

Deploying to AWS from Actions? Use OIDC (`permissions: id-token: write` + `aws-actions/configure-aws-credentials@v6` with `role-to-assume`) instead of storing long-lived access keys as repository secrets.

### 4. The restore drill: measure RPO and RTO for real

```python
# restore_drill.py — run: uv run restore_drill.py
"""Back up the clinic DB, restore into a fresh DB, verify every table, time everything."""
import hashlib
import os
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

import psycopg

ADMIN_URL = os.environ["ADMIN_URL"]                 # .../postgres (a superuser, for create/drop)
BASE = ADMIN_URL.rsplit("/", 1)[0]
SOURCE_DB, BACKUP_DIR = "clinic", Path("backups")


def fingerprint(db: str) -> dict[str, tuple[int, str]]:
    """Row count + order-independent content hash per table: proves the restore is identical."""
    with psycopg.connect(f"{BASE}/{db}") as conn:
        tables = [r[0] for r in conn.execute(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")]
        result = {}
        for t in tables:
            count, digest = conn.execute(
                f'SELECT count(*), md5(coalesce(string_agg(md5(t::text), \'\' ORDER BY md5(t::text)), \'\')) '
                f'FROM "{t}" t').fetchone()
            result[t] = (count, digest)
        return result


def main() -> None:
    BACKUP_DIR.mkdir(exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    dump = BACKUP_DIR / f"{SOURCE_DB}-{stamp}.dump"
    before = fingerprint(SOURCE_DB)

    t0 = time.perf_counter()  # 1) BACKUP: custom format = compressed, selective, parallel restore
    subprocess.run(["pg_dump", "--format=custom", "--file", str(dump), f"{BASE}/{SOURCE_DB}"], check=True)
    backup_s = time.perf_counter() - t0
    sha = hashlib.sha256(dump.read_bytes()).hexdigest()  # store next to the backup: detects corruption

    target = f"restore_{stamp.lower()}"  # 2) RESTORE into a brand-new database, never over prod
    t1 = time.perf_counter()
    with psycopg.connect(ADMIN_URL, autocommit=True) as conn:
        conn.execute(f'CREATE DATABASE "{target}"')
    subprocess.run(["pg_restore", "--no-owner", "--jobs=4", "--exit-on-error",
                    "--dbname", f"{BASE}/{target}", str(dump)], check=True)
    restore_s = time.perf_counter() - t1

    after = fingerprint(target)  # 3) VERIFY: every table, every row
    ok = before == after
    for table, (count, digest) in before.items():
        mark = "OK " if after.get(table) == (count, digest) else "BAD"
        print(f"  {mark} {table:14s} {count:>8} rows  {digest[:12]}")

    with psycopg.connect(ADMIN_URL, autocommit=True) as conn:  # 4) CLEAN UP the scratch DB
        conn.execute(f'DROP DATABASE "{target}"')

    print(f"backup  {dump.name}  {dump.stat().st_size / 1e6:.1f} MB  sha256 {sha[:16]}  in {backup_s:.1f}s")
    print(f"restore + verify took {restore_s:.1f}s   ->  measured RTO floor for this DB size")
    print("RPO with this schedule = time between drills/backups (e.g. nightly = up to 24 h)")
    print("DRILL PASSED" if ok else "DRILL FAILED: restored data differs")
    raise SystemExit(0 if ok else 1)


if __name__ == "__main__":
    main()
```

```bash
uv run restore_drill.py
#   OK  appointments     200000 rows  3f1c9a0b7e21
#   OK  audit_log             0 rows  d41d8cd98f00
#   OK  patients          50000 rows  9b2e44c1d0aa
# backup  clinic-20261212T061500Z.dump  6.8 MB  sha256 1a7c...  in 0.9s
# restore + verify took 3.2s   ->  measured RTO floor for this DB size
# DRILL PASSED
```

Now simulate the classic disaster, then recover:

```bash
psql "${ADMIN_URL%/*}/clinic" -c "DELETE FROM appointments"   # oops, no WHERE (as admin!)
# Recover just that table from the latest dump into the live DB:
pg_restore --data-only --table=appointments --dbname "${ADMIN_URL%/*}/clinic" backups/$(ls -t backups | head -1)
```

Everything booked between the dump and the DELETE is gone. That gap *is* your RPO. Write in the README what PITR (WAL archiving, or your managed provider's point-in-time restore) would have recovered instead.

## Today's challenge

**Problem statement:** A diagnostic-lab chain wants to use ClinicQueue for patient reports. Before signing, their compliance officer asks: "Show me your threat model, who can access patient data, where your secrets live, and proof that you can restore after a disaster, and how long it takes." Today you produce that evidence pack.

**Must have:**
- `THREAT_MODEL.md`: data-flow diagram with trust boundaries, a STRIDE table with at least 10 threats ranked by likelihood × impact, and an owner and status for each mitigation.
- `roles.sql` + a script or test proving the app role cannot DROP, DELETE appointments, or alter audit logs.
- No secrets in the repo: `.env.example` only, gitleaks pre-commit + CI, `pip-audit` in CI.
- `restore_drill.py` passing, a scheduled GitHub Actions job running it nightly against a Postgres service container, and documented RPO/RTO numbers.
- `RUNBOOK.md`: step-by-step "database deleted / corrupted / region down" procedures, written so a sleepy on-call engineer can follow them at 3 a.m.

**Stretch goals:**
- Encrypt dumps with `age` and upload to an S3-compatible bucket with versioning and object lock. Prove a delete fails.
- Enable Postgres row-level security so a clinic's staff can only see their own clinic's patients.
- Set up PITR (a managed provider's point-in-time restore or WAL-G) and restore to "one second before the DELETE".
- Fetch the DB password from GCP Secret Manager or AWS Secrets Manager at boot, then rotate it with zero downtime.

## Step-by-step plan

1. Start Postgres, create the `clinic` DB, and run `seed.sql`.
2. Draw the data-flow diagram, then walk each arrow and box through STRIDE. Write the table.
3. Apply `roles.sql`, switch your app's `DATABASE_URL` to `clinic_app`, and run the permission tests.
4. Add `settings.py`, `.env.example`, the gitleaks pre-commit hook, and the CI workflow. Try committing a fake key such as `AKIA` followed by 16 characters and watch it get blocked.
5. Run `restore_drill.py`. Then run the "DELETE without WHERE" drill and document the data lost.
6. Add the nightly drill workflow (a `services: postgres` container, seed, drill).
7. Write `RUNBOOK.md` and fill in measured RPO/RTO.

## Ship it: deploy + push to GitHub

```bash
printf ".venv/\n.env\nbackups/\n*.dump\n" > .gitignore   # never commit backups: they ARE the data
cp .env .env.example && sed -i.bak 's/=.*/=/' .env.example && rm .env.example.bak
git init && pre-commit install && git add . && git commit -m "Threat model, least privilege, secret scanning, restore drill"
gh repo create clinicqueue-security --public --source=. --push
gh secret set DRILL_DB_PASSWORD --body "ci-only-value"      # CI secrets live in GitHub, not in files
```

The README needs the diagram, links to `THREAT_MODEL.md` and `RUNBOOK.md`, a table of roles and their permissions, the latest drill output, and your RPO/RTO with how you measured them.

## How professionals do it (going deeper)

- **Security is a design input, not a final audit.** Threat-model at design time (Day 56's design doc should have a section for it), review it when the architecture changes, and track mitigations like bugs.
- **Audit logs** must be append-only, include actor/action/object/time/source IP, and be shipped off the box (a SIEM, or a separate account) so an attacker can't erase their tracks.
- **Break-glass access:** a sealed, monitored emergency admin path, used rarely, alerting loudly, and reviewed every time.
- **Reliability patterns that pair with DR:** timeouts on every network call, retries with backoff + jitter, **circuit breakers** (stop calling a failing dependency and fail fast), **bulkheads** (separate pools so one slow dependency can't eat all your threads), and graceful degradation.
- **Game days:** practise failure on purpose: kill the primary, revoke a key, restore into a new region. Netflix's Chaos Monkey made this famous, and Indian fintechs run DR drills because regulators require proof.
- **Supply chain:** pin dependencies (lockfiles), scan them (`pip-audit`, Dependabot), pin GitHub Actions to commit SHAs for sensitive repos, and sign container images.
- **Common mistakes:** the app connects as the DB superuser; backups in the same account and region as prod; backups never restored; secrets in Docker image layers or front-end bundles (`NEXT_PUBLIC_` variables are public!); logging full request bodies containing tokens or Aadhaar numbers; no MFA on the cloud root account.

## Check yourself

1. An attacker finds SQL injection in ClinicQueue's search endpoint. With today's roles, what can and can't they do?
<details><summary>Answer</summary>They act as `clinic_app`, so they can read patients and appointments (still a serious breach, so fix the injection and consider row-level security), insert rows, and change appointment status. They cannot drop or alter tables, delete appointments, change the doctor column, or erase or modify the audit log. That limits the damage and keeps evidence intact.</details>

2. A developer pushed an OpenAI key to a public repo and deleted the commit 5 minutes later. Are you safe? What do you do?
<details><summary>Answer</summary>No. Bots scrape new commits within minutes, and forks or caches may already hold it. Revoke and rotate the key immediately, check usage and billing logs for abuse, then purge history if needed and add secret scanning to stop it happening again.</details>

3. You take nightly `pg_dump` backups at 2 a.m. A bad migration corrupts data at 6 p.m. What's your data loss, and how could you shrink it?
<details><summary>Answer</summary>Up to 16 hours of writes (6 p.m. back to 2 a.m.), so the effective RPO is 24 h worst case. Shrink it with WAL archiving/PITR (RPO of minutes or seconds), more frequent backups, or a delayed replica that lags by an hour so you can recover from it.</details>

4. Why should backups live in a different cloud account, not just a different region?
<details><summary>Answer</summary>Credentials that can reach production could also delete same-account backups: ransomware, a malicious insider, or a compromised CI key. An account suspension or closure would take everything at once. A separate account with write-only or immutable (object-lock) access survives those scenarios.</details>

5. Your restore drill says "restore took 45 minutes" but the business wants RTO = 15 minutes. What are your options?
<details><summary>Answer</summary>Use faster restore methods (physical backups or snapshots instead of logical dumps, parallel `pg_restore --jobs`), keep a warm standby replica to promote in seconds or minutes, shrink the DB (archive old data), or negotiate a tiered RTO (core tables first, history later). Then re-measure with a drill.</details>

6. Which STRIDE category is "a patient changes `/appointments/1042` to `/appointments/1043` and sees someone else's booking", and what's the fix?
<details><summary>Answer</summary>Information disclosure, via an IDOR (broken object-level authorization), and Tampering if they can edit it too. Fix: check ownership or permission on every object access server-side (for example `WHERE id = :id AND patient_id = :current_user`), optionally enforced by row-level security, and use non-guessable IDs as an extra layer (never the only one).</details>

## Learn more

- [OWASP Threat Modeling Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Threat_Modeling_Cheat_Sheet.html) and [Secrets Management Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)
- [PostgreSQL docs: Backup and Restore](https://www.postgresql.org/docs/current/backup.html) and [pg_dump](https://www.postgresql.org/docs/current/app-pgdump.html)
- [GitLab's 2017 database outage postmortem](https://about.gitlab.com/blog/postmortem-of-database-outage-of-january-31/)
- [AWS whitepaper: Disaster recovery options in the cloud](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html)
- [GitHub docs: OpenID Connect in AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)
- [Google SRE book](https://sre.google/sre-book/table-of-contents/), chapters on data integrity and managing incidents
