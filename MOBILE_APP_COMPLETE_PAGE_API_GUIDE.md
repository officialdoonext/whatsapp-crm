# WACRM — Complete Page-by-Page Feature & API Guide (Firebase Edition)

> **Purpose:** Up-to-date engineering specification covering every page, feature, UI action, Firebase/Firestore integration, and Next.js API route currently implemented in `wacrm-main`.  
> **Supersedes / Extends:** `MOBILE_APP_API_GUIDE.txt` (which was written for the previous Supabase architecture and only covered Screens 1–16).

---

## 1. Architecture Changes Since `MOBILE_APP_API_GUIDE.txt`

| Area | Previous (`MOBILE_APP_API_GUIDE.txt`) | Current (`wacrm-main`) |
|---|---|---|
| **Authentication** | Supabase Auth (`supabase.auth.signInWithPassword`, email confirmation links) | **Firebase Auth** (`signInWithEmailAndPassword`, `createUserWithEmailAndPassword`) + server `wacrm_session` cookie via `POST /api/auth/session` (`idToken` → Firebase session cookie) |
| **Account Gate / Onboarding** | Basic auth check | Active subscription & status gate (`status: 'active' \| 'inactive'`, `expiry_date`) enforced in `src/middleware.ts`, `GET /api/account/status`, `GET /api/auth/access`, and `/onboarding` |
| **Password Reset** | Supabase redirect `/auth/callback` | 6-digit SMTP OTP flow: `POST /api/auth/forgot-password/send-code` → `POST /api/auth/forgot-password/verify-and-reset` |
| **Database** | Supabase PostgreSQL + client PostgREST | **Cloud Firestore** (`menext-c78e1`) via `POST /api/db` (`{ kind: 'query' \| 'rpc', ... }`) on web clients, and Firebase Admin SDK on API routes |
| **Realtime Updates** | Supabase Realtime WebSockets | **Firestore `onSnapshot`** listeners (`messages`, `conversations`, `member_presence`, `notifications`) filtered by `where("account_id", "==", accountId)` + `firestore.rules` |
| **Media & Storage** | Supabase Storage buckets | **Firebase Storage** (`/api/storage/firebase`) **plus** configurable **ImageKit / Cloudinary** routing (`/api/storage/upload` + `/api/integrations/storage`) |
| **WhatsApp Multi-Tenant Webhook** | Global `META_APP_SECRET` env var only | Global `META_APP_SECRET` **plus** per-tenant encrypted `app_secret` saved in `whatsapp_config` via `POST /api/whatsapp/config` |
| **Background Execution** | External Railway worker | Serverless Next.js `after()` inside `POST /api/whatsapp/webhook` + Cron endpoints (`/api/automations/cron`, `/api/flows/cron`) |
| **Mobile App Sync & New Modules** | Screens 1–16 only | Added full **Storefront & E-Commerce Suite** (`/store`, `/products`, `/categories`, `/product-types`, `/variants`, `/coupons`, `/orders`, `/payments`, `/integrations`, public `/user/[storeId]`), **AI Agents** (`/agents`), **Flow Analytics & Runs**, **Media Modal + Save As**, **Public REST API `/api/v1/*`** |

---

## 2. Mobile Login & Auth Migration Guide (Fixing Login Errors)

If an existing mobile app still uses Supabase Auth or expects Supabase responses, login fails. Use the current Firebase flow below:

1. **Sign In with Firebase Auth** (using `menext-c78e1` Firebase config: `signInWithEmailAndPassword` in Flutter/React Native/Native SDK) to obtain the user's **`idToken`**.
2. **Create Server Session (`POST /api/auth/session`)**:
   - **Body:** `{ "idToken": "<firebase_id_token>", "fullName"?: "<optional_name>" }`
   - **Behavior:** Verifies `idToken`, provisions/loads `profiles` & `accounts` in Firestore (`ensureUserProvisioned`, default `status: "inactive"` for new signups), sets httpOnly cookies (`wacrm_session`, `wacrm_access_cache`), returns `{ ok: true, user: { id, email } }`.
   - **Note for Mobile Clients:** Persist cookies from `Set-Cookie` (CookieJar) for all subsequent `/api/*` calls, **or** keep the Firebase ID token refreshed (`getIdToken(true)`) if your mobile client calls session endpoints via Cookie header.
