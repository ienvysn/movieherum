// Server only: this key bypasses row-level security. Never import it from a page or component.
import { createClient } from "@supabase/supabase-js";

// Vercel builds the API routes without the secret key, so fall back to the read-only one there.
export const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
  { auth: { persistSession: false } }
);
