/**
 * Public GitHub OAuth device-code flow plus the Copilot internal token
 * exchange. Every endpoint here is GitHub's own documented public API
 * (https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/authorizing-oauth-apps#device-flow);
 * nothing is read from `@earendil-works/pi-ai`'s unexported internals — that
 * package declares only `.`, `./compat`, `./providers/*`, `./api/*`,
 * `./oauth`, `./bedrock-provider`, and `./bun-oauth` in its `exports` map, and
 * its device-flow code lives outside every one of those paths. Reimplementing
 * the flow against GitHub's public endpoints keeps this package independent
 * of that internal layout.
 *
 * `CLIENT_ID` is the public OAuth App id GitHub issued for its own "GitHub
 * Copilot Chat" editor integration (device flow carries no client secret, so
 * this id is not a secret either — the same id ships inside the official
 * VS Code Copilot Chat extension and every open-source Copilot device-flow
 * client that interoperates with it).
 * @module @deepseek-ai/dsh-llm-github-copilot-oauth/device-flow
 */

const CLIENT_ID = 'Iv1.b507a08c87ecfe98'

const EDITOR_HEADERS = {
  'User-Agent': 'GitHubCopilotChat/0.35.0',
  'Editor-Version': 'vscode/1.107.0',
  'Editor-Plugin-Version': 'copilot-chat/0.35.0',
  'Copilot-Integration-Id': 'vscode-chat',
}

/** One in-progress device-code authorization. */
export interface DeviceFlowStart {
  deviceCode: string
  userCode: string
  verificationUri: string
  /** Minimum seconds between polls; GitHub may raise this via `slow_down`. */
  interval: number
  expiresIn: number
}

/** Outcome of one poll against the access-token endpoint. */
export type DeviceFlowPollResult =
  | { status: 'complete'; accessToken: string }
  | { status: 'pending' }
  | { status: 'slow_down'; interval: number }
  | { status: 'error'; message: string }

/** A short-lived Copilot API token exchanged from a long-lived GitHub OAuth token. */
export interface CopilotToken {
  token: string
  /** Epoch milliseconds; callers should refresh a little before this. */
  expiresAt: number
  /**
   * The account-specific API host this token is authorized against, parsed
   * from the token's own `proxy-ep=` field. pi-ai's shipped catalog hardcodes
   * every github-copilot model to `api.individual.githubcopilot.com`; an
   * account whose token names a different host (business/enterprise plans
   * commonly do) gets `421 Misdirected Request` from every request until the
   * provider profile's `baseURL` is overridden to match this value.
   */
  apiBaseUrl: string
}

function apiHost(domain: string): string {
  return domain === 'github.com' ? 'api.github.com' : `api.${domain}`
}

async function fetchJson(url: string, init: RequestInit): Promise<unknown> {
  const response = await fetch(url, init)
  const text = await response.text()
  let body: unknown
  try {
    body = text.length > 0 ? JSON.parse(text) : undefined
  } catch {
    throw new Error(`${url}: non-JSON response (${response.status})`)
  }
  if (!response.ok && (body === undefined || typeof body !== 'object' || !('error' in (body as Record<string, unknown>)))) {
    throw new Error(`${url}: ${response.status} ${response.statusText}`)
  }
  return body
}

/**
 * Start a device-code authorization against `domain` (github.com, or an
 * Enterprise hostname). The caller shows `userCode`/`verificationUri` to the
 * person and then polls {@link pollDeviceFlow} at `interval` seconds.
 * @param domain - the GitHub hostname to authorize against.
 * @returns the device/user codes and polling parameters.
 */