3. **Check Activation / Expiry Gate (`GET /api/account/status`)**:
   - **Response:** `{ isAllowed: boolean, status: string, expiryDate: string | null, reason: 'unauthenticated' | 'inactive' | 'expired' | null, message: string, email: string | null }`.
   - If `isAllowed === false`, route the mobile user to the **Onboarding / Inactive Screen** (`/onboarding` equivalent), **do not sign them out** on signup — poll or let them click **Check Status**.
4. **Session Inspection & Logout**:
   - `GET /api/auth/session` → `{ user }` or `{ user: null }`
   - `DELETE /api/auth/session` → clears `wacrm_session` and `wacrm_access_cache`
   - `POST /api/auth/revoke` → revokes all Firebase refresh tokens across all devices ("Sign out everywhere") and clears cookies.

---

## 3. Page-by-Page Functionality & API Reference

### A. Root, Auth, Onboarding & Team Join Pages

#### 1. Root Redirect — `/` (`src/app/page.tsx`)
- **Features:** Server redirect immediately sending visitors to `/dashboard` (which `src/middleware.ts` intercepts to `/login` if unauthenticated or `/onboarding` if inactive/expired).
- **APIs Used:** Middleware reads `wacrm_session` / `wacrm_access_cache` and calls `GET /api/auth/access` if needed.

#### 2. Login — `/login` (`src/app/(auth)/login/page.tsx`)
- **Features:**
  - Email + password login form (pre-fills `?email=` when navigated from signup/onboarding).
  - Supports `?invite=<token>` query param to seamlessly redirect to `/join/<token>` after login.
  - Inline error display + blocked/inactive dialog handling.
- **APIs & SDK Used:**
  - Firebase Auth: `signInWithEmailAndPassword`
  - `POST /api/auth/session` (`{ idToken }`)
  - `POST /api/db` (`profiles` status check)
  - `GET /api/account/status`

#### 3. Signup — `/signup` (`src/app/(auth)/signup/page.tsx`)
- **Features:**
  - Full name, email, password registration form; supports `?invite=<token>`.
  - Keeps user signed in with `wacrm_session` after creating account and navigates to `/onboarding` (or `/join/<token>` if invited) instead of signing out.
- **APIs & SDK Used:**
  - Firebase Auth: `createUserWithEmailAndPassword`, `updateProfile`
  - `POST /api/auth/session` (`{ idToken, fullName }`)

#### 4. Forgot Password — `/forgot-password` (`src/app/(auth)/forgot-password/page.tsx`)
- **Features:**
  - Two-step OTP password reset flow:
    1. Enter email → sends 6-digit verification code via SMTP.
    2. Enter 6-digit OTP code + new password (min 6 chars) → resets password directly in Firebase Auth.
- **APIs Used:**
  - `POST /api/auth/forgot-password/send-code` (`{ email }`)
  - `POST /api/auth/forgot-password/verify-and-reset` (`{ email, code, newPassword }`)

#### 5. Reset Password — `/reset-password` (`src/app/(auth)/reset-password/page.tsx`)
- **Features:**
  - Direct OTP verification + new password entry page (supports `?email=` link).
- **APIs Used:**
  - `POST /api/auth/forgot-password/verify-and-reset` (`{ email, code, newPassword }`)

#### 6. Account Activation / Onboarding — `/onboarding` (`src/app/onboarding/page.tsx`)
- **Features:**
  - Shown when `status !== 'active'` or `expiry_date` is expired (`?reason=inactive` or `?reason=expired`).
  - Auto-syncs Firebase Auth user's `idToken` into `POST /api/auth/session` if cookie was missing, shows **Sign In** button if browser has no active Firebase session, or **Refresh / Check Status** button + WhatsApp/Call admin contact links (`buildCallAdminUrl`, `buildWhatsAppAdminUrl`).
  - Automatically redirects to `/dashboard` once `isAllowed === true`.
- **APIs Used:**
  - `GET /api/account/status`
  - `POST /api/auth/session` (re-sync if needed)
  - `DELETE /api/auth/session` + Firebase `signOut` (on Sign Out)

