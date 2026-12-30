import crypto from "node:crypto";
import type { DocumentData, Query, CollectionReference } from "firebase-admin/firestore";
import { getAdminDb } from "./admin";
import type { DbError, QueryResult } from "./types";
import { normalizePhone } from "@/lib/whatsapp/phone-utils";

export interface FilterClause {
  type:
    | "eq"
    | "neq"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "like"
    | "ilike"
    | "is"
    | "in"
    | "contains"
    | "not"
    | "or";
  column?: string;
  op?: string;
  value?: unknown;
  expr?: string;
}

export interface OrderClause {
  column: string;
  ascending: boolean;
  nullsFirst?: boolean;
}

export interface SelectSpec {
  raw: string;
  columns: string[] | null;
  joins: JoinSpec[];
  count?: "exact" | "planned" | "estimated" | null;
  head?: boolean;
}

export interface JoinSpec {
  alias: string;
  table: string;
  columns: string[] | null;
  joins?: JoinSpec[];
  fkHint?: string;
}

export interface QueryPayload {
  table: string;
  action: "select" | "insert" | "update" | "upsert" | "delete";
  select?: string;
  selectOptions?: { count?: "exact" | "planned" | "estimated"; head?: boolean };
  filters: FilterClause[];
  orders: OrderClause[];
  limit?: number;
  range?: { from: number; to: number } | null;
  singleMode?: "single" | "maybeSingle" | null;
  values?: unknown;
  mutationOptions?: { onConflict?: string; ignoreDuplicates?: boolean };
}

function dbError(message: string, code?: string): DbError {
  return code ? { message, code } : { message };
}

/**
 * Recursively convert Firestore Timestamps into ISO-8601 strings so server &
 * client receive identical JSON payloads as PostgreSQL `timestamptz`.
 */
export function normalizeDocData(id: string, raw: DocumentData | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (raw) {
    for (const [k, v] of Object.entries(raw)) {
      out[k] = normalizeValue(v);
    }
  }
  out.id = out.id || id;
  return out;
}

function normalizeValue(v: unknown): unknown {
  if (v === null || v === undefined) return v ?? null;
  if (typeof v === "object") {
    const maybeTs = v as { toDate?: () => Date; _seconds?: number };
    if (typeof maybeTs.toDate === "function") {
      return maybeTs.toDate().toISOString();
    }
    if (Array.isArray(v)) {
      return v.map((item) => normalizeValue(item));
    }
    const obj: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (val !== undefined) {
        obj[k] = normalizeValue(val);
      }
    }
    return obj;
  }
  return v;
}

