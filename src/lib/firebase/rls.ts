import { hasMinRole, type AccountRole } from "@/lib/auth/roles";

export interface CallerAccess {
  userId: string;
  accountId: string;
  role: AccountRole;
}

export type DbAction = "select" | "insert" | "update" | "upsert" | "delete";

// Collections that belong directly to an account via `account_id`.
export const ACCOUNT_SCOPED_TABLES = new Set([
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
]);

// Child tables scoped via their parent entity in the caller's account.
export const PARENT_SCOPED_TABLES: Record<
  string,
  { fk: string; parentTable: string }
> = {
  contact_tags: { fk: "contact_id", parentTable: "contacts" },
  contact_custom_values: { fk: "contact_id", parentTable: "contacts" },
  automation_steps: { fk: "automation_id", parentTable: "automations" },
  flow_nodes: { fk: "flow_id", parentTable: "flows" },
  flow_run_events: { fk: "flow_run_id", parentTable: "flow_runs" },
  pipeline_stages: { fk: "pipeline_id", parentTable: "pipelines" },
  message_reactions: { fk: "message_id", parentTable: "messages" },
  commerce_variants: { fk: "product_id", parentTable: "commerce_products" },
};

// Tables strictly requiring admin+ for writes (mirrors Supabase settings RLS).
const ADMIN_WRITE_TABLES = new Set([
  "accounts",
  "whatsapp_config",
  "api_keys",
  "webhook_endpoints",
  "account_invitations",
  "ai_configs",
  "ai_knowledge_documents",
  "ai_knowledge_chunks",
  "storage_integrations",
  "pipelines",
  "pipeline_stages",
  "automations",
  "automation_steps",
  "flows",
  "flow_nodes",
  "message_templates",
  "custom_fields",
  "stores",
  "store_coupons",
  "store_products",
  "commerce_categories",
  "commerce_product_types",
  "commerce_products",
  "commerce_variants",
]);

// Viewer role is read-only (except own profile/presence).
const AGENT_WRITE_TABLES = new Set([
  "contacts",
  "contact_tags",
  "contact_custom_values",
  "contact_notes",
  "conversations",
  "messages",
  "message_reactions",
  "quick_replies",
  "broadcasts",
  "broadcast_recipients",
  "deals",
  "tags",
  "notifications",
  "commerce_orders",
  "store_orders",
]);

const FORBIDDEN_CLIENT_TABLES = new Set([
  "automation_logs",
  "automation_pending_executions",
  "flow_runs",
  "flow_run_events",
  "ai_usage_log",
]);

export function authorizeClientDbAction(
  caller: CallerAccess,
  table: string,
  action: DbAction,
): { allowed: boolean; reason?: string } {
  if (!table || typeof table !== "string") {
    return { allowed: false, reason: "Invalid table" };
  }

  // Self-service tables
  if (table === "profiles") {
    if (action === "select" || action === "update") {
      return { allowed: true };
    }
    return { allowed: false, reason: "Profiles cannot be created or deleted directly" };
  }

  if (table === "member_presence") {
    if (action === "select" || action === "insert" || action === "update" || action === "upsert") {
      return { allowed: true };
    }
    return { allowed: false, reason: "Forbidden" };
  }

  if (table === "accounts") {
    if (action === "select") return { allowed: true };
    if (action === "update" && hasMinRole(caller.role, "admin")) {
      return { allowed: true };
    }
    return { allowed: false, reason: "Only admins can modify account settings" };
  }

  if (action === "select") {
    if (
      ACCOUNT_SCOPED_TABLES.has(table) ||
      Boolean(PARENT_SCOPED_TABLES[table])
    ) {
      return { allowed: true };
    }
    return { allowed: false, reason: `Table ${table} is not accessible` };
  }

  // Write checks
  if (FORBIDDEN_CLIENT_TABLES.has(table)) {
    return { allowed: false, reason: `Table ${table} is read-only from client` };
  }

  if (ADMIN_WRITE_TABLES.has(table)) {
    if (!hasMinRole(caller.role, "admin")) {
      return { allowed: false, reason: "Requires admin role or higher" };
    }
    return { allowed: true };
  }

  if (AGENT_WRITE_TABLES.has(table)) {
    if (!hasMinRole(caller.role, "agent")) {
      return { allowed: false, reason: "Viewers have read-only access" };
    }
    return { allowed: true };
  }

  return { allowed: false, reason: `Access denied for ${table}` };
}
