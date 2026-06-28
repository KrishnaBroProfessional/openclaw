# NeMoClaw SDLC Automation Blueprint

## Related documents

- `NEMOCLAW_WAIP_RUNBOOK.md` for the local runtime and Wipro WAIP inference setup
- `NEMOCLAW_SESSION_LOG.md` for the chronological execution log and current blockers

## Goal

Implement an end-to-end delivery workflow around a static React website using NeMoClaw as the orchestrator:

```text
Outlook/Telegram -> Jira -> GitHub -> MongoDB knowledge + ownership -> code implementation -> PR approval -> optional Playwright testing -> CI/CD -> deployment -> operations + monitoring -> bug loop back into Jira
```

## Short answer

Yes, you can implement this with NeMoClaw, but not as one monolithic prompt.

The correct shape is:

- NeMoClaw as the workflow orchestrator and coding/runtime agent
- external adapters for systems of record such as Outlook, Jira, GitHub, MongoDB, Jenkins, and monitoring tools
- NeMoClaw TaskFlow or Lobster for deterministic multi-step execution with approval gates
- sandboxed code execution for implementation and test runs
- approval routing to Telegram or another chat client for PR/release approvals

Outlook is the one piece I would not wire directly first unless you already have Microsoft Graph automation in place. Use a small Outlook ingestion service that forwards normalized events into NeMoClaw.

## What NeMoClaw should own

NeMoClaw is a good fit for:

- intake orchestration
- workflow state transitions
- repo analysis and code changes
- browser-assisted UI validation
- PR preparation
- approval checkpoint handling
- operational triage and bug remediation loops

NeMoClaw should not be the long-term system of record for:

- Jira issue tracking
- GitHub repository state
- MongoDB metadata and vectors
- CI/CD execution history
- production monitoring data

Those stay in their native systems. NeMoClaw coordinates them.

## Recommended architecture

```mermaid
flowchart LR
    A[Outlook Email] --> B[Intake Adapter]
    C[Telegram Bot] --> D[NeMoClaw Gateway]
    B --> D

    D --> E[TaskFlow or Lobster Workflow]
    E --> F[Jira Adapter]
    E --> G[GitHub Adapter]
    E --> H[MongoDB Knowledge Service]
    E --> I[Sandboxed Coding Agent]
    E --> J[Playwright Test Runner]
    E --> K[CI/CD Adapter]
    E --> L[Deployment Adapter]
    E --> M[Monitoring Adapter]

    F --> N[Jira]
    G --> O[GitHub]
    H --> P[(MongoDB)]
    K --> Q[Jenkins or GitHub Actions]
    L --> R[GitHub Pages or Vercel or Netlify]
    M --> S[Prometheus / Swagger / UX Analytics]

    E --> T[Approval Router]
    T --> U[Telegram Approval Chat]
```

## Channel strategy

### Telegram

Telegram can be one of the main operator-facing channels.

Use it for:

- new feature requests
- production bug reports
- approval prompts
- release summaries
- incident escalation

### Outlook

Do not treat Outlook as a verified first-class NeMoClaw-native channel in this local setup unless you are prepared to build or validate a custom integration path.

Observed runtime reality in this workspace:

- OpenShell exposes an `outlook` provider type, but it is only a provider stub and not a verified mail-channel integration
- provider records can still be attached to sandboxes with `openshell sandbox create --provider ...`
- a real Outlook workflow still needs Microsoft Graph, browser automation, or another adapter layer

Better approach:

- subscribe to Outlook mail events using Microsoft Graph webhooks
- run a small `intake-adapter` service
- parse emails into a normalized request object
- forward that object into NeMoClaw using a webhook-triggered workflow

Normalized payload shape:

```json
{
  "source": "outlook",
  "requestType": "feature-request",
  "title": "Add pricing calculator to landing page",
  "description": "User wants dynamic pricing widget on the homepage.",
  "requester": {
    "name": "Alice",
    "email": "alice@example.com"
  },
  "priority": "medium",
  "attachments": [],
  "receivedAt": "2026-04-11T10:30:00Z"
}
```

## Workflow breakdown

### 1. Intake and classification

Input sources:

- Telegram message
- Outlook email via adapter
- optional webhook from forms or product tools

NeMoClaw intake agent responsibilities:

- classify request: feature, enhancement, incident, bug, content update, deployment issue
- extract target app area
- identify urgency and affected environment
- decide whether to create new Jira work or attach to existing epic

Output:

- normalized work item
- confidence score
- routing decision

## 2. Jira planning layer

Use Jira as the work-management system of record.

Observed runtime reality in this workspace:

- no built-in Jira provider or Jira plugin surface was identified in the inspected OpenShell/OpenClaw sources
- implement Jira through an adapter service and inject its credentials with a `generic` provider when sandbox-side access is required

Recommended hierarchy:

- Epic for major feature/theme
- Story for each user-visible change
- Task for implementation/testing/deployment steps
- Bug for production defects

NeMoClaw should call a Jira adapter service that can:

- search existing epics/stories
- create epic/story/task/bug items
- transition issue status
- add comments with implementation summaries
- attach build/test/deployment links

Suggested Jira creation pattern:

1. Create or resolve epic
2. Create one story for the requested feature
3. Create implementation task
4. Create QA task if Playwright coverage is needed
5. Create deployment task when release is manual

## 3. GitHub repository intelligence

Use GitHub as the source of truth for code and PR review.

NeMoClaw responsibilities:

- inspect target repository
- identify affected files/components/routes
- read prior PRs/issues for context
- create a branch
- implement changes in sandbox
- open PR with linked Jira references

Recommended adapters:

- GitHub REST/GraphQL client for issues/PR metadata
- `git` + repo checkout inside sandbox for actual code changes

For a static React site, the repo intelligence stage should answer:

- which route/page owns this feature
- which shared components are impacted
- whether analytics, SEO, or content configs also need changes
- what tests already exist

## 4. MongoDB as knowledge + ownership layer

MongoDB should not replace GitHub. It should hold derived intelligence.

Use MongoDB for:

- repository file metadata
- vectorized file/document chunks
- team member profiles
- domain ownership map
- SME topics
- PR approval routing hints
- deployment history summaries
- incident summaries

Recommended collections:

### `repo_files`

Store:

- repo name
- branch or default branch snapshot
- path
- language
- module tags
- last commit hash
- last modified author
- imported modules
- route/component classification

### `repo_chunks`

Store:

- `repo`
- `path`
- `chunkId`
- `content`
- `embedding`
- `symbols`
- `semanticTags`

Use MongoDB Atlas Vector Search if available.

### `team_members`

Store:

- name
- GitHub username
- Jira account id
- Telegram id
- email
- role
- teams
- timezone

### `domain_ownership`

Store:

- domain name such as `landing-page`, `checkout`, `seo`, `analytics`, `design-system`
- primary owner
- backup owner
- reviewer list
- escalation order

### `sme_topics`

Store:

- topic name
- keywords
- owning members
- confidence rules

### `workflow_runs`

Store:

- intake id
- Jira ids
- repo refs
- PR id
- deployment target
- current status
- timestamps

## 5. Approval routing for PRs and risky actions

Use approval routing to prevent fully autonomous merges/deployments.

There are two approval classes to model:

- execution approvals: shell commands, deploys, destructive operations
- workflow approvals: PR review signoff, production deploy signoff, incident remediation approval

Approval target recommendation:

- Telegram for fast response
- optional Slack if your team also uses it
- Outlook only as a notification sink, not the main approval mechanism

Approval resolution logic from MongoDB:

1. detect changed code domains
2. map domains to owners and SMEs
3. build reviewer set
4. request approval from the minimal required set

Example:

- analytics + pricing page change
- owners resolved: frontend lead + analytics SME
- PR approval request sent to those users in Telegram

## 6. Code implementation stage

This is where NeMoClaw adds the most value.

Recommended flow:

1. checkout repo in sandbox
2. fetch Jira acceptance criteria
3. search relevant files
4. implement change on branch
5. run lint/build/unit tests
6. generate summary and risks
7. create PR

For static React sites, add enforced checks for:

- route hydration/build success
- visual regression sensitive components
- SEO metadata changes
- analytics event integrity
- responsive behavior

## 7. Optional Playwright testing

Use Playwright as a dedicated test stage, not as the main browser automation control plane.

Recommended split:

- browser tool for exploratory automation, login, page inspection, approval UI navigation
- Playwright runner for deterministic regression suites

Good candidates for Playwright in your workflow:

- homepage rendering
- CTA clicks
- pricing calculator interactions
- form submit flows
- conversion funnels
- post-deploy smoke tests

NeMoClaw testing stage should:

- decide whether the change warrants Playwright
- run the affected test subset
- capture screenshots/videos on failure
- attach results back to Jira and the PR

## 8. CI/CD stage

Support both Jenkins and GitHub Actions through adapters.

NeMoClaw should not directly replace CI. It should trigger and observe it.

Adapter responsibilities:

- start pipeline
- poll or receive webhook status
- attach build logs to workflow run
- fail fast on lint/build/test errors

Recommended rule:

- GitHub Actions for repo-native validation and preview deploys
- Jenkins only if your org already standardizes deployment orchestration there

## 9. Deployment stage

Treat deployment as a separate controlled workflow step.

Target platforms:

- GitHub Pages
- Vercel
- Netlify

NeMoClaw deployment logic should:

- resolve environment: preview, staging, production
- request approval if production
- trigger deployment via adapter
- store deployment metadata in MongoDB
- notify stakeholders in Telegram

Deployment record example:

```json
{
  "app": "marketing-site",
  "environment": "production",
  "commit": "abc123",
  "pr": 42,
  "jira": ["WEB-201", "WEB-202"],
  "deployedBy": "neoclaw-main",
  "platform": "vercel",
  "url": "https://example.vercel.app",
  "status": "success"
}
```

