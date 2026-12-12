# Day 33 — DevOps 5: Kubernetes basics on kind

> **Goal:** understand what Kubernetes does and why, then run ClinicQueue on a local cluster with 3 replicas, health probes, config, secrets, autoscaling, and a rolling update you can undo. · **Time:** ~6 hours · **You will ship:** a `k8s/` folder of manifests (plus a small Helm chart) in GitHub that brings up ClinicQueue on any cluster with `kubectl apply -k k8s/`

## Why this matters in the real world

Cloud Run (Day 32) is wonderful until you have 40 services, background workers, a GPU model server and a team that needs the same platform on three clouds. That is where Kubernetes (k8s) comes in. Companies such as Flipkart, PhonePe, Spotify and most banks run thousands of containers on Kubernetes. Its big idea is not "containers"; it is the **control loop**: you declare "I want 3 copies of this, each healthy, behind one address", and Kubernetes keeps making it true, restarting crashed pods, replacing dead machines and rolling out new versions without downtime. Even if you never run a cluster yourself, every platform you use (Cloud Run itself runs on Knative ideas) borrows these concepts, and interviewers ask about them.

## Concepts, explained simply

### The cluster: a restaurant with a manager

The **control plane** is the restaurant manager with an order book (**etcd**, a database of desired state). **Nodes** are kitchens (machines). The **kubelet** on each node is the head chef who makes sure the dishes the manager assigned are actually cooking. The **scheduler** decides which kitchen gets each new dish. **Controllers** keep comparing the order book with reality and fix differences, forever.

```mermaid
flowchart TB
  K[kubectl apply] --> API[API server]
  subgraph CP [control plane]
    API --- E[(etcd<br/>desired state)]
    API --- S[scheduler]
    API --- C[controllers<br/>Deployment, ReplicaSet, HPA...]
  end
  API --> N1[node: kubelet + container runtime<br/>pods]
  API --> N2[node: kubelet + container runtime<br/>pods]
```

**The engineer's version:** everything is a **resource** (YAML object) stored in etcd through the API server. A controller watches resources of one type and runs a reconcile loop: read desired state (`spec`), read actual state (`status`), act to close the gap. `kubectl` is just an HTTP client for the API server.

### The objects you need today

| Object | Plain words | Why it exists |
|---|---|---|
| **Pod** | One or more containers that share an IP and live/die together | Smallest unit; mortal, replaceable, gets a new IP every time |
| **Deployment** | "Keep N identical pods of this template running; roll out changes gradually" | Self-healing + rolling updates + rollback |
| **ReplicaSet** | Created by a Deployment for each version | Deployments switch traffic between ReplicaSets |
| **Service** | A stable name + virtual IP that load-balances to healthy pods matching a label | Pods come and go; the Service address doesn't |
| **Ingress** / **Gateway API** | HTTP routing from outside: host/path → Service | One entry point for many services |
| **ConfigMap** | Non-secret config as key/values | Same image, different config per environment |
| **Secret** | Sensitive values | Separate access control; **base64 is encoding, not encryption** |
| **StatefulSet + PVC** | Pods with stable names and their own disks | Databases (in real life prefer a managed DB) |
| **HPA** | Change replica count based on CPU/metrics | Autoscaling |
| **Namespace** | A folder for objects | Separate teams/environments, quotas, RBAC |

**Labels and selectors** glue it all together: the Deployment stamps pods with `app: api`, and the Service sends traffic to "any ready pod with `app: api`". No hard-coded IPs anywhere.

### Probes: three different questions

- **startupProbe:** "Have you finished booting?" Other probes wait until it passes. Protects slow starters from being killed.
- **readinessProbe:** "Should I send you traffic right now?" Failing removes the pod from the Service, **without** restarting it. Our `/readyz` (checks DB + Redis).
- **livenessProbe:** "Are you stuck forever?" Failing **restarts** the container. Our cheap `/healthz` that never checks dependencies; otherwise a DB outage restarts every pod at once (Day 30 lesson).

### Requests and limits

`requests` = what the scheduler reserves for you (like booking a table for 2). `limits` = the hard ceiling. Exceed the memory limit → the kernel kills the container (**OOMKilled**, exit 137). Exceed CPU → you are slowed (throttled), not killed. HPA's "60% CPU" means 60% of the **request**, so without requests autoscaling can't work.

