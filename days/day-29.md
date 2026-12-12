# Day 29 — DevOps 1: Linux, processes, SSH, networking, ports, DNS, Nginx

> **Goal:** understand what really happens on a Linux server, then put a FastAPI app on a real VM behind Nginx with HTTPS, a firewall and systemd. · **Time:** ~5–6 hours · **You will ship:** `https://queue.<your-domain>` served from your own Linux VM (Oracle Cloud Always Free / GCP e2-micro, or a local Multipass VM)

## Why this matters in the real world

Almost every app you use runs on Linux. When Zomato's order page is slow at 9 pm, an engineer SSHes into a box, runs `ss`, `journalctl` and `top`, and finds the cause in minutes. Docker, Kubernetes and "serverless" are all built on the same Linux ideas: processes, users, files, ports, signals. Hospitals in small towns still run their billing on one VM with Nginx in front. If you know how to deploy by hand once, every platform afterwards (Render, Cloud Run, Kubernetes) stops being magic: you will know exactly which of these steps they are automating for you.

## Concepts, explained simply

### Linux in one picture: kernel, processes, files

The **kernel** is the manager of a big office. Programs (processes) are workers. Workers never touch the printer (disk, network card) directly; they ask the manager through **system calls**. Almost everything the manager hands out looks like a **file**: real files, folders, devices (`/dev/sda`), even running processes (`/proc/1234/`).

**The engineer's version:** a process is a running program with a PID, an owner (UID), open file descriptors (0 = stdin, 1 = stdout, 2 = stderr, plus sockets and files), environment variables and a parent (PPID). PID 1 is the init system, which on Ubuntu is **systemd**. When you close an SSH session, its child processes get `SIGHUP` and die, which is why we never "just run uvicorn in the terminal" on a server.

```text
systemd (PID 1)
 ├─ sshd ── sshd (your session) ── bash ── top
 ├─ nginx: master ── nginx: worker ×N
 └─ uvicorn (User=clinic) ── our FastAPI app
```

Commands you will use every day:

| Command | What it tells you |
|---|---|
| `ps aux --sort=-%mem \| head` | Top memory users |
| `top` / `htop` | Live CPU/RAM per process; `load average` = runnable processes averaged over 1/5/15 min |
| `kill -TERM <pid>` | Politely ask a process to stop (it can clean up) |
| `kill -KILL <pid>` | Force kill, no cleanup. Last resort |
| `free -h`, `df -h`, `du -sh *` | RAM, disk per filesystem, disk per folder |
| `lsof -p <pid>` | Files and sockets a process has open |

**Signals** are tiny messages to a process. `SIGTERM` (15) = "please finish up", `SIGKILL` (9) = the kernel removes the process, `SIGINT` (2) = Ctrl+C, `SIGHUP` (1) = "your terminal went away" (Nginx re-reads config on it). Uvicorn handles `SIGTERM` by finishing in-flight requests; that is what makes a graceful restart possible.

### Users and permissions

Analogy: a hostel. Each room has an owner, the owner's wing (group), and everyone else. Each can be allowed to **r**ead, **w**rite or e**x**ecute (enter, for a folder).

```text
-rw-r----- 1 clinic clinic  512 Dec 12 10:00 .env
 │└┬┘└┬┘└┬┘   owner  group
 │ │  │  └── others: ---  (nothing)
 │ │  └───── group:  r--  (read)
 │ └──────── owner:  rw-  (read + write)
 └────────── type: - file, d directory, l link
```

**The engineer's version:** each triplet is 3 bits: r=4, w=2, x=1. `chmod 640 .env` = owner 6 (4+2), group 4, others 0. Directories need `x` to be entered. `chown clinic:clinic file` changes the owner. `sudo` runs one command as root and is logged. Rule: **run each service as its own unprivileged user** so a bug in your app cannot read `/etc/shadow` or other apps' secrets. Ports below 1024 need root, which is exactly why Nginx (started as root, then drops to `www-data`) listens on 80/443 and our app listens on 8000.

### systemd: the babysitter for your app

systemd starts services at boot, restarts them if they crash, captures their logs, and can limit their memory. You describe a service in a **unit file**; systemd does the rest.

**The engineer's version:** `systemctl start|stop|restart|status|enable <unit>`; `enable` creates a symlink so it starts at boot. `Restart=on-failure` restarts on non-zero exit. Logs go to the **journal**, read with `journalctl`:

