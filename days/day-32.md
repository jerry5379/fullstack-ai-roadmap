# Day 32 — DevOps 4: Cloud fundamentals + Infrastructure as Code (Terraform / OpenTofu)

> **Goal:** understand what a cloud actually sells you, then describe ClinicQueue's cloud setup in code and create it with one command, safely. · **Time:** ~5–6 hours · **You will ship:** ClinicQueue running on Google Cloud Run in Mumbai (`asia-south1`), created by Terraform/OpenTofu with remote state, a budget alert, and a Python "plan guard" that blocks accidental deletes

## Why this matters in the real world

In 2017 an engineer at a large cloud company mistyped one command and took down a big part of the internet for four hours. Click-ops (setting things up by clicking in a console) has the same risk plus a worse one: nobody remembers what was clicked. When a startup's only DevOps person leaves, the infrastructure leaves with their memory. **Infrastructure as Code (IaC)** fixes this: servers, databases, permissions and DNS are described in files, reviewed in pull requests, and applied by a tool that shows you a diff *before* changing anything. Banks, Swiggy, and every team that passes a security audit work this way. And the first rule of cloud, which students learn painfully: **set a budget alert before you create anything**. Stories of a student waking up to a large bill from a leaked key or a forgotten GPU are common.

## Concepts, explained simply

### What a cloud provider sells

A cloud is a giant shared data centre you rent by the second. Instead of buying a server for ₹1.5 lakh and waiting two weeks, you call an API and get one in 30 seconds, and stop paying when you delete it.

| You need | AWS | Google Cloud | Azure |
|---|---|---|---|
| Virtual machine | EC2 | Compute Engine | Virtual Machines |
| Run a container, scale to zero | App Runner / ECS Fargate / Lambda | **Cloud Run** | Container Apps |
| Kubernetes | EKS | GKE | AKS |
| Object storage (files) | S3 | Cloud Storage | Blob Storage |
| Managed Postgres | RDS / Aurora | Cloud SQL / AlloyDB | Azure Database for PostgreSQL |
| Secrets | Secrets Manager | Secret Manager | Key Vault |
| Container images | ECR | Artifact Registry | ACR |

**The engineer's version:** the spectrum from "you manage more" to "provider manages more" is VM → managed Kubernetes → serverless containers → functions. Further right means less ops work and faster scaling, but less control, cold starts and per-request pricing that can cost more at steady high load. Under the **shared responsibility model** the provider secures the hardware and the platform; you secure your configuration, IAM, data and code. Almost every cloud breach in the news is a customer-side misconfiguration (a public bucket, an over-powered key).

### Regions and zones

A **region** is a city (Mumbai = `asia-south1`, Delhi = `asia-south2`); a **zone** is a separate data centre building inside it with its own power and cooling (`asia-south1-a/b/c`). Put users' data close to them (a Mumbai server answers Pune in ~10 ms, a US one in ~250 ms) and spread across zones so one building's power failure doesn't take you down. Data residency laws (like India's DPDP Act) may also decide where data must live.

### Networking: VPC

A **VPC** (Virtual Private Cloud) is your own private colony inside the provider's city: you choose its address ranges (subnets), its gates (firewall rules) and which houses face the main road (public IPs) versus stay inside (private IPs). Databases should live on private IPs only; the app talks to them privately; the internet reaches only a load balancer. Cloud Run is serverless, so Google runs the network for the app; you'd attach it to a VPC (Direct VPC egress) only to reach private resources like Cloud SQL on a private IP.

### IAM: who can do what, on which thing

IAM answers: **principal** (who: a user, a group, or a **service account** = an identity for a program) + **role** (what: a bundle of permissions like `roles/run.invoker`) + **resource** (on which thing). Least privilege: the ClinicQueue container gets its own service account that can read exactly one secret and nothing else. Never use the default "Editor" service account for apps; if the app is hacked, the attacker gets your whole project.

### Infrastructure as Code: desired state

