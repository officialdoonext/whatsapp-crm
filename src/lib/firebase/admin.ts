// ============================================================
// Server-side Firebase Admin SDK initialization for WACRM DB/Auth/Storage.
//
// Uses a dedicated named Admin App (`wacrm-db`) configured for `menext-c78e1`
// so it stays completely independent from the FCM push app (`menext-app-4c541`)
// used in `src/lib/notifications/push-service.ts`.
// ============================================================

import fs from "node:fs";
import path from "node:path";
import { cert, getApps, initializeApp, type App, type ServiceAccount } from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { getStorage, type Storage } from "firebase-admin/storage";
import { getFirebaseWebConfig } from "./config";

const ADMIN_APP_NAME = "wacrm-db";

let _adminApp: App | null = null;
let _firestoreConfigured = false;

interface ParsedServiceAccount {
  projectId: string;
  clientEmail: string;
  privateKey: string;
}

function tryParseServiceAccountJson(raw: string): ParsedServiceAccount | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let jsonText = trimmed;
  if (!trimmed.startsWith("{")) {
    // Only resolve local file paths if explicitly provided (ignored by Turbopack bundle tracer)
    try {
      const resolved = path.isAbsolute(trimmed)
        ? trimmed
        : path.join(/*turbopackIgnore: true*/ process.cwd(), trimmed);
      if (fs.existsSync(/*turbopackIgnore: true*/ resolved)) {
        jsonText = fs.readFileSync(/*turbopackIgnore: true*/ resolved, "utf8");
      } else {
        return null;
      }
    } catch {
      return null;
    }
  }

  try {
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    const projectId = String(parsed.project_id || parsed.projectId || "");
    const clientEmail = String(parsed.client_email || parsed.clientEmail || "");
    let privateKey = String(parsed.private_key || parsed.privateKey || "");
    if (privateKey.includes("\\n")) {
      privateKey = privateKey.replace(/\\n/g, "\n");
    }
    if (projectId && clientEmail && privateKey) {
      return { projectId, clientEmail, privateKey };
    }
  } catch {
    return null;
  }
  return null;
}

function resolveDbCredentials(): ParsedServiceAccount {
  const webCfg = getFirebaseWebConfig();
  const targetProjectId =
    process.env.FIREBASE_DB_PROJECT_ID || webCfg.projectId;

  // 1. Dedicated DB service account JSON (string or file path)
  const dedicatedRaw =
    process.env.FIREBASE_DB_SERVICE_ACCOUNT ||
    process.env.FIREBASE_ADMIN_SERVICE_ACCOUNT;
  if (dedicatedRaw) {
    const parsed = tryParseServiceAccountJson(dedicatedRaw);
    if (parsed) return parsed;
  }

  // 2. Dedicated individual env vars
  const dbEmail =
    process.env.FIREBASE_DB_CLIENT_EMAIL || process.env.FIREBASE_ADMIN_CLIENT_EMAIL;
  let dbKey =
    process.env.FIREBASE_DB_PRIVATE_KEY || process.env.FIREBASE_ADMIN_PRIVATE_KEY;
  if (dbEmail && dbKey) {
    if (dbKey.includes("\\n")) {
      dbKey = dbKey.replace(/\\n/g, "\n");
    }
    return {
      projectId: targetProjectId,
      clientEmail: dbEmail,
      privateKey: dbKey,
    };
  }

  // 3. Shared FIREBASE_SERVICE_ACCOUNT / GOOGLE_APPLICATION_CREDENTIALS_JSON
  // ONLY if its project_id matches the CRM project (never cross-connect to
  // a separate FCM-only project like menext-app-4c541).
  const sharedRaw =
    process.env.FIREBASE_SERVICE_ACCOUNT ||
    process.env.FIREBASE_SERVICE_ACCOUNT_KEY ||
    process.env.GOOGLE_APPLICATION_CREDENTIALS_JSON;
  if (sharedRaw) {
    const parsed = tryParseServiceAccountJson(sharedRaw);
    if (parsed && parsed.projectId === targetProjectId) {
      return parsed;
    }
  }

  throw new Error(
    `Firebase Admin credentials for project "${targetProjectId}" are missing. ` +
      `Set FIREBASE_DB_SERVICE_ACCOUNT (Service Account JSON) or ` +
      `FIREBASE_DB_CLIENT_EMAIL + FIREBASE_DB_PRIVATE_KEY in .env.local.`,
  );
}

export function isFirebaseAdminConfigured(): boolean {
  try {
    resolveDbCredentials();
    return true;
  } catch {
    return false;
  }
}

export function getAdminApp(): App {
  if (_adminApp) return _adminApp;

  const existing = getApps().find((a) => a.name === ADMIN_APP_NAME);
  if (existing) {
    _adminApp = existing;
    return _adminApp;
  }

  const webCfg = getFirebaseWebConfig();
  const creds = resolveDbCredentials();

  const serviceAccount: ServiceAccount = {
    projectId: creds.projectId,
    clientEmail: creds.clientEmail,
    privateKey: creds.privateKey,
  };

  _adminApp = initializeApp(
    {
      credential: cert(serviceAccount),
      projectId: creds.projectId,
      storageBucket: webCfg.storageBucket,
    },
    ADMIN_APP_NAME,
  );
  return _adminApp;
}

export function getAdminAuth(): Auth {
  return getAuth(getAdminApp());
}

export function getAdminDb(): Firestore {
  const db = getFirestore(getAdminApp());
  if (!_firestoreConfigured) {
    try {
      db.settings({ ignoreUndefinedProperties: true });
    } catch {
      // Firestore settings may already be frozen across hot reloads
    }
    _firestoreConfigured = true;
  }
  return db;
}

export function getAdminStorage(): Storage {
  return getStorage(getAdminApp());
}

export function getAdminStorageBucketName(): string {
  return getFirebaseWebConfig().storageBucket;
}
