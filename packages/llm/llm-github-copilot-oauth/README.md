# @deepseek-ai/dsh-llm-github-copilot-oauth

Connect-with-GitHub page for the `github-copilot` route.

`llm-pi-ai`'s `github-copilot` provider only ever resolves a plain credential and sends it as a bearer `apiKey`; it performs no token exchange. GitHub Copilot's streaming endpoints reject a raw PAT or long-lived OAuth token for that reason (`403`, "Personal Access Tokens are not supported for this endpoint") — they only accept the short-lived token minted by exchanging a long-lived token at `copilot_internal/v2/token`.

This plugin closes that gap from the credential side, without changing `llm-pi-ai` at all:

- Serves a small standalone page at `routePrefix` (default `/github-copilot-oauth`) that runs GitHub's public OAuth device-code flow (the same flow, and the same public "GitHub Copilot Chat" OAuth App id, the official extension uses).
- On completion, stores the long-lived token under `refreshTokenEnv` and immediately exchanges it for a short-lived Copilot API token stored under `apiKeyEnv`.
- Re-exchanges before every expiry (Copilot tokens last roughly 25–30 minutes) for as long as the process runs, and once at startup if a long-lived token is already stored — so a restart does not require signing in again unless the token was revoked.

Point the `llm-pi-ai` provider's `apiKeyEnv` at the same reference:

```yaml
- id: llm-github-copilot-oauth
  name: '@deepseek-ai/dsh-llm-github-copilot-oauth'
  config:
    apiKeyEnv: GITHUB_COPILOT_API_KEY
- id: llm
  name: '@deepseek-ai/dsh-llm-pi-ai'
  config:
    providers:
      github-copilot:
        apiKeyEnv: GITHUB_COPILOT_API_KEY
```

Every endpoint used is GitHub's own documented public API; nothing here reaches into `@earendil-works/pi-ai`'s unexported internals (its `exports` map only declares `.`, `./compat`, `./providers/*`, `./api/*`, `./oauth`, `./bedrock-provider`, and `./bun-oauth` — the device-flow code lives outside all of those).

## Known Limitations

- No UI beyond the standalone page — it does not appear in the Models settings page's provider list.
- One credential pair per plugin instance; multiple GitHub accounts need multiple instances with distinct `apiKeyEnv`/`refreshTokenEnv`/`routePrefix`.
- The long-lived token is stored via `ctx.credentials`, so a credential-store provider (e.g. `dsh-credentials-local`) must be installed for anything to persist.
