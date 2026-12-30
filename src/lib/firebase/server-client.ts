import { getAdminAuth } from "./admin";
import { executeFirestoreQuery } from "./firestore-query";
import { executeFirestoreRpc } from "./rpc";
import { FirestoreQueryBuilder } from "./query-builder";
import { getServerSessionUser, type ServerAuthUser } from "./session";
import {
  getFirebaseObjectPublicUrl,
  removeFromFirebaseStorage,
  uploadToFirebaseStorage,
} from "./storage";
import type { DbError, QueryResult } from "./types";

export interface AppAdminAuthNamespace {
  updateUserById: (
    uid: string,
    attrs: { password?: string; email?: string; displayName?: string },
  ) => Promise<{ data: { user: unknown }; error: DbError | null }>;
  deleteUser: (uid: string) => Promise<{ data: null; error: DbError | null }>;
  listUsers: (opts?: { perPage?: number }) => Promise<{
    data: { users: Array<{ id: string; email?: string }> };
    error: DbError | null;
  }>;
  getUserByEmail: (email: string) => Promise<{
    data: { user: { id: string; email?: string } | null };
    error: DbError | null;
  }>;
}

export interface AppDbClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: <T = any[]>(table: string) => FirestoreQueryBuilder<T>;
  rpc: (
    fn: string,
    args?: Record<string, unknown>,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ) => Promise<QueryResult<any>>;
  auth: {
    getUser: () => Promise<{
      data: { user: ServerAuthUser | null };
      error: DbError | null;
    }>;
    getSession: () => Promise<{
      data: { session: { user: ServerAuthUser; access_token?: string } | null };
      error: DbError | null;
    }>;
    exchangeCodeForSession?: (
      code: string,
    ) => Promise<{ data: unknown; error: DbError | null }>;
    verifyOtp?: (
      params: unknown,
    ) => Promise<{ data: unknown; error: DbError | null }>;
    updateUser: (attrs: {
      password?: string;
      email?: string;
      data?: Record<string, unknown>;
    }) => Promise<{ data: { user: ServerAuthUser | null }; error: DbError | null }>;
    admin?: AppAdminAuthNamespace;
  };
  storage: {
    from: (bucket: string) => {
      upload: (
        path: string,
        body: Buffer | Uint8Array | Blob | File,
        options?: { cacheControl?: string; contentType?: string; upsert?: boolean },
      ) => Promise<{
        data: { path: string; fullPath?: string; publicUrl?: string } | null;
        error: DbError | null;
      }>;
      remove: (paths: string[]) => Promise<{ data: unknown; error: DbError | null }>;
      getPublicUrl: (path: string) => { data: { publicUrl: string } };
      download?: (path: string) => Promise<{ data: Blob | null; error: DbError | null }>;
    };
  };
}

export interface AdminDbClient extends Omit<AppDbClient, "auth"> {
  auth: AppDbClient["auth"] & { admin: AppAdminAuthNamespace };
}

function createStorageBucketHandle(bucket: string) {
  return {
    async upload(
      path: string,
      body: Buffer | Uint8Array | Blob | File,
      options?: { cacheControl?: string; contentType?: string; upsert?: boolean },
    ) {
      let bytes: Buffer;
      if (Buffer.isBuffer(body)) {
        bytes = body;
      } else if (body instanceof Uint8Array) {
        bytes = Buffer.from(body);
      } else {
        bytes = Buffer.from(await body.arrayBuffer());
      }
      return uploadToFirebaseStorage(bucket, path, bytes, options);
    },
    async remove(paths: string[]) {
      return removeFromFirebaseStorage(bucket, paths);
    },
    getPublicUrl(path: string) {
      // Synchronous signature compatibility: point directly to stable download endpoint
      // which resolves or streams from Firebase Storage without requiring async metadata lookup.
      const base =
        process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/+$/, "") || "";
      return {
        data: {
          publicUrl: `${base}/api/storage/firebase?bucket=${encodeURIComponent(
            bucket,
          )}&path=${encodeURIComponent(path)}`,
        },
      };
    },
    async download(path: string) {
      try {
        const url = await getFirebaseObjectPublicUrl(bucket, path);
        const res = await fetch(url);
        if (!res.ok) {
          return { data: null, error: { message: `Download failed (${res.status})` } };
        }
        return { data: await res.blob(), error: null };
      } catch (err) {
        return {
          data: null,
          error: {
            message: err instanceof Error ? err.message : "Download failed",
          },
        };
      }
    },
  };
}