### Rolling updates and rollback

With `maxSurge: 1, maxUnavailable: 0`, Kubernetes starts one new pod, waits until it is **Ready**, then removes one old pod, and repeats. A version that never becomes ready simply stalls the rollout while the old pods keep serving: a broken release causes no outage. Each version is a ReplicaSet kept in history, so `kubectl rollout undo` switches back in seconds.

### Ingress in 2026: Gateway API

Ingress needs a controller to actually route traffic. The once-default **ingress-nginx** controller was retired by the Kubernetes project (best-effort maintenance ended in March 2026), and the recommended future is the **Gateway API** (`Gateway` + `HTTPRoute`), with Ingress still supported by many controllers. On kind, the **cloud-provider-kind** tool provides LoadBalancer services and handles both Ingress and Gateway API, no extra controller needed. We show Ingress (you will meet it in every existing company) and the equivalent HTTPRoute.

## Live example: build it with me

Install: Docker, `kubectl`, `kind` (v0.33+: `brew install kind` or a release binary), `cloud-provider-kind` (`brew install cloud-provider-kind` or `go install sigs.k8s.io/cloud-provider-kind@latest`), and `helm` for the last part.

### Step 1: a cluster and our images

```bash
kind create cluster --name clinic
kubectl cluster-info --context kind-clinic
kubectl get nodes -o wide                 # one node, Ready

# In a separate terminal, leave this running (sudo needed on macOS/WSL2):
sudo cloud-provider-kind

# Build two versions of the Day 30 image and copy them into the cluster's node.
docker build -t clinicqueue:v1 --build-arg APP_VERSION=v1 .
docker build -t clinicqueue:v2 --build-arg APP_VERSION=v2 .
kind load docker-image clinicqueue:v1 clinicqueue:v2 --name clinic
```

`kind load` copies images into the node, so pods can use them without a registry (with `imagePullPolicy: IfNotPresent`).

### Step 2: namespace, config and secrets

`k8s/namespace.yaml`:

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: clinic
```

`k8s/config.yaml`:

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: api-config
  namespace: clinic
data:
  REDIS_URL: redis://redis:6379/0        # "redis" = the Service name below
```

Secrets are created from the command line, never committed:

```bash
kubectl apply -f k8s/namespace.yaml
PGPASS=$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')
kubectl -n clinic create secret generic db-credentials \
  --from-literal=POSTGRES_PASSWORD="$PGPASS" \
  --from-literal=DATABASE_URL="postgresql://clinic:$PGPASS@postgres:5432/clinic"
kubectl -n clinic get secret db-credentials -o jsonpath='{.data.POSTGRES_PASSWORD}' | base64 -d; echo
# ^ proves base64 is not encryption: anyone with read access to Secrets can see it.
```

### Step 3: Postgres and Redis (learning setup)

`k8s/data.yaml`:

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata:
  name: postgres
  namespace: clinic
spec:
  serviceName: postgres
  replicas: 1
  selector:
    matchLabels: { app: postgres }
  template:
    metadata:
      labels: { app: postgres }
    spec:
      containers:
        - name: postgres
          image: postgres:18
          env:
            - { name: POSTGRES_USER, value: clinic }
            - { name: POSTGRES_DB, value: clinic }
            - name: POSTGRES_PASSWORD
              valueFrom:
                secretKeyRef: { name: db-credentials, key: POSTGRES_PASSWORD }
          ports: [{ containerPort: 5432 }]
          readinessProbe:
            exec: { command: ["pg_isready", "-U", "clinic", "-d", "clinic"] }
            periodSeconds: 5
          volumeMounts:
            - { name: pgdata, mountPath: /var/lib/postgresql }   # PG 18+ path
  volumeClaimTemplates:                   # each replica gets its own PersistentVolumeClaim
    - metadata: { name: pgdata }
      spec:
        accessModes: ["ReadWriteOnce"]
        resources: { requests: { storage: 1Gi } }
---
apiVersion: v1
kind: Service
metadata: { name: postgres, namespace: clinic }
spec:
  selector: { app: postgres }
  ports: [{ port: 5432 }]
---
apiVersion: apps/v1
kind: Deployment
metadata: { name: redis, namespace: clinic }
spec:
  replicas: 1
  selector: { matchLabels: { app: redis } }
  template:
    metadata: { labels: { app: redis } }
    spec:
      containers:
        - name: redis
          image: redis:8-alpine
          ports: [{ containerPort: 6379 }]
