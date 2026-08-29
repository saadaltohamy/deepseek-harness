/**
 * Connect-with-GitHub plugin for the `github-copilot` route. Serves a small
 * page that drives the public GitHub OAuth device-code flow
 * ({@link ./device-flow.ts}), then keeps a short-lived Copilot API token
 * fresh in the credentials seam so the generic `llm-pi-ai` adapter — which
 * sends its resolved credential as a plain bearer `apiKey` and performs no
 * exchange itself — always sees a token Copilot's streaming endpoint accepts.
 * Nothing here touches `llm-pi-ai`; this package only supplies the credential
 * that adapter already knows how to resolve.
 *
 * ```yaml
 * - id: llm-github-copilot-oauth
 *   name: '@deepseek-ai/dsh-llm-github-copilot-oauth'
 *   config:
 *     apiKeyEnv: GITHUB_COPILOT_API_KEY
 * - id: llm
 *   name: '@deepseek-ai/dsh-llm-pi-ai'
 *   config:
 *     providers:
 *       github-copilot:
 *         apiKeyEnv: GITHUB_COPILOT_API_KEY
 * ```
 *
 * Visit `http://<host>:<port>/github-copilot-oauth` (the configured
 * `routePrefix`) and click through the device-flow prompt. The plugin then
 * re-exchanges the stored long-lived token for a fresh short-lived one before
 * every expiry, for as long as the process runs; a restart re-exchanges once
 * at startup from the stored long-lived token, with no browser step needed
 * unless that token was revoked.
 * @module @deepseek-ai/dsh-llm-github-copilot-oauth
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import '@deepseek-ai/dsh-host-webserver'
import { exchangeCopilotToken, pollDeviceFlow, startDeviceFlow } from './device-flow.ts'
import type { DeviceFlowStart } from './device-flow.ts'

export { exchangeCopilotToken, pollDeviceFlow, startDeviceFlow } from './device-flow.ts'
export type { CopilotToken, DeviceFlowPollResult, DeviceFlowStart } from './device-flow.ts'

export const name = 'llm-github-copilot-oauth'
export const inject = ['webServer']

export interface Config {
  /** Credential reference the connect flow writes; point the paired `llm-pi-ai` provider's `apiKeyEnv` at the same name. */
  apiKeyEnv: string
  /** Reference holding the long-lived GitHub OAuth token, re-exchanged on every refresh cycle and at startup. */
  refreshTokenEnv: string
  /** GitHub Enterprise hostname, when applicable; omit for github.com. */
  enterpriseDomain?: string
  /** HTTP path prefix for the connect page and its endpoints (no trailing slash). */
  routePrefix: string
}

export const Config: z<Config> = z.object({
  apiKeyEnv: z.string().default('GITHUB_COPILOT_API_KEY'),
  refreshTokenEnv: z.string().default('GITHUB_COPILOT_OAUTH_TOKEN'),
  enterpriseDomain: z.string(),
  routePrefix: z.string().default('/github-copilot-oauth'),
})

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      if (text.length === 0) { resolve({}); return }
      try {
        resolve(JSON.parse(text) as Record<string, unknown>)
      } catch {
        reject(new Error('invalid JSON body'))
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(text)
}

