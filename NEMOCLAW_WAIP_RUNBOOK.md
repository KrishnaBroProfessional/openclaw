# NeMoClaw + WAIP Runbook

## Goal

Run NeMoClaw locally on macOS with Colima and route its model traffic through `inference.local` to the Wipro WAIP completion endpoint:

`https://api.waip.wiprocms.com/v1.1/skills/completion/query`

Your WAIP API is not directly OpenAI-compatible, so a local adapter is required between OpenShell and WAIP.

## Related documents

- `NEMOCLAW_SESSION_LOG.md` for a chronological log of what was done in this workspace
- `NEMOCLAW_SDLC_AUTOMATION_BLUEPRINT.md` for the broader Jira/GitHub/MongoDB/PR/CI-CD/operations workflow design using NeMoClaw

## Outlook and Jira support notes

The installed runtime does not currently treat Outlook and Jira the same way it treats inference providers.

Verified facts:

- `openshell provider create` supports provider types including `outlook`
- `openshell sandbox create` supports `--provider <name>` so provider credentials can be attached to a sandbox
- in the OpenShell source, the `outlook` provider is a stub with no automatic credential discovery
- `outlook` is not a supported cluster inference type
- no built-in Jira provider or Jira plugin surface was identified in the inspected OpenShell/OpenClaw sources

Practical meaning:

- Outlook can be represented as a provider record if you want to inject Outlook-related env vars into a sandbox, but this is not the same thing as a verified built-in Outlook mail integration
- Jira is not a built-in provider here; the right shape is a custom adapter or workflow service plus a generic provider for its credentials

Credential-handling note:

- Outlook account details and a Jira API token were provided later in the session
- the raw secret values are intentionally not written into this repository's Markdown files
- if those credentials are going to be used operationally, prefer environment variables or provider records rather than committing them to disk

## Workflow provider setup for onboarding

Those later-supplied Outlook and Jira credentials were set up as sandbox-attached provider records.

Created provider records:

- `outlook-creds` of type `outlook`
- `jira-creds` of type `generic`

The raw credential values are intentionally not written here.

Later, those same provider records were refreshed again from the latest repeated credential handoff. No raw secret values were added to repository files during that refresh.

Verification command:

```bash
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
openshell provider list
```

Observed result shape:

```text
NAME           TYPE     CREDENTIAL_KEYS   CONFIG_KEYS
waip           openai   1                 1
outlook-creds  outlook  4                 0
jira-creds     generic  2                 0
```

### Integration sandbox created with attached providers

Instead of mutating the original sandbox, a second sandbox was created with those providers attached:

```bash
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock

openshell sandbox create \
  --name openclaw-nvidia-integrations \
  --from openclaw-nvidia \
  --provider outlook-creds \
  --provider jira-creds \
  --forward 18788 \
  -- env CHAT_UI_URL=http://127.0.0.1:18788 openclaw-nvidia-start
```

Startup emitted tokenized UI URLs for the new sandbox and the page was opened in the browser.

### Verify provider injection inside the sandbox

Command used:

```bash
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock

openshell sandbox exec -n openclaw-nvidia-integrations -- sh -lc \
  "env | grep -E '^(OUTLOOK|JIRA|ATLASSIAN)_' | sort"
```

Observed output shape:

```text
ATLASSIAN_API_TOKEN=openshell:resolve:env:ATLASSIAN_API_TOKEN
JIRA_API_TOKEN=openshell:resolve:env:JIRA_API_TOKEN
OUTLOOK_EMAIL=openshell:resolve:env:OUTLOOK_EMAIL
OUTLOOK_PASSWORD=openshell:resolve:env:OUTLOOK_PASSWORD
OUTLOOK_USERNAME=openshell:resolve:env:OUTLOOK_USERNAME
OUTLOOK_USERNAME_ALIASES=openshell:resolve:env:OUTLOOK_USERNAME_ALIASES
```

This is expected. The provider values are projected into the sandbox as OpenShell placeholder references rather than plaintext env values in the shell.

### Verify Wipro inference still works in the integration sandbox

Command used:

```bash
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock

openshell sandbox exec -n openclaw-nvidia-integrations -- sh -lc \
  "curl -sk https://inference.local/v1/chat/completions \
    -H 'Content-Type: application/json' \
    --data '{\"model\":\"gpt-5-chat\",\"stream\":false,\"messages\":[{\"role\":\"user\",\"content\":\"hi from integration sandbox\"}]}'"
```

That returned a valid assistant response, confirming that attaching the Outlook and Jira providers did not break the Wipro-backed inference route.

## OpenClaw smoke test

An explicit Claw smoke test was run in `openclaw-nvidia-integrations`.

### What failed first

The default OpenClaw CLI health path initially failed because nothing was listening on the configured gateway port inside the sandbox.

Observed behavior:

- `openclaw health` failed with gateway closure errors
- `openclaw gateway status` reported that systemd user services were unavailable
- inside this containerized sandbox, the gateway was not being kept alive by a system service

### Manual gateway run

The gateway was then started manually inside the sandbox in foreground mode:

```bash
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock
openshell sandbox exec -n openclaw-nvidia-integrations -- openclaw gateway run
```

Observed result:

- gateway listening on `ws://127.0.0.1:18788`
- browser control listening on `http://127.0.0.1:18790/`

### Gateway-path caveat

Even with the gateway running, direct gateway health and call commands still hit OpenClaw's pairing requirement.

Observed result:

```text
gateway closed (1008): pairing required
```

That means the gateway control path is alive, but this sandbox still requires pairing for that command surface.

### Embedded agent smoke test

The actual Claw runtime was then tested through the embedded local-agent path instead of the paired gateway path:

```bash
export DOCKER_HOST=unix://$HOME/.colima/default/docker.sock

openshell sandbox exec -n openclaw-nvidia-integrations -- \
  openclaw agent --local --agent main \
  --message 'Say hello in one short sentence.' \
  --json
```

This succeeded and returned a valid assistant reply.

Conclusion:

- Claw works in the integration sandbox for embedded local-agent execution
- Wipro-backed model inference is working in that path
- the gateway service path is not fully turnkey in this container and still needs pairing-aware handling if you want to drive it through gateway RPCs

## Current verified state

- Current working Docker socket export: `DOCKER_HOST=unix://$HOME/.colima/default/docker.sock`
- OpenShell gateway name: `nemoclaw`
- OpenShell gateway endpoint: `https://127.0.0.1:8080`
- Backend cluster container: `openshell-cluster-nemoclaw` and healthy
- Sandbox name: `openclaw-nvidia`
- Sandbox phase: `Ready`
- Additional sandbox with attached workflow providers: `openclaw-nvidia-integrations`
- OpenClaw UI inside sandbox: `127.0.0.1:18788`
- Other observed sandbox listeners: `127.0.0.1:18790` and `127.0.0.1:18791`
- Latest integration sandbox startup emitted a browser-opened tokenized UI URL on local port `18788`
- WAIP adapter file: `waip-openai-adapter.mjs`
- WAIP adapter listener: `http://127.0.0.1:4000`
- WAIP adapter health: returns `{"ok":true,...}`
- WAIP adapter transport: Node `fetch` first, then automatic `curl` fallback when the corporate TLS chain is not trusted by Node
- `openshell provider list`: contains `waip`, `outlook-creds`, and `jira-creds`
- `openshell inference get`: gateway inference and system inference are both configured to `waip / gpt-5-chat`
- In-sandbox verification through `https://inference.local/v1/chat/completions` succeeded
- Embedded agent smoke test in `openclaw-nvidia-integrations` succeeded
- Gateway control commands inside the sandbox still report `pairing required`
- `nemoclaw onboard --resume`: still paused in the old terminal, but manual OpenShell inference wiring is now complete and working

## What was done

### 1. Use Colima's Docker socket

OpenShell was initially failing because it looked for Docker at `/var/run/docker.sock`.

Use this in every OpenShell command on this machine:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
```

### 2. Confirm installed runtime commands

The host already had both CLIs installed:

```bash
command -v nemoclaw
command -v openshell
```

Resolved paths:

- `~/.local/bin/nemoclaw`
- `~/.local/bin/openshell`

### 3. Inspect the existing gateway and backend cluster

Gateway metadata already existed under the name `nemoclaw`.

Useful inspection commands:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
openshell gateway info -g nemoclaw
docker ps -a --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}' | grep openshell-cluster
```

