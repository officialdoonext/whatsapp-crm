-- ============================================================
-- 063_whatsapp_config_app_secret.sql
--
-- Allow each tenant account to store its own encrypted Meta App Secret
-- in Settings → WhatsApp instead of requiring comma-separated values
-- in the deployment-wide META_APP_SECRET env var.
-- ============================================================

ALTER TABLE whatsapp_config
  ADD COLUMN IF NOT EXISTS app_secret TEXT;
