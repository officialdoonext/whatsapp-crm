import crypto from "node:crypto";
import { FieldValue } from "firebase-admin/firestore";
import { getAdminDb } from "./admin";
import {
  normalizeDocData,
  recomputeBroadcastCounts,
} from "./firestore-query";
import { DEFAULT_CURRENCY } from "@/lib/currency";
import type { DbError, QueryResult } from "./types";

export interface RpcCaller {
  userId?: string | null;
  accountId?: string | null;
}

function rpcError(message: string, code: string): DbError {
  return { message, code };
}

function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return -1;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? -1 : dot / denom;
}

function parseVectorArg(raw: unknown): number[] {
  if (Array.isArray(raw)) return raw.map(Number).filter((n) => Number.isFinite(n));
  if (typeof raw === "string") {
    const cleaned = raw.trim().replace(/^\[|\]$/g, "");
    if (!cleaned) return [];
    return cleaned
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
  }
  return [];
}

/**
 * Execute all PostgreSQL RPC equivalents natively on Cloud Firestore.
 */
export async function executeFirestoreRpc(
  fn: string,
  args: Record<string, unknown> = {},
  caller: RpcCaller = {},
): Promise<QueryResult> {
  const db = getAdminDb();

  try {
    switch (fn) {
      // ------------------------------------------------------
      // filter_contacts_by_tags(p_tag_ids, p_search, p_limit, p_offset)
      // ------------------------------------------------------
      case "filter_contacts_by_tags": {
        const tagIds = Array.isArray(args.p_tag_ids)
          ? (args.p_tag_ids as string[])
          : [];
        const search =
          typeof args.p_search === "string" && args.p_search.trim()
            ? args.p_search.trim().toLowerCase()
            : null;
        const limit = Number(args.p_limit ?? 25);
        const offset = Number(args.p_offset ?? 0);

        if (tagIds.length === 0) return { data: [], error: null };

        const contactIds = new Set<string>();
        for (let i = 0; i < tagIds.length; i += 30) {
          const chunk = tagIds.slice(i, i + 30);
          const snap = await db
            .collection("contact_tags")
            .where("tag_id", "in", chunk)
            .get();
          for (const d of snap.docs) {
            const cid = d.data().contact_id;
            if (typeof cid === "string") contactIds.add(cid);
          }
        }

        if (contactIds.size === 0) return { data: [], error: null };

        const snaps = await Promise.all(
          Array.from(contactIds).map((cid) =>
            db.collection("contacts").doc(cid).get(),
          ),
        );

        let matched = snaps
          .filter((s) => s.exists)
          .map((s) => normalizeDocData(s.id, s.data()))
          .filter((c) => !caller.accountId || c.account_id === caller.accountId);

        if (search) {
          matched = matched.filter((c) => {
            const name = String(c.name ?? "").toLowerCase();
            const phone = String(c.phone ?? "").toLowerCase();
            const email = String(c.email ?? "").toLowerCase();
            return (
              name.includes(search) ||
              phone.includes(search) ||
              email.includes(search)
            );
          });
        }

        matched.sort((a, b) => {
          const cmp = String(b.created_at ?? "").localeCompare(
            String(a.created_at ?? ""),
          );
          if (cmp !== 0) return cmp;
          return String(a.id).localeCompare(String(b.id));
        });

        const totalCount = matched.length;
        const page = matched.slice(offset, offset + limit).map((contact) => ({
          contact,
          total_count: totalCount,
        }));

        return { data: page, error: null };
      }

      // ------------------------------------------------------
      // set_member_role(p_user_id, p_new_role)
      // ------------------------------------------------------
      case "set_member_role": {
        if (!caller.userId) {
          return { data: null, error: rpcError("Unauthorized", "42501") };
        }
        const targetUid = String(args.p_user_id ?? "");
        const newRole = String(args.p_new_role ?? "");
        if (targetUid === caller.userId) {
          return {
            data: null,
            error: rpcError("Cannot change your own role", "22023"),
          };
        }
        if (newRole === "owner") {
          return {
            data: null,
            error: rpcError(
              "Use transfer_account_ownership to promote to owner",
              "22023",
            ),
          };
        }

        const callerSnap = await db
          .collection("profiles")
          .doc(caller.userId)
          .get();
        if (!callerSnap.exists) {
          return {
            data: null,
            error: rpcError("Caller has no account", "42501"),
          };
        }
        const callerData = callerSnap.data()!;
        if (!["owner", "admin"].includes(String(callerData.account_role))) {
          return {
            data: null,
            error: rpcError("This action requires the admin role or higher", "42501"),
          };
        }

        const targetRef = db.collection("profiles").doc(targetUid);
        const targetSnap = await targetRef.get();
        if (!targetSnap.exists) {
          return {
            data: null,
            error: rpcError("Target user not found", "22023"),
          };
        }
        const targetData = targetSnap.data()!;
        if (targetData.account_id !== callerData.account_id) {
          return {
            data: null,
            error: rpcError(
              "Target user is not a member of your account",
              "42501",
            ),
          };
        }
        if (targetData.account_role === "owner") {
          return {
            data: null,
            error: rpcError(
              "Use transfer_account_ownership to demote an owner",
              "22023",
            ),
          };
        }

        await targetRef.update({
          account_role: newRole,
          updated_at: new Date().toISOString(),
        });
        return { data: null, error: null };
      }

      // ------------------------------------------------------
      // remove_account_member(p_user_id)
      // ------------------------------------------------------
      case "remove_account_member": {
        if (!caller.userId) {
          return { data: null, error: rpcError("Unauthorized", "42501") };
        }
        const targetUid = String(args.p_user_id ?? "");
        if (targetUid === caller.userId) {
          return {
            data: null,
            error: rpcError(
              "Cannot remove yourself; transfer ownership or leave the account instead",
              "22023",
            ),
          };
        }

        const callerSnap = await db
          .collection("profiles")
          .doc(caller.userId)
          .get();
        if (!callerSnap.exists) {
          return { data: null, error: rpcError("Caller has no account", "42501") };
        }
        const callerData = callerSnap.data()!;
        if (!["owner", "admin"].includes(String(callerData.account_role))) {
          return {
            data: null,
            error: rpcError("This action requires the admin role or higher", "42501"),
          };
        }

        const targetRef = db.collection("profiles").doc(targetUid);
        const targetSnap = await targetRef.get();
        if (!targetSnap.exists) {
          return { data: null, error: rpcError("Target user not found", "22023") };
        }
        const targetData = targetSnap.data()!;
        if (targetData.account_id !== callerData.account_id) {
          return {
            data: null,
            error: rpcError("Target user is not a member of your account", "42501"),
          };
        }
        if (targetData.account_role === "owner") {
          return {
            data: null,
            error: rpcError(
              "Cannot remove the account owner; transfer ownership first",
              "22023",
            ),
          };
        }

        const newAccountId = crypto.randomUUID();
        const nowIso = new Date().toISOString();
        const batch = db.batch();
        batch.set(db.collection("accounts").doc(newAccountId), {
          id: newAccountId,
          name:
            String(targetData.full_name || "").trim() ||
            targetData.email ||
            "My account",
          owner_user_id: targetUid,
          default_currency: DEFAULT_CURRENCY,
          created_at: nowIso,
          updated_at: nowIso,
        });
        batch.update(targetRef, {
          account_id: newAccountId,
          account_role: "owner",
          updated_at: nowIso,
        });
        await batch.commit();

        return { data: newAccountId, error: null };
      }

      // ------------------------------------------------------
      // transfer_account_ownership(p_new_owner_user_id)
      // ------------------------------------------------------
      case "transfer_account_ownership": {
        if (!caller.userId) {
          return { data: null, error: rpcError("Unauthorized", "42501") };
        }
        const targetUid = String(args.p_new_owner_user_id ?? "");
        if (targetUid === caller.userId) {
          return {
            data: null,
            error: rpcError("You are already the owner", "22023"),
          };
        }

        const callerRef = db.collection("profiles").doc(caller.userId);
        const targetRef = db.collection("profiles").doc(targetUid);
        const [callerSnap, targetSnap] = await Promise.all([
          callerRef.get(),
          targetRef.get(),
        ]);

        if (!callerSnap.exists) {
          return { data: null, error: rpcError("Caller has no account", "42501") };
        }
        const callerData = callerSnap.data()!;
        if (callerData.account_role !== "owner") {
          return {
            data: null,
            error: rpcError("Only the account owner can transfer ownership", "42501"),
          };
        }
        if (!targetSnap.exists) {
          return { data: null, error: rpcError("Target user not found", "22023") };
        }
        const targetData = targetSnap.data()!;
        if (targetData.account_id !== callerData.account_id) {
          return {
            data: null,
            error: rpcError("Target user is not a member of your account", "42501"),
          };
        }

        const nowIso = new Date().toISOString();
        await db.runTransaction(async (tx) => {
          tx.update(callerRef, { account_role: "admin", updated_at: nowIso });
          tx.update(targetRef, { account_role: "owner", updated_at: nowIso });
          tx.update(db.collection("accounts").doc(String(callerData.account_id)), {
            owner_user_id: targetUid,
            updated_at: nowIso,
          });
        });

        return { data: null, error: null };
      }

      // ------------------------------------------------------
      // peek_invitation(p_token_hash)
      // ------------------------------------------------------
      case "peek_invitation": {
        const tokenHash = String(args.p_token_hash ?? "");
        if (!tokenHash) {
          return { data: { ok: false, reason: "not_found" }, error: null };
        }
        const snap = await db
          .collection("account_invitations")
          .where("token_hash", "==", tokenHash)
          .limit(1)
          .get();

        if (snap.empty) {
          return { data: { ok: false, reason: "not_found" }, error: null };
        }
        const inv = snap.docs[0].data();
        if (inv.accepted_at) {
          return { data: { ok: false, reason: "used" }, error: null };
        }
        if (Date.parse(String(inv.expires_at)) <= Date.now()) {
          return { data: { ok: false, reason: "expired" }, error: null };
        }

        const accountSnap = await db
          .collection("accounts")
          .doc(String(inv.account_id))
          .get();
        const accountName = accountSnap.exists
          ? accountSnap.data()?.name ?? "Workspace"
          : "Workspace";

        return {
          data: {
            ok: true,
            account_name: accountName,
            role: inv.role,
            expires_at: inv.expires_at,
          },
          error: null,
        };
      }

      // ------------------------------------------------------
      // redeem_invitation(p_token_hash)
      // ------------------------------------------------------
      case "redeem_invitation": {
        if (!caller.userId) {
          return { data: null, error: rpcError("Unauthorized", "42501") };
        }
        const uid = caller.userId;
        const tokenHash = String(args.p_token_hash ?? "");
        const invQuery = await db
          .collection("account_invitations")
          .where("token_hash", "==", tokenHash)
          .limit(1)
          .get();

        if (invQuery.empty) {
          return { data: null, error: rpcError("Invitation not found", "22023") };
        }
        const invRef = invQuery.docs[0].ref;

        try {
          const joinedAccountId = await db.runTransaction(async (tx) => {
            const invSnap = await tx.get(invRef);
            if (!invSnap.exists) throw rpcError("Invitation not found", "22023");
            const inv = invSnap.data()!;
            if (inv.accepted_at) {
              throw rpcError("Invitation has already been redeemed", "22023");
            }
            if (Date.parse(String(inv.expires_at)) <= Date.now()) {
              throw rpcError("Invitation has expired", "22023");
            }

            const profileRef = db.collection("profiles").doc(uid);
            const profileSnap = await tx.get(profileRef);
            if (!profileSnap.exists || !profileSnap.data()?.account_id) {
              throw rpcError("Caller has no profile", "42501");
            }
            const oldAccountId = String(profileSnap.data()!.account_id);
            if (oldAccountId === inv.account_id) {
              throw rpcError("You are already a member of this account", "23505");
            }

            const oldAcctRef = db.collection("accounts").doc(oldAccountId);
            const oldAcctSnap = await tx.get(oldAcctRef);
            if (!oldAcctSnap.exists || oldAcctSnap.data()?.owner_user_id !== uid) {
              throw rpcError(
                "You are already in a shared account; sign up with a different email to join this one",
                "23505",
              );
            }

            // Safety check for existing data in the personal account
            const checkTables = [
              "contacts",
              "conversations",
              "broadcasts",
              "automations",
              "flows",
              "pipelines",
              "message_templates",
              "tags",
              "custom_fields",
              "contact_notes",
              "whatsapp_config",
            ];
            for (const tbl of checkTables) {
              const s = await db
                .collection(tbl)
                .where("account_id", "==", oldAccountId)
                .limit(1)
                .get();
              if (!s.empty) {
                throw rpcError(
                  "Your account already contains data; sign up with a different email to join this one",
                  "23505",
                );
              }
            }

            const nowIso = new Date().toISOString();
            tx.update(profileRef, {
              account_id: inv.account_id,
              account_role: inv.role,
              updated_at: nowIso,
            });
            tx.update(invRef, {
              accepted_at: nowIso,
              accepted_by_user_id: uid,
            });
            tx.delete(oldAcctRef);
            return String(inv.account_id);
          });

          return { data: joinedAccountId, error: null };
        } catch (err) {
          if (err && typeof err === "object" && "code" in err && "message" in err) {
            return { data: null, error: err as DbError };
          }
          throw err;
        }
      }

      // ------------------------------------------------------
      // bump_conversation_on_inbound(p_conversation_id, p_last_message_text)
      // ------------------------------------------------------
      case "bump_conversation_on_inbound": {
        const convId = String(args.p_conversation_id ?? "");
        const lastMsgText = String(args.p_last_message_text ?? "");
        const nowIso = new Date().toISOString();
        await db.collection("conversations").doc(convId).update({
          unread_count: FieldValue.increment(1),
          last_message_text: lastMsgText,
          last_message_at: nowIso,
          updated_at: nowIso,
        });
        return { data: null, error: null };
      }

      // ------------------------------------------------------
      // touch_presence(p_status)
      // ------------------------------------------------------
      case "touch_presence": {
        if (!caller.userId) {
          return { data: null, error: rpcError("Unauthorized", "42501") };
        }
        const status = String(args.p_status ?? "online");
        const accountId = caller.accountId;
        if (!accountId) {
          return { data: null, error: rpcError("No account resolved", "42501") };
        }
        const nowIso = new Date().toISOString();
        await db
          .collection("member_presence")
          .doc(caller.userId)
          .set(
            {
              id: caller.userId,
              user_id: caller.userId,
              account_id: accountId,
              status,
              last_seen_at: nowIso,
              updated_at: nowIso,
            },
            { merge: true },
          );
        return { data: null, error: null };
      }

      // ------------------------------------------------------
      // claim_ai_reply_slot(conversation_id, max_replies)
      // ------------------------------------------------------
      case "claim_ai_reply_slot": {
        const convId = String(args.conversation_id ?? "");
        const maxReplies = Number(args.max_replies ?? 3);
        const convRef = db.collection("conversations").doc(convId);

        const claimed = await db.runTransaction(async (tx) => {
          const snap = await tx.get(convRef);
          if (!snap.exists) return false;
          const cur = Number(snap.data()?.ai_reply_count ?? 0);
          if (cur >= maxReplies || snap.data()?.ai_autoreply_disabled) {
            return false;
          }
          tx.update(convRef, {
            ai_reply_count: cur + 1,
            updated_at: new Date().toISOString(),
          });
          return true;
        });

        return { data: claimed, error: null };
      }

      // ------------------------------------------------------
      // match_ai_knowledge_semantic(p_account_id, p_query_embedding, p_match_count)
      // ------------------------------------------------------
      case "match_ai_knowledge_semantic": {
        const accountId = String(args.p_account_id ?? "");
        const queryVec = parseVectorArg(args.p_query_embedding);
        const matchCount = Math.max(0, Number(args.p_match_count ?? 5));
        if (!accountId || queryVec.length === 0 || matchCount === 0) {
          return { data: [], error: null };
        }

        const snap = await db
          .collection("ai_knowledge_chunks")
          .where("account_id", "==", accountId)
          .get();

        const scored: Array<{ id: string; content: string; distance: number }> = [];
        for (const d of snap.docs) {
          const row = d.data();
          const vec = parseVectorArg(row.embedding);
          if (vec.length !== queryVec.length) continue;
          const sim = cosineSimilarity(queryVec, vec);
          scored.push({
            id: d.id,
            content: String(row.content ?? ""),
            distance: 1 - sim,
          });
        }

        scored.sort((a, b) => a.distance - b.distance);
        return { data: scored.slice(0, matchCount), error: null };
      }

      // ------------------------------------------------------
      // match_ai_knowledge_fts(p_account_id, p_query, p_match_count)
      // ------------------------------------------------------
      case "match_ai_knowledge_fts": {
        const accountId = String(args.p_account_id ?? "");
        const queryText = String(args.p_query ?? "").toLowerCase();
        const matchCount = Math.max(0, Number(args.p_match_count ?? 5));
        const terms = queryText
          .replace(/[^\p{L}\p{N}\s]/gu, " ")
          .split(/\s+/)
          .filter((w) => w.length >= 2);
        if (!accountId || terms.length === 0 || matchCount === 0) {
          return { data: [], error: null };
        }

        const snap = await db
          .collection("ai_knowledge_chunks")
          .where("account_id", "==", accountId)
          .get();

        const ranked: Array<{ id: string; content: string; score: number }> = [];
        for (const d of snap.docs) {
          const content = String(d.data().content ?? "");
          const lower = content.toLowerCase();
          let score = 0;
          for (const t of terms) {
            if (lower.includes(t)) score += 1;
          }
          if (score > 0) {
            ranked.push({ id: d.id, content, score });
          }
        }

        ranked.sort((a, b) => b.score - a.score);
        return {
          data: ranked.slice(0, matchCount).map(({ id, content }) => ({ id, content })),
          error: null,
        };
      }

      // ------------------------------------------------------
      // increment_automation_execution_count(p_automation_id)
      // ------------------------------------------------------
      case "increment_automation_execution_count": {
        const automationId = String(args.p_automation_id ?? "");
        if (!automationId) return { data: null, error: null };
        await db.collection("automations").doc(automationId).update({
          execution_count: FieldValue.increment(1),
          updated_at: new Date().toISOString(),
        });
        return { data: null, error: null };
      }

      // ------------------------------------------------------
      // increment_flow_execution_count(p_flow_id)
      // ------------------------------------------------------
      case "increment_flow_execution_count": {
        const flowId = String(args.p_flow_id ?? "");
        if (!flowId) return { data: null, error: null };
        await db.collection("flows").doc(flowId).update({
          execution_count: FieldValue.increment(1),
          updated_at: new Date().toISOString(),
        });
        return { data: null, error: null };
      }

      // ------------------------------------------------------
      // record_webhook_failure(endpoint_id, max_failures)
      // ------------------------------------------------------
      case "record_webhook_failure": {
        const endpointId = String(args.endpoint_id ?? "");
        const maxFailures = Number(args.max_failures ?? 10);
        const ref = db.collection("webhook_endpoints").doc(endpointId);

        await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          if (!snap.exists) return;
          const nextCount = Number(snap.data()?.failure_count ?? 0) + 1;
          const patch: Record<string, unknown> = {
            failure_count: nextCount,
            updated_at: new Date().toISOString(),
          };
          if (nextCount >= maxFailures) {
            patch.is_active = false;
          }
          tx.update(ref, patch);
        });

        return { data: null, error: null };
      }

      // ------------------------------------------------------
      // create_broadcast_with_recipients(...)
      // ------------------------------------------------------
      case "create_broadcast_with_recipients": {
        const accountId = String(args.p_account_id ?? "");
        const userId = String(args.p_user_id ?? "");
        const name = String(args.p_name ?? "Broadcast");
        const templateName = String(args.p_template_name ?? "");
        const templateLanguage = String(args.p_template_language ?? "en");
        const contactIds = Array.isArray(args.p_contact_ids)
          ? (args.p_contact_ids as string[])
          : [];
        const templateParamsList = Array.isArray(args.p_template_params)
          ? (args.p_template_params as unknown[])
          : [];

        const broadcastId = crypto.randomUUID();
        const nowIso = new Date().toISOString();

        const broadcastDoc = {
          id: broadcastId,
          account_id: accountId,
          user_id: userId,
          name,
          template_name: templateName,
          template_language: templateLanguage,
          status: "sending",
          total_recipients: contactIds.length,
          sent_count: 0,
          delivered_count: 0,
          read_count: 0,
          replied_count: 0,
          failed_count: 0,
          created_at: nowIso,
          updated_at: nowIso,
        };

        await db.collection("broadcasts").doc(broadcastId).set(broadcastDoc);

        const createdRows: Array<{
          broadcast_id: string;
          recipient_id: string;
          contact_id: string;
        }> = [];

        for (let i = 0; i < contactIds.length; i += 400) {
          const chunk = contactIds.slice(i, i + 400);
          const batch = db.batch();
          chunk.forEach((cid, idx) => {
            const recipientId = crypto.randomUUID();
            const params = templateParamsList[i + idx] ?? [];
            batch.set(db.collection("broadcast_recipients").doc(recipientId), {
              id: recipientId,
              account_id: accountId,
              broadcast_id: broadcastId,
              contact_id: cid,
              status: "pending",
              template_params: params,
              created_at: nowIso,
              updated_at: nowIso,
            });
            createdRows.push({
              broadcast_id: broadcastId,
              recipient_id: recipientId,
              contact_id: cid,
            });
          });
          await batch.commit();
        }

        return { data: createdRows, error: null };
      }

      default:
        return {
          data: null,
          error: rpcError(`Unknown RPC function: ${fn}`, "42883"),
        };
    }
  } catch (err) {
    console.error(`[firebase/rpc] ${fn} failed:`, err);
    return {
      data: null,
      error: rpcError(
        err instanceof Error ? err.message : "RPC execution failed",
        "50000",
      ),
    };
  }
}