function connectPageHtml(routePrefix: string): string {
  // Inline, dependency-free page: this plugin does not touch the client app bundle.
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Connect GitHub Copilot</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { font: 15px/1.5 system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a1a; }
  button { font: inherit; padding: 0.6rem 1.2rem; border-radius: 6px; border: 1px solid #1a1a1a; background: #1a1a1a; color: #fff; cursor: pointer; }
  button:disabled { opacity: 0.5; cursor: default; }
  code { background: #f0f0f0; padding: 0.15rem 0.4rem; border-radius: 4px; font-size: 1.1em; }
  #status { margin-top: 1.5rem; }
  a.verify { font-weight: 600; }
</style>
</head>
<body>
<h1>Connect GitHub Copilot</h1>
<p>Runs GitHub's own device-code sign-in, then keeps a fresh Copilot API token stored for this deployment.</p>
<button id="start">Connect with GitHub</button>
<div id="status"></div>
<script>
(function () {
  const prefix = ${JSON.stringify(routePrefix)}
  const startButton = document.getElementById('start')
  const status = document.getElementById('status')

  async function postJson(path, body) {
    const response = await fetch(prefix + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {}),
    })
    return response.json()
  }

  async function poll(deviceCode, intervalSeconds) {
    const result = await postJson('/poll', { deviceCode })
    if (result.status === 'complete') {
      status.textContent = 'Connected. The Copilot token will stay refreshed automatically.'
      if (result.apiBaseUrl && result.apiBaseUrl !== 'https://api.individual.githubcopilot.com') {
        status.textContent += ' This account is authorized against ' + result.apiBaseUrl
          + ', not the default the llm-pi-ai catalog assumes \u2014 set providers.github-copilot.baseURL to that value, or requests will fail with 421 Misdirected Request.'
      }
      startButton.disabled = false
      return
    }
    if (result.status === 'error') {
      status.textContent = 'Failed: ' + result.message
      startButton.disabled = false
      return
    }
    const nextInterval = result.status === 'slow_down' ? result.interval : intervalSeconds
    setTimeout(function () { poll(deviceCode, nextInterval) }, nextInterval * 1000)
  }

  startButton.addEventListener('click', async function () {
    startButton.disabled = true
    status.textContent = 'Starting device flow…'
    try {
      const start = await postJson('/start', {})
      status.innerHTML = 'Enter code <code>' + start.userCode + '</code> at '
        + '<a class="verify" target="_blank" rel="noopener" href="' + start.verificationUri + '">'
        + start.verificationUri + '</a>, then return here.'
      poll(start.deviceCode, start.interval)
    } catch (error) {
      status.textContent = 'Failed to start: ' + error
      startButton.disabled = false
    }
  })
})()
</script>
</body>
</html>`
}

export function apply(ctx: Context, config: Config): void {
  const apiRef = credentialRef(config.apiKeyEnv)
  const refreshRef = credentialRef(config.refreshTokenEnv)
  const domain = config.enterpriseDomain ?? 'github.com'

  let refreshTimer: ReturnType<typeof setTimeout> | undefined
  // pi-ai's shipped catalog hardcodes this host; a token naming a different
  // one needs the provider profile's `baseURL` overridden to match, or every
  // request 421s.
  const DEFAULT_CATALOG_BASE_URL = 'https://api.individual.githubcopilot.com'
  let lastApiBaseUrl: string | undefined

  const credentials = () => ctx.get('credentials')

  const noteApiBaseUrl = (apiBaseUrl: string): void => {
    lastApiBaseUrl = apiBaseUrl
    if (apiBaseUrl !== DEFAULT_CATALOG_BASE_URL) {
      ctx.logger.warn(
        'llm-github-copilot-oauth: this account\'s Copilot token is authorized against %s, not the default %s the llm-pi-ai catalog assumes — set providers.github-copilot.baseURL to %s in the llm-pi-ai config, or every request will fail with 421 Misdirected Request.',
        apiBaseUrl, DEFAULT_CATALOG_BASE_URL, apiBaseUrl,
      )
    }
  }

  const clearRefreshTimer = (): void => {
    if (refreshTimer !== undefined) { clearTimeout(refreshTimer); refreshTimer = undefined }
  }

  // Re-exchanges the stored long-lived token for a fresh short-lived one, then
  // reschedules itself; a resolve/write failure logs and retries in a minute
  // rather than leaving the credential to go stale silently.
  const refreshNow = async (): Promise<void> => {
    const store = credentials()
    if (store === undefined) return
    const hit = await store.resolve(refreshRef)
    if (hit === undefined) return
    clearRefreshTimer()
    try {
      const copilotToken = await exchangeCopilotToken(hit.value, config.enterpriseDomain)
      await store.set(apiRef, copilotToken.token)
      noteApiBaseUrl(copilotToken.apiBaseUrl)
      const delay = Math.max(copilotToken.expiresAt - Date.now(), 60_000)
      refreshTimer = setTimeout(() => { void refreshNow() }, delay)
    } catch (error) {
      ctx.logger.warn('llm-github-copilot-oauth: token refresh failed, retrying in 60s')
      ctx.logger.warn(error)
      refreshTimer = setTimeout(() => { void refreshNow() }, 60_000)
    }
  }

  const pendingFlows = new Map<string, DeviceFlowStart>()

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: config.routePrefix,
    handler: (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(connectPageHtml(config.routePrefix))
    },
  }), 'llm-github-copilot-oauth: connect page')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePrefix}/start`,
    handler: async (_req, res) => {
      try {
        const flow = await startDeviceFlow(domain)
        pendingFlows.set(flow.deviceCode, flow)
        sendJson(res, 200, {
          deviceCode: flow.deviceCode,
          userCode: flow.userCode,
          verificationUri: flow.verificationUri,
          interval: flow.interval,
          expiresIn: flow.expiresIn,
        })
      } catch (error) {
        sendJson(res, 502, { status: 'error', message: String(error) })
      }
    },
  }), 'llm-github-copilot-oauth: /start route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePrefix}/poll`,
    handler: async (req, res) => {
      const body: Record<string, unknown> = await readJsonBody(req).catch(() => ({}))
      const deviceCode = body.deviceCode
      if (typeof deviceCode !== 'string' || !pendingFlows.has(deviceCode)) {
        sendJson(res, 400, { status: 'error', message: 'unknown device code' })
        return
      }
      try {
        const result = await pollDeviceFlow(domain, deviceCode)
        if (result.status === 'complete') {
          pendingFlows.delete(deviceCode)
          const store = credentials()
          if (store !== undefined) {
            await store.set(refreshRef, result.accessToken)
            const copilotToken = await exchangeCopilotToken(result.accessToken, config.enterpriseDomain)
            await store.set(apiRef, copilotToken.token)
            noteApiBaseUrl(copilotToken.apiBaseUrl)
            clearRefreshTimer()
            refreshTimer = setTimeout(() => { void refreshNow() }, Math.max(copilotToken.expiresAt - Date.now(), 60_000))
          }
          sendJson(res, 200, { status: 'complete', apiBaseUrl: lastApiBaseUrl })
          return
        }
        if (result.status === 'error') pendingFlows.delete(deviceCode)
        sendJson(res, 200, result)
      } catch (error) {
        pendingFlows.delete(deviceCode)
        sendJson(res, 502, { status: 'error', message: String(error) })
      }
    },
  }), 'llm-github-copilot-oauth: /poll route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: `${config.routePrefix}/status`,
    handler: async (_req, res) => {
      const store = credentials()
      const info = store === undefined ? { configured: false, writable: false } : await store.describe(apiRef)
      sendJson(res, 200, { ...info, apiBaseUrl: lastApiBaseUrl })
    },
  }), 'llm-github-copilot-oauth: /status route')

  ctx.effect(() => {
    void refreshNow()
    return clearRefreshTimer
  }, 'llm-github-copilot-oauth: startup refresh')
}
