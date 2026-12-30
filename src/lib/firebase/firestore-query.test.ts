import { describe, it, expect, vi, beforeEach } from "vitest";

type StoreMap = Map<string, Map<string, Record<string, unknown>>>;

const stores: StoreMap = new Map();

function getColStore(name: string): Map<string, Record<string, unknown>> {
  let col = stores.get(name);
  if (!col) {
    col = new Map();
    stores.set(name, col);
  }
  return col;
}

function makeDocSnapshot(id: string, data: Record<string, unknown> | undefined) {
  return {
    id,
    exists: data !== undefined,
    data: () => (data ? { ...data } : undefined),
    ref: makeDocRef(id, data ? "__unknown__" : "__unknown__", data),
  };
}

function makeDocRef(colName: string, id: string, _unused?: unknown) {
  void _unused;
  const col = getColStore(colName);
  const ref = {
    id,
    async get() {
      const val = col.get(id);
      return {
        id,
        exists: val !== undefined,
        data: () => (val ? { ...val } : undefined),
        ref,
      };
    },
    async set(data: Record<string, unknown>, opts?: { merge?: boolean }) {
      if (opts?.merge && col.has(id)) {
        col.set(id, { ...col.get(id)!, ...data });
      } else {
        col.set(id, { ...data });
      }
    },
    async update(patch: Record<string, unknown>) {
      const prev = col.get(id);
      if (!prev) throw new Error(`Doc not found: ${colName}/${id}`);
      const next = { ...prev };
      for (const [k, v] of Object.entries(patch)) {
        if (
          v &&
          typeof v === "object" &&
          "__inc" in (v as Record<string, unknown>)
        ) {
          next[k] = Number(next[k] ?? 0) + Number((v as { __inc: number }).__inc);
        } else {
          next[k] = v;
        }
      }
      col.set(id, next);
    },
  };
  return ref;
}

function makeQuery(
  colName: string,
  filters: Array<{ field: string; op: string; val: unknown }> = [],
  limitCount?: number,
) {
  return {
    where(field: string, op: string, val: unknown) {
      return makeQuery(colName, [...filters, { field, op, val }], limitCount);
    },
    limit(n: number) {
      return makeQuery(colName, filters, n);
    },
    async get() {
      const col = getColStore(colName);
      let entries = Array.from(col.entries()).map(([id, data]) => ({
        id,
        data: { ...data },
      }));
      for (const f of filters) {
        entries = entries.filter(({ data }) => {
          const cur = data[f.field];
          if (f.op === "==") return cur === f.val;
          if (f.op === "in" && Array.isArray(f.val)) return f.val.includes(cur);
          return true;
        });
      }
      if (typeof limitCount === "number") {
        entries = entries.slice(0, limitCount);
      }
      const docs = entries.map((e) => ({
        id: e.id,
        exists: true,
        data: () => e.data,
        ref: makeDocRef(colName, e.id),
      }));
      return {
        empty: docs.length === 0,
        docs,
        size: docs.length,
      };
    },
  };
}

const mockDb = {
  collection(name: string) {
    return {
      doc(id: string) {
        return makeDocRef(name, id);
      },
      where(field: string, op: string, val: unknown) {
        return makeQuery(name, [{ field, op, val }]);
      },
      limit(n: number) {
        return makeQuery(name, [], n);
      },
      async get() {
        return makeQuery(name).get();
      },
    };
  },
  async runTransaction<T>(fn: (tx: unknown) => Promise<T>): Promise<T> {
    const tx = {
      get: (ref: { get: () => Promise<unknown> }) => ref.get(),
      set: (
        ref: { set: (d: Record<string, unknown>, o?: { merge?: boolean }) => Promise<void> },
        data: Record<string, unknown>,
        opts?: { merge?: boolean },
      ) => ref.set(data, opts),
      update: (
        ref: { update: (p: Record<string, unknown>) => Promise<void> },
        patch: Record<string, unknown>,
      ) => ref.update(patch),
    };
    return fn(tx);
  },
  batch() {
    const ops: Array<() => Promise<void>> = [];
    return {
      update(ref: { update: (p: Record<string, unknown>) => Promise<void> }, patch: Record<string, unknown>) {
        ops.push(() => ref.update(patch));
      },
      delete() {},
      async commit() {
        for (const op of ops) await op();
      },
    };
  },
};

vi.mock("firebase-admin/firestore", () => ({
  FieldValue: {
    increment: (n: number) => ({ __inc: n }),
  },
}));

vi.mock("./admin", () => ({
  getAdminDb: () => mockDb,
}));

// Keep unused snapshot helper lint-clean if needed
void makeDocSnapshot;

