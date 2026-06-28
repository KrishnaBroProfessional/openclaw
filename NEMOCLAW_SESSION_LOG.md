# NeMoClaw Session Log

## Purpose

This file records the sequence of actions taken in this workspace to bring up NeMoClaw/OpenClaw locally and prepare it to use the Wipro WAIP endpoint.

## Environment

- Host OS: macOS
- Workspace path: `/Users/kr20384528/Desktop/repos/openclaw`
- Docker runtime: Colima
- Required Docker socket export: `DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock`
- Installed CLIs: `openshell`, `nemoclaw`

## Chronological log

### 1. Initial local runtime discovery

- The workspace itself did not contain a checked-out NeMoClaw application codebase.
- The useful runtime surface was the already installed `openshell` and `nemoclaw` CLIs on the host.
- Existing gateway metadata was found under the gateway name `nemoclaw`.

### 2. Docker connectivity fix

- Initial `openshell gateway start` attempts failed because OpenShell was looking for Docker at the default socket path.
- On this machine, OpenShell must be run against the Colima socket:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
```

### 3. Gateway and backend inspection

- Verified `openshell` and `nemoclaw` binaries were installed.
- Confirmed the local gateway metadata pointed to `https://127.0.0.1:8080`.
- Confirmed backend container `openshell-cluster-nemoclaw` existed and later returned to a healthy state.

### 4. First sandbox provisioning failure

- The first serious blocker was not the CLI itself, but the embedded cluster.
- Sandbox provisioning stalled and timed out.
- Cluster symptoms included:
  - kube API and etcd instability
  - `DependenciesNotReady`
  - nested runtime trust problems pulling `rancher/mirrored-pause:3.6`

### 5. Cluster recovery

- The local gateway was stopped.
- The backend cluster container was restarted manually.
- After recovery, the local environment progressed far enough to recreate the sandbox successfully.

### 6. Sandbox create success

- The following command succeeded:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
openshell sandbox create \
  --name openclaw-nvidia \
  --from openclaw-nvidia \
  --forward 18789 \
  -- env CHAT_UI_URL=http://127.0.0.1:18789 openclaw-nvidia-start
```

- Sandbox status became `Ready`.

### 7. WAIP compatibility analysis

- The supplied Wipro endpoint was `https://api.waip.wiprocms.com/v1.1/skills/completion/query`.
- That endpoint is not directly OpenAI-compatible.
- OpenShell cluster inference expects a known provider family and an OpenAI-compatible or Anthropic-compatible shape.
- Conclusion: a local adapter is required.

### 8. WAIP adapter implementation

- Added `waip-openai-adapter.mjs` in the workspace.
- The adapter exposes:
  - `/health`
  - `/v1/models`
  - `/v1/chat/completions`
- It translates OpenAI chat-completions payloads into WAIP `messages` plus `skill_parameters`.
- Syntax validation succeeded with `node --check`.

### 9. Documentation added before this update

- Added `NEMOCLAW_WAIP_RUNBOOK.md`
- Added `NEMOCLAW_SDLC_AUTOMATION_BLUEPRINT.md`

### 10. Official `nemoclaw` onboarding behavior verified

- Ran `nemoclaw onboard --resume`.
- The wrapper moved into inference setup first.
- The visible choices were:
  1. NVIDIA Endpoints
  2. OpenAI
  3. Other OpenAI-compatible endpoint
  4. Anthropic
  5. Other Anthropic-compatible endpoint
  6. Google Gemini
  7. Install Ollama (macOS)
- The live onboarding prompt is currently paused awaiting provider credentials.

### 11. UI port investigation and correction

- The original sandbox create command forwarded `18789`, but that did not expose the live web UI.
- Process and port inspection inside the sandbox showed listeners on `18788`, `18790`, and `18791`.
- HTTP probing showed:
  - `18788` returns `200` and serves the OpenClaw UI
  - `18789` is not listening
  - `18790` returns `401`
  - `18791` returns `200`
- A working host-side SSH tunnel was created for `127.0.0.1:18788`.
- The local UI is now reachable at `http://127.0.0.1:18788`.

### 12. Wrapper services status

- `nemoclaw start` was run.
- The wrapper reported that messaging is handled through native OpenClaw channels if configured.
- `cloudflared` is not installed, so there is no public URL.

### 13. Current WAIP runtime state

- The local adapter is running on port `4000`.
- `curl http://127.0.0.1:4000/health` returns an `ok` response.
- `openshell provider list` currently returns `No providers found`.
- `openshell inference get` currently reports `Not configured` for both gateway and system inference.

### 14. Current provider-creation blocker

- An attempt was made to create provider `waip` with type `openai`.
- The command failed because `OPENAI_API_KEY` was not set in the local environment.
- The exact failure was:

```text
--credential OPENAI_API_KEY requires local env var 'OPENAI_API_KEY' to be set to a non-empty value
```

### 15. Alternate token-key validation

- A later alternate token key was tested directly against WAIP.
- It worked when sent as `Authorization: Bearer <token_key>`.
- It failed with `401 Unauthorized` when sent as a raw `Authorization` header without the `Bearer` prefix.

### 16. Node TLS issue isolated and fixed in the adapter

- Direct `curl` to WAIP returned `HTTP 200`.
- Direct Node `fetch` returned `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`.
- Conclusion: Node did not trust the corporate issuer certificate chain, but system `curl` did.
- The adapter was patched to retry upstream requests with `curl` when Node TLS validation fails.
- The adapter was also patched to normalize WAIP line-delimited JSON output into standard OpenAI completion text.