---
apiVersion: v1
kind: Service
metadata: { name: redis, namespace: clinic }
spec:
  selector: { app: redis }
  ports: [{ port: 6379 }]
```

In production you would use a managed database (Neon, Cloud SQL, RDS): backups, failover and upgrades for databases are hard, and Kubernetes doesn't do them for you.

### Step 4: the API Deployment + Service

`k8s/api.yaml`:

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: api
  namespace: clinic
  labels: { app: api }
spec:
  replicas: 3
  revisionHistoryLimit: 5                 # how many old ReplicaSets to keep for rollback
  selector:
    matchLabels: { app: api }             # must match the template labels; immutable
  strategy:
    type: RollingUpdate
    rollingUpdate: { maxSurge: 1, maxUnavailable: 0 }   # never go below 3 ready pods
  template:
    metadata:
      labels: { app: api }
    spec:
      securityContext:
        runAsNonRoot: true                # refuse to start if the image runs as root
        runAsUser: 10001                  # the UID we created in the Dockerfile
      containers:
        - name: api
          image: clinicqueue:v1
          imagePullPolicy: IfNotPresent
          ports: [{ name: http, containerPort: 8000 }]
          envFrom:
            - configMapRef: { name: api-config }
          env:
            - name: DATABASE_URL
              valueFrom:
                secretKeyRef: { name: db-credentials, key: DATABASE_URL }
          resources:
            requests: { cpu: 100m, memory: 128Mi }   # 100m = 0.1 CPU core
            limits: { memory: 256Mi }                # no CPU limit: avoid throttling
          startupProbe:
            httpGet: { path: /healthz, port: http }
            periodSeconds: 2
            failureThreshold: 30          # up to 60 s to boot
          readinessProbe:
            httpGet: { path: /readyz, port: http }
            periodSeconds: 5
            failureThreshold: 2
          livenessProbe:
            httpGet: { path: /healthz, port: http }
            periodSeconds: 10
            failureThreshold: 3
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: { drop: ["ALL"] }
          volumeMounts:
            - { name: tmp, mountPath: /tmp }  # writable scratch space
      volumes:
        - { name: tmp, emptyDir: {} }
---
apiVersion: v1
kind: Service
metadata: { name: api, namespace: clinic }
spec:
  selector: { app: api }                  # all READY pods labelled app=api
  ports:
    - { name: http, port: 80, targetPort: http }
```

### Step 5: Ingress (and the Gateway API version)

`k8s/ingress.yaml`:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: clinic, namespace: clinic }
spec:
  rules:
    - http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service: { name: api, port: { number: 80 } }
```

The same thing with Gateway API (handled by cloud-provider-kind's `cloud-provider-kind` GatewayClass), for reference (`k8s/extras/gateway.yaml`):

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata: { name: clinic-gw, namespace: clinic }
spec:
  gatewayClassName: cloud-provider-kind
  listeners: [{ name: http, protocol: HTTP, port: 80 }]
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: { name: api, namespace: clinic }
spec:
  parentRefs: [{ name: clinic-gw }]
  rules:
    - matches: [{ path: { type: PathPrefix, value: / } }]
      backendRefs: [{ name: api, port: 80 }]
```

`k8s/kustomization.yaml` (so one command applies the lot, in order):

```yaml
resources:
  - namespace.yaml
  - config.yaml
  - data.yaml
  - api.yaml
  - ingress.yaml
  - hpa.yaml
```

### Step 6: autoscaling

kind has no metrics server by default. Install it and allow the kubelet's self-signed certs (local clusters only):

```bash
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml
kubectl -n kube-system patch deployment metrics-server --type=json \
  -p='[{"op":"add","path":"/spec/template/spec/containers/0/args/-","value":"--kubelet-insecure-tls"}]'
```

`k8s/hpa.yaml`:

```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: api, namespace: clinic }
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: api }
  minReplicas: 3
  maxReplicas: 8
  metrics:
    - type: Resource
      resource:
        name: cpu
        target: { type: Utilization, averageUtilization: 60 }   # 60% of the 100m request
```

### Step 7: apply and explore

