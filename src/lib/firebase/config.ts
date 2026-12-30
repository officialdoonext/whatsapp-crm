// ============================================================
// Firebase configuration for WACRM (Database, Auth, Storage)
//
// Targets the CRM project (`menext-c78e1`). Note that mobile FCM push
// notifications (`src/lib/notifications/push-service.ts`) remain separate
// on `FIREBASE_PROJECT_ID` / `FIREBASE_SERVICE_ACCOUNT` so existing mobile
// push credentials (`menext-app-4c541`) stay unaffected.
// ============================================================

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId: string;
  appId: string;
  measurementId?: string;
}

export const DEFAULT_FIREBASE_PROJECT_ID = "menext-c78e1";

export function getFirebaseWebConfig(): FirebaseWebConfig {
  return {
    apiKey:
      process.env.NEXT_PUBLIC_FIREBASE_API_KEY ||
      "AIzaSyDrlRRz6L2bWDuu0Z0UmqGjnhjwf5_vGZk",
    authDomain:
      process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ||
      "menext-c78e1.firebaseapp.com",
    projectId:
      process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
      DEFAULT_FIREBASE_PROJECT_ID,
    storageBucket:
      process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET ||
      "menext-c78e1.firebasestorage.app",
    messagingSenderId:
      process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID || "60630777395",
    appId:
      process.env.NEXT_PUBLIC_FIREBASE_APP_ID ||
      "1:60630777395:web:b298ae5be50ec699b12d46",
    measurementId:
      process.env.NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID || "G-K0F4EMQJV9",
  };
}

export const SESSION_COOKIE_NAME = "wacrm_session";
export const ACCESS_CACHE_COOKIE_NAME = "wacrm_access_cache";
