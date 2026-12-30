import {
  createAdminClient,
  type AdminDbClient,
  type AppDbClient,
} from '@/lib/firebase/server-client'

export type { AdminDbClient, AppDbClient }

export function firebaseAdmin(): AdminDbClient {
  return createAdminClient()
}

export const supabaseAdmin = firebaseAdmin
