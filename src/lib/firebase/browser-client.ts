"use client";

import {
  EmailAuthProvider,
  createUserWithEmailAndPassword,
  onIdTokenChanged,
  reauthenticateWithCredential,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signOut as firebaseSignOut,
  updatePassword,
  updateProfile,
  verifyBeforeUpdateEmail,
  type User as FirebaseUser,
} from "firebase/auth";
import {
  collection,
  onSnapshot,
  query,
  where,
  type QueryConstraint,
} from "firebase/firestore";
import {
  clearSessionCookie,
  getFirebaseAuth,
  getFirebaseDb,
  syncSessionCookie,
} from "./client";
import { FirestoreQueryBuilder } from "./query-builder";
import type {
  DbError,
  QueryResult,
  RealtimeChannelLike,
  RealtimePayload,
} from "./types";

export interface BrowserAuthUser {
  id: string;
  email: string | null;
  email_confirmed_at: string | null;
  created_at?: string | null;
  user_metadata: Record<string, unknown>;
}

function mapFirebaseUser(fbUser: FirebaseUser): BrowserAuthUser {
  return {
    id: fbUser.uid,
    email: fbUser.email,
    email_confirmed_at: fbUser.emailVerified ? new Date().toISOString() : null,
    created_at: fbUser.metadata?.creationTime
      ? new Date(fbUser.metadata.creationTime).toISOString()
      : null,
    user_metadata: {
      full_name: fbUser.displayName ?? null,
      avatar_url: fbUser.photoURL ?? null,
    },
  };
}

async function execClientDb(payload: unknown): Promise<QueryResult<unknown>> {
  try {
    const res = await fetch("/api/db", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "query", payload }),
      credentials: "same-origin",
    });
    const json = (await res.json()) as QueryResult<unknown>;
    if (!res.ok && !json.error) {
      return { data: null, error: { message: `Request failed (${res.status})` } };
    }
    return json;
  } catch (err) {
    return {
      data: null,
      error: { message: err instanceof Error ? err.message : "Network error" },
    };
  }
}

async function execClientRpc(
  fn: string,
  args?: Record<string, unknown>,
): Promise<QueryResult<unknown>> {
  try {
    const res = await fetch("/api/db", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "rpc", fn, args: args ?? {} }),
      credentials: "same-origin",
    });
    const json = (await res.json()) as QueryResult<unknown>;
    if (!res.ok && !json.error) {
      return { data: null, error: { message: `RPC failed (${res.status})` } };
    }
    return json;
  } catch (err) {
    return {
      data: null,
      error: { message: err instanceof Error ? err.message : "Network error" },
    };
  }
}