```bash
kubectl apply -k k8s/
kubectl -n clinic get pods -w          # watch: ContainerCreating -> Running, READY 1/1
kubectl -n clinic get deploy,rs,svc,ingress,hpa
kubectl -n clinic get ingress clinic   # ADDRESS appears once cloud-provider-kind assigns it
# Reach it. Linux: curl the ADDRESS directly. macOS/Windows: the node network isn't routable
# from the host; cloud-provider-kind maps a localhost port (see `docker ps` for the kindccm
# container), or simply port-forward:
kubectl -n clinic port-forward svc/api 8080:80 &
curl -s localhost:8080/readyz          # {"db":"ok","cache":"ok"}
for i in 1 2 3 4 5 6; do curl -s localhost:8080/healthz; echo; done   # "host" = pod name
```

(`port-forward` pins one pod; through the Ingress/Gateway address you will see the `host` value change between the 3 pods.)

Self-healing, live:

```bash
kubectl -n clinic delete pod -l app=api --wait=false   # delete ALL api pods
kubectl -n clinic get pods -w                          # the ReplicaSet recreates 3 at once
```

### Step 8: load test to trigger the HPA (Python)

`load.py`:

```python
"""Hammer ClinicQueue to make the HPA scale. Usage: uv run --with httpx load.py http://localhost:8080 60"""
import asyncio
import sys
import time
from collections import Counter

import httpx

BASE, SECONDS = sys.argv[1], int(sys.argv[2])
CONCURRENCY = 50
codes: Counter[int] = Counter()


async def worker(client: httpx.AsyncClient, stop_at: float) -> None:
    while time.monotonic() < stop_at:
        try:
            r = await client.get(f"{BASE}/queue")
            codes[r.status_code] += 1
        except httpx.HTTPError:
            codes[0] += 1                      # 0 = connection-level failure


async def main() -> None:
    stop_at = time.monotonic() + SECONDS
    limits = httpx.Limits(max_connections=CONCURRENCY)
    async with httpx.AsyncClient(timeout=5, limits=limits) as client:
        await asyncio.gather(*(worker(client, stop_at) for _ in range(CONCURRENCY)))
    total = sum(codes.values())
    print(f"{total} requests in {SECONDS}s = {total / SECONDS:.0f} req/s, codes={dict(codes)}")


asyncio.run(main())
```

```bash
uv run --with httpx load.py http://localhost:8080 120 &
kubectl -n clinic get hpa api -w          # TARGETS climbs past 60%, REPLICAS 3 -> 4 -> 6
kubectl top pods -n clinic                # per-pod CPU and memory
```

After the load stops, replicas drift back to 3 (scale-down waits ~5 minutes on purpose, to avoid flapping). `port-forward` sends everything to one pod; for a fair test use the Ingress address.

### Step 9: rolling update, a bad release, and rollback

```bash
kubectl -n clinic set image deployment/api api=clinicqueue:v2
kubectl -n clinic rollout status deployment/api      # waits until all new pods are Ready
curl -s localhost:8080/healthz                        # "version":"v2" (restart port-forward if it dropped)

# A bad release: an image tag that doesn't exist.
kubectl -n clinic set image deployment/api api=clinicqueue:v3-typo && kubectl -n clinic get pods                            # 1 pod ImagePullBackOff (or ErrImageNeverPull); 3 old pods still Running
kubectl -n clinic rollout status deployment/api --timeout=30s   # times out: rollout stuck, users unaffected

kubectl -n clinic rollout history deployment/api && kubectl -n clinic rollout undo deployment/api         # back to the previous ReplicaSet (v2)
kubectl -n clinic rollout undo deployment/api --to-revision=1   # or a specific one (v1)
```

Note: the manifest in Git still says `v1`. In real teams you change the tag **in Git** and apply (or let GitOps do it), so Git stays the source of truth.

### Step 10: kubectl debugging toolkit

```bash
kubectl -n clinic describe pod <pod>        # Events at the bottom explain most problems
kubectl -n clinic logs deploy/api --tail=50 # logs of one pod of the Deployment
kubectl -n clinic logs <pod> --previous     # logs of the crashed previous container
kubectl -n clinic get events --sort-by=.lastTimestamp | tail -20
kubectl -n clinic exec -it postgres-0 -- psql -U clinic -c "select count(*) from tokens;"
kubectl -n clinic debug -it <api-pod> --image=busybox --target=api   # tools in a slim pod
kubectl -n clinic run tmp --rm -it --image=busybox --restart=Never -- nslookup api   # DNS test
```