import { parseSelect, executeFirestoreQuery } from "./firestore-query";
import { executeFirestoreRpc } from "./rpc";
import { CONVERSATION_SELECT } from "@/lib/inbox/conversations";

describe("parseSelect & nested join hydration", () => {
  beforeEach(() => {
    stores.clear();
  });

  it("parses recursive nested joins in CONVERSATION_SELECT", () => {
    const spec = parseSelect(CONVERSATION_SELECT);
    expect(spec.columns).toBeNull();
    expect(spec.joins).toHaveLength(1);
    expect(spec.joins[0].alias).toBe("contact");
    expect(spec.joins[0].table).toBe("contacts");
    expect(spec.joins[0].columns).toBeNull();
    expect(spec.joins[0].joins).toHaveLength(1);
    expect(spec.joins[0].joins![0].table).toBe("contact_tags");
    expect(spec.joins[0].joins![0].joins).toHaveLength(1);
    expect(spec.joins[0].joins![0].joins![0].table).toBe("tags");
  });

  it("hydrates nested contact -> contact_tags -> tags on conversations query", async () => {
    getColStore("tags").set("tag-1", {
      id: "tag-1",
      account_id: "acct-1",
      name: "VIP",
      color: "#ff0000",
    });
    getColStore("contacts").set("c-1", {
      id: "c-1",
      account_id: "acct-1",
      name: "Alice",
      phone: "+919876543210",
    });
    getColStore("contact_tags").set("ct-1", {
      id: "ct-1",
      contact_id: "c-1",
      tag_id: "tag-1",
    });
    getColStore("conversations").set("conv-1", {
      id: "conv-1",
      account_id: "acct-1",
      contact_id: "c-1",
      status: "open",
      unread_count: 1,
      last_message_at: "2026-01-01T00:00:00.000Z",
    });

    const res = await executeFirestoreQuery({
      table: "conversations",
      action: "select",
      select: CONVERSATION_SELECT,
      filters: [{ type: "eq", column: "account_id", value: "acct-1" }],
      orders: [{ column: "last_message_at", ascending: false }],
    });

    expect(res.error).toBeNull();
    const rows = res.data as Array<Record<string, unknown>>;
    expect(rows).toHaveLength(1);
    const contact = rows[0].contact as Record<string, unknown>;
    expect(contact.name).toBe("Alice");
    const contactTags = contact.contact_tags as Array<Record<string, unknown>>;
    expect(contactTags).toHaveLength(1);
    expect((contactTags[0].tags as Record<string, unknown>).name).toBe("VIP");
  });

  it("supports idempotent message upsert and RPC conversation/automation increments", async () => {
    getColStore("conversations").set("conv-1", {
      id: "conv-1",
      account_id: "acct-1",
      contact_id: "c-1",
      unread_count: 0,
      last_message_text: "",
    });
    getColStore("automations").set("auto-1", {
      id: "auto-1",
      account_id: "acct-1",
      execution_count: 0,
    });

    const first = await executeFirestoreQuery({
      table: "messages",
      action: "upsert",
      filters: [],
      orders: [],
      singleMode: "single",
      select: "*",
      mutationOptions: { onConflict: "conversation_id,message_id" },
      values: {
        conversation_id: "conv-1",
        message_id: "wamid.123",
        direction: "inbound",
        message_type: "text",
        content_text: "hi",
        status: "received",
      },
    });
    expect(first.error).toBeNull();

    const dup = await executeFirestoreQuery({
      table: "messages",
      action: "upsert",
      filters: [],
      orders: [],
      singleMode: "single",
      select: "*",
      mutationOptions: { onConflict: "conversation_id,message_id" },
      values: {
        conversation_id: "conv-1",
        message_id: "wamid.123",
        direction: "inbound",
        message_type: "text",
        content_text: "hi",
        status: "received",
      },
    });
    expect(dup.error).toBeNull();
    expect(getColStore("messages").size).toBe(1);

    const bump = await executeFirestoreRpc("bump_conversation_on_inbound", {
      p_conversation_id: "conv-1",
      p_last_message_text: "hi",
    });
    expect(bump.error).toBeNull();
    expect(getColStore("conversations").get("conv-1")?.unread_count).toBe(1);
    expect(getColStore("conversations").get("conv-1")?.last_message_text).toBe("hi");

    const incAuto = await executeFirestoreRpc("increment_automation_execution_count", {
      p_automation_id: "auto-1",
    });
    expect(incAuto.error).toBeNull();
    expect(getColStore("automations").get("auto-1")?.execution_count).toBe(1);
  });
});