#### 7. Team Invite Join — `/join/[token]` (`src/app/join/[token]/page.tsx`)
- **Features:**
  - Previews workspace name, inviter/role, and expiry from invitation token.
  - Prompts login/signup if unauthenticated (`?invite=<token>`), then lets user accept invite to join the workspace.
- **APIs Used:**
  - `GET /api/invitations/[token]/peek` (RPC `peek_invitation`)
  - `POST /api/invitations/[token]/redeem` (RPC `redeem_invitation`)

---

### B. Core CRM Pages (`src/app/(dashboard)/*`)

#### 8. Dashboard Overview — `/dashboard` (`src/app/(dashboard)/dashboard/page.tsx`)
- **Features:**
  - KPI metric cards (`MetricCard`), quick actions (`QuickActions`), conversations trend chart with 7d/30d/90d tabs (`ConversationsChart`), pipeline stage donut (`PipelineDonut`), first-response time chart (`ResponseTimeChart`), and recent activity feed (`ActivityFeed`, up to 50 rows).
- **APIs / Collections Used (`POST /api/db`):**
  - `conversations`, `contacts`, `messages`, `deals`, `pipeline_stages`, `pipelines`, `broadcasts`, `automations`, `automation_logs` via `src/lib/dashboard/queries.ts`.

#### 9. Shared Inbox — `/inbox` (`src/app/(dashboard)/inbox/page.tsx`)
- **Features:**
  - **Left Panel (`ConversationList`):** Filter by `All` / `Open` / `Closed`, search by contact name/phone, filter by tag, live unread counts, nested contact + tags hydration (`*, contact:contacts(*, contact_tags(tags(*)))`), realtime inserts/updates.
  - **Center Panel (`MessageThread`):**
    - Chronological messages (24 per page + "Load older" pagination) with auto-scroll to bottom on thread open/new message.
    - Inbound/outbound bubbles: text, image, video, audio/voice note, document, location, interactive buttons/lists, templates, WhatsApp catalog/order cards, quoted swipe-replies, emoji reactions.
    - **Media Viewer Modal:** Click any image, video, audio, or document to view/play inside a modal with **Open** and **Save As / Download** actions.
    - 24-hour customer service window indicator (locks free-form text when >24h since last customer message, guides user to send a Template).
    - AI Auto-Reply banner (`AiThreadBanner`) to pause/resume bot auto-reply and assign conversation to current agent.
    - **Composer (`MessageComposer`):** Text input, AI reply draft button, Quick Replies picker, Meta Template picker, WhatsApp Catalog product/multi-product/catalog sender, file/image/video/audio/document upload, and in-browser voice note recorder (`MediaRecorder`).
  - **Right Panel (`ContactSidebar`):** Contact details, BSUID/username & phone, add/remove tags, add/delete notes, linked pipeline deals, conversation status (`open`/`closed`) and agent assignment.
- **Realtime & APIs Used:**
  - Firestore `onSnapshot` (`useRealtime` on `messages` & `conversations` where `account_id == accountId`)
  - `POST /api/db`: `conversations`, `messages`, `message_reactions`, `whatsapp_config`, `tags`, `contact_tags`, `contact_notes`, `deals`, `message_templates`, `profiles`
  - `POST /api/whatsapp/send` (`conversation_id` or `contact_id`, `message_type`: `text|template|interactive|image|video|document|audio`, `content_text`, `media_url`, `filename`, `template_name`, `template_language`, `template_params`, `template_message_params`, `interactive_payload`, `reply_to_message_id`)
  - `POST /api/whatsapp/react` (`{ message_id, emoji }`)
  - `GET /api/whatsapp/media/[mediaId]` (authenticated proxy for Meta media IDs)
  - `POST /api/storage/firebase` / `POST /api/storage/upload` (media attachments)
  - `POST /api/ai/draft` (`{ conversation_id }`)
  - `GET /api/ai/config`, `POST /api/ai/autoreply/[conversationId]` (`{ paused, assign_to_me }`)
  - `GET /api/quick-replies`
  - `GET /api/whatsapp/catalog/products`, `POST /api/whatsapp/catalog/send`