### 17. WAIP provider and inference configuration completed

- Provider `waip` of type `openai` was created successfully.
- Gateway inference was set to `waip / gpt-5-chat`.
- System inference was set to `waip / gpt-5-chat`.
- `openshell provider list` now shows the configured provider.
- `openshell inference get` now shows both routes configured.

### 18. End-to-end verification from inside the sandbox

- A completion request to `https://inference.local/v1/chat/completions` was executed inside `openclaw-nvidia`.
- The request returned a valid assistant response.
- That confirmed the running OpenClaw sandbox is now using the Wipro-backed route successfully.

### 19. Outlook and Jira credential handoff

- Outlook account details and a Jira API token were provided later in the session.
- The raw secret values were not copied into repository files.
- Follow-up inspection confirmed:
  - `openshell sandbox create` supports `--provider` for attaching provider credentials to sandboxes
  - `openshell provider create` supports provider type `outlook`
  - OpenShell's `outlook` provider implementation is a stub with no credential discovery and no inference routing role
  - no built-in Jira provider or Jira plugin was identified in the inspected OpenShell/OpenClaw sources
- Practical conclusion:
  - Outlook credentials can be injected into a sandbox if needed, but a real Outlook mail workflow still needs an adapter or runtime logic
  - Jira should be integrated through a custom adapter and a `generic` provider carrying its env vars

### 20. Runtime restore after Colima stopped

- On the next day, Colima was no longer running and the Docker socket path was missing.
- `colima start` restored the runtime.
- The OpenShell gateway metadata remained intact, and provider/sandbox operations worked again once Colima returned.
- `openshell gateway start -g nemoclaw` still reported a port-8080 conflict because the cluster container already held the port, but the existing gateway state remained usable.

### 21. Workflow provider records created

- Created `outlook-creds` with provider type `outlook`.
- Created `jira-creds` with provider type `generic`.
- The raw credential values were intentionally not written into repo files.
- `openshell provider list` then showed three provider records:
  - `waip`
  - `outlook-creds`
  - `jira-creds`

### 22. Integration sandbox created with attached providers

- A separate sandbox named `openclaw-nvidia-integrations` was created with `outlook-creds` and `jira-creds` attached.
- This preserved the earlier sandbox while making the workflow-provider records available in a fresh runtime.

### 23. Provider env projection verified

- Inside `openclaw-nvidia-integrations`, the relevant env vars appeared as `openshell:resolve:env:*` placeholders.
- That confirmed OpenShell was projecting the provider values through its normal runtime placeholder mechanism.

### 24. Wipro inference verified again in the integration sandbox

- A completion request to `https://inference.local/v1/chat/completions` succeeded inside `openclaw-nvidia-integrations`.
- That confirmed the additional workflow providers did not break the saved Wipro-backed inference route.

### 25. Provider records refreshed from repeated credential handoff

- The supplied Outlook and Jira credentials were pasted again later.
- Existing provider records `outlook-creds` and `jira-creds` were updated in place rather than recreated.
- The integration sandbox still showed the expected provider placeholders after the refresh.
- Wipro-backed inference still succeeded from inside the integration sandbox after the refresh.

### 26. Explicit Claw smoke test

- A full Claw smoke test was run against `openclaw-nvidia-integrations`.
- First result: the default OpenClaw health path failed because no gateway listener was active on the configured loopback port.
- `openclaw gateway status` showed the root cause: this sandbox does not have working systemd user services, so the gateway was not being kept alive as a managed service.
- The gateway was then started manually with `openclaw gateway run` inside the sandbox.
- After manual start, the gateway listened on `ws://127.0.0.1:18788` and browser control came up on `127.0.0.1:18790`.
- Direct gateway health/call commands still returned `pairing required`.
- The embedded agent path succeeded with:
  - `openclaw agent --local --agent main --message 'Say hello in one short sentence.' --json`
- That returned a valid assistant reply, confirming that Claw itself works in this sandbox against the configured Wipro-backed model path.

## Current live state summary

- Current working Docker socket export is `unix://$HOME/.colima/default/docker.sock`
- OpenClaw sandbox is healthy and `Ready`
- A second sandbox `openclaw-nvidia-integrations` exists for workflow-provider attachment
- Latest integration sandbox startup emitted a tokenized local UI URL on port `18788`
- WAIP adapter works on `http://127.0.0.1:4000`
- OpenShell provider `waip` is configured
- OpenShell providers `outlook-creds` and `jira-creds` are also configured
- Gateway inference is configured to `waip / gpt-5-chat`
- System inference is configured to `waip / gpt-5-chat`
- NeMoClaw/OpenClaw is now using the Wipro endpoint through the local adapter
- Outlook/Jira credentials have been supplied out-of-band but are not committed to repo files
- Claw embedded-agent execution works in `openclaw-nvidia-integrations`
- The gateway RPC control path inside that sandbox still requires pairing-aware handling

## Remaining work

1. Keep the local adapter process running on port `4000`
2. Keep the SSH UI tunnel running on port `18788`
3. Replace the bearer token when it expires
4. Avoid storing live tokens or account passwords in committed files
5. If Jira integration is needed, add a generic provider plus an adapter using Jira site URL, email, and API token
6. If Outlook mail integration is needed, prefer a Graph or browser-automation adapter instead of relying on the stub `outlook` provider alone
7. If the integration sandbox should replace the original sandbox permanently, recreate the main sandbox name with the same attached providers
8. If you want gateway-driven OpenClaw commands instead of `--local`, add the required pairing flow or equivalent gateway auth setup for that sandbox