Analogy: you don't tell a builder "lay brick 1, then brick 2". You hand over a **blueprint**. The builder compares the blueprint with what is on the plot and does only the difference. Terraform is that builder.

```mermaid
flowchart LR
  C[.tf files<br/>desired state] --> P[plan<br/>diff]
  S[(state file<br/>what TF created)] --> P
  R[real cloud<br/>via provider APIs] --> P
  P --> H{human reviews}
  H --> A[apply]
  A --> R
  A --> S
```

**The engineer's version:**
- **Providers** are plugins that talk to APIs (`hashicorp/google`, `hashicorp/aws`, Cloudflare, GitHub...).
- **Resources** are things to manage; **data sources** read things that exist; **variables/outputs** are inputs/outputs; **modules** are reusable bundles.
- **State** maps each resource in code to a real object ID. Lose it and Terraform no longer knows it owns anything. It can also contain secrets in plain text.
- **Remote state** (a versioned GCS/S3 bucket) with **locking** stops two people applying at once and corrupting it.
- **Drift** = someone clicked in the console; the next `plan` shows it and offers to undo it.
- `plan` → review → `apply`. In CI the plan is posted to the PR; apply runs after merge.

**Terraform vs OpenTofu:** in 2023 HashiCorp moved Terraform to the Business Source License. The community forked the last open version as **OpenTofu** (Linux Foundation, open-source MPL licence). For our purposes the language (HCL) and commands are the same: `terraform init/plan/apply` ↔ `tofu init/plan/apply`. This page uses `tofu`; replace with `terraform` if you prefer. Both read the same `.tf` files and the same providers.

### Budgets: alerts, not limits

A budget emails you at 50%, 90%, 100% of an amount. It does **not** stop spending. Real cost guards are: hard caps on scaling (`max_instance_count`), deleting unused resources, short-lived credentials, and never committing keys. Egress (data leaving the cloud) and things left running idle (VMs, NAT gateways, load balancers, databases) are the classic surprise bills.

## Live example: build it with me

You need a Google Cloud account with billing enabled (new accounts get free credits and Cloud Run has a monthly free allowance; check the pricing page). Install the `gcloud` CLI and OpenTofu (`brew install opentofu`, or see the install docs) or Terraform.

### Step 0: budget alert FIRST

```bash
gcloud auth login
gcloud billing accounts list                         # note ACCOUNT_ID, e.g. 0X0X0X-0X0X0X-0X0X0X
export BILLING=0X0X0X-0X0X0X-0X0X0X

# Currency must match your billing account's currency (INR for most Indian accounts).
gcloud billing budgets create --billing-account=$BILLING \
  --display-name="student-safety-net" \
  --budget-amount=500INR \
  --threshold-rule=percent=0.5 \
  --threshold-rule=percent=0.9 \
  --threshold-rule=percent=1.0 \
  --threshold-rule=percent=1.0,basis=forecasted-spend
gcloud billing budgets list --billing-account=$BILLING
```