#### 10. Contacts Directory — `/contacts` (`src/app/(dashboard)/contacts/page.tsx`)
- **Features:**
  - Paginated contacts table with search, tag multi-filter, bulk selection & actions, CSV/Excel import modal (`ImportModal`), custom fields manager (`CustomFieldsManager`), create/edit contact (`ContactForm`), and slide-over/detail drawer (`ContactDetailView`) with tags, custom field values, notes, linked deals, and "Send Template / Open Chat" action.
- **APIs & RPCs Used:**
  - `POST /api/db`: `contacts`, `tags`, `contact_tags`, `contact_notes`, `custom_fields`, `contact_custom_values`, `deals`, RPC `filter_contacts_by_tags`
  - `POST /api/contacts/[id]/tags` (`{ tag_id }`), `DELETE /api/contacts/[id]/tags`
  - `POST /api/whatsapp/send` (initiate template message from contact detail)

#### 11. Pipelines & Deals — `/pipelines` (`src/app/(dashboard)/pipelines/page.tsx`)
- **Features:**
  - Multi-pipeline switcher, Kanban drag-and-drop board (`PipelineBoard`), stage configuration (`PipelineSettings`), deal create/edit modal (`DealForm` linking contact, assignee, stage, monetary value in account currency, won/lost status), and funnel analytics (`PipelineAnalytics`).
- **APIs Used (`POST /api/db`):**
  - `pipelines`, `pipeline_stages`, `deals`, `contacts`, `profiles`, `conversations`.

#### 12. Broadcasts — `/broadcasts`, `/broadcasts/new`, `/broadcasts/[id]`
- **Pages:**
  - `/broadcasts` (`src/app/(dashboard)/broadcasts/page.tsx`): Campaign list table, status, sent/delivered/read/replied/failed metrics.
  - `/broadcasts/new` (`src/app/(dashboard)/broadcasts/new/page.tsx`): 4-step wizard (`Step1ChooseTemplate`, `Step2SelectAudience`, `Step3Personalize`, `Step4ScheduleSend`).
  - `/broadcasts/[id]` (`src/app/(dashboard)/broadcasts/[id]/page.tsx`): Per-recipient status table, live refresh, pause/cancel/resume failed or pending recipients.
- **APIs Used:**
  - `POST /api/db`: `broadcasts`, `broadcast_recipients`, `message_templates`, `tags`, `custom_fields`, `contacts`, `contact_custom_values` (RPC `create_broadcast_with_recipients`)
  - `POST /api/whatsapp/broadcast`
  - `POST /api/whatsapp/broadcast/[id]/status`
  - `POST /api/whatsapp/broadcast/[id]/resume` (`{ scope }`)

---

### C. Automations, Visual Flows & AI Agents

#### 13. Automations — `/automations`, `/automations/new`, `/automations/[id]/edit`, `/automations/[id]/logs`
- **Pages:**
  - `/automations` (`src/app/(dashboard)/automations/page.tsx`): List automations, toggle active/inactive, duplicate, delete.
  - `/automations/new` (`src/app/(dashboard)/automations/new/page.tsx`): Visual step-tree builder (`AutomationBuilder`) with starter templates (`getTemplate`).
  - `/automations/[id]/edit` (`src/app/(dashboard)/automations/[id]/edit/page.tsx`): Edit existing trigger (`new_message_received`, `keyword_match`, `new_contact_created`, `tag_added`, `interactive_reply`, etc.) and steps (`send_message`, `send_template`, `send_interactive`, `wait_for_reply`, `delay`, `condition`, `add_tag`, `remove_tag`, `update_contact_field`, `assign_agent`, `create_deal`, `send_webhook`, etc.).
  - `/automations/[id]/logs` (`src/app/(dashboard)/automations/[id]/logs/page.tsx`): Execution audit logs with per-step status (`success`/`failed`/`waiting`) and error details.
- **APIs Used:**
  - `GET /api/automations`, `POST /api/automations`
  - `GET /api/automations/[id]`, `PATCH /api/automations/[id]`, `DELETE /api/automations/[id]`
  - `POST /api/automations/[id]/duplicate`
  - `POST /api/automations/engine` (manual trigger `{ trigger_type, contact_id, context }`)
  - `GET /api/automations/cron` (processes delayed `automation_pending_executions`)
  - `POST /api/db`: `automations`, `automation_logs`, `tags`, `message_templates`, `custom_fields`, `pipelines`, `pipeline_stages`
  - `GET /api/account/members` (for agent assignment step)

