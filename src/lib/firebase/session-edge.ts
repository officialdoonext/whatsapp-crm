// ============================================================
// Edge-runtime Firebase Session Cookie verifier (WebCrypto RS256).
//
// Next.js Middleware runs in the Edge Runtime, where `firebase-admin` cannot
// execute because of Node.js gRPC / OpenSSL dependencies. Firebase Session
// Cookies are standard RS256 JWTs signed by Google Identity Toolkit keys at:
//   https://www.googleapis.com/identitytoolkit/v3/relyingparty/publicKeys
//
// We validate:
//   1. Token format (`header.payload.signature`), `alg === "RS256"`, `kid` present
//   2. RSA-SHA256 cryptographic signature against Google's X.509 certificate
//   3. Claims: `exp > now`, `iat <= now + 300`, `aud === projectId`,
//      `iss === https://session.firebase.google.com/<projectId>`, non-empty `sub`
// ============================================================

import { getFirebaseWebConfig } from "./config";

const SESSION_PUBLIC_KEYS_URL =
  "https://www.googleapis.com/identitytoolkit/v3/relyingparty/publicKeys";

export interface EdgeSessionClaims {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  claims: Record<string, unknown>;
}

interface CertCache {
  certs: Record<string, string>;
  expiresAt: number;
}

let certCache: CertCache | null = null;
const importedKeyCache = new Map<string, CryptoKey>();

function base64UrlToUint8Array(input: string): Uint8Array {
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(
    normalized.length + ((4 - (normalized.length % 4)) % 4),
    "=",
  );
  const raw = atob(padded);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function decodeJwtPart<T>(part: string): T | null {
  try {
    const bytes = base64UrlToUint8Array(part);
    const json = new TextDecoder().decode(bytes);
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

function parseMaxAgeSeconds(cacheControl: string | null): number {
  if (!cacheControl) return 3600;
  const match = cacheControl.match(/max-age=(\d+)/i);
  if (!match) return 3600;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed > 60 ? parsed : 3600;
}

async function fetchSessionCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  if (!forceRefresh && certCache && certCache.expiresAt > now) {
    return certCache.certs;
  }

  const res = await fetch(SESSION_PUBLIC_KEYS_URL, {
    cache: "no-store",
  });
  if (!res.ok) {
    if (certCache) return certCache.certs;
    throw new Error(`Failed to fetch Firebase session certs (${res.status})`);
  }

  const certs = (await res.json()) as Record<string, string>;
  const maxAgeSec = parseMaxAgeSeconds(res.headers.get("cache-control"));
  certCache = {
    certs,
    expiresAt: now + maxAgeSec * 1000,
  };
  return certs;
}

/**
 * Extract the SubjectPublicKeyInfo (SPKI) DER bytes from an X.509 PEM certificate
 * so `crypto.subtle.importKey("spki", ...)` works directly in WebCrypto without
 * any external ASN.1 library.
 */
function extractSpkiFromX509CertDer(der: Uint8Array): ArrayBuffer {
  // Minimal DER parser: Certificate is SEQUENCE { tbsCertificate SEQUENCE { ... }, ... }
  function readTagLen(buf: Uint8Array, offset: number) {
    const tag = buf[offset];
    const lenByte = buf[offset + 1];
    let len = 0;
    let headerLen = 2;
    if ((lenByte & 0x80) === 0) {
      len = lenByte;
    } else {
      const numOctets = lenByte & 0x7f;
      for (let i = 0; i < numOctets; i++) {
        len = (len << 8) | buf[offset + 2 + i];
      }
      headerLen = 2 + numOctets;
    }
    return {
      tag,
      len,
      contentStart: offset + headerLen,
      totalEnd: offset + headerLen + len,
    };
  }

  const outer = readTagLen(der, 0);
  const tbs = readTagLen(der, outer.contentStart);

  // Inside tbsCertificate:
  // [0] version (optional explicit tag 0xA0), serialNumber, signature, issuer, validity, subject, subjectPublicKeyInfo
  let pos = tbs.contentStart;
  if (der[pos] === 0xa0) {
    pos = readTagLen(der, pos).totalEnd; // skip version
  }
  pos = readTagLen(der, pos).totalEnd; // skip serialNumber
  pos = readTagLen(der, pos).totalEnd; // skip signature alg
  pos = readTagLen(der, pos).totalEnd; // skip issuer
  pos = readTagLen(der, pos).totalEnd; // skip validity
  pos = readTagLen(der, pos).totalEnd; // skip subject

  const spki = readTagLen(der, pos);
  return der.slice(pos, spki.totalEnd).buffer;
}

async function importPemCertPublicKey(pem: string, kid: string): Promise<CryptoKey> {
  const cached = importedKeyCache.get(kid);
  if (cached) return cached;

  const base64 = pem
    .replace(/-----BEGIN CERTIFICATE-----/g, "")
    .replace(/-----END CERTIFICATE-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(base64);
  const der = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    der[i] = binary.charCodeAt(i);
  }

  const spki = extractSpkiFromX509CertDer(der);
  const key = await crypto.subtle.importKey(
    "spki",
    spki,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  importedKeyCache.set(kid, key);
  return key;
}

export async function verifyEdgeSessionCookie(
  token: string | undefined | null,
): Promise<EdgeSessionClaims | null> {
  if (!token || typeof token !== "string") return null;

  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeJwtPart<{ alg?: string; kid?: string }>(headerB64);
  const payload = decodeJwtPart<Record<string, unknown>>(payloadB64);

  if (!header || !payload) return null;
  if (header.alg !== "RS256" || !header.kid) return null;

  const projectId =
    process.env.FIREBASE_DB_PROJECT_ID ||
    process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
    getFirebaseWebConfig().projectId;

  const nowSec = Math.floor(Date.now() / 1000);
  const exp = Number(payload.exp || 0);
  const iat = Number(payload.iat || 0);
  const sub = typeof payload.sub === "string" ? payload.sub : "";
  const aud = typeof payload.aud === "string" ? payload.aud : "";
  const iss = typeof payload.iss === "string" ? payload.iss : "";

  if (!sub || exp <= nowSec || iat > nowSec + 300) return null;
  if (aud !== projectId) return null;

  const validIssuers = [
    `https://session.firebase.google.com/${projectId}`,
    `https://securetoken.google.com/${projectId}`,
  ];
  if (!validIssuers.includes(iss)) return null;

  try {
    let certs = await fetchSessionCerts(false);
    let pem = certs[header.kid];
    if (!pem) {
      certs = await fetchSessionCerts(true);
      pem = certs[header.kid];
    }
    if (!pem) return null;

    const cryptoKey = await importPemCertPublicKey(pem, `${header.kid}:${pem.slice(27, 45)}`);
    const signedBytes = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
    const signatureBytes = base64UrlToUint8Array(sigB64);

    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      signatureBytes.buffer as ArrayBuffer,
      signedBytes,
    );
    if (!valid) return null;

    return {
      uid: sub,
      email: typeof payload.email === "string" ? payload.email : null,
      emailVerified: Boolean(payload.email_verified),
      claims: payload,
    };
  } catch {
    return null;
  }
}