Alerts go to billing admins by email. (If the API isn't enabled yet, the CLI offers to enable it; or create the same budget in Console → Billing → Budgets & alerts.)

### Step 1: a project and a state bucket (bootstrap)

The state bucket must exist before Terraform can store state in it, so we create it once by hand. This is the classic "chicken and egg" of IaC.

```bash
export PROJECT=clinicqueue-$RANDOM                 # project IDs are globally unique
gcloud projects create $PROJECT
gcloud billing projects link $PROJECT --billing-account=$BILLING
gcloud config set project $PROJECT
gcloud auth application-default login              # credentials Terraform/OpenTofu use

gcloud storage buckets create gs://$PROJECT-tfstate \
  --location=asia-south1 --uniform-bucket-level-access --public-access-prevention
gcloud storage buckets update gs://$PROJECT-tfstate --versioning   # undo a corrupted state
```

### Step 2: the Terraform code

```text
infra/
  versions.tf      # tool + provider versions, backend
  variables.tf
  main.tf          # APIs, registry, service account, secret, Cloud Run
  outputs.tf
```

`infra/versions.tf`:

```hcl
terraform {
  required_version = ">= 1.10"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.0"          # any 8.x; pin exactly via the lock file
    }
  }
  # Remote state. Values can't use variables here; pass the bucket at init time.
  backend "gcs" {
    prefix = "clinicqueue/prod"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}
```

`infra/variables.tf`:

```hcl
variable "project_id" {
  type = string
}

variable "region" {
  type    = string
  default = "asia-south1" # Mumbai
}

variable "image" {
  type        = string
  description = "Full image reference, e.g. asia-south1-docker.pkg.dev/<p>/clinicqueue/api:<sha>"
}

variable "app_version" {
  type    = string
  default = "dev"
}
```

`infra/main.tf`:

```hcl
# 1. Turn on the APIs we use. disable_on_destroy=false: destroying TF won't break other things.
resource "google_project_service" "apis" {
  for_each = toset([
    "run.googleapis.com",
    "artifactregistry.googleapis.com",
    "secretmanager.googleapis.com",
    "iam.googleapis.com",
  ])
  service            = each.value
  disable_on_destroy = false
}

# 2. A private Docker registry in the same region as Cloud Run (fast, no egress cost).
resource "google_artifact_registry_repository" "images" {
  location      = var.region
  repository_id = "clinicqueue"
  format        = "DOCKER"

  cleanup_policies { # storage costs money: delete old images, keep the last 10
    id     = "delete-older-than-30d"
    action = "DELETE"
    condition {
      older_than = "2592000s"
    }
  }
  cleanup_policies {
    id     = "keep-last-10"
    action = "KEEP"
    most_recent_versions {
      keep_count = 10
    }
  }
  depends_on = [google_project_service.apis]
}

# 3. The app's own identity, with no roles except what we grant below.
resource "google_service_account" "run" {
  account_id   = "clinicqueue-run"
  display_name = "ClinicQueue Cloud Run runtime"
}

# 4. The secret *container*. The secret VALUE is added with gcloud, so it never
#    appears in .tf files or in Terraform state.
resource "google_secret_manager_secret" "db_url" {
  secret_id = "clinicqueue-database-url"
  replication {
    auto {}
  }
  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_iam_member" "run_reads_db_url" {
  secret_id = google_secret_manager_secret.db_url.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.run.email}"
}

# 5. The Cloud Run service.
resource "google_cloud_run_v2_service" "api" {
  name                = "clinicqueue"
  location            = var.region
  deletion_protection = false # true in real prod; false so you can destroy today
  ingress             = "INGRESS_TRAFFIC_ALL"

  template {
    service_account = google_service_account.run.email

    scaling {
      min_instance_count = 0 # scale to zero when idle = no idle cost (cold starts)
      max_instance_count = 3 # cost guard + protects the DB from too many connections
    }

    containers {
      image = var.image
      ports {
        container_port = 8000 # Cloud Run sets PORT=8000; our CMD reads $PORT
      }
      env {
        name  = "APP_VERSION"
        value = var.app_version
      }
      env {
        name = "DATABASE_URL"
        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.db_url.secret_id
            version = "latest"
          }
        }
      }
      resources {
        limits   = { cpu = "1", memory = "512Mi" }
        cpu_idle = true # CPU only billed while handling requests
      }
      startup_probe {
        http_get {
          path = "/healthz"
        }
        period_seconds    = 3
        failure_threshold = 10
      }
      liveness_probe {
        http_get {
          path = "/healthz"
        }
      }
    }
  }

  depends_on = [google_secret_manager_secret_iam_member.run_reads_db_url]
}

# 6. Public website: anyone may invoke it. (Some org policies forbid allUsers.)
resource "google_cloud_run_v2_service_iam_member" "public" {
  project  = google_cloud_run_v2_service.api.project
  location = google_cloud_run_v2_service.api.location
  name     = google_cloud_run_v2_service.api.name
  role     = "roles/run.invoker"
  member   = "allUsers"
}
```

`infra/outputs.tf`:

```hcl
output "url" {
  value = google_cloud_run_v2_service.api.uri
}

output "registry" {
  value = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.images.repository_id}"
}
```

### Step 3: init, bootstrap, push, apply

```bash
cd infra
tofu init -backend-config="bucket=$PROJECT-tfstate"      # downloads provider, connects state
tofu fmt -check && tofu validate

# Phase 1 (one-time bootstrap): APIs, registry and the empty secret.
# -target is for bootstrapping/emergencies only; normal applies are always full.
tofu apply -var project_id=$PROJECT -var image=placeholder \
  -target=google_project_service.apis \
  -target=google_artifact_registry_repository.images \
  -target=google_secret_manager_secret.db_url

# Put the real value in Secret Manager (Neon URL from Day 22/23). Read from stdin: not in shell history.
read -rs DBURL && printf '%s' "$DBURL" | \
  gcloud secrets versions add clinicqueue-database-url --data-file=-

# Push the Day 30 image to Artifact Registry (Cloud Run can't pull from GHCR directly).
gcloud auth configure-docker asia-south1-docker.pkg.dev
SHA=$(git rev-parse HEAD)
IMAGE=asia-south1-docker.pkg.dev/$PROJECT/clinicqueue/api:$SHA
docker buildx build --platform linux/amd64 --build-arg APP_VERSION=$SHA -t $IMAGE --push ..

# Phase 2: everything.
tofu plan -var project_id=$PROJECT -var image=$IMAGE -var app_version=$SHA -out plan.bin
tofu apply plan.bin               # applies exactly the reviewed plan, nothing else
curl -s "$(tofu output -raw url)/readyz"     # {"db":"ok"}
```

Read the plan output carefully: `+` create, `~` update in place, `-/+` **destroy and recreate** (dangerous for databases), `-` destroy.

Deploy a new version = build/push a new tag, then `tofu apply -var image=<new>`. Cloud Run creates a new **revision** and shifts traffic only when the startup probe passes. Rollback = apply the old image tag (or in an emergency `gcloud run services update-traffic clinicqueue --to-revisions=<old-revision>=100 --region asia-south1`, then fix the code to match, or TF will flip it back as drift).

### Step 4: Python plan guard

Stop CI (or tired humans) from applying a plan that deletes things. `plan_guard.py`:

```python
"""Fail if a Terraform/OpenTofu plan deletes or replaces resources.

  tofu plan -out plan.bin ... && tofu show -json plan.bin > plan.json
  python plan_guard.py plan.json            # exit 1 on deletes
  ALLOW_DESTROY=1 python plan_guard.py ...  # explicit human override
"""
import json
import os
import sys
from collections import Counter

plan = json.load(open(sys.argv[1]))
counts: Counter[str] = Counter()
dangerous: list[str] = []

for rc in plan.get("resource_changes", []):
    actions = rc["change"]["actions"]          # e.g. ["create"], ["delete","create"]
    if actions == ["no-op"] or actions == ["read"]:
        continue
    kind = "replace" if {"delete", "create"} <= set(actions) else actions[0]
    counts[kind] += 1
    if "delete" in actions:
        dangerous.append(f"{kind:8} {rc['address']}")

print("plan summary:", dict(counts) or "no changes")
for line in dangerous:
    print("  !!", line)

if dangerous and os.environ.get("ALLOW_DESTROY") != "1":
    sys.exit(f"refusing: {len(dangerous)} resource(s) would be deleted. Set ALLOW_DESTROY=1 if intended.")
```

```bash
tofu show -json plan.bin > plan.json && python ../plan_guard.py plan.json
# plan summary: {'update': 1}
```

Try it: rename `account_id` of the service account and re-plan; the guard catches the replacement (service accounts can't be renamed in place).

### Step 5 (preview): apply from GitHub Actions without keys

Instead of a JSON key in a GitHub secret, use **Workload Identity Federation**: GitHub's OIDC token is exchanged for short-lived Google credentials.

```yaml
permissions:
  contents: read
  id-token: write                 # allow the job to request an OIDC token
steps:
  - uses: actions/checkout@v7
  - uses: google-github-actions/auth@v3
    with:
      workload_identity_provider: ${{ vars.GCP_WIF_PROVIDER }}  # projects/123/locations/global/workloadIdentityPools/github/providers/my-repo
      service_account: ${{ vars.GCP_DEPLOY_SA }}
  - uses: opentofu/setup-opentofu@v2
  - run: |
      cd infra
      tofu init -backend-config="bucket=${{ vars.TF_STATE_BUCKET }}"
      tofu plan -var project_id=${{ vars.GCP_PROJECT }} -var image=$IMAGE -out plan.bin
      tofu show -json plan.bin > plan.json && python ../plan_guard.py plan.json
      tofu apply plan.bin
```

Setting up the pool and provider is a one-time task: follow Google's "Workload Identity Federation with deployment pipelines" guide (linked below), restricting the provider to your repository.

## Today's challenge

**Problem statement:** The clinic owner's nephew "set up the cloud" by clicking around, then went abroad. Nobody knows which of the 14 resources are needed, the bill grows every month, and the app runs with an Editor key stored in a WhatsApp message. Rebuild ClinicQueue's cloud so anyone can see, review, recreate and destroy it from code, within a known budget.

**Must have:**
- Budget alert created before anything else (screenshot or `budgets list` output in README).
- Remote state in a versioned bucket; `tofu plan` shows "No changes" right after apply.
- Cloud Run service with its own service account, DB URL from Secret Manager (not in state, not in Git), `max_instance_count` set.
- `plan_guard.py` used before every apply.
- Deploy a second version by changing only `-var image=...`, then roll back.

**Stretch goals:**
- Make drift: change memory in the console, run `tofu plan`, explain the diff, re-apply.
- Turn the Cloud Run bits into a module `modules/cloudrun_service` used twice (staging + prod) with separate state prefixes.
- Terraform the budget too (`google_billing_budget`), noting the extra billing permissions it needs.
- Same app on AWS ECS Fargate or GCP Cloud SQL with a private IP; write down what extra networking was needed.

## Step-by-step plan

1. Budget alert. Then project + billing link + state bucket.
2. Write `versions.tf`, `variables.tf`; `tofu init` with the bucket; `tofu validate`.
3. Add APIs + registry + secret; targeted bootstrap apply; add the secret version.
4. Build and push the image to Artifact Registry.
5. Add the service account, IAM, Cloud Run, public invoker; plan → guard → apply.
6. `curl` the URL's `/readyz`; check the revision in the Cloud Run console.
7. Deploy v2 and roll back to v1 by image tag.
8. When done for the day: `tofu destroy` (the state bucket stays), or keep it with min instances 0.

## Ship it: deploy + push to GitHub

```bash
cat >> .gitignore <<'EOF'
infra/.terraform/
*.tfstate
*.tfstate.*
plan.bin
plan.json
*.tfvars
EOF
git add infra plan_guard.py .gitignore
git add infra/.terraform.lock.hcl            # DO commit the lock file: pins provider versions
git commit -m "Cloud Run infra as code with remote state and plan guard" && git push
```

README must contain: the Cloud Run URL, a diagram (user → Cloud Run → Neon; Secret Manager; Artifact Registry; state bucket), bootstrap steps, how to deploy and roll back, the budget you set, and **how to destroy everything**. Note the free-tier caveat: "check the Cloud Run and Artifact Registry pricing pages".

## How professionals do it (going deeper)

- **Separate state per environment and per blast radius.** One giant state for "everything" means every plan touches everything, and one mistake can delete the database. Split network / data / apps, and staging / prod (separate projects even better).
- **Protect stateful resources:** `deletion_protection = true` on databases, `lifecycle { prevent_destroy = true }` in TF, backups outside TF.
- **Never put secrets in variables or state.** Reference secret IDs; let the platform inject values at runtime. Treat the state bucket as sensitive anyway.
- **Plan in PR, apply on merge,** with the plan output as a PR comment and a policy check (like `plan_guard.py`, or Open Policy Agent/Conftest) before apply.
- **Org-level guardrails:** organisation policies (e.g. "no public buckets", "only these regions"), IAM recommender to remove unused permissions, and labels (`team`, `env`, `cost-centre`) on everything for cost reports.
- **Common errors:** `Error 403: ... API has not been used in project` (enable the API, wait a minute); `Error acquiring the state lock` (someone else is applying, or a crashed run left a lock: `tofu force-unlock <id>` only after confirming); Cloud Run "container failed to start and listen on the port" (app listens on the wrong port/interface or crashes on missing env; read the revision logs in Cloud Logging).
- **Cost thinking:** serverless is cheap when idle and for spiky traffic; a constantly busy service is often cheaper on reserved VMs or Kubernetes. Measure before you migrate.

## Check yourself

1. Why must the remote state bucket have versioning, and what happens if two engineers run `apply` at the same time without locking?
<details><summary>Answer</summary>Versioning lets you restore an earlier state if it gets corrupted or wrongly overwritten. Without locking, both read the same state, both make changes, and the last writer overwrites the other's state record, so Terraform "forgets" resources the other created (they become orphaned and unmanaged) or tries to create duplicates.</details>

2. A budget alert fired at 100%. Has Google stopped your services? What actually limits cost in our setup?
<details><summary>Answer</summary>No, budgets only notify. Cost is limited by max_instance_count (at most 3 instances), scale-to-zero with cpu_idle, Artifact Registry cleanup policies, and deleting resources when not needed. Automatic shutdown requires extra automation (e.g. a function triggered by budget Pub/Sub notifications).</details>

3. The plan shows `-/+ google_cloud_run_v2_service.api (must be replaced)`. Why should this make you stop and read?
<details><summary>Answer</summary>Replace means destroy then create: the service URL may change and there can be downtime, and for stateful resources (databases, buckets) it means data loss. Find which attribute forces replacement (marked "forces replacement" in the plan) and decide whether that change is really intended.</details>

4. Why did we add the secret value with `gcloud` instead of a `google_secret_manager_secret_version` resource with `secret_data = var.db_url`?
<details><summary>Answer</summary>Anything Terraform manages is stored in state in plain text, so the database password would be readable by anyone with access to the state bucket and might leak into CI logs or plan files. Keeping the value outside Terraform means state only holds the secret's name.</details>

5. Someone changed the Cloud Run memory to 2 GiB in the console during an incident. What happens on the next `tofu apply`, and what is the right process?
<details><summary>Answer</summary>The plan shows drift and apply sets memory back to 512Mi, possibly reintroducing the incident. The right process: after the emergency click, immediately update the .tf code to 2Gi in a PR so code and reality match again.</details>

6. Why give Cloud Run its own service account instead of the default compute service account?
<details><summary>Answer</summary>The default compute service account historically has broad roles (often Editor) on the project. If the app were compromised, the attacker could act as that account across the project. A dedicated account with only secretAccessor on one secret limits the blast radius to that secret (least privilege).</details>

## Learn more

- [OpenTofu documentation](https://opentofu.org/docs/) and [install guide](https://opentofu.org/docs/intro/install/) · [Terraform install](https://developer.hashicorp.com/terraform/install)
- [Terraform: get started on Google Cloud](https://developer.hashicorp.com/terraform/tutorials/gcp-get-started)
- [google_cloud_run_v2_service resource](https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/cloud_run_v2_service) and [GCS backend](https://developer.hashicorp.com/terraform/language/backend/gcs)
- [Cloud Run documentation](https://docs.cloud.google.com/run/docs)
- [Create, edit or delete budgets and budget alerts](https://docs.cloud.google.com/billing/docs/how-to/budgets)
- [Workload Identity Federation with deployment pipelines](https://docs.cloud.google.com/iam/docs/workload-identity-federation-with-deployment-pipelines)