#### 14. Visual Flows — `/flows`, `/flows/[id]`, `/flows/[id]/analytics`, `/flows/[id]/runs`
- **Pages:**
  - `/flows` (`src/app/(dashboard)/flows/page.tsx`): List flows, create blank or from starter templates, activate/deactivate, delete.
  - `/flows/[id]` (`src/app/(dashboard)/flows/[id]/page.tsx`): React Flow visual node editor (`FlowEditorShell`) with message, media, interactive buttons/list, collect_input, condition, delay, webhook, tag, assign, AI handoff nodes.
  - `/flows/[id]/analytics` (`src/app/(dashboard)/flows/[id]/analytics/page.tsx`): Conversion funnel metrics, run search, CSV export, run inspection.
  - `/flows/[id]/runs` (`src/app/(dashboard)/flows/[id]/runs/page.tsx`): Latest 50 runs + expandable `flow_run_events` timeline, manual resume/cancel/delete.
- **APIs Used:**
  - `GET /api/flows`, `POST /api/flows` (`{ template_slug, name, trigger_type, description, trigger_config }`)
  - `GET /api/flows/templates`
  - `GET /api/flows/[id]`, `PUT /api/flows/[id]`, `DELETE /api/flows/[id]`
  - `POST /api/flows/[id]/activate`
  - `GET /api/flows/[id]/runs` (`?runId=`), `PATCH /api/flows/[id]/runs`, `DELETE /api/flows/[id]/runs`
  - `GET /api/flows/cron` (processes timed waits/delays in `flow_runs`)

#### 15. AI Agents & Playground — `/agents` (`src/app/(dashboard)/agents/page.tsx`)
- **Features:**
  - Grouped rail tabs (`?tab=playground|setup|usage`):
    - **Playground (`AiPlayground`):** Test system prompt & RAG knowledge replies interactively before enabling auto-reply.
    - **Setup (`AiConfig` + Knowledge Base):** Configure provider, model, base URL, API key, embeddings key, system prompt, `is_active`, `auto_reply_enabled`, `auto_reply_max_per_conversation`, `handoff_agent_id`; test credentials; manage & reindex knowledge documents.
    - **Usage (`AiUsageCard`):** Token/cost log over N days (`admin+`).
- **APIs Used:**
  - `GET /api/ai/config`, `POST /api/ai/config`, `DELETE /api/ai/config`
  - `POST /api/ai/test`
  - `POST /api/ai/playground` (`{ messages }`)
  - `GET /api/ai/usage` (`?days=`)
  - `GET /api/ai/knowledge`, `POST /api/ai/knowledge`, `GET/PATCH/DELETE /api/ai/knowledge/[id]`, `POST /api/ai/knowledge/reindex`

#### 16. Notifications — `/notifications` (`src/app/(dashboard)/notifications/page.tsx`)
- **Features:**
  - Real-time notification feed (inbound message alerts, mentions, order/system alerts), mark individual or all as read, deep-link into inbox conversation (`/inbox?c=<id>`).
- **APIs & Realtime Used:**
  - `POST /api/db` (`notifications` table) + Firestore `onSnapshot` (`notifications` where `account_id == accountId`)
  - Mobile push delivery via FCM HTTP v1 (`menext-app-4c541` in `src/lib/notifications/push-service.ts`).

---

### D. E-Commerce, Storefront & Integrations (NEW vs `MOBILE_APP_API_GUIDE.txt`)

#### 17. WhatsApp Commerce & Catalog — `/commerce` (`src/app/(dashboard)/commerce/page.tsx`)
- **Features:**
  - View WhatsApp Catalog orders, revenue/pending/paid KPI cards, status filter, search, update order status, generate in-chat payment links (`pay-link`), and view synced Meta catalog products.
- **APIs Used:**
  - `GET /api/whatsapp/commerce/orders` (`?status=&limit=`)
  - `POST /api/whatsapp/commerce/orders/[id]/pay-link`
  - `PATCH /api/whatsapp/commerce/orders/[id]/status`
  - `GET /api/whatsapp/catalog/products` (`?q=&category=&limit=`), `POST /api/whatsapp/catalog/products`
  - `POST /api/whatsapp/catalog/sync`
  - `POST /api/whatsapp/catalog/send`

