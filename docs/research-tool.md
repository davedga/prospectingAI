# Research tool (Slack + API)

Brand research and prospecting, usable from Slack or any HTTP client (e.g. Cameron's AI system).
Core logic lives in `src/research/` and has no Slack dependency; Slack is a thin adapter in
`src/app/api/slack/events`.

## What it does
| Ask (Slack or `text`) | Action |
|---|---|
| "Find 100 beauty brands with their Instagram links" | `find_brands`: new brands matching the category + qualification criteria, deduped against the IG list, email pipeline and exclusion list; IG link verified by web search; TikTok Shop status; optional POCs |
| "IG links and founder emails for Glossier, Saie" | `research_brands`: specific brands |
| "Re-prospect 30 brands from our database, 2 POCs each" | `reprospect`: picks from prior prospects (ExcludedBrand category=prior-prospect) not already in the pipeline |
| "Add X, Y to the exclusion list" / "remove X" / "is X excluded?" | `exclusions` |
| "Show the criteria" / "Add to the criteria: …" / "Reset the criteria" | `config` (keys: qualification_criteria, research_prompt) |
| "How are my requests going?" | `job_status` |

POCs: `pocs: { count, titles }` — Apollo search by title priority, emails revealed (1 Apollo credit per person). QC flags emails that aren't verified or aren't on the brand's domain.

Results: Slack message + Excel file in the thread; optional email with a download link ("email it to …").
New brands found are saved to the IG lead table (source `research-tool`) so they're never returned twice.

## HTTP API
Auth: header `x-api-key: $RESEARCH_API_KEY`.

```
POST /api/research/request
{ "text": "Find 50 pet brands with IG links and 1 POC each (Founder, CEO)" }
# or structured, see src/research/types.ts:
{ "request": { "kind": "research_brands", "brands": ["Kosas"], "includeIg": true, "checkTiktokShop": false, "pocs": { "count": 1, "titles": ["Founder"] } } }
```
Quick actions (exclusions/config/status) answer immediately: `{ type: "message", text }`.
Research returns `202 { type: "job", jobId, statusUrl }`. Poll `GET statusUrl` → `{ status: queued|running|done|failed, progress, results, excelUrl }`.
`GET /api/research/jobs/:id?format=xlsx` returns the Excel file.

## How long requests run on Vercel
Each job runs as a chain of ~42s steps (`/api/research/jobs/:id/step`, authed with `CRON_SECRET`),
6 brands in parallel per step, state saved between steps. Throughput ≈ 10–15 brands/min.
If a chain breaks, any status check or new Slack message restarts stalled jobs.

## Cost
- Request parsing: Claude Haiku (`RESEARCH_ROUTER_MODEL`).
- Brand brainstorm + IG/website/TikTok checks: existing `CLAUDE_MODEL` with web search (~3 searches per check).
- Rough cost per brand with IG + TikTok Shop check: a few cents; POCs add 1 Apollo credit each.

## Env vars
`SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET` (Slack), `RESEARCH_API_KEY` (HTTP API), plus existing
`ANTHROPIC_API_KEY`, `APOLLO_API_KEY`, `DATABASE_URL`, `CRON_SECRET`, `ADMIN_EMAIL` (results email sender).
Migration: `20261215120000_research_tool` (ResearchJob, ResearchConfig).