| You see | Usually means |
|---|---|
| `Pending` | No node has enough requested CPU/memory, or a PVC can't bind |
| `ImagePullBackOff` / `ErrImagePull` | Wrong tag, private registry without pull secret, or image not loaded into kind |
| `CrashLoopBackOff` | App exits on start: `logs --previous` (missing env var is the classic) |
| `Running` but `0/1 READY` | Readiness probe failing: `describe pod`, then curl `/readyz` from inside |
| `OOMKilled` (exit 137) | Memory limit too low or a memory leak |
| Service has no endpoints | Selector labels don't match pod labels: `kubectl get endpointslices -n clinic` |

### Step 11: Helm, briefly

Helm is a package manager for Kubernetes: a **chart** is templated YAML plus a `values.yaml`; a **release** is an installed copy you can upgrade and roll back.

```bash
helm create chart/clinicqueue      # scaffold; edit templates/deployment.yaml to add our env, probes
```

Key idea in `chart/clinicqueue/values.yaml`:

```yaml
replicaCount: 3
image:
  repository: clinicqueue
  tag: v1
  pullPolicy: IfNotPresent
```

```bash
helm install clinic chart/clinicqueue -n clinic-helm --create-namespace
helm upgrade clinic chart/clinicqueue -n clinic-helm --set image.tag=v2
helm history clinic -n clinic-helm
helm rollback clinic 1 -n clinic-helm
helm template chart/clinicqueue | less     # see the YAML Helm would apply
```

Use Helm mostly to **install other people's software** (Prometheus stack tomorrow, cert-manager, databases operators); for your own small app, plain manifests + Kustomize are often clearer.

## Today's challenge

**Problem statement:** ClinicQueue is now used by a hospital chain; mornings bring a 10x spike when OPD opens. They want zero-downtime releases, automatic recovery from crashes, and scaling under load, on a platform their IT team can run on any cloud.

**Must have:**
- kind cluster; manifests for namespace, ConfigMap, Secret (created by command, not committed), Postgres StatefulSet, Redis, API Deployment (3 replicas, all three probes, requests/limits, non-root, read-only root FS), Service, Ingress, HPA.
- `kubectl apply -k k8s/` brings everything up from scratch.
- Demonstrate in the README (commands + output): self-healing, HPA scale-up under `load.py`, rolling update v1 → v2, stuck bad release, rollback.

**Stretch goals:**
- Replace the Ingress with the Gateway API manifests and reach the app through the Gateway.
- A `PodDisruptionBudget` (`minAvailable: 2`) and test with `kubectl drain` on a multi-node kind cluster (`kind create cluster --config` with 1 control-plane + 2 workers).
- `NetworkPolicy` so only `app: api` pods can reach Postgres (needs a CNI that enforces it, e.g. Calico on kind).
- Finish the Helm chart with values for staging/prod and an `values.schema.json`.

## Step-by-step plan

1. Create the cluster, start cloud-provider-kind, build + `kind load` v1 and v2.
2. Apply namespace, create the secret, apply data.yaml; wait for `postgres-0` Ready.
3. Apply api.yaml; watch pods become Ready; port-forward and curl.
4. Apply ingress; reach the app through it.
5. Install metrics-server; apply HPA; run `load.py`; watch scaling.
6. Rolling update, bad release, rollback; copy outputs into README.
7. Break something on purpose from the debugging table and fix it with `describe`/`logs`.
8. Helm scaffold, install, upgrade, rollback.
9. `kind delete cluster --name clinic` when done (frees RAM).

## Ship it: deploy + push to GitHub

```bash
git add k8s chart load.py && git commit -m "Kubernetes manifests, HPA, Helm chart for ClinicQueue"
git push
```

Add a CI job that validates manifests on every PR: `kubectl kustomize k8s/ > /dev/null` and a schema check such as `kubeconform -strict` (stretch). README must contain: prerequisites, the exact bring-up commands (including how to create the secret), a diagram (Ingress → Service → 3 API pods → Postgres/Redis), the demo outputs, and "what is different in production" (managed DB, real registry, TLS via cert-manager, GitOps).

## How professionals do it (going deeper)