#### 18. Store Orders — `/orders` (`src/app/(dashboard)/orders/page.tsx`)
- **Features:**
  - Storefront customer orders dashboard with status tabs, date-range presets (`today`, `yesterday`, `this_week`, `last_week`, `this_month`, `last_month`, `this_year`, custom range), search by order number/customer name/phone, order details modal, stage transitions (`order_status` + `note`) triggering WhatsApp order notifications (`sendOrderStageNotification`).
- **APIs Used:**
  - `GET /api/commerce/orders` (`?page=&limit=&status=&search=&startDate=&endDate=`)
  - `PUT /api/commerce/orders` (`{ id, order_status, note }`)

#### 19. Payments Hub — `/payments` (`src/app/(dashboard)/payments/page.tsx`)
- **Features:**
  - Gateway & UPI roadmap/coming-soon overview page (`ComingSoonPage` listing Multi-Gateway Processing, UPI Dynamic QR & Links, Refunds & Adjustments, Automated Reconciliation). Active online gateway credentials are configured in `/store` (Cashfree/Razorpay/PhonePe for storefront) and `/settings?tab=commerce` (for WhatsApp Commerce).
- **Related Webhook:**
  - `POST /api/whatsapp/payments/webhook` (Razorpay & Stripe payment confirmation webhook updating `commerce_orders` and `messages`).

#### 20. Store Setup & Configuration — `/store` (`src/app/(dashboard)/store/page.tsx`)
- **Features:**
  - Create/edit storefront profile (name, mobile number, address, compressed logo upload), business hours (`opening_time`, `closing_time`), working days selector, manual open/closed override switch, real-time open/closed badge (`computeStoreStatus`), storefront share link & preview (`/user/[storeId]`), payment gateway setup (COD, Cashfree, Razorpay, PhonePe), and WhatsApp order-stage notification templates selector.
- **APIs Used:**
  - `GET /api/commerce/store`, `POST /api/commerce/store`, `PUT /api/commerce/store`
  - `GET /api/commerce/templates` (approved WhatsApp templates for order stage alerts)
  - `POST /api/storage/upload` (store logo upload)

#### 21. Store Products — `/products` (`src/app/(dashboard)/products/page.tsx`)
- **Features:**
  - Paginated product grid/list (`PAGE_SIZE = 24`), search by name/short code, filter by product type (`Veg`, `Non-Veg`, custom product types).
  - Add/Edit Product modal: name, short code, description, category, product type, list price & sale price, tax config (inclusive/exclusive, tax %, CGST %, SGST %), variant pricing combinations (`ProductVariantItem`), optional nutrition composition rows, multi-image upload (compressed to 80KB).
  - **Bulk Excel/CSV Import (`BulkUploadModal`):** Download sample `.xlsx`/`.csv` template and bulk-import products, auto-creating missing categories/variants.
- **APIs Used:**
  - `GET /api/commerce/products` (`?page=&limit=&search=&product_type=`), `POST`, `PUT`, `DELETE` (`?id=`)
  - `GET /api/commerce/product-types`
  - `GET /api/commerce/variants`
  - `GET /api/commerce/products/sample-excel` (`?format=xlsx|csv`)
  - `POST /api/commerce/products/bulk`
  - `POST /api/storage/upload`

#### 22. Store Categories — `/categories` (`src/app/(dashboard)/categories/page.tsx`)
- **Features:** Paginated list, search, create category (`name`, `description`), delete category.
- **APIs Used:**
  - `GET /api/commerce/categories` (`?page=&limit=&search=`), `POST /api/commerce/categories`, `DELETE /api/commerce/categories?id=<id>`

#### 23. Product Types — `/product-types` (`src/app/(dashboard)/product-types/page.tsx`)
- **Features:** Paginated list, search, create/edit/delete product classification types (e.g., Veg, Non-Veg, Egg, Beverages, etc.).
- **APIs Used:**
  - `GET /api/commerce/product-types` (`?page=&limit=&search=`), `POST`, `PUT`, `DELETE` (`?id=`)

