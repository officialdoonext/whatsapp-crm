import crypto from 'node:crypto'

/**
 * Verify the HMAC-SHA256 signature Meta attaches to webhook POSTs.
 *
 * Meta signs the raw request body with your App Secret and sends the
 * result in the `x-hub-signature-256: sha256=<hex>` header. Without
 * verification, anyone who knows our webhook URL can POST fabricated
 * status updates and drift broadcast counts arbitrarily.
 *
 * Reference:
 *   https://developers.facebook.com/docs/graph-api/webhooks/getting-started#verify-payloads
 *
 * Contract:
 *   At least one App Secret must be configured — either in
 *   `META_APP_SECRET` (env var, optionally comma-separated) or saved per
 *   tenant in `whatsapp_config.app_secret` via Settings → WhatsApp. If
 *   none are configured we fail closed: every request is rejected until
 *   the operator or tenant configures a secret.
 *
 *   Multiple secrets may be active at once (issue #500 + per-tenant
 *   UI secrets). Each Meta App signs with its own secret, so one
 *   deployment serving WABAs under different Meta Apps accepts a request
 *   when its signature matches ANY configured secret; each candidate is
 *   compared in constant time. See docs/multi-waba.md.
 */

export interface VerifyMetaSignatureOptions {
  /** Suppress the "no secret configured" error log (used before DB fallback). */
  quietIfEmpty?: boolean
}

/**
 * Split `META_APP_SECRET` into its candidate secrets: comma-separated,
 * whitespace trimmed, empties dropped. Exported for tests and for
 * anything else that wants to know how many apps are configured.
 */
export function parseAppSecrets(raw: string | undefined): string[] {
  if (!raw) return []
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

function signatureMatches(rawBody: string, signatureHeader: string, secret: string): boolean {
  const expected =
    'sha256=' +
    crypto.createHmac('sha256', secret).update(rawBody).digest('hex')

  const a = Buffer.from(signatureHeader)
  const b = Buffer.from(expected)
  // Bail if lengths differ — timingSafeEqual throws otherwise.
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function verifyMetaWebhookSignature(
  rawBody: string,
  signatureHeader: string | null,
  extraSecrets: readonly string[] = [],
  options: VerifyMetaSignatureOptions = {},
): boolean {
  const envSecrets = parseAppSecrets(process.env.META_APP_SECRET)
  const tenantSecrets = extraSecrets
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  const secrets = Array.from(new Set([...envSecrets, ...tenantSecrets]))

  if (secrets.length === 0) {
    if (!options.quietIfEmpty) {
      console.error(
        '[webhook] No Meta App Secret configured — rejecting request. ' +
          'Set META_APP_SECRET or save an App Secret in Settings → WhatsApp ' +
          '(Meta → App Settings → Basic → App Secret) to enable signature verification.',
      )
    }
    return false
  }

  if (!signatureHeader) return false
  if (!signatureHeader.startsWith('sha256=')) return false

  // Deliberately no early return inside the loop's compare: every
  // candidate is checked with timingSafeEqual, and the loop cost is
  // proportional to the number of configured apps (public knowledge
  // from the operator's point of view), not to the secret contents.
  let ok = false
  for (const secret of secrets) {
    if (signatureMatches(rawBody, signatureHeader, secret)) ok = true
  }
  return ok
}