function sanitizeWriteObject(input: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

/** Generate a deterministic UUIDv4-formatted id from a composite key. */
function deterministicUuid(seed: string): string {
  const hex = crypto.createHash("sha256").update(seed).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `4${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
}

/** Split a top-level comma-separated PostgREST select list preserving parentheses. */
function splitTopLevelCommas(input: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (ch === "," && depth === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

export function parseSelect(
  raw = "*",
  options?: { count?: "exact" | "planned" | "estimated"; head?: boolean },
): SelectSpec {
  const trimmed = (raw || "*").trim();
  const tokens = splitTopLevelCommas(trimmed);
  const columns: string[] = [];
  const joins: JoinSpec[] = [];
  let includeAll = false;

  for (const token of tokens) {
    if (token === "*") {
      includeAll = true;
      continue;
    }
    const parenIdx = token.indexOf("(");
    if (parenIdx !== -1 && token.endsWith(")")) {
      const headPart = token.slice(0, parenIdx).trim();
      const inner = token.slice(parenIdx + 1, -1).trim();
      let alias = headPart;
      let target = headPart;
      const colonIdx = headPart.indexOf(":");
      if (colonIdx !== -1) {
        alias = headPart.slice(0, colonIdx).trim();
        target = headPart.slice(colonIdx + 1).trim();
      }
      let fkHint: string | undefined;
      const bangIdx = target.indexOf("!");
      if (bangIdx !== -1) {
        fkHint = target.slice(bangIdx + 1).trim();
        target = target.slice(0, bangIdx).trim();
      }
      // Strip `.inner` suffix if someone wrote `!inner`
      const nested = inner === "*" ? null : parseSelect(inner);
      const innerCols = nested ? nested.columns : null;
      const innerJoins = nested ? nested.joins : [];
      joins.push({
        alias,
        table: target,
        columns: innerCols,
        joins: innerJoins,
        fkHint,
      });
    } else {
      columns.push(token);
    }
  }

  return {
    raw: trimmed,
    columns: includeAll || columns.length === 0 ? null : columns,
    joins,
    count: options?.count ?? null,
    head: options?.head ?? false,
  };
}

function getNestedValue(row: Record<string, unknown>, path: string): unknown {
  const parts = path.split(/->|>>|\./);
  let cur: unknown = row;
  for (const p of parts) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[p.replace(/^['"]|['"]$/g, "")];
  }
  return cur;
}

function likeToRegExp(pattern: string, caseInsensitive: boolean): RegExp {
  const escaped = String(pattern)
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/%/g, ".*")
    .replace(/_/g, ".");
  return new RegExp(`^${escaped}$`, caseInsensitive ? "is" : "s");
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean") return Number(a) - Number(b);
  return String(a).localeCompare(String(b));
}

function parseOrExpression(expr: string): string[] {
  return splitTopLevelCommas(expr.trim());
}

function matchesSingleFilterTerm(row: Record<string, unknown>, term: string): boolean {
  const trimmed = term.trim();
  if (trimmed.startsWith("and(") && trimmed.endsWith(")")) {
    const inner = trimmed.slice(4, -1);
    const subTerms = splitTopLevelCommas(inner);
    return subTerms.every((t) => matchesSingleFilterTerm(row, t));
  }
  if (trimmed.startsWith("or(") && trimmed.endsWith(")")) {
    const inner = trimmed.slice(3, -1);
    const subTerms = splitTopLevelCommas(inner);
    return subTerms.some((t) => matchesSingleFilterTerm(row, t));
  }

  const firstDot = trimmed.indexOf(".");
  if (firstDot === -1) return true;
  const col = trimmed.slice(0, firstDot);
  const rest = trimmed.slice(firstDot + 1);
  const secondDot = rest.indexOf(".");
  if (secondDot === -1) return true;
  const op = rest.slice(0, secondDot);
  const rawVal = rest.slice(secondDot + 1);
  const val = getNestedValue(row, col);

  switch (op) {
    case "eq":
      if (rawVal === "true") return val === true;
      if (rawVal === "false") return val === false;
      return String(val ?? "") === rawVal;
    case "neq":
      return String(val ?? "") !== rawVal;
    case "gt":
      return val !== null && val !== undefined && compareValues(val, rawVal) > 0;
    case "gte":
      return val !== null && val !== undefined && compareValues(val, rawVal) >= 0;
    case "lt":
      return val !== null && val !== undefined && compareValues(val, rawVal) < 0;
    case "lte":
      return val !== null && val !== undefined && compareValues(val, rawVal) <= 0;
    case "is":
      if (rawVal === "null") return val === null || val === undefined;
      if (rawVal === "true") return val === true;
      if (rawVal === "false") return val === false;
      return false;
    case "like":
      return val !== null && val !== undefined && likeToRegExp(rawVal, false).test(String(val));
    case "ilike":
      return val !== null && val !== undefined && likeToRegExp(rawVal, true).test(String(val));
    case "in": {
      const inner = rawVal.replace(/^\(/, "").replace(/\)$/, "");
      const items = splitTopLevelCommas(inner).map((s) =>
        s.replace(/^"(.*)"$/, "$1"),
      );
      return items.includes(String(val));
    }
    default:
      return true;
  }
}

export function matchesFilters(
  row: Record<string, unknown>,
  filters: FilterClause[],
): boolean {
  for (const f of filters) {
    if (f.type === "or" && f.expr) {
      const branches = parseOrExpression(f.expr);
      if (!branches.some((b) => matchesSingleFilterTerm(row, b))) return false;
      continue;
    }

    const col = f.column || "";
    const rowVal = getNestedValue(row, col);

    switch (f.type) {
      case "eq":
        if (rowVal !== f.value) return false;
        break;
      case "neq":
        if (rowVal === f.value) return false;
        break;
      case "gt":
        if (rowVal === null || rowVal === undefined || compareValues(rowVal, f.value) <= 0)
          return false;
        break;
      case "gte":
        if (rowVal === null || rowVal === undefined || compareValues(rowVal, f.value) < 0)
          return false;
        break;
      case "lt":
        if (rowVal === null || rowVal === undefined || compareValues(rowVal, f.value) >= 0)
          return false;
        break;
      case "lte":
        if (rowVal === null || rowVal === undefined || compareValues(rowVal, f.value) > 0)
          return false;
        break;
      case "like":
        if (
          rowVal === null ||
          rowVal === undefined ||
          !likeToRegExp(String(f.value ?? ""), false).test(String(rowVal))
        )
          return false;
        break;
      case "ilike":
        if (
          rowVal === null ||
          rowVal === undefined ||
          !likeToRegExp(String(f.value ?? ""), true).test(String(rowVal))
        )
          return false;
        break;
      case "is":
        if (f.value === null) {
          if (rowVal !== null && rowVal !== undefined) return false;
        } else if (rowVal !== f.value) {
          return false;
        }
        break;
      case "in": {
        const list = Array.isArray(f.value) ? f.value : [];
        if (!list.includes(rowVal)) return false;
        break;
      }
      case "contains": {
        if (Array.isArray(rowVal) && Array.isArray(f.value)) {
          if (!f.value.every((v) => rowVal.includes(v))) return false;
        } else if (
          rowVal &&
          typeof rowVal === "object" &&
          f.value &&
          typeof f.value === "object"
        ) {
          for (const [k, v] of Object.entries(f.value as Record<string, unknown>)) {
            if ((rowVal as Record<string, unknown>)[k] !== v) return false;
          }
        } else {
          return false;
        }
        break;
      }
      case "not": {
        const op = f.op || "eq";
        if (op === "is" && f.value === null) {
          if (rowVal === null || rowVal === undefined) return false;
        } else if (op === "eq") {
          if (rowVal === f.value) return false;
        } else if (op === "in") {
          const list = Array.isArray(f.value)
            ? f.value
            : typeof f.value === "string"
              ? f.value
                  .replace(/^\(|\)$/g, "")
                  .split(",")
                  .map((s) => s.trim().replace(/^"|"$/g, ""))
              : [];
          if (list.includes(rowVal)) return false;
        }
        break;
      }
    }
  }
  return true;
}

function projectColumns(
  row: Record<string, unknown>,
  columns: string[] | null,
  joinAliases: string[],
): Record<string, unknown> {
  if (!columns) return row;
  const out: Record<string, unknown> = {};
  for (const col of columns) {
    out[col] = row[col] ?? null;
  }
  for (const alias of joinAliases) {
    if (alias in row) out[alias] = row[alias];
  }
  return out;
}

// Foreign-key inference map for embedded PostgREST selects.
const BELONGS_TO_FK: Record<string, Record<string, string>> = {
  conversations: {
    contacts: "contact_id",
    profiles: "assigned_agent_id",
    accounts: "account_id",
  },
  deals: {
    contacts: "contact_id",
    pipeline_stages: "stage_id",
    pipelines: "pipeline_id",
    profiles: "assigned_to",
  },
  contact_tags: {
    tags: "tag_id",
    contacts: "contact_id",
  },
  contact_custom_values: {
    custom_fields: "custom_field_id",
    contacts: "contact_id",
  },
  broadcast_recipients: {
    contacts: "contact_id",
    broadcasts: "broadcast_id",
  },
  automation_logs: {
    automations: "automation_id",
    contacts: "contact_id",
  },
  flow_runs: {
    flows: "flow_id",
    contacts: "contact_id",
    conversations: "conversation_id",
  },
  messages: {
    conversations: "conversation_id",
  },
  commerce_products: {
    commerce_categories: "category_id",
    commerce_product_types: "product_type_id",
  },
  commerce_orders: {
    contacts: "contact_id",
    conversations: "conversation_id",
  },
  store_products: {
    commerce_categories: "category_id",
  },
};

const HAS_MANY_FK: Record<string, Record<string, string>> = {
  flows: { flow_nodes: "flow_id" },
  automations: { automation_steps: "automation_id" },
  broadcasts: { broadcast_recipients: "broadcast_id" },
  pipelines: { pipeline_stages: "pipeline_id" },
  commerce_products: { commerce_variants: "product_id" },
  flow_runs: { flow_run_events: "flow_run_id" },
  messages: { message_reactions: "message_id" },
  contacts: { contact_tags: "contact_id" },
};

async function fetchByIds(
  table: string,
  ids: string[],
): Promise<Map<string, Record<string, unknown>>> {
  const db = getAdminDb();
  const map = new Map<string, Record<string, unknown>>();
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return map;

  // Firestore doc lookup in parallel chunks
  const snaps = await Promise.all(
    unique.map((id) => db.collection(table).doc(id).get()),
  );
  for (const snap of snaps) {
    if (snap.exists) {
      map.set(snap.id, normalizeDocData(snap.id, snap.data()));
    }
  }
  return map;
}

async function hydrateJoins(
  baseTable: string,
  rows: Record<string, unknown>[],
  joins: JoinSpec[],
): Promise<void> {
  if (rows.length === 0 || joins.length === 0) return;
  const db = getAdminDb();

  await Promise.all(
    joins.map(async (join) => {
      const nestedJoins = join.joins ?? [];
      const nestedAliases = nestedJoins.map((j) => j.alias);

      // Check one-to-many first
      const childFk = HAS_MANY_FK[baseTable]?.[join.table];
      if (childFk) {
        const parentIds = rows.map((r) => String(r.id)).filter(Boolean);
        const byParent = new Map<string, Record<string, unknown>[]>();
        const allChildren: Record<string, unknown>[] = [];
        for (let i = 0; i < parentIds.length; i += 30) {
          const chunk = parentIds.slice(i, i + 30);
          const snap = await db
            .collection(join.table)
            .where(childFk, "in", chunk)
            .get();
          for (const d of snap.docs) {
            const norm = normalizeDocData(d.id, d.data());
            const pid = String(norm[childFk] ?? "");
            const arr = byParent.get(pid) ?? [];
            arr.push(norm);
            byParent.set(pid, arr);
            allChildren.push(norm);
          }
        }
        if (nestedJoins.length > 0 && allChildren.length > 0) {
          await hydrateJoins(join.table, allChildren, nestedJoins);
        }
        for (const r of rows) {
          const rawChildren = byParent.get(String(r.id)) ?? [];
          r[join.alias] = join.columns
            ? rawChildren.map((c) => projectColumns(c, join.columns, nestedAliases))
            : rawChildren;
        }
        return;
      }

      // Belongs-to lookup
      let fkCol = BELONGS_TO_FK[baseTable]?.[join.table];
      if (join.fkHint) {
        if (join.fkHint.includes("assigned_to")) fkCol = "assigned_to";
        else if (join.fkHint.includes("assigned_agent")) fkCol = "assigned_agent_id";
      }
      if (!fkCol) {
        const singular = join.table.replace(/ies$/, "y").replace(/s$/, "");
        fkCol = `${singular}_id`;
      }

      const ids = rows
        .map((r) => r[fkCol])
        .filter((v): v is string => typeof v === "string" && v.length > 0);
      const map = await fetchByIds(join.table, ids);
      if (nestedJoins.length > 0 && map.size > 0) {
        await hydrateJoins(join.table, Array.from(map.values()), nestedJoins);
      }
      for (const r of rows) {
        const fkVal = r[fkCol];
        const target = typeof fkVal === "string" ? map.get(fkVal) ?? null : null;
        r[join.alias] =
          target && join.columns
            ? projectColumns(target, join.columns, nestedAliases)
            : target
              ? { ...target }
              : null;
      }
    }),
  );
}

/**
 * Execute the optimal Firestore read path given the filters. Direct `id == X`
 * resolves in O(1); simple single equality `eq` (like `account_id`, `user_id`,
 * `conversation_id`, etc.) pushes straight down to Firestore with zero composite
 * indexes required.
 */
async function fetchCandidateDocs(
  table: string,
  filters: FilterClause[],
): Promise<Record<string, unknown>[]> {
  const db = getAdminDb();
  const colRef = db.collection(table);

  // O(1) direct document lookup by `id` (or `user_id` on `profiles`)
  const idEq = filters.find((f) => f.type === "eq" && f.column === "id");
  if (idEq && typeof idEq.value === "string" && idEq.value) {
    const snap = await colRef.doc(idEq.value).get();
    if (!snap.exists) return [];
    const doc = normalizeDocData(snap.id, snap.data());
    return matchesFilters(doc, filters) ? [doc] : [];
  }

  // Push down up to 1-2 simple equality filters to reduce read volume
  // Wait: pick the most selective equality filter to keep index requirements minimal!
  const PRIORITY_EQ_COLS = [
    "conversation_id",
    "broadcast_id",
    "flow_id",
    "automation_id",
    "pipeline_id",
    "contact_id",
    "user_id",
    "token_hash",
    "key_hash",
    "whatsapp_message_id",
    "phone_number_id",
    "business_account_id",
    "verify_token",
    "wa_user_id",
    "phone_normalized",
    "slug",
    "account_id",
  ];

  let chosenEq: FilterClause | undefined;
  for (const col of PRIORITY_EQ_COLS) {
    chosenEq = filters.find((f) => f.type === "eq" && f.column === col);
    if (chosenEq) break;
  }
  if (!chosenEq) {
    chosenEq = filters.find(
      (f) =>
        f.type === "eq" &&
        f.column &&
        !f.column.includes("->") &&
        f.value !== undefined,
    );
  }

  if (chosenEq && chosenEq.column && chosenEq.value !== undefined) {
    const snap = await colRef
      .where(chosenEq.column, "==", chosenEq.value)
      .get();
    return snap.docs
      .map((d) => normalizeDocData(d.id, d.data()))
      .filter((row) => matchesFilters(row, filters));
  }

  // Push down `.in()` filter on `id` or `account_id` / `contact_id` if present
  const inFilter = filters.find(
    (f) =>
      f.type === "in" &&
      f.column &&
      Array.isArray(f.value) &&
      f.value.length > 0,
  );
  if (inFilter && inFilter.column && Array.isArray(inFilter.value)) {
    const vals = inFilter.value;
    if (inFilter.column === "id") {
      const snaps = await Promise.all(
        vals.map((v) => colRef.doc(String(v)).get()),
      );
      return snaps
        .filter((s) => s.exists)
        .map((s) => normalizeDocData(s.id, s.data()))
        .filter((row) => matchesFilters(row, filters));
    }

    const out: Record<string, unknown>[] = [];
    for (let i = 0; i < vals.length; i += 30) {
      const chunk = vals.slice(i, i + 30);
      const snap = await colRef.where(inFilter.column, "in", chunk).get();
      for (const d of snap.docs) {
        const norm = normalizeDocData(d.id, d.data());
        if (matchesFilters(norm, filters)) out.push(norm);
      }
    }
    return out;
  }

  // Full collection read for small config/lookup collections without eq filter
  const snap = await (colRef as CollectionReference & Query).get();
  return snap.docs
    .map((d) => normalizeDocData(d.id, d.data()))
    .filter((row) => matchesFilters(row, filters));
}

function applyOrdering(
  rows: Record<string, unknown>[],
  orders: OrderClause[],
): void {
  if (orders.length === 0) return;
  rows.sort((a, b) => {
    for (const o of orders) {
      const av = getNestedValue(a, o.column);
      const bv = getNestedValue(b, o.column);
      const aNull = av === null || av === undefined;
      const bNull = bv === null || bv === undefined;
      if (aNull && bNull) continue;
      if (aNull) return o.nullsFirst ? -1 : 1;
      if (bNull) return o.nullsFirst ? 1 : -1;
      const cmp = compareValues(av, bv);
      if (cmp !== 0) return o.ascending ? cmp : -cmp;
    }
    return 0;
  });
}

function broadcastDeltaCols(status: unknown): string[] {
  switch (status) {
    case "sent":
      return ["sent_count"];
    case "delivered":
      return ["sent_count", "delivered_count"];
    case "read":
      return ["sent_count", "delivered_count", "read_count"];
    case "replied":
      return ["sent_count", "delivered_count", "read_count", "replied_count"];
    case "failed":
      return ["failed_count"];
    default:
      return [];
  }
}

export async function recomputeBroadcastCounts(broadcastId: string): Promise<void> {
  if (!broadcastId) return;
  const db = getAdminDb();
  const snap = await db
    .collection("broadcast_recipients")
    .where("broadcast_id", "==", broadcastId)
    .get();

  let sent = 0;
  let delivered = 0;
  let read = 0;
  let replied = 0;
  let failed = 0;

  for (const d of snap.docs) {
    const s = d.data().status;
    if (s === "sent" || s === "delivered" || s === "read" || s === "replied") sent++;
    if (s === "delivered" || s === "read" || s === "replied") delivered++;
    if (s === "read" || s === "replied") read++;
    if (s === "replied") replied++;
    if (s === "failed") failed++;
  }

  const ref = db.collection("broadcasts").doc(broadcastId);
  const bSnap = await ref.get();
  if (bSnap.exists) {
    await ref.update({
      sent_count: sent,
      delivered_count: delivered,
      read_count: read,
      replied_count: replied,
      failed_count: failed,
      updated_at: new Date().toISOString(),
    });
  }
}

export async function executeFirestoreQuery(
  payload: QueryPayload,
): Promise<QueryResult> {
  const db = getAdminDb();
  const { table, action, filters = [], orders = [], limit, range, singleMode } =
    payload;
  const selectSpec = payload.select
    ? parseSelect(payload.select, payload.selectOptions)
    : parseSelect("*", payload.selectOptions);

  try {
    // --------------------------------------------------------
    // SELECT
    // --------------------------------------------------------
    if (action === "select") {
      const matched = await fetchCandidateDocs(table, filters);
      const totalCount = matched.length;

      if (selectSpec.head) {
        return { data: null, error: null, count: totalCount };
      }

      applyOrdering(matched, orders);

      let sliced = matched;
      if (range) {
        sliced = matched.slice(range.from, range.to + 1);
      } else if (typeof limit === "number" && limit >= 0) {
        sliced = matched.slice(0, limit);
      }

      if (selectSpec.joins.length > 0) {
        await hydrateJoins(table, sliced, selectSpec.joins);
      }

      const joinAliases = selectSpec.joins.map((j) => j.alias);
      const projected = sliced.map((r) =>
        projectColumns(r, selectSpec.columns, joinAliases),
      );

      if (singleMode === "single") {
        if (projected.length !== 1) {
          return {
            data: null,
            error: dbError(
              projected.length === 0
                ? "JSON object requested, multiple (or no) rows returned"
                : "JSON object requested, multiple rows returned",
              "PGRST116",
            ),
            count: selectSpec.count ? totalCount : null,
          };
        }
        return {
          data: projected[0],
          error: null,
          count: selectSpec.count ? totalCount : null,
        };
      }

      if (singleMode === "maybeSingle") {
        if (projected.length > 1) {
          return {
            data: null,
            error: dbError("Multiple rows returned for maybeSingle", "PGRST116"),
            count: selectSpec.count ? totalCount : null,
          };
        }
        return {
          data: projected[0] ?? null,
          error: null,
          count: selectSpec.count ? totalCount : null,
        };
      }

      return {
        data: projected,
        error: null,
        count: selectSpec.count ? totalCount : null,
      };
    }

    // --------------------------------------------------------
    // INSERT / UPSERT
    // --------------------------------------------------------
    if (action === "insert" || action === "upsert") {
      const rowsInput = Array.isArray(payload.values)
        ? (payload.values as Record<string, unknown>[])
        : payload.values
          ? [payload.values as Record<string, unknown>]
          : [];

      const nowIso = new Date().toISOString();
      const insertedDocs: Record<string, unknown>[] = [];
      const affectedBroadcastIds = new Set<string>();
      const onConflict = payload.mutationOptions?.onConflict;
      const ignoreDuplicates = Boolean(payload.mutationOptions?.ignoreDuplicates);

      // Resolve account_id for `messages` if omitted
      const convAccountCache = new Map<string, string>();
      if (table === "messages") {
        const missingConvIds = Array.from(
          new Set(
            rowsInput
              .filter((r) => !r.account_id && typeof r.conversation_id === "string")
              .map((r) => String(r.conversation_id)),
          ),
        );
        if (missingConvIds.length > 0) {
          const snaps = await Promise.all(
            missingConvIds.map((cid) => db.collection("conversations").doc(cid).get()),
          );
          for (const s of snaps) {
            if (s.exists && s.data()?.account_id) {
              convAccountCache.set(s.id, String(s.data()!.account_id));
            }
          }
        }
      }

      for (const rawRow of rowsInput) {
        const row = sanitizeWriteObject(rawRow);
        if (!row.created_at) row.created_at = nowIso;
        if (!row.updated_at) row.updated_at = nowIso;

        // Table-specific normalization & uniqueness checks
        if (table === "contacts") {
          const normalized = normalizePhone(String(row.phone ?? ""));
          row.phone_normalized = normalized;
          if (!("phone" in row)) row.phone = "";
          if (!("unread_count" in row)) row.unread_count = 0;

          if (row.account_id && normalized && action === "insert") {
            const dup = await db
              .collection("contacts")
              .where("account_id", "==", row.account_id)
              .where("phone_normalized", "==", normalized)
              .limit(1)
              .get();
            if (!dup.empty) {
              return {
                data: null,
                error: dbError(
                  "duplicate key value violates unique constraint (contacts_account_phone)",
                  "23505",
                ),
              };
            }
          }
          if (row.account_id && row.wa_user_id && action === "insert") {
            const dupWa = await db
              .collection("contacts")
              .where("account_id", "==", row.account_id)
              .where("wa_user_id", "==", row.wa_user_id)
              .limit(1)
              .get();
            if (!dupWa.empty) {
              return {
                data: null,
                error: dbError(
                  "duplicate key value violates unique constraint (contacts_account_wa_user_id)",
                  "23505",
                ),
              };
            }
          }
        } else if (table === "contact_tags") {
          const pairId = deterministicUuid(`${row.contact_id}:${row.tag_id}`);
          row.id = row.id || pairId;
          const ref = db.collection("contact_tags").doc(String(row.id));
          const created = await db.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            if (snap.exists) return false;
            tx.set(ref, row);
            return true;
          });
          if (!created && action === "insert" && !ignoreDuplicates) {
            return {
              data: null,
              error: dbError(
                "duplicate key value violates unique constraint (contact_tags)",
                "23505",
              ),
            };
          }
          if (created) insertedDocs.push(row);
          continue;
        } else if (table === "messages") {
          if (!row.account_id && typeof row.conversation_id === "string") {
            const acctId = convAccountCache.get(row.conversation_id);
            if (acctId) row.account_id = acctId;
          }
          // Idempotent webhook upsert on `(conversation_id, message_id)`
          if (
            onConflict &&
            onConflict.includes("conversation_id") &&
            onConflict.includes("message_id") &&
            row.conversation_id &&
            row.message_id
          ) {
            const lockId = deterministicUuid(
              `${row.conversation_id}:${row.message_id}`,
            );
            row.id = row.id || lockId;
            const ref = db.collection("messages").doc(String(row.id));
            const resultDoc = await db.runTransaction(async (tx) => {
              const snap = await tx.get(ref);
              if (snap.exists) {
                if (ignoreDuplicates) return null;
                const merged = { ...normalizeDocData(snap.id, snap.data()), ...row };
                tx.set(ref, merged, { merge: true });
                return merged;
              }
              tx.set(ref, row);
              return row;
            });
            if (resultDoc) insertedDocs.push(resultDoc);
            continue;
          }
        } else if (table === "conversations") {
          if (row.unread_count === undefined) row.unread_count = 0;
          if (row.ai_reply_count === undefined) row.ai_reply_count = 0;
          if (row.ai_autoreply_disabled === undefined)
            row.ai_autoreply_disabled = false;
        } else if (table === "broadcast_recipients") {
          if (!row.status) row.status = "pending";
          if (typeof row.broadcast_id === "string") {
            affectedBroadcastIds.add(row.broadcast_id);
          }
        } else if (table === "member_presence") {
          row.id = row.id || String(row.user_id || crypto.randomUUID());
        } else if (table === "whatsapp_config") {
          // Single-per-account upsert support
          if (onConflict === "account_id" && row.account_id) {
            const existing = await db
              .collection("whatsapp_config")
              .where("account_id", "==", row.account_id)
              .limit(1)
              .get();
            if (!existing.empty) {
              const docSnap = existing.docs[0];
              row.id = docSnap.id;
              await docSnap.ref.set(row, { merge: true });
              const fresh = await docSnap.ref.get();
              insertedDocs.push(normalizeDocData(fresh.id, fresh.data()));
              continue;
            }
          }
        }

        // Generic conflict handling for upsert
        if (action === "upsert" && onConflict) {
          const conflictCols = onConflict.split(",").map((c) => c.trim());
          let q: Query = db.collection(table);
          let hasAll = true;
          for (const col of conflictCols) {
            if (row[col] === undefined) {
              hasAll = false;
              break;
            }
            q = q.where(col, "==", row[col]);
          }
          if (hasAll) {
            const snap = await q.limit(1).get();
            if (!snap.empty) {
              if (ignoreDuplicates) continue;
              const existingDoc = snap.docs[0];
              row.id = existingDoc.id;
              await existingDoc.ref.set(row, { merge: true });
              const updated = await existingDoc.ref.get();
              insertedDocs.push(normalizeDocData(updated.id, updated.data()));
              continue;
            }
          }
        }

        const docId = String(row.id || crypto.randomUUID());
        row.id = docId;
        await db.collection(table).doc(docId).set(row);
        insertedDocs.push(row);
      }

      if (affectedBroadcastIds.size > 0) {
        await Promise.all(
          Array.from(affectedBroadcastIds).map((bid) =>
            recomputeBroadcastCounts(bid),
          ),
        );
      }

      // Suppress unused helper lint
      void broadcastDeltaCols;

      if (payload.select) {
        if (selectSpec.joins.length > 0) {
          await hydrateJoins(table, insertedDocs, selectSpec.joins);
        }
        const joinAliases = selectSpec.joins.map((j) => j.alias);
        const projected = insertedDocs.map((r) =>
          projectColumns(r, selectSpec.columns, joinAliases),
        );
        if (singleMode === "single") {
          return projected.length === 1
            ? { data: projected[0], error: null }
            : {
                data: null,
                error: dbError("JSON object requested, multiple (or no) rows returned", "PGRST116"),
              };
        }
        if (singleMode === "maybeSingle") {
          return { data: projected[0] ?? null, error: null };
        }
        return { data: projected, error: null };
      }

      if (singleMode === "single") {
        return insertedDocs.length === 1
          ? { data: insertedDocs[0], error: null }
          : { data: null, error: dbError("No row returned", "PGRST116") };
      }
      if (singleMode === "maybeSingle") {
        return { data: insertedDocs[0] ?? null, error: null };
      }
      return { data: insertedDocs, error: null };
    }

    // --------------------------------------------------------
    // UPDATE
    // --------------------------------------------------------
    if (action === "update") {
      const matched = await fetchCandidateDocs(table, filters);
      const patch = sanitizeWriteObject(
        (payload.values as Record<string, unknown>) || {},
      );
      patch.updated_at = patch.updated_at || new Date().toISOString();

      if (table === "contacts" && typeof patch.phone === "string") {
        patch.phone_normalized = normalizePhone(patch.phone);
      }

      const updatedDocs: Record<string, unknown>[] = [];
      const affectedBroadcastIds = new Set<string>();

      // Batch updates (up to 450 per Firestore batch)
      for (let i = 0; i < matched.length; i += 400) {
        const chunk = matched.slice(i, i + 400);
        const batch = db.batch();
        for (const doc of chunk) {
          const ref = db.collection(table).doc(String(doc.id));
          batch.update(ref, patch);
          const merged = { ...doc, ...patch };
          updatedDocs.push(merged);
          if (table === "broadcast_recipients" && typeof merged.broadcast_id === "string") {
            affectedBroadcastIds.add(merged.broadcast_id);
          }
        }
        await batch.commit();
      }

      if (affectedBroadcastIds.size > 0) {
        await Promise.all(
          Array.from(affectedBroadcastIds).map((bid) =>
            recomputeBroadcastCounts(bid),
          ),
        );
      }

      if (payload.select) {
        if (selectSpec.joins.length > 0) {
          await hydrateJoins(table, updatedDocs, selectSpec.joins);
        }
        const joinAliases = selectSpec.joins.map((j) => j.alias);
        const projected = updatedDocs.map((r) =>
          projectColumns(r, selectSpec.columns, joinAliases),
        );
        if (singleMode === "single") {
          return projected.length === 1
            ? { data: projected[0], error: null }
            : {
                data: null,
                error: dbError("JSON object requested, multiple (or no) rows returned", "PGRST116"),
              };
        }
        if (singleMode === "maybeSingle") {
          return { data: projected[0] ?? null, error: null };
        }
        return { data: projected, error: null };
      }

      if (singleMode === "single") {
        return updatedDocs.length === 1
          ? { data: updatedDocs[0], error: null }
          : { data: null, error: dbError("No row updated", "PGRST116") };
      }
      if (singleMode === "maybeSingle") {
        return { data: updatedDocs[0] ?? null, error: null };
      }
      return { data: updatedDocs, error: null };
    }

    // --------------------------------------------------------
    // DELETE
    // --------------------------------------------------------
    if (action === "delete") {
      const matched = await fetchCandidateDocs(table, filters);
      const affectedBroadcastIds = new Set<string>();

      for (let i = 0; i < matched.length; i += 400) {
        const chunk = matched.slice(i, i + 400);
        const batch = db.batch();
        for (const doc of chunk) {
          batch.delete(db.collection(table).doc(String(doc.id)));
          if (table === "broadcast_recipients" && typeof doc.broadcast_id === "string") {
            affectedBroadcastIds.add(doc.broadcast_id);
          }
        }
        await batch.commit();
      }

      if (affectedBroadcastIds.size > 0) {
        await Promise.all(
          Array.from(affectedBroadcastIds).map((bid) =>
            recomputeBroadcastCounts(bid),
          ),
        );
      }

      return {
        data: payload.select ? matched : null,
        error: null,
        count: selectSpec.count ? matched.length : null,
      };
    }

    return { data: null, error: dbError(`Unsupported action: ${action}`) };
  } catch (err) {
    console.error(`[firestore-query] ${action} on ${table} failed:`, err);
    return {
      data: null,
      error: dbError(err instanceof Error ? err.message : "Database error"),
    };
  }
}