#### 24. Product Variants — `/variants` (`src/app/(dashboard)/variants/page.tsx`)
- **Features:** Paginated list, search, create variant templates (`label`, `description`, `options` array such as Size: S/M/L), delete variant.
- **APIs Used:**
  - `GET /api/commerce/variants` (`?page=&limit=&search=`), `POST`, `DELETE` (`?id=`)

#### 25. Store Coupons — `/coupons` (`src/app/(dashboard)/coupons/page.tsx`)
- **Features:** Create & manage promo codes (`order` or `product` level, `flat` or `percentage` discount, min order value, max discount cap, validity window, usage limit, active toggle), filter by type, search, copy code, delete.
- **APIs Used:**
  - `GET /api/commerce/coupons` (`?type=&search=`), `POST`, `PUT`, `DELETE` (`?id=`)

#### 26. Cloud Storage Integrations — `/integrations` (`src/app/(dashboard)/integrations/page.tsx`)
- **Features:**
  - Configure third-party media CDN credentials: **ImageKit** (`publicKey`, `privateKey`, `urlEndpoint`) and **Cloudinary** (`cloudName`, `apiKey`, `apiSecret`, `uploadPreset`).
  - Set per-media-type routing preferences (`images`, `documents`, `videos`, `audio` → `imagekit` or `cloudinary`) used by `POST /api/storage/upload`.
- **APIs Used:**
  - `GET /api/integrations/storage`, `POST /api/integrations/storage` (`{ imagekit_config, cloudinary_config, media_preferences }`)

#### 27. Public Customer Storefront — `/user/[storeId]` (`src/app/user/[storeId]/page.tsx`)
- **Features:** *(Public unauthenticated customer ordering web app)*
  - Store header with live Open/Closed status, address, phone, working hours.
  - Category tabs, product search, variant selector modal, shopping cart drawer, coupon code picker & discount validation, saved delivery address + browser geolocation coordinates, COD or Cashfree online checkout verification, and order confirmation screen.
- **APIs Used:**
  - `GET /api/user/store/[storeId]` (`?page=&limit=&category=&search=`)
  - `GET /api/user/coupons/[storeId]`
  - `POST /api/user/payment/cashfree/session` (`{ storeId, amount, customerName, customerMobile, customerEmail }`)
  - `POST /api/user/payment/cashfree/verify` (`{ storeId, orderId }`)
  - `POST /api/user/orders` (`{ store_id, customer_name, customer_mobile, delivery_address, items, subtotal, discount_amount, coupon_code, tax_amount, delivery_fee, total_amount, payment_method, payment_details, notes }`)

---

### E. Settings & Workspace Administration (`/settings?tab=...`)

`src/app/(dashboard)/settings/page.tsx` renders 12 grouped sections (`src/components/settings/settings-sections.ts`):