async function fetchServerSessionUser(): Promise<BrowserAuthUser | null> {
  try {
    const res = await fetch("/api/auth/session", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { user?: BrowserAuthUser | null };
    return data.user ?? null;
  } catch {
    return null;
  }
}

function createFirestoreChannel(): RealtimeChannelLike {
  const listeners: Array<{
    event?: string;
    table?: string;
    filter?: string;
    callback: (payload: RealtimePayload) => void;
  }> = [];
  const unsubs: Array<() => void> = [];

  const ch: RealtimeChannelLike = {
    on(_event, spec, callback) {
      listeners.push({
        event: spec.event,
        table: spec.table,
        filter: spec.filter,
        callback,
      });
      return ch;
    },
    subscribe(cb) {
      const db = getFirebaseDb();
      for (const l of listeners) {
        if (!l.table) continue;
        const constraints: QueryConstraint[] = [];
        if (l.filter) {
          const eqMatch = l.filter.match(/^([^=]+)=eq\.(.+)$/);
          if (eqMatch) {
            constraints.push(where(eqMatch[1], "==", eqMatch[2]));
          }
        }
        let initialized = false;
        try {
          const q = query(collection(db, l.table), ...constraints);
          const unsub = onSnapshot(
            q,
            (snap) => {
              if (!initialized) {
                initialized = true;
                return;
              }
              for (const change of snap.docChanges()) {
                const eventType =
                  change.type === "added"
                    ? "INSERT"
                    : change.type === "modified"
                      ? "UPDATE"
                      : "DELETE";
                if (l.event && l.event !== "*" && l.event !== eventType) {
                  continue;
                }
                const docData = { id: change.doc.id, ...change.doc.data() };
                l.callback({
                  eventType,
                  new: docData,
                  old: eventType === "DELETE" ? { id: change.doc.id } : {},
                });
              }
            },
            () => {
              // Ignore permission errors cleanly when client rules are pending
            },
          );
          unsubs.push(unsub);
        } catch {
          // Ignore snapshot setup failures
        }
      }
      cb?.("SUBSCRIBED");
      return ch;
    },
    unsubscribe() {
      for (const u of unsubs) u();
      unsubs.length = 0;
    },
  };
  return ch;
}

export interface BrowserFirebaseClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: <T = any[]>(table: string) => FirestoreQueryBuilder<T>;
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) => Promise<QueryResult<any>>;
  auth: {
    getUser: () => Promise<{
      data: { user: BrowserAuthUser | null };
      error: DbError | null;
    }>;
    getSession: () => Promise<{
      data: { session: { user: BrowserAuthUser; access_token?: string } | null };
      error: DbError | null;
    }>;
    signInWithPassword: (creds: {
      email: string;
      password: string;
    }) => Promise<{ data: { user: BrowserAuthUser | null }; error: DbError | null }>;
    signUp: (params: {
      email: string;
      password: string;
      options?: { data?: Record<string, unknown>; emailRedirectTo?: string };
    }) => Promise<{
      data: { user: BrowserAuthUser | null; session: { user: BrowserAuthUser } | null };
      error: DbError | null;
    }>;
    signOut: (opts?: { scope?: "local" | "global" }) => Promise<{ error: DbError | null }>;
    updateUser: (attrs: {
      password?: string;
      email?: string;
      data?: Record<string, unknown>;
    }) => Promise<{ data: { user: BrowserAuthUser | null }; error: DbError | null }>;
    reauthenticateWithPassword: (
      email: string,
      currentPassword: string,
    ) => Promise<{ ok: boolean; error?: string }>;
    onAuthStateChange: (
      callback: (
        event: string,
        session: { user: BrowserAuthUser } | null,
      ) => void,
    ) => { data: { subscription: { unsubscribe: () => void } } };
  };
  storage: {
    from: (bucket: string) => {
      upload: (
        path: string,
        file: Buffer | Uint8Array | Blob | File,
        options?: { cacheControl?: string; contentType?: string; upsert?: boolean },
      ) => Promise<{
        data: { path: string; fullPath?: string; publicUrl?: string } | null;
        error: DbError | null;
      }>;
      remove: (paths: string[]) => Promise<{ data: unknown; error: DbError | null }>;
      getPublicUrl: (path: string) => { data: { publicUrl: string } };
    };
  };
  channel: (name: string) => RealtimeChannelLike;
  removeChannel: (channel: RealtimeChannelLike) => Promise<void>;
}

export const createClient = createBrowserFirebaseClient;

let browserClient: BrowserFirebaseClient | undefined;