function buildAdminNamespace() {
  return {
    async updateUserById(
      uid: string,
      attrs: { password?: string; email?: string; displayName?: string },
    ) {
      try {
        const userRecord = await getAdminAuth().updateUser(uid, {
          ...(attrs.password ? { password: attrs.password } : {}),
          ...(attrs.email ? { email: attrs.email } : {}),
          ...(attrs.displayName ? { displayName: attrs.displayName } : {}),
        });
        return { data: { user: { id: userRecord.uid, email: userRecord.email } }, error: null };
      } catch (err) {
        return {
          data: { user: null },
          error: { message: err instanceof Error ? err.message : "Update user failed" },
        };
      }
    },
    async deleteUser(uid: string) {
      try {
        await getAdminAuth().deleteUser(uid);
        return { data: null, error: null };
      } catch (err) {
        return {
          data: null,
          error: { message: err instanceof Error ? err.message : "Delete user failed" },
        };
      }
    },
    async listUsers(opts?: { perPage?: number }) {
      try {
        const res = await getAdminAuth().listUsers(opts?.perPage || 1000);
        return {
          data: {
            users: res.users.map((u) => ({ id: u.uid, email: u.email })),
          },
          error: null,
        };
      } catch (err) {
        return {
          data: { users: [] },
          error: { message: err instanceof Error ? err.message : "List users failed" },
        };
      }
    },
    async getUserByEmail(email: string) {
      try {
        const u = await getAdminAuth().getUserByEmail(email);
        return { data: { user: { id: u.uid, email: u.email } }, error: null };
      } catch {
        return { data: { user: null }, error: null };
      }
    },
  };
}

/**
 * Create a server-side client scoped to the currently authenticated Next.js
 * session cookie (`wacrm_session`). Reads cookies on demand.
 */
export async function createServerClient(): Promise<AppDbClient> {
  let cachedUser: ServerAuthUser | null | undefined;
  let cachedAccountId: string | null | undefined;

  async function resolveSession() {
    if (cachedUser === undefined) {
      cachedUser = await getServerSessionUser();
    }
    if (cachedUser && cachedAccountId === undefined) {
      const res = await executeFirestoreQuery({
        table: "profiles",
        action: "select",
        filters: [{ type: "eq", column: "user_id", value: cachedUser.id }],
        orders: [],
        singleMode: "maybeSingle",
      });
      const prof = res.data as Record<string, unknown> | null;
      cachedAccountId = prof?.account_id ? String(prof.account_id) : null;
    }
    return { user: cachedUser, accountId: cachedAccountId ?? null };
  }

  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    from<T = any[]>(table: string) {
      return new FirestoreQueryBuilder<T>(table, (payload) =>
        executeFirestoreQuery(payload),
      );
    },
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      const { user, accountId } = await resolveSession();
      return executeFirestoreRpc(fn, args, {
        userId: user?.id ?? null,
        accountId,
      });
    },
    auth: {
      async getUser() {
        const { user } = await resolveSession();
        return { data: { user }, error: null };
      },
      async getSession() {
        const { user } = await resolveSession();
        return { data: { session: user ? { user } : null }, error: null };
      },
      async updateUser(attrs) {
        const { user } = await resolveSession();
        if (!user) {
          return { data: { user: null }, error: { message: "Unauthorized" } };
        }
        try {
          const updated = await getAdminAuth().updateUser(user.id, {
            ...(attrs.password ? { password: attrs.password } : {}),
            ...(attrs.email ? { email: attrs.email } : {}),
          });
          return {
            data: {
              user: {
                ...user,
                email: updated.email ?? user.email,
              },
            },
            error: null,
          };
        } catch (err) {
          return {
            data: { user: null },
            error: { message: err instanceof Error ? err.message : "Update failed" },
          };
        }
      },
      async exchangeCodeForSession() {
        return { data: null, error: null };
      },
      async verifyOtp() {
        return { data: null, error: null };
      },
      admin: buildAdminNamespace(),
    },
    storage: {
      from: createStorageBucketHandle,
    },
  };
}

export const createClient = createServerClient;

let _adminSingleton: AdminDbClient | null = null;

/**
 * Create/return the shared Firebase Admin client (bypasses user-session scope,
 * for webhooks, cron jobs, automation/flow engines, and public API routes).
 */
export function createAdminClient(): AdminDbClient {
  if (_adminSingleton) return _adminSingleton;

  _adminSingleton = {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    from<T = any[]>(table: string) {
      return new FirestoreQueryBuilder<T>(table, (payload) =>
        executeFirestoreQuery(payload),
      );
    },
    async rpc(fn: string, args: Record<string, unknown> = {}) {
      return executeFirestoreRpc(fn, args, {});
    },
    auth: {
      async getUser() {
        return { data: { user: null }, error: null };
      },
      async getSession() {
        return { data: { session: null }, error: null };
      },
      async updateUser() {
        return { data: { user: null }, error: { message: "Not a user session" } };
      },
      admin: buildAdminNamespace(),
    },
    storage: {
      from: createStorageBucketHandle,
    },
  };

  return _adminSingleton;
}
