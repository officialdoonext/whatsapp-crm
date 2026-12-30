import { NextResponse } from "next/server";
import { getAdminDb } from "@/lib/firebase/admin";
import {
  executeFirestoreQuery,
  type QueryPayload,
} from "@/lib/firebase/firestore-query";
import { executeFirestoreRpc } from "@/lib/firebase/rpc";
import {
  ACCOUNT_SCOPED_TABLES,
  PARENT_SCOPED_TABLES,
  authorizeClientDbAction,
  type CallerAccess,
} from "@/lib/firebase/rls";
import { getServerSessionUser } from "@/lib/firebase/session";
import { ensureUserProvisioned } from "@/lib/firebase/provision";
import { isAccountRole } from "@/lib/auth/roles";

export const dynamic = "force-dynamic";

const CLIENT_ALLOWED_RPCS = new Set([
  "filter_contacts_by_tags",
  "touch_presence",
]);

const PROTECTED_PROFILE_FIELDS = new Set([
  "id",
  "user_id",
  "account_id",
  "account_role",
  "status",
  "expiry_date",
  "role",
]);

async function resolveCallerAccess(): Promise<CallerAccess | null> {
  const user = await getServerSessionUser();
  if (!user) return null;

  const db = getAdminDb();
  const snap = await db.collection("profiles").doc(user.id).get();
  if (!snap.exists) {
    const provisioned = await ensureUserProvisioned({
      uid: user.id,
      email: user.email || "",
      fullName:
        typeof user.user_metadata?.full_name === "string"
          ? user.user_metadata.full_name
          : null,
    });
    return {
      userId: user.id,
      accountId: provisioned.account_id,
      role: provisioned.account_role,
    };
  }

  const data = snap.data()!;
  if (!data.account_id || !isAccountRole(data.account_role)) return null;
  return {
    userId: user.id,
    accountId: String(data.account_id),
    role: data.account_role,
  };
}

function enforceAccountFilter(
  filters: QueryPayload["filters"],
  column: string,
  value: string,
) {
  const cleaned = filters.filter((f) => !(f.type === "eq" && f.column === column));
  cleaned.push({ type: "eq", column, value });
  return cleaned;
}