export function createBrowserFirebaseClient(): BrowserFirebaseClient {
  if (browserClient) return browserClient;

  browserClient = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    from<T = any[]>(table: string) {
      return new FirestoreQueryBuilder<T>(table, execClientDb);
    },
    rpc: execClientRpc,
    auth: {
      async getUser() {
        const auth = getFirebaseAuth();
        if (auth.currentUser) {
          return { data: { user: mapFirebaseUser(auth.currentUser) }, error: null };
        }
        const serverUser = await fetchServerSessionUser();
        return { data: { user: serverUser }, error: null };
      },

      async getSession() {
        const auth = getFirebaseAuth();
        if (auth.currentUser) {
          const token = await auth.currentUser.getIdToken().catch(() => undefined);
          return {
            data: {
              session: {
                user: mapFirebaseUser(auth.currentUser),
                access_token: token,
              },
            },
            error: null,
          };
        }
        const serverUser = await fetchServerSessionUser();
        return {
          data: { session: serverUser ? { user: serverUser } : null },
          error: null,
        };
      },

      async signInWithPassword({ email, password }) {
        try {
          const auth = getFirebaseAuth();
          const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
          const idToken = await cred.user.getIdToken(true);
          const syncRes = await syncSessionCookie(idToken, {
            fullName: cred.user.displayName,
          });
          if (!syncRes.ok) {
            return {
              data: { user: null },
              error: { message: syncRes.error || "Failed to initialize session" },
            };
          }
          return { data: { user: mapFirebaseUser(cred.user) }, error: null };
        } catch (err) {
          const code = (err as { code?: string })?.code;
          let message =
            err instanceof Error ? err.message : "Invalid email or password";
          if (
            code === "auth/invalid-credential" ||
            code === "auth/wrong-password" ||
            code === "auth/user-not-found"
          ) {
            message = "Invalid login credentials";
          } else if (code === "auth/too-many-requests") {
            message = "Too many failed attempts. Please wait a moment and try again.";
          }
          return { data: { user: null }, error: { message, code } };
        }
      },

      async signUp({ email, password, options }) {
        try {
          const auth = getFirebaseAuth();
          const cred = await createUserWithEmailAndPassword(
            auth,
            email.trim(),
            password,
          );
          const fullName =
            typeof options?.data?.full_name === "string"
              ? options.data.full_name
              : undefined;
          if (fullName) {
            await updateProfile(cred.user, { displayName: fullName }).catch(() => {});
          }

          if (options?.emailRedirectTo) {
            await sendEmailVerification(cred.user, {
              url: options.emailRedirectTo,
              handleCodeInApp: false,
            }).catch(() => {});
          }

          const idToken = await cred.user.getIdToken(true);
          const syncRes = await syncSessionCookie(idToken, {
            fullName: fullName ?? null,
          });
          if (!syncRes.ok) {
            return {
              data: { user: null, session: null },
              error: {
                message:
                  syncRes.error ||
                  "Account created in Firebase Auth, but Firestore profile provisioning failed.",
              },
            };
          }

          const mapped = mapFirebaseUser(cred.user);
          return {
            data: { user: mapped, session: { user: mapped } },
            error: null,
          };
        } catch (err) {
          const code = (err as { code?: string })?.code;
          let message =
            err instanceof Error ? err.message : "Failed to create account";
          if (code === "auth/email-already-in-use") {
            message = "An account with this email already exists.";
          } else if (code === "auth/weak-password") {
            message = "Password should be at least 6 characters.";
          }
          return {
            data: { user: null, session: null },
            error: { message, code },
          };
        }
      },

      async signOut(opts) {
        try {
          const auth = getFirebaseAuth();
          if (opts?.scope === "global") {
            await fetch("/api/auth/revoke", {
              method: "POST",
              credentials: "same-origin",
            }).catch(() => {});
          }
          await clearSessionCookie();
          await firebaseSignOut(auth);
          return { error: null };
        } catch (err) {
          return {
            error: {
              message: err instanceof Error ? err.message : "Sign out failed",
            },
          };
        }
      },

      async updateUser(attrs) {
        try {
          const auth = getFirebaseAuth();
          const current = auth.currentUser;
          if (!current) {
            return { data: { user: null }, error: { message: "Not authenticated" } };
          }
          if (attrs.password) {
            await updatePassword(current, attrs.password);
          }
          if (attrs.email && attrs.email !== current.email) {
            await verifyBeforeUpdateEmail(current, attrs.email);
          }
          const fullName =
            typeof attrs.data?.full_name === "string"
              ? attrs.data.full_name
              : undefined;
          if (fullName !== undefined) {
            await updateProfile(current, { displayName: fullName });
          }
          const idToken = await current.getIdToken(true);
          await syncSessionCookie(idToken);
          return { data: { user: mapFirebaseUser(current) }, error: null };
        } catch (err) {
          return {
            data: { user: null },
            error: {
              message:
                err instanceof Error ? err.message : "Failed to update account",
            },
          };
        }
      },

      async reauthenticateWithPassword(email, currentPassword) {
        try {
          const auth = getFirebaseAuth();
          const current = auth.currentUser;
          if (current) {
            const cred = EmailAuthProvider.credential(email, currentPassword);
            await reauthenticateWithCredential(current, cred);
            return { ok: true };
          }
          const cred = await signInWithEmailAndPassword(
            auth,
            email.trim(),
            currentPassword,
          );
          const idToken = await cred.user.getIdToken(true);
          await syncSessionCookie(idToken);
          return { ok: true };
        } catch (err) {
          return {
            ok: false,
            error:
              err instanceof Error ? err.message : "Current password incorrect",
          };
        }
      },

      onAuthStateChange(callback) {
        const auth = getFirebaseAuth();
        const unsubscribe = onIdTokenChanged(auth, async (fbUser) => {
          if (fbUser) {
            const mapped = mapFirebaseUser(fbUser);
            callback("SIGNED_IN", { user: mapped });
          } else {
            const serverUser = await fetchServerSessionUser();
            if (serverUser) {
              callback("SIGNED_IN", { user: serverUser });
            } else {
              callback("SIGNED_OUT", null);
            }
          }
        });
        return { data: { subscription: { unsubscribe } } };
      },
    },

    storage: {
      from(bucket: string) {
        return {
          async upload(path, file, options) {
            try {
              const fd = new FormData();
              fd.append("bucket", bucket);
              fd.append("path", path);
              fd.append("upsert", options?.upsert === false ? "false" : "true");
              if (options?.cacheControl) {
                fd.append("cacheControl", options.cacheControl);
              }
              if (options?.contentType) {
                fd.append("contentType", options.contentType);
              }
              const blob =
                file instanceof Uint8Array
                  ? new Blob([file as unknown as BlobPart], {
                      type: options?.contentType || "application/octet-stream",
                    })
                  : file;
              fd.append("file", blob);

              const res = await fetch("/api/storage/firebase", {
                method: "POST",
                body: fd,
                credentials: "same-origin",
              });
              const json = (await res.json()) as {
                path?: string;
                publicUrl?: string;
                error?: string;
              };
              if (!res.ok) {
                return {
                  data: null,
                  error: { message: json.error || "Storage upload failed" },
                };
              }
              return {
                data: {
                  path: json.path || path,
                  publicUrl: json.publicUrl,
                },
                error: null,
              };
            } catch (err) {
              return {
                data: null,
                error: {
                  message:
                    err instanceof Error ? err.message : "Storage upload failed",
                },
              };
            }
          },
          async remove(paths) {
            try {
              const res = await fetch("/api/storage/firebase", {
                method: "DELETE",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ bucket, paths }),
                credentials: "same-origin",
              });
              const json = await res.json().catch(() => ({}));
              if (!res.ok) {
                return {
                  data: null,
                  error: { message: json.error || "Storage remove failed" },
                };
              }
              return { data: json.data ?? null, error: null };
            } catch (err) {
              return {
                data: null,
                error: {
                  message:
                    err instanceof Error ? err.message : "Storage remove failed",
                },
              };
            }
          },
          getPublicUrl(path: string) {
            return {
              data: {
                publicUrl: `/api/storage/firebase?bucket=${encodeURIComponent(
                  bucket,
                )}&path=${encodeURIComponent(path)}`,
              },
            };
          },
        };
      },
    },

    channel: () => createFirestoreChannel(),
    removeChannel: async (channel) => {
      channel.unsubscribe?.();
    },
  };

  return browserClient;
}