/**
 * Permanently delete all Firestore documents belonging to an account (replaces
 * Postgres ON DELETE CASCADE for `/api/account/delete/confirm`).
 */
export async function cascadeDeleteAccount(accountId: string): Promise<void> {
  const db = getAdminDb();

  async function deleteWhere(
    collectionName: string,
    field: string,
    values: string[],
  ): Promise<string[]> {
    const deletedIds: string[] = [];
    for (let i = 0; i < values.length; i += 30) {
      const chunk = values.slice(i, i + 30);
      const snap = await db
        .collection(collectionName)
        .where(field, "in", chunk)
        .get();
      for (let j = 0; j < snap.docs.length; j += 400) {
        const docsChunk = snap.docs.slice(j, j + 400);
        const batch = db.batch();
        for (const d of docsChunk) {
          deletedIds.push(d.id);
          batch.delete(d.ref);
        }
        await batch.commit();
      }
    }
    return deletedIds;
  }

  // Delete child collections keyed by parent entity IDs first
  const [contactIds, convIds, autoIds, flowIds, runIds, pipelineIds, bcastIds, prodIds] =
    await Promise.all([
      db.collection("contacts").where("account_id", "==", accountId).get().then((s) => s.docs.map((d) => d.id)),
      db.collection("conversations").where("account_id", "==", accountId).get().then((s) => s.docs.map((d) => d.id)),
      db.collection("automations").where("account_id", "==", accountId).get().then((s) => s.docs.map((d) => d.id)),
      db.collection("flows").where("account_id", "==", accountId).get().then((s) => s.docs.map((d) => d.id)),
      db.collection("flow_runs").where("account_id", "==", accountId).get().then((s) => s.docs.map((d) => d.id)),
      db.collection("pipelines").where("account_id", "==", accountId).get().then((s) => s.docs.map((d) => d.id)),
      db.collection("broadcasts").where("account_id", "==", accountId).get().then((s) => s.docs.map((d) => d.id)),
      db.collection("commerce_products").where("account_id", "==", accountId).get().then((s) => s.docs.map((d) => d.id)),
    ]);

  await Promise.all([
    deleteWhere("contact_tags", "contact_id", contactIds),
    deleteWhere("contact_custom_values", "contact_id", contactIds),
    deleteWhere("messages", "conversation_id", convIds),
    deleteWhere("automation_steps", "automation_id", autoIds),
    deleteWhere("flow_nodes", "flow_id", flowIds),
    deleteWhere("flow_run_events", "flow_run_id", runIds),
    deleteWhere("pipeline_stages", "pipeline_id", pipelineIds),
    deleteWhere("broadcast_recipients", "broadcast_id", bcastIds),
    deleteWhere("commerce_variants", "product_id", prodIds),
  ]);

  const directTables = [
    "contacts",
    "conversations",
    "messages",
    "message_templates",
    "quick_replies",
    "broadcasts",
    "broadcast_recipients",
    "automations",
    "automation_logs",
    "automation_pending_executions",
    "flows",
    "flow_runs",
    "pipelines",
    "deals",
    "tags",
    "custom_fields",
    "contact_notes",
    "whatsapp_config",
    "api_keys",
    "webhook_endpoints",
    "notifications",
    "member_presence",
    "ai_configs",
    "ai_knowledge_documents",
    "ai_knowledge_chunks",
    "ai_usage_log",
    "account_invitations",
    "storage_integrations",
    "commerce_categories",
    "commerce_product_types",
    "commerce_products",
    "commerce_orders",
    "stores",
    "store_products",
    "store_coupons",
    "store_orders",
    "profiles",
  ];

  await Promise.all(
    directTables.map((tbl) => deleteWhere(tbl, "account_id", [accountId])),
  );

  await db.collection("accounts").doc(accountId).delete();
  void recomputeBroadcastCounts;
}
