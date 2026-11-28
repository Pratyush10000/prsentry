# PRSentry

An AI pull-request reviewer that runs as a GitHub webhook bot. When a PR is opened or updated, PRSentry fetches the diff, asks an LLM for a structured review (bugs, security issues, risk level), posts one comment on the PR and keeps it updated on every push. A dashboard shows review history, findings and LLM token cost.

```
GitHub ──webhook──▶ API (Express) ──BullMQ──▶ Worker ──▶ GitHub API (diff, comment)
                     │   ▲                      │  └──▶ LLM (OpenAI-compatible, JSON mode)
                     │   └──── Redis pub/sub ◀──┘
                     ├── MongoDB (reviews)
                     ├── Socket.IO ──▶ dashboard (live updates)
                     └── /metrics (Prometheus)
```

## Features

- **Webhook security**: HMAC SHA-256 signature check (`X-Hub-Signature-256`) on the raw body, constant-time compare, optional repo allow-list.
- **Idempotent**: one review per `repo + PR + head SHA` (unique index). Redelivered webhooks are ignored; new pushes edit the same PR comment instead of adding new ones.
- **Reliable jobs**: BullMQ with retries and exponential backoff; jobs that fail every attempt go to a dead-letter queue and can be retried from the API.
- **Diff budget**: skips lockfiles, binaries, `dist/`, `vendor/`; caps files and characters so large PRs don't blow the token limit.
- **Structured output**: LLM JSON is validated and normalized (unknown files and invalid lines are dropped, severities clamped, findings sorted critical first).
- **Cost tracking**: prompt/completion tokens and USD cost per review, plus 7-day totals.
- **Observability**: `/health` (Mongo + Redis), Prometheus metrics on the API and worker (webhooks, queue depth, review duration, tokens, cost, findings by severity). Counters start at zero so alerts see the first event after a restart. The Grafana dashboard and the alert rules (failing reviews, backlog, dead-letter jobs, API or worker down) live in [prsentry-platform](https://github.com/Pratyush10000/prsentry-platform#monitoring).
- **Deploy**: Dockerfile (non-root, healthcheck, no npm, npx, yarn or corepack in the runtime image), Docker Compose, Kubernetes manifests, and GitHub Actions CI that runs the tests, builds the image for amd64 and arm64 and deploys it through GitOps (see [Deployment](#deployment-gitops)).
- **Image scanning**: CI scans each image with [Trivy](https://trivy.dev) and fails the build on fixable HIGH or CRITICAL vulnerabilities or leaked secrets. Results appear in the repo's Security tab, and an image is pushed to GHCR only from `main` and only after its scan passes. Every action is pinned to a commit SHA.

## Quick start (Docker Compose)

```bash
cp .env.example .env        # fill in AI_API_KEY, GITHUB_TOKEN, GITHUB_WEBHOOK_SECRET, ADMIN_TOKEN
docker compose --profile app up -d --build --wait
open http://localhost:3000  # dashboard
```

Local development without Docker for the app:

```bash
docker compose up -d mongodb redis --wait
npm install
npm start          # API on :3000
npm run worker     # worker, metrics on :9100
```

## Connecting a GitHub repo

1. Create a fine-grained token for the repo with **Pull requests: Read and write** and **Contents: Read**. Put it in `GITHUB_TOKEN`.
2. Expose the API. For local testing: `npx smee-client --url https://smee.io/<your-channel> --target http://localhost:3000/webhooks/github`.
3. In the repo, go to **Settings → Webhooks → Add webhook**:
   - Payload URL: your smee URL or public URL + `/webhooks/github`
   - Content type: `application/json`
   - Secret: same value as `GITHUB_WEBHOOK_SECRET`
   - Events: **Pull requests**
4. Open a PR. A comment titled "PRSentry review" appears within a few seconds.

Get a free LLM key from [Groq](https://console.groq.com). Any OpenAI-compatible API works through `AI_BASE_URL` and `AI_MODEL`.

## API

| Method | Path | Description |
|---|---|---|
| POST | `/webhooks/github` | GitHub webhook receiver (`pull_request`, `ping`) |
| GET | `/api/reviews?repo=&status=&limit=` | List reviews |
| GET | `/api/reviews/:id` | Review with findings |
| POST | `/api/reviews/:id/retry` | Re-run a review (`Authorization: Bearer $ADMIN_TOKEN`) |
| GET | `/api/stats` | Totals and 7-day cost/volume |
| GET | `/health` | Mongo and Redis status |
| GET | `/metrics` | Prometheus metrics (worker: `:9100/metrics`) |

## Configuration

All settings are environment variables; see [.env.example](.env.example). Main ones:

| Variable | Default | Purpose |
|---|---|---|
| `AI_API_KEY` | – | LLM API key |
| `AI_BASE_URL` / `AI_MODEL` | Groq / `llama-3.3-70b-versatile` | LLM endpoint and model |
| `GITHUB_TOKEN` | – | Token used to read diffs and post comments |
| `GITHUB_WEBHOOK_SECRET` | – | Webhook signing secret |
| `ALLOWED_REPOS` | all | Comma-separated `owner/repo` allow-list |
| `POST_COMMENTS` | `true` | Set `false` for dry-run (dashboard only) |
| `MAX_DIFF_CHARS` / `MAX_FILES` | `60000` / `50` | Diff budget per review |
| `JOB_ATTEMPTS` / `JOB_BACKOFF_MS` | `3` / `5000` | Retry policy |

## Tests

```bash
docker compose up -d mongodb redis --wait
npm test
```

Unit tests cover signatures, diff filtering, JSON normalization, cost and comment formatting. Integration tests start the real API and worker against a mock GitHub + LLM server and check the full flow: signature rejection, ignored events, review and comment creation, duplicate deliveries, comment updates on new pushes, retries, failure and admin retry, stats and metrics.

## Deployment (GitOps)

Every push to `main` is deployed automatically to a Kubernetes cluster by [Argo CD](https://argo-cd.readthedocs.io). The deployment config (Helm chart and Argo CD setup) lives in a separate repo, [prsentry-platform](https://github.com/Pratyush10000/prsentry-platform):

1. CI runs the tests, then builds the image on an amd64 and an arm64 runner, scans each with Trivy, and pushes it only if the scan passes.
2. CI publishes one multi-arch tag, `ghcr.io/pratyush10000/prsentry:<commit>`, so the same tag runs on Intel/AMD and ARM machines.
3. CI writes that tag into prsentry-platform's `values.yaml` with a deploy key that can write to that repo only. Only jobs on `main` can use the key, through the `production` environment, so pull requests never see it. CI never deploys an older commit over a newer one.
4. Argo CD sees the commit and rolls out the new pods. For a quick rollback, revert the deploy commit in prsentry-platform; then also revert or fix the bad commit here, otherwise the next deploy brings it back.

### Plain manifests

`k8s/` holds simple manifests if you want to try PRSentry on any cluster without Argo CD:

```bash
kubectl apply -f k8s/00-namespace-config.yaml
cp k8s/secret.example.yaml k8s/secret.yaml   # fill in values, do not commit
kubectl apply -f k8s/secret.yaml -f k8s/datastores.yaml -f k8s/app.yaml
kubectl -n prsentry port-forward svc/prsentry-api 3000:80
```

Set the image in `k8s/app.yaml` to one CI pushes: `ghcr.io/pratyush10000/prsentry:<commit>`, or `:latest` for the newest commit on `main`. Image names must be lowercase.

## Credits

Built on top of [Queuebit](https://github.com/riCl3/Queuebit) (ISC license), which provided the Express + BullMQ + MongoDB + Socket.IO base. The upload/document-extraction features were replaced with the GitHub review pipeline.