Observed state after recovery:

- gateway endpoint stored as `https://127.0.0.1:8080`
- backend container `openshell-cluster-nemoclaw` running and healthy
- host port `8080` mapped to the cluster

### 4. Recover the local cluster when the first sandbox provisioning stalled

During the first sandbox bring-up attempt, the embedded k3s cluster was unhealthy and sandbox provisioning timed out.

Symptoms observed:

- `sandbox provisioning timed out after 300s`
- `DependenciesNotReady: Pod exists with phase: Pending; Service Exists`
- kube API and etcd timeouts inside the cluster
- nested runtime trust problems while pulling `rancher/mirrored-pause:3.6`

Recovery actions that got the environment back:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
openshell gateway stop -g nemoclaw
docker start openshell-cluster-nemoclaw
```

After that, the gateway backend was healthy again and sandbox creation could be retried.

### 5. Create the OpenClaw sandbox

The working sandbox create command was:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
openshell sandbox create \
  --name openclaw-nvidia \
  --from openclaw-nvidia \
  --forward 18789 \
  -- env CHAT_UI_URL=http://127.0.0.1:18789 openclaw-nvidia-start
```

This completed successfully and the sandbox reached `Ready`.

Check it with:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
openshell sandbox list
openshell sandbox get openclaw-nvidia
```

### 6. Correct the UI access path

The original `--forward 18789` setup did not expose the live OpenClaw UI.

Inspection inside the sandbox showed:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
openshell sandbox exec -n openclaw-nvidia -- sh -lc 'ss -ltnp || netstat -ltnp'
```

Observed listeners:

- `127.0.0.1:18788`
- `127.0.0.1:18790`
- `127.0.0.1:18791`

Port probing inside the sandbox showed:

- `18788` returns `HTTP/1.1 200 OK` and serves the OpenClaw UI
- `18789` is not listening
- `18790` returns `HTTP/1.1 401 Unauthorized`
- `18791` returns `HTTP/1.1 200 OK`

The working host-side tunnel was created with SSH through `openshell ssh-proxy`:

```bash
ssh -N \
  -L 127.0.0.1:18788:127.0.0.1:18788 \
  -o ExitOnForwardFailure=yes \
  -o ServerAliveInterval=30 \
  -o StrictHostKeyChecking=no \
  -o UserKnownHostsFile=/dev/null \
  -o GlobalKnownHostsFile=/dev/null \
  -o LogLevel=ERROR \
  -o ProxyCommand='/Users/kr20384528/.local/bin/openshell ssh-proxy --gateway-name nemoclaw --name openclaw-nvidia' \
  sandbox@openshell-openclaw-nvidia
```

That makes the local UI available at:

```text
http://127.0.0.1:18788
```

### 7. Verify the official `nemoclaw` onboarding flow

The `nemoclaw` wrapper is installed, but it is not fully onboarded yet.

Command used:

```bash
nemoclaw onboard --resume
```

Observed flow:

- preflight was skipped because cached state already existed
- gateway startup was skipped because the gateway was already running
- onboarding then moved directly into inference configuration

The visible inference options were:

1. NVIDIA Endpoints
2. OpenAI
3. Other OpenAI-compatible endpoint
4. Anthropic
5. Other Anthropic-compatible endpoint
6. Google Gemini
7. Install Ollama (macOS)

This means the wrapper does not first present Outlook, Jira, or similar workflow integrations during onboarding on this machine. It first requires an inference backend.

### 8. Why WAIP needs an adapter

Your WAIP API accepts this style of request:

- path: `/v1.1/skills/completion/query`
- body field: `skill_parameters.model_name`
- body field: `skill_parameters.max_output_tokens`
- body field: `skill_parameters.retrieval_chain`

OpenShell cluster inference does not route arbitrary custom protocols. It supports provider families that resolve to known inference paths such as `openai`, `anthropic`, and `nvidia`.