- **GitOps:** Argo CD or Flux watch a Git repo and apply it to the cluster continuously. Deploy = merge a PR that bumps an image tag; rollback = revert the PR. Nobody runs `kubectl apply` against prod by hand.
- **Managed control planes:** GKE, EKS, AKS run etcd and the API server for you. You still own node upgrades, add-ons, RBAC and cost.
- **Requests are capacity planning.** Too high: you pay for idle reserved CPU. Too low: noisy neighbours and OOMKills. Measure with metrics (Day 34) and adjust.
- **Graceful shutdown:** on pod deletion Kubernetes removes it from endpoints *and* sends SIGTERM at roughly the same time; a few requests can still arrive. A `preStop` sleep of a few seconds plus uvicorn's graceful shutdown avoids 502s during rollouts.
- **Secrets properly:** enable encryption at rest for etcd, restrict `get secrets` via RBAC, or use External Secrets Operator to pull from a cloud secret manager.
- **Don't use Kubernetes too early.** For one or two services, Cloud Run/Render is simpler and cheaper. Kubernetes pays off with many services, custom networking or portability needs.

## Check yourself

1. A pod's readiness probe fails because the DB is down. What does Kubernetes do? What if the liveness probe also checked the DB?
<details><summary>Answer</summary>Readiness failure removes the pod from the Service's endpoints (no traffic) but leaves it running; when the DB recovers it becomes ready again. If liveness also checked the DB, all pods would be restarted repeatedly during the outage (CrashLoopBackOff), adding restart churn and slowing recovery, with no benefit since a restart can't fix the database.</details>

2. Why did the bad `v3-typo` release cause no downtime? Which setting made that true?
<details><summary>Answer</summary>maxUnavailable: 0 means Kubernetes may not remove an old pod until a new one is Ready. The new pod never became ready (image pull failed), so the rollout stalled with all 3 old pods still serving. maxSurge: 1 allowed the one extra pod to be attempted.</details>

3. The HPA shows `TARGETS <unknown>/60%`. Give two causes.
<details><summary>Answer</summary>metrics-server isn't installed or isn't working (on kind, missing --kubelet-insecure-tls), or the container has no CPU request so utilization can't be computed. Also possible: pods not yet running long enough to report metrics.</details>

4. You changed `REDIS_URL` in the ConfigMap and applied it, but pods still use the old value. Why, and how do you roll it out?
<details><summary>Answer</summary>Environment variables from a ConfigMap are read only when the container starts; changing the ConfigMap doesn't restart pods. Run kubectl rollout restart deployment/api (a rolling restart), or have the ConfigMap's hash in the pod template (Kustomize configMapGenerator / Helm checksum annotation) so config changes trigger a rollout automatically.</details>

5. Service `api` has zero endpoints even though 3 pods are Running and Ready. What do you check?
<details><summary>Answer</summary>The Service selector versus pod labels (a typo like app: API vs app: api), that they are in the same namespace, and the targetPort name/number matching the container port. kubectl get endpointslices -n clinic and kubectl get pods --show-labels show the mismatch.</details>

6. Why is a Secret's `base64` not a security feature, and what actually protects secrets in a cluster?
<details><summary>Answer</summary>base64 is reversible encoding with no key; anyone who can read the object decodes it instantly. Protection comes from RBAC (who may get/list secrets), etcd encryption at rest, not committing secrets to Git, and using external secret stores with short-lived credentials.</details>

## Learn more

- [kind quick start](https://kind.sigs.k8s.io/docs/user/quick-start/) and [kind Ingress](https://kind.sigs.k8s.io/docs/user/ingress/) · [cloud-provider-kind](https://github.com/kubernetes-sigs/cloud-provider-kind)
- [Kubernetes Deployments](https://kubernetes.io/docs/concepts/workloads/controllers/deployment/)
- [Configure liveness, readiness and startup probes](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/)
- [HorizontalPodAutoscaler walkthrough](https://kubernetes.io/docs/tasks/run-application/horizontal-pod-autoscale-walkthrough/)
- [kubectl quick reference](https://kubernetes.io/docs/reference/kubectl/quick-reference/) · [Helm docs](https://helm.sh/docs/)
- [Gateway API](https://gateway-api.sigs.k8s.io/) and [Ingress NGINX retirement notice](https://www.kubernetes.io/blog/2025/11/11/ingress-nginx-retirement/)