## 10. Operations and monitoring stage

This stage closes the loop.

Monitoring sources:

- Prometheus for technical metrics
- Swagger/OpenAPI health checks for API contracts
- UI analytics for clicks, heatmaps, conversions, bounce points
- optional session replay platform for UX debugging

NeMoClaw should consume summarized monitoring signals, not raw telemetry firehoses.

Recommended adapter outputs:

- deployment health status
- page performance regressions
- click-through drop on major CTAs
- conversion regression alerts
- uptime and error rate changes

## 11. Bug fix and troubleshooting loop

When a monitoring event or user complaint arrives:

1. classify as bug / incident / regression
2. create Jira bug item
3. link to deployment, PR, and impacted area
4. search MongoDB repo chunks and ownership metadata
5. open fix branch
6. implement remediation
7. run targeted validation
8. create PR
9. redeploy and verify

This is where the knowledge layer becomes valuable because it reduces time spent rediscovering:

- who owns the feature
- what files were previously touched
- what metrics define healthy behavior

## Concrete implementation strategy

### Phase 1: MVP

Build only this first:

- Telegram intake
- Jira create/update adapter
- GitHub repo analysis + PR creation
- sandbox coding flow
- manual approval in Telegram
- optional Playwright smoke tests
- Vercel or Netlify deployment trigger

Do not start with Outlook first.

### Phase 2: Knowledge layer

Add MongoDB for:

- repo chunk indexing
- ownership resolution
- SME matching
- PR reviewer routing

### Phase 3: Enterprise workflow hardening

Add:

- Outlook Graph ingestion
- Jenkins integration
- production approval policy
- Prometheus + analytics ingest
- automated bug loop creation

## Suggested service decomposition

Use these small services around NeMoClaw:

- `intake-adapter`
  - Outlook Graph webhook receiver
  - Telegram normalization if needed
- `jira-adapter`
  - Jira create/search/update
- `github-adapter`
  - PR metadata + comments + branch/PR orchestration support
- `repo-indexer`
  - clone repo, chunk files, embed, store into MongoDB
- `ownership-service`
  - resolve team owner / SME / approver list from MongoDB
- `release-adapter`
  - Jenkins, GitHub Actions, Vercel, Netlify orchestration
- `monitoring-adapter`
  - Prometheus, analytics, healthcheck summarization

NeMoClaw stays the orchestrator above these.

## Recommended workflow states

Use a single state machine for every request:

- `intake_received`
- `classified`
- `jira_created`
- `repo_context_loaded`
- `implementation_in_progress`
- `pr_open`
- `approval_pending`
- `tests_running`
- `ready_to_deploy`
- `deploying`
- `deployed`
- `monitoring`
- `bug_opened`
- `fix_in_progress`
- `closed`

Store this state machine in MongoDB so humans and bots can inspect it.

## Example ownership resolution rules

For PR approval routing:

1. detect changed file paths
2. map file paths to semantic domains
3. match domains against `domain_ownership`
4. add SMEs from `sme_topics`
5. remove unavailable reviewers by status/timezone/escalation policy
6. route approval request to Telegram

Example mapping:

- `src/pages/pricing/**` -> `pricing-page`
- `src/components/analytics/**` -> `analytics`
- `src/lib/seo/**` -> `seo`

## Recommended first deliverable

If you want this to succeed, build this narrow slice first:

```text
Telegram request -> Jira story/task -> GitHub repo analysis -> code change in sandbox -> PR -> Telegram approval -> Vercel deploy -> monitor result -> Jira update
```

Only after that works should you add:

- Outlook ingest
- MongoDB vector routing
- Jenkins
- automated incident remediation

## Practical notes

- Keep NeMoClaw stateless for orchestration decisions; keep persistent state in Jira, GitHub, and MongoDB.
- Keep approvals explicit for PR merge, prod deploy, and destructive fixes.
- Do not store secrets in MongoDB documents that the agent can read broadly.
- Use MongoDB for retrieval and ownership, not as the only truth source.
- For a static React site, deployment and monitoring often become simpler if you standardize on one platform such as Vercel first.

## What I would build next

1. intake adapter contract
2. MongoDB schema for `repo_chunks`, `team_members`, `domain_ownership`, `workflow_runs`
3. Jira adapter API
4. GitHub repo indexer + PR creation flow
5. Telegram approval routing
6. deployment adapter for your chosen platform

## Recommended NeMoClaw role split

If you want multiple agents under one gateway:

- `orchestrator-agent`: intake, routing, approvals, workflow state
- `planner-agent`: Jira decomposition and acceptance criteria refinement
- `repo-agent`: codebase search and impact analysis
- `implementer-agent`: code changes in sandbox
- `qa-agent`: Playwright and smoke tests
- `release-agent`: CI/CD, deployment, rollback coordination
- `ops-agent`: monitoring, incidents, bug loop

This is the cleanest way to map your full SDLC into NeMoClaw without turning one agent into an unmaintainable generalist.