NeMoClaw itself is configured to call `https://inference.local/v1`, and OpenClaw custom provider mode expects either:

- OpenAI-compatible `/v1/chat/completions`
- Anthropic-compatible `/v1/messages`

Because WAIP is neither of those directly, the correct design is:

```text
NeMoClaw -> inference.local -> OpenShell provider route -> local adapter -> WAIP
```

### 9. Add the WAIP adapter

File added:

```text
/Users/kr20384528/Desktop/repos/openclaw/waip-openai-adapter.mjs
```

This adapter:

- listens on a local HTTP port, default `4000`
- exposes `/health`
- exposes `/v1/models`
- exposes `/v1/chat/completions`
- accepts an OpenAI-style chat request
- rewrites it into the WAIP `messages` + `skill_parameters` payload
- forwards the same bearer token upstream to WAIP
- returns an OpenAI-style response back to OpenShell / OpenClaw

Syntax was validated with:

```bash
node --check /Users/kr20384528/Desktop/repos/openclaw/waip-openai-adapter.mjs
```

### 10. Start the WAIP adapter

The adapter was started with:

```bash
PORT=4000 node /Users/kr20384528/Desktop/repos/openclaw/waip-openai-adapter.mjs
```

It is currently reachable locally on port `4000`.

Health check:

```bash
curl -sS http://127.0.0.1:4000/health
```

Latest observed response shape:

```json
{"ok":true,"service":"waip-openai-adapter","upstream":"https://api.waip.wiprocms.com/v1.1/skills/completion/query","models":["gpt-4"]}
```

### 11. Attempt provider creation and record the blocker

Attempted command:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
openshell provider create -g nemoclaw \
  --name waip \
  --type openai \
  --credential OPENAI_API_KEY \
  --config OPENAI_BASE_URL=http://host.openshell.internal:4000/v1
```

Observed failure:

```text
--credential OPENAI_API_KEY requires local env var 'OPENAI_API_KEY' to be set to a non-empty value
```

That means provider creation is blocked until a real credential is exported locally.

### 12. Fix the adapter transport for the corporate TLS chain

Direct `curl` calls to WAIP succeeded, but Node's built-in `fetch` failed with:

```text
UNABLE_TO_GET_ISSUER_CERT_LOCALLY
```

That meant the host trust chain worked for `curl`, but Node did not trust the corporate certificate path.

The adapter was updated to:

- try Node `fetch` first
- automatically fall back to `curl` when TLS certificate validation fails in Node
- normalize WAIP line-delimited JSON responses into plain completion text

This allowed the local adapter to work without disabling TLS verification.

### 13. Validate the alternate token key

The alternate token key provided later in the session was tested directly against WAIP.

Verified result:

- `Authorization: Bearer <alternate_token_key>` returned `HTTP 200`
- raw `Authorization: <alternate_token_key>` returned `HTTP 401`

That means the alternate token key is valid when used as a Bearer credential.

The actual token value is intentionally not stored in this file.

### 14. Create the provider and configure inference successfully

After the adapter transport fix and token validation, the provider was created successfully:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock

openshell provider create -g nemoclaw \
  --name waip \
  --type openai \
  --credential "OPENAI_API_KEY=<working_bearer_token>" \
  --config OPENAI_BASE_URL=http://host.openshell.internal:4000/v1
```

Then both inference routes were configured:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock

openshell inference set -g nemoclaw \
  --provider waip \
  --model gpt-5-chat

openshell inference set -g nemoclaw \
  --system \
  --provider waip \
  --model gpt-5-chat
```

Observed result:

```text
Gateway inference configured:
  Provider: waip
  Model: gpt-5-chat

System inference configured:
  Provider: waip
  Model: gpt-5-chat
```

### 15. Verify from inside the sandbox

The final end-to-end verification was done from inside the running sandbox:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock

openshell sandbox exec -n openclaw-nvidia -- sh -lc \
  "curl -sk https://inference.local/v1/chat/completions \
    -H 'Content-Type: application/json' \
    --data '{\"model\":\"gpt-5-chat\",\"stream\":false,\"messages\":[{\"role\":\"user\",\"content\":\"hi from sandbox\"}]}'"
```