```bash
journalctl -u clinicqueue -f                 # follow live, like tail -f
journalctl -u clinicqueue --since "10 min ago"
journalctl -u nginx -p err -b                # only errors since this boot
journalctl --disk-usage                      # journals can eat disks
```

### Networking: IP, ports, sockets, DNS

Analogy: an IP address is a building's street address; a **port** is the flat number. `142.250.0.1:443` means "building 142.250.0.1, flat 443". A **socket** is one open phone line between two flats.

**The engineer's version:** a TCP connection is identified by the 4-tuple (src IP, src port, dst IP, dst port). A server process **listens** on (IP, port). Binding to `127.0.0.1` means "only this machine can reach me"; `0.0.0.0` means "every network interface". We bind uvicorn to `127.0.0.1:8000` so the only way in from the internet is through Nginx.

```bash
ss -tlnp                     # TCP, listening, numeric, with process: who owns which port?
curl -v http://127.0.0.1:8000/healthz      # full request/response headers
curl -I https://example.com                # only headers
dig +short queue.example.com A             # what IP does this name point to?
dig queue.example.com +trace               # walk DNS from the root servers down
```

**DNS** is the phonebook. An `A` record maps a name to an IPv4 address, `AAAA` to IPv6, `CNAME` aliases one name to another, `TXT` holds proofs (e.g. domain verification). Each record has a **TTL**: how many seconds resolvers may cache it. Set a low TTL (300) before migrating a server, or users keep hitting the old IP for hours.

### Reverse proxy: why Nginx sits in front

Your app is a good doctor but a bad receptionist. Nginx is the receptionist: handles HTTPS, slow clients, static files, request size limits, gzip, and hands only clean requests to the doctor.

```mermaid
flowchart LR
  U[Browser] -- "HTTPS :443" --> N[Nginx<br/>TLS, limits, logs]
  N -- "HTTP 127.0.0.1:8000" --> A[uvicorn + FastAPI<br/>user: clinic]
  subgraph VM [Linux VM]
    N
    A
  end
  F[Cloud firewall + ufw] -. allows 22, 80, 443 only .-> VM
```

**The engineer's version:** Nginx terminates TLS, then forwards plain HTTP over loopback. It must pass the original client info in headers (`X-Forwarded-For`, `X-Forwarded-Proto`, `Host`) and uvicorn must be told to trust them from `127.0.0.1` (`--proxy-headers --forwarded-allow-ips=127.0.0.1`), otherwise your app thinks every request came from 127.0.0.1 over HTTP and builds wrong redirect URLs.

### SSH keys and HTTPS certificates

SSH keys are a padlock and key. You put the **public** key (padlock) on the server in `~/.ssh/authorized_keys`; you keep the **private** key. The server sends a challenge only the private key can sign. No password ever crosses the network, so password-guessing bots get nothing.