export async function POST(req: Request) {
  try {
    const caller = await resolveCallerAccess();
    if (!caller) {
      return NextResponse.json(
        { data: null, error: { message: "Unauthorized", code: "42501" } },
        { status: 401 },
      );
    }

    const body = (await req.json().catch(() => null)) as
      | {
          kind?: "query" | "rpc";
          payload?: QueryPayload;
          fn?: string;
          args?: Record<string, unknown>;
        }
      | null;

    if (!body) {
      return NextResponse.json(
        { data: null, error: { message: "Invalid request body" } },
        { status: 400 },
      );
    }

    // --------------------------------------------------------
    // RPC execution
    // --------------------------------------------------------
    if (body.kind === "rpc") {
      const fn = typeof body.fn === "string" ? body.fn : "";
      if (!CLIENT_ALLOWED_RPCS.has(fn)) {
        return NextResponse.json(
          { data: null, error: { message: `RPC ${fn} is not permitted from client`, code: "42501" } },
          { status: 403 },
        );
      }
      const res = await executeFirestoreRpc(fn, body.args ?? {}, {
        userId: caller.userId,
        accountId: caller.accountId,
      });
      return NextResponse.json(res, { status: res.error ? 400 : 200 });
    }

    // --------------------------------------------------------
    // Query / Mutation execution
    // --------------------------------------------------------
    const payload = body.payload;
    if (!payload || typeof payload.table !== "string" || !payload.action) {
      return NextResponse.json(
        { data: null, error: { message: "Invalid query payload" } },
        { status: 400 },
      );
    }

    const authz = authorizeClientDbAction(caller, payload.table, payload.action);
    if (!authz.allowed) {
      return NextResponse.json(
        { data: null, error: { message: authz.reason || "Forbidden", code: "42501" } },
        { status: 403 },
      );
    }

    const scopedPayload: QueryPayload = {
      ...payload,
      filters: Array.isArray(payload.filters) ? [...payload.filters] : [],
      orders: Array.isArray(payload.orders) ? [...payload.orders] : [],
    };

    if (scopedPayload.table === "profiles") {
      if (scopedPayload.action === "update") {
        scopedPayload.filters = enforceAccountFilter(
          scopedPayload.filters,
          "user_id",
          caller.userId,
        );
        if (scopedPayload.values && typeof scopedPayload.values === "object") {
          const filteredPatch: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(
            scopedPayload.values as Record<string, unknown>,
          )) {
            if (!PROTECTED_PROFILE_FIELDS.has(k)) {
              filteredPatch[k] = v;
            }
          }
          scopedPayload.values = filteredPatch;
        }
      } else {
        // Users can read their own profile OR teammates inside their account
        const queryingSelf = scopedPayload.filters.some(
          (f) => f.type === "eq" && f.column === "user_id" && f.value === caller.userId,
        );
        if (!queryingSelf) {
          scopedPayload.filters = enforceAccountFilter(
            scopedPayload.filters,
            "account_id",
            caller.accountId,
          );
        }
      }
    } else if (scopedPayload.table === "accounts") {
      scopedPayload.filters = enforceAccountFilter(
        scopedPayload.filters,
        "id",
        caller.accountId,
      );
    } else if (ACCOUNT_SCOPED_TABLES.has(scopedPayload.table)) {
      if (scopedPayload.action === "insert" || scopedPayload.action === "upsert") {
        const rows = Array.isArray(scopedPayload.values)
          ? (scopedPayload.values as Record<string, unknown>[])
          : scopedPayload.values
            ? [scopedPayload.values as Record<string, unknown>]
            : [];
        scopedPayload.values = rows.map((r) => ({
          ...r,
          account_id: caller.accountId,
          ...(scopedPayload.table === "member_presence"
            ? { user_id: caller.userId }
            : {}),
        }));
      } else {
        scopedPayload.filters = enforceAccountFilter(
          scopedPayload.filters,
          "account_id",
          caller.accountId,
        );
      }
    } else if (PARENT_SCOPED_TABLES[scopedPayload.table]) {
      const { fk, parentTable } = PARENT_SCOPED_TABLES[scopedPayload.table];
      const db = getAdminDb();

      if (scopedPayload.action === "insert" || scopedPayload.action === "upsert") {
        const rows = Array.isArray(scopedPayload.values)
          ? (scopedPayload.values as Record<string, unknown>[])
          : scopedPayload.values
            ? [scopedPayload.values as Record<string, unknown>]
            : [];
        const parentIds = Array.from(
          new Set(
            rows
              .map((r) => r[fk])
              .filter((v): v is string => typeof v === "string" && v.length > 0),
          ),
        );
        if (parentIds.length === 0) {
          return NextResponse.json(
            { data: null, error: { message: `Missing ${fk}` } },
            { status: 400 },
          );
        }
        const snaps = await Promise.all(
          parentIds.map((pid) => db.collection(parentTable).doc(pid).get()),
        );
        for (const s of snaps) {
          if (!s.exists || s.data()?.account_id !== caller.accountId) {
            return NextResponse.json(
              { data: null, error: { message: "Forbidden parent reference", code: "42501" } },
              { status: 403 },
            );
          }
        }
      } else {
        // Scope reads/updates/deletes to parent records owned by caller's account
        const fkEq = scopedPayload.filters.find(
          (f) => f.type === "eq" && f.column === fk && typeof f.value === "string",
        );
        if (fkEq && typeof fkEq.value === "string") {
          const pSnap = await db.collection(parentTable).doc(fkEq.value).get();
          if (!pSnap.exists || pSnap.data()?.account_id !== caller.accountId) {
            return NextResponse.json(
              { data: [], error: null, count: 0 },
              { status: 200 },
            );
          }
        } else {
          const parentsSnap = await db
            .collection(parentTable)
            .where("account_id", "==", caller.accountId)
            .get();
          const ownedIds = parentsSnap.docs.map((d) => d.id);
          if (ownedIds.length === 0) {
            return NextResponse.json(
              { data: scopedPayload.selectOptions?.head ? null : [], error: null, count: 0 },
              { status: 200 },
            );
          }
          scopedPayload.filters.push({
            type: "in",
            column: fk,
            value: ownedIds,
          });
        }
      }
    }

    const result = await executeFirestoreQuery(scopedPayload);
    return NextResponse.json(result);
  } catch (err) {
    console.error("[POST /api/db] Error:", err);
    return NextResponse.json(
      {
        data: null,
        error: {
          message: err instanceof Error ? err.message : "Database request failed",
        },
      },
      { status: 500 },
    );
  }
}