This returned a valid OpenAI-style completion response from the Wipro-backed route.

## Configure OpenShell to use the adapter

The adapter listens on the host, so OpenShell must reach it via `host.openshell.internal`, not `127.0.0.1`.

### Option A: mirror WAIP key into `OPENAI_API_KEY`

```bash
export WAIP_API_KEY=<your_real_api_key>
export OPENAI_API_KEY="$WAIP_API_KEY"
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock

openshell provider create -g nemoclaw \
  --name waip \
  --type openai \
  --credential OPENAI_API_KEY \
  --config OPENAI_BASE_URL=http://host.openshell.internal:4000/v1
```

### Option B: pass the WAIP key value explicitly during creation

```bash
export WAIP_API_KEY=<your_real_api_key>
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock

openshell provider create -g nemoclaw \
  --name waip \
  --type openai \
  --credential OPENAI_API_KEY="$WAIP_API_KEY" \
  --config OPENAI_BASE_URL=http://host.openshell.internal:4000/v1
```

Then configure the gateway inference route:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock

openshell inference set \
  --provider waip \
  --model gpt-4
```

If the adapter is up and you want to save the route even before verification succeeds, use:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock

openshell inference set \
  --provider waip \
  --model gpt-4 \
  --no-verify
```

Check the saved route:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
openshell provider list
openshell inference get
```

Expected target state:

```text
Provider list includes: waip

Gateway inference:

  Provider: waip
  Model: gpt-5-chat

System inference:

  Provider: waip
  Model: gpt-5-chat
```

## Verify from inside the sandbox

Once `openshell inference set` succeeds, NeMoClaw should use `https://inference.local/v1` automatically. No extra model reconfiguration inside the sandbox should be necessary.

### Option A: use the UI

Open the local UI at `http://127.0.0.1:18788` and send a prompt.

### Option B: use sandbox exec

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock

openshell sandbox exec -n openclaw-nvidia -- \
  curl -sk https://inference.local/v1/chat/completions \
    -H 'Content-Type: application/json' \
    -d '{
      "model": "gpt-4",
      "stream": false,
      "messages": [{"role": "user", "content": "What is a cat?"}]
    }'
```

The adapter will translate this into the WAIP request format.

## Useful commands

Check gateway metadata:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
openshell gateway info -g nemoclaw
```

Check sandboxes:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
openshell sandbox list
openshell sandbox get openclaw-nvidia
```

Check the wrapper status:

```bash
nemoclaw status
nemoclaw onboard --resume
```

Check the WAIP adapter:

```bash
lsof -nP -iTCP:4000 -sTCP:LISTEN
curl -sS http://127.0.0.1:4000/health
```

Check the working local UI tunnel:

```bash
lsof -nP -iTCP:18788 -sTCP:LISTEN
curl -I http://127.0.0.1:18788
```

Inspect sandbox listeners again if needed:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock
openshell sandbox exec -n openclaw-nvidia -- sh -lc 'ss -ltnp || netstat -ltnp'
```

Inspect provider attachment support:

```bash
openshell sandbox create --help
openshell provider create --help
```

Example pattern for non-inference sandbox credentials:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock

openshell provider create \
  --name jira-creds \
  --type generic \
  --credential JIRA_BASE_URL=https://your-domain.atlassian.net \
  --credential JIRA_EMAIL=you@example.com \
  --credential JIRA_API_TOKEN=<token>
```

Then attach it to a sandbox:

```bash
export DOCKER_HOST=unix:///Users/kr20384528/.colima/docker.sock

openshell sandbox create \
  --name my-sandbox \
  --from openclaw-nvidia \
  --provider jira-creds
```

For Outlook, if you want sandbox-side access to credentials or tokens, the same provider-attachment pattern applies, but the actual mail/Graph workflow still needs an adapter or other runtime logic.

## Open items

The current runtime is using Wipro through the local adapter.

Remaining operational items are now:

1. Keep the local adapter process running on port `4000`
2. Keep the local UI tunnel running on port `18788`
3. Rotate or replace the bearer token when it expires
4. Update or restart the provider configuration if a new token is required

Do not store working tokens in committed files.