Let's Encrypt gives free TLS certificates. To prove you control `queue.example.com`, **certbot** answers an **HTTP-01 challenge**: Let's Encrypt fetches `http://queue.example.com/.well-known/acme-challenge/<token>` from the public internet. That is why port 80 must be open and DNS must already point to your VM. Certificates last 90 days (Let's Encrypt is moving to shorter lifetimes), so renewal must be automatic; certbot installs a systemd timer for that.

## Live example: build it with me

### Step 0: the app (on your laptop)

```bash
uv init clinicqueue-vm && cd clinicqueue-vm
uv add fastapi "uvicorn[standard]"
mkdir app && touch app/__init__.py
```

`app/main.py`:

```python
"""ClinicQueue, VM edition: an in-memory token queue. Enough to learn deployment."""
import os
import socket
from datetime import datetime, timezone

from fastapi import FastAPI, Request
from pydantic import BaseModel

app = FastAPI(title="ClinicQueue")
queue: list[dict] = []  # lives in RAM: restarts wipe it (we fix that on Day 30 with Postgres)


class TokenIn(BaseModel):
    patient: str


@app.get("/healthz")
def healthz() -> dict:
    # Cheap liveness check for Nginx, uptime monitors and our check script.
    return {"status": "ok", "host": socket.gethostname(), "pid": os.getpid()}


@app.post("/tokens", status_code=201)
def take_token(body: TokenIn) -> dict:
    token = {"no": len(queue) + 1, "patient": body.patient,
             "at": datetime.now(timezone.utc).isoformat()}
    queue.append(token)
    return {"token": token["no"], "people_ahead": len(queue) - 1}


@app.get("/queue")
def list_queue(request: Request) -> dict:
    # request.client.host shows whether proxy headers are trusted correctly.
    return {"waiting": queue, "you_are": request.client.host,
            "scheme": request.url.scheme}
```

```bash
uv run uvicorn app.main:app --reload
curl -s localhost:8000/healthz      # {"status":"ok","host":"your-laptop","pid":12345}
git init && git add . && git commit -m "ClinicQueue VM edition"
gh repo create clinicqueue-vm --public --source=. --push
```

### Step 1: create an SSH key and a VM

```bash
ssh-keygen -t ed25519 -C "you@laptop" -f ~/.ssh/clinic_vm   # set a passphrase
cat ~/.ssh/clinic_vm.pub                                     # paste this into the cloud console
```

Pick one (check each pricing page; free tiers change):

- **Oracle Cloud Always Free:** Compute → Create instance → Ubuntu 24.04 (or newer LTS) → paste the public key. Then VCN → Security List → add ingress rules for TCP 80 and 443.
- **GCP e2-micro:** Compute Engine → e2-micro in a free-tier-eligible US region → Ubuntu LTS → add the key under Security → SSH keys → tick "Allow HTTP/HTTPS traffic".
- **Local fallback (no card):** `brew install multipass` (or the Windows/Linux installer), then `printf '#cloud-config\nssh_authorized_keys:\n  - %s\n' "$(cat ~/.ssh/clinic_vm.pub)" > cloud-init.yaml`, `multipass launch --name clinic --cloud-init cloud-init.yaml`, and `multipass info clinic` for the IP. You can do everything below except real Let's Encrypt (the VM is not on the public internet).

Make SSH pleasant with `~/.ssh/config`:

```text
Host clinic
    HostName 203.0.113.10        # your VM's public IP
    User ubuntu
    IdentityFile ~/.ssh/clinic_vm
```

```bash
ssh clinic            # first time: verify the host fingerprint, type yes
```

### Step 2: harden the box

```bash
sudo apt update && sudo apt -y upgrade
sudo adduser --system --group --home /srv/clinic clinic   # service user, no login shell
# Disable password logins: keys only.
sudo sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/' /etc/ssh/sshd_config
sudo sshd -t && sudo systemctl reload ssh     # -t = test config first, never lock yourself out
```

Firewall with `ufw` (allow SSH **before** enabling, or you cut the branch you sit on):

```bash
sudo ufw allow OpenSSH
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
sudo ufw status verbose
```

> **Oracle gotcha:** Oracle's Ubuntu images ship their own `iptables` rules that only allow port 22, and they conflict with ufw. On Oracle either skip ufw and add `sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT` (and 443), then `sudo netfilter-persistent save`, or flush their rules first. There are **two** firewalls on every cloud VM: the cloud's (security list / VPC firewall) and the OS's. A request must pass both.

### Step 3: install the app as the `clinic` user

```bash
sudo apt -y install git nginx
sudo -u clinic -H bash -c '
  curl -LsSf https://astral.sh/uv/install.sh | sh
  git clone https://github.com/<you>/clinicqueue-vm.git /srv/clinic/app
  cd /srv/clinic/app && ~/.local/bin/uv sync --locked --no-dev
'
ls -l /srv/clinic/app/.venv/bin/uvicorn
```

### Step 4: a systemd unit

`/etc/systemd/system/clinicqueue.service`:

```ini
[Unit]
Description=ClinicQueue FastAPI app
After=network-online.target
Wants=network-online.target

[Service]
User=clinic
Group=clinic
WorkingDirectory=/srv/clinic/app
EnvironmentFile=-/srv/clinic/app/.env
# Bind to loopback only; Nginx is the only door from outside.
ExecStart=/srv/clinic/app/.venv/bin/uvicorn app.main:app \
    --host 127.0.0.1 --port 8000 --workers 2 \
    --proxy-headers --forwarded-allow-ips=127.0.0.1
Restart=on-failure
RestartSec=3
# Sandboxing: cheap, strong defaults.
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=/srv/clinic
MemoryMax=300M

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload            # re-read unit files
sudo systemctl enable --now clinicqueue
systemctl status clinicqueue --no-pager
ss -tlnp | grep 8000                    # LISTEN 127.0.0.1:8000 ... uvicorn
curl -s 127.0.0.1:8000/healthz
```

Prove the babysitter works: `sudo kill -KILL $(pgrep -f "uvicorn app.main" | head -1)`; three seconds later `systemctl status` shows a new PID and `journalctl -u clinicqueue -n 20` shows why.

### Step 5: Nginx reverse proxy

`/etc/nginx/sites-available/clinicqueue`:

```nginx
server {
    listen 80;
    server_name queue.example.com;          # your domain

    client_max_body_size 1m;                # reject huge bodies before Python sees them

    location / {
        proxy_pass http://127.0.0.1:8000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
}
```

```bash
sudo ln -s /etc/nginx/sites-available/clinicqueue /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl reload nginx     # always test before reload
curl -s http://<public-ip>/healthz -H "Host: queue.example.com"
```

### Step 6: DNS + HTTPS with certbot

1. Point a name at your VM: an `A` record `queue.example.com → <public IP>` at your registrar, or a free subdomain from DuckDNS. Check: `dig +short queue.example.com` must print your IP.
2. Install certbot (the official instructions use snap on Ubuntu) and let it edit Nginx:

```bash
sudo snap install --classic certbot
sudo ln -sf /snap/bin/certbot /usr/bin/certbot
sudo certbot --nginx -d queue.example.com --redirect -m you@example.com --agree-tos
sudo certbot renew --dry-run              # proves auto-renewal will work
systemctl list-timers | grep certbot      # the renewal timer
```

Certbot adds `listen 443 ssl`, the certificate paths and an HTTP→HTTPS redirect. Now:

```bash
curl -s https://queue.example.com/queue | python3 -m json.tool
# "you_are": "<your laptop's public IP>", "scheme": "https"  <- proxy headers trusted correctly
```

### Step 7: a Python check script (runs from your laptop)

`check_site.py` walks the same layers you just built: DNS → TCP → TLS → HTTP.

```python
"""Check a deployed site layer by layer. Usage: uv run check_site.py queue.example.com"""
import socket
import ssl
import sys
import time
import urllib.request
from datetime import datetime, timezone

host = sys.argv[1]

# 1. DNS: name -> IP addresses
ips = sorted({ai[4][0] for ai in socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)})
print(f"DNS   {host} -> {', '.join(ips)}")

# 2. TCP: can we open a connection to port 443? How long does the handshake take?
t0 = time.perf_counter()
with socket.create_connection((host, 443), timeout=5) as raw:
    tcp_ms = (time.perf_counter() - t0) * 1000
    print(f"TCP   connected to :443 in {tcp_ms:.0f} ms")

    # 3. TLS: wrap the socket, verify the certificate, read its expiry date
    ctx = ssl.create_default_context()
    with ctx.wrap_socket(raw, server_hostname=host) as tls:
        cert = tls.getpeercert()
        expires = datetime.fromtimestamp(ssl.cert_time_to_seconds(cert["notAfter"]), timezone.utc)
        days = (expires - datetime.now(timezone.utc)).days
        issuer = dict(x[0] for x in cert["issuer"]).get("organizationName")
        print(f"TLS   {tls.version()}, issuer={issuer}, expires in {days} days")
        if days < 14:
            print("WARN  certificate expires soon: is the certbot timer running?")

# 4. HTTP: does the app answer through Nginx?
with urllib.request.urlopen(f"https://{host}/healthz", timeout=5) as resp:
    print(f"HTTP  {resp.status} {resp.read().decode()[:80]}")
```

Expected output:

```text
DNS   queue.example.com -> 203.0.113.10
TCP   connected to :443 in 41 ms
TLS   TLSv1.3, issuer=Let's Encrypt, expires in 89 days
HTTP  200 {"status":"ok","host":"clinic-vm","pid":2210}
```

### Step 8: redeploy script

`deploy.sh` (on your laptop): the manual "CD" we will automate on Day 31.

```bash
#!/usr/bin/env bash
set -euo pipefail                      # stop on any error, unset var or failed pipe
ssh clinic 'sudo -u clinic -H bash -c "cd /srv/clinic/app && git pull --ff-only && ~/.local/bin/uv sync --locked --no-dev" \
  && sudo systemctl restart clinicqueue \
  && sleep 2 && curl -fsS 127.0.0.1:8000/healthz'
echo "deployed"
```

## Today's challenge

**Problem statement:** A small clinic in your town wants its token queue reachable from patients' phones over HTTPS, on a server they control, without paying for a platform. If the app crashes at 7 am nobody is awake to restart it, and the free VM gets thousands of SSH password-guessing attempts a day.

**Must have:**
- FastAPI app running under systemd as a non-root user, bound to `127.0.0.1` only.
- Nginx reverse proxy with correct `X-Forwarded-*` headers (prove it with `/queue` showing your real IP and `https`).
- Valid Let's Encrypt certificate, HTTP→HTTPS redirect, `certbot renew --dry-run` passes.
- Firewall: only 22, 80, 443 open (cloud firewall **and** OS firewall); SSH password login disabled.
- `check_site.py` output pasted in the README.

**Stretch goals:**
- Add `fail2ban` and show `sudo fail2ban-client status sshd`.
- Nginx rate limiting (`limit_req_zone`) on `POST /tokens`, test with a loop of `curl`.
- Zero-downtime restart: run two uvicorn instances on 8000/8001 with an Nginx `upstream`, restart one at a time.
- Turn `check_site.py` into a GitHub Actions cron job that opens an issue when the certificate has < 14 days left.

## Step-by-step plan

1. Build and push the app (Step 0). Run it locally and hit all three endpoints.
2. Make the SSH key, create the VM, add the `Host clinic` entry, connect.
3. Update packages, create the `clinic` user, disable password auth (`sshd -t` first!).
4. Open ports in the cloud firewall, then the OS firewall. Test from your laptop: `nc -vz <ip> 22`.
5. Clone + `uv sync` as `clinic`. Write the unit file, `enable --now`, check `ss -tlnp`.
6. Kill the process on purpose and watch systemd restart it in the journal.
7. Write the Nginx site, `nginx -t`, reload, test with `curl -H "Host: ..."`.
8. Create the DNS record, wait until `dig +short` returns your IP, run certbot.
9. Run `check_site.py`, then `deploy.sh` after a small code change (e.g. add a `/version` route).
10. Write the README.

## Ship it: deploy + push to GitHub

```bash
mkdir -p deploy && cp /path/to/clinicqueue.service deploy/   # keep server config in the repo
scp clinic:/etc/nginx/sites-available/clinicqueue deploy/nginx-clinicqueue.conf
git add deploy check_site.py deploy.sh && git commit -m "Server config, check script, deploy script"
git push
```

Secrets (a future `DATABASE_URL`, API keys) go in `/srv/clinic/app/.env` on the server with `chmod 600` and `chown clinic:clinic`, loaded by `EnvironmentFile=`; never in Git. Add `.env` to `.gitignore`.

README must contain: the live HTTPS URL, an architecture diagram (the Mermaid one above, adapted), how to deploy (`./deploy.sh`), the unit file and Nginx config paths, the firewall rules you opened and why, `check_site.py` output, and "what I would do differently in production" (hint: backups, monitoring, more than one server).

## How professionals do it (going deeper)

- **Pets vs cattle.** Today's VM is a pet: hand-configured, unique. Companies treat servers as cattle: built from code (cloud-init, Ansible, Terraform on Day 32, images on Day 30), replaced instead of repaired. If you ever SSH in to "fix one thing", write it into the setup script too, or the next server will not have it.
- **Debugging order for "site is down":** DNS (`dig`) → network path (`nc -vz host 443`, cloud firewall) → Nginx (`systemctl status nginx`, `/var/log/nginx/error.log`) → app (`ss -tlnp`, `journalctl -u clinicqueue`) → resources (`df -h` full disk is the #1 silent killer, `free -h`, `dmesg | grep -i oom`). Go outside-in, one layer at a time, exactly like `check_site.py`.
- **502 Bad Gateway** = Nginx is fine but could not reach the app (app down, wrong port, crashed). **504** = app too slow (`proxy_read_timeout`). **Connection refused** = nothing listening on that port. **Timeout** = a firewall is silently dropping packets.
- **Least privilege everywhere:** a service user without a shell, `ProtectSystem=strict`, root SSH disabled, sudo only for humans. Check `systemd-analyze security clinicqueue` for a score of your sandboxing.
- **Unattended security updates** (`unattended-upgrades` on Ubuntu) are on by default; leave them on, and reboot during a quiet hour when `/var/run/reboot-required` exists.
- **Logs fill disks.** journald caps its size, but your own log files need `logrotate`. Set `SystemMaxUse=500M` in `/etc/systemd/journald.conf` on tiny VMs.
- **Common mistake:** editing a unit file and forgetting `systemctl daemon-reload`; systemd keeps running the old version and you lose an hour.

## Check yourself

1. Why do we bind uvicorn to `127.0.0.1` instead of `0.0.0.0`, and what would an attacker be able to do if we used `0.0.0.0` with port 8000 open?
<details><summary>Answer</summary>Loopback-only means the app is reachable solely through Nginx, which enforces TLS, body size limits and rate limits. With 0.0.0.0 and the port open, anyone could talk plain HTTP directly to uvicorn, bypassing HTTPS (credentials in clear text) and every protection Nginx adds, and could spoof X-Forwarded-For headers.</details>

2. Certbot fails with "Timeout during connect (likely firewall problem)". List three possible causes.
<details><summary>Answer</summary>Port 80 blocked in the cloud firewall/security list; port 80 blocked by the OS firewall (ufw or Oracle's iptables rules); DNS not yet pointing to this VM (old TTL, typo in the record, AAAA record pointing to an IPv6 address the VM does not serve). Also possible: Nginx not running or not listening on 80.</details>

3. What is the difference between `systemctl restart` and `systemctl reload` for Nginx, and why does it matter?
<details><summary>Answer</summary>restart stops and starts the process, dropping in-flight connections. reload sends SIGHUP: the master re-reads config, starts new workers and lets old workers finish their requests, so no connection is dropped. A broken config on restart means the site is down; on reload Nginx refuses the bad config and keeps the old workers. Always run nginx -t first.</details>

4. `chmod 750 /srv/clinic`: who can do what?
<details><summary>Answer</summary>Owner (clinic): read, write, enter (7=4+2+1). Group: read and enter (5=4+1), cannot create or delete files. Others: nothing (0), cannot even list or enter the directory.</details>

5. Your app shows every visitor as `127.0.0.1` and redirects to `http://`. What is wrong and how do you fix it?
<details><summary>Answer</summary>uvicorn is not trusting the proxy headers. Nginx must send X-Forwarded-For and X-Forwarded-Proto, and uvicorn must run with --proxy-headers --forwarded-allow-ips=127.0.0.1 so it uses them for request.client and request.url.scheme. Never trust forwarded headers from all IPs, or clients can fake their IP.</details>

6. What happens to your queue data when systemd restarts the app, and why is that a design problem rather than a deployment problem?
<details><summary>Answer</summary>It is lost because it lives in process memory. With --workers 2 it is even worse: each worker has its own list, so users see different queues. State must live outside the process (Postgres, Redis); stateless processes are what make restarts, multiple workers and scaling safe. That is Day 30.</details>

7. You changed `PasswordAuthentication no` and restarted ssh without testing, and now you cannot log in. How do you prevent and recover from this?
<details><summary>Answer</summary>Prevent: run sshd -t, keep the current session open, and test a new login in a second terminal before closing the first. Recover: use the cloud provider's serial console / browser-based console, or detach the boot disk and mount it on another VM to fix the config.</details>

## Learn more

- [systemd.service manual](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html)
- [journalctl manual](https://man7.org/linux/man-pages/man1/journalctl.1.html)
- [Nginx proxy module (proxy_pass, proxy_set_header)](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)
- [Certbot official instructions (choose Nginx + your OS)](https://certbot.eff.org/instructions)
- [Ubuntu Server: firewalls (ufw)](https://documentation.ubuntu.com/server/how-to/security/firewalls/)
- [FastAPI deployment concepts](https://fastapi.tiangolo.com/deployment/) · free tiers: [Oracle Cloud Free Tier](https://www.oracle.com/cloud/free/), [Google Cloud Free](https://cloud.google.com/free), [Multipass docs](https://canonical.com/multipass/docs)