export async function startDeviceFlow(domain: string): Promise<DeviceFlowStart> {
  const raw = await fetchJson(`https://${domain}/login/device/code`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': EDITOR_HEADERS['User-Agent'],
    },
    body: new URLSearchParams({ client_id: CLIENT_ID, scope: 'read:user' }),
  })
  const data = raw as Record<string, unknown>
  const deviceCode = data.device_code
  const userCode = data.user_code
  const verificationUri = data.verification_uri
  const interval = data.interval
  const expiresIn = data.expires_in
  if (
    typeof deviceCode !== 'string'
    || typeof userCode !== 'string'
    || typeof verificationUri !== 'string'
    || typeof expiresIn !== 'number'
  ) {
    throw new Error('github-copilot-oauth: invalid device code response')
  }
  const parsed = new URL(verificationUri)
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('github-copilot-oauth: untrusted verification_uri')
  }
  return {
    deviceCode,
    userCode,
    verificationUri: parsed.href,
    interval: typeof interval === 'number' ? interval : 5,
    expiresIn,
  }
}

/**
 * Poll once for the access token tied to a prior {@link startDeviceFlow} call.
 * Callers own their own interval timing (honoring `slow_down`) rather than
 * blocking here, since a plugin serving concurrent HTTP requests cannot hold
 * one open while it sleeps.
 * @param domain - the same hostname passed to {@link startDeviceFlow}.
 * @param deviceCode - the device code from {@link startDeviceFlow}.
 * @returns the poll outcome.
 */
export async function pollDeviceFlow(domain: string, deviceCode: string): Promise<DeviceFlowPollResult> {
  const raw = await fetchJson(`https://${domain}/login/oauth/access_token`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': EDITOR_HEADERS['User-Agent'],
    },
    body: new URLSearchParams({
      client_id: CLIENT_ID,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    }),
  })
  const data = raw as Record<string, unknown>
  if (typeof data.access_token === 'string') {
    return { status: 'complete', accessToken: data.access_token }
  }
  const error = data.error
  if (error === 'authorization_pending') return { status: 'pending' }
  if (error === 'slow_down') {
    const interval = data.interval
    return { status: 'slow_down', interval: typeof interval === 'number' ? interval : 10 }
  }
  const errorCode = typeof error === 'string' ? error : 'unknown_error'
  const description = typeof data.error_description === 'string' ? `: ${data.error_description}` : ''
  return { status: 'error', message: `${errorCode}${description}` }
}

/**
 * Exchange a long-lived GitHub OAuth token for a short-lived Copilot API
 * token — the token Copilot's streaming endpoints actually accept. Must be
 * repeated before every expiry; nothing here caches.
 * @param accessToken - the long-lived token from a completed device flow.
 * @param enterpriseDomain - GitHub Enterprise hostname, when applicable.
 * @returns the short-lived token and its expiry.
 */
export async function exchangeCopilotToken(accessToken: string, enterpriseDomain?: string): Promise<CopilotToken> {
  const domain = enterpriseDomain ?? 'github.com'
  const raw = await fetchJson(`https://${apiHost(domain)}/copilot_internal/v2/token`, {
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${accessToken}`,
      ...EDITOR_HEADERS,
    },
  })
  const data = raw as Record<string, unknown>
  const token = data.token
  const expiresAt = data.expires_at
  if (typeof token !== 'string' || typeof expiresAt !== 'number') {
    throw new Error('github-copilot-oauth: invalid Copilot token response')
  }
  // Refresh five minutes early so a request never races an expiry.
  return { token, expiresAt: expiresAt * 1000 - 5 * 60 * 1000, apiBaseUrl: parseApiBaseUrl(token) }
}

/**
 * Derive the account-specific API base URL from a Copilot token's embedded
 * `proxy-ep=<host>;` field (`proxy.` rewritten to `api.`), falling back to
 * the individual-plan default pi-ai's catalog assumes when the field is
 * absent or unrecognized.
 * @param token - the short-lived Copilot API token.
 * @returns the API base URL this token is actually authorized against.
 */
function parseApiBaseUrl(token: string): string {
  const match = /proxy-ep=([^;]+)/.exec(token)
  const proxyHost = match?.[1]
  if (proxyHost === undefined) return 'https://api.individual.githubcopilot.com'
  return `https://${proxyHost.replace(/^proxy\./, 'api.')}`
}