| Tab (`?tab=`) | Component | Features & Actions | APIs / Collections Used |
|---|---|---|---|
| `overview` | `SettingsOverview` | Summary cards: WhatsApp connection status, templates count, tags/fields count, team members/invites | `GET /api/whatsapp/config`, `GET /api/account/members`, `GET /api/account/invitations`, `POST /api/db` (`message_templates`, `tags`, `custom_fields`) |
| `profile` | `ProfileForm` | Update full name and avatar image | `POST /api/storage/firebase` (`avatars`), `POST /api/db` (`profiles`), Firebase `updateProfile` |
| `security` | `SecurityPanel`, `DeleteAccountCard` | Change password (re-authenticates in Firebase Auth), Sign out everywhere, Two-step email OTP permanent account deletion | Firebase Auth (`reauthenticateWithCredential`, `updatePassword`), `POST /api/auth/revoke`, `POST /api/account/delete/send-code`, `POST /api/account/delete/confirm` |
| `appearance` | `AppearancePanel` | Choose color theme (`violet`, `emerald`, `cobalt`, `amber`, `rose`) and mode (`light`, `dark`) | Client state / `localStorage` (`wacrm.theme`, `wacrm.mode`) |
| `whatsapp` | `WhatsAppConfig` | Save `phone_number_id`, `waba_id`, encrypted `access_token`, `verify_token`, **per-tenant `app_secret`**, optional 2FA `pin`; verify registration; reset config | `GET / POST / DELETE /api/whatsapp/config`, `GET /api/whatsapp/config/verify-registration` |
| `templates` | `TemplateManager` | List Meta templates, Sync from Meta, Submit new template (with header media upload, body, footer, buttons), Edit/Resubmit, Delete | `POST /api/whatsapp/templates/sync`, `POST /api/whatsapp/templates/submit`, `PATCH / DELETE /api/whatsapp/templates/[id]`, `POST /api/db` (`message_templates`) |
| `quick-replies` | `QuickRepliesManager` | Create/edit/delete reusable text or interactive button/list quick replies | `GET / POST /api/quick-replies`, `PATCH / DELETE /api/quick-replies/[id]` |
| `fields` | `FieldsAndTagsPanel`, `TagManager`, `CustomFieldsManager` | Manage contact tags (name, color) and contact custom fields (text/number/date/select) | `POST /api/db` (`tags`, `custom_fields`) |
| `deals` | `DealsSettings` | Configure workspace `default_currency` | `POST /api/db` (`accounts`) / `GET / PATCH /api/account` |
| `commerce` | `CommerceSettings` | Connect Meta Commerce `catalog_id`, sync catalog products, configure WhatsApp in-chat payment provider & auto payment link | `GET / POST /api/whatsapp/commerce/config`, `GET /api/whatsapp/catalog/products`, `POST /api/whatsapp/catalog/sync` |
| `members` | `MembersTab`, `InviteMemberDialog` | List workspace members & pending invites, generate invite link (`owner`/`admin`), change role (`set_member_role`), remove member (`remove_account_member`), transfer ownership (`transfer_account_ownership`) | `GET /api/account/members`, `PATCH / DELETE /api/account/members/[userId]`, `GET / POST /api/account/invitations`, `DELETE /api/account/invitations/[id]`, `POST /api/account/transfer-ownership` |
| `api` | `ApiKeysSettings` | Create/revoke scoped REST API keys (`wacrm_...`) + inspect `/api/v1/*` usage | `GET / POST /api/account/api-keys`, `DELETE /api/account/api-keys/[id]` |

---

## 4. Public REST API (`/api/v1/*`, Bearer API Key Auth)

Used by external integrations and webhooks (`Authorization: Bearer <api_key>`):
- `GET /api/v1/me` — Verify API key, account name, and granted scopes
- `GET / POST /api/v1/contacts` (`?search=&tag=`) & `GET / PATCH /api/v1/contacts/[id]`
- `GET /api/v1/conversations` (`?status=&contact_id=`), `GET /api/v1/conversations/[id]`, `GET /api/v1/conversations/[id]/messages`
- `POST /api/v1/messages` (`{ to, type, text, template, interactive_payload, media_url, name, filename, reply_to_message_id }`)
- `POST /api/v1/broadcasts` & `GET /api/v1/broadcasts/[id]`
- `GET / POST /api/v1/webhooks` & `GET / PATCH / DELETE /api/v1/webhooks/[id]`

---

## 5. Summary Checklist for Mobile App Parity

1. **Replace Supabase SDK completely** with **Firebase Auth + Firestore (`onSnapshot`)** + **`POST /api/auth/session` + `GET /api/account/status` + `POST /api/db` + `/api/storage/firebase`** (or `/api/storage/upload` for ImageKit/Cloudinary).
2. **Add Onboarding & Expiry Gate** after login (`isAllowed === false` → hold user on Onboarding screen polling `/api/account/status` without signing out).
3. **Update Forgot Password** to call `/api/auth/forgot-password/send-code` and `/api/auth/forgot-password/verify-and-reset`.
4. **Add New Screens/Tabs:** `/store`, `/products`, `/categories`, `/product-types`, `/variants`, `/coupons`, `/orders`, `/payments`, `/integrations`, `/agents` (Playground/Setup/Usage), `/automations/[id]/logs`, `/flows/[id]/analytics`, `/flows/[id]/runs`, and **per-tenant `app_secret`** in WhatsApp Settings.
5. **Update Inbox Media Viewer** to open images, videos, audio, and documents in a modal with **Open** + **Save As / Download** actions and scroll-to-bottom on conversation open.
