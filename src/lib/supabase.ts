import { createClient, User } from '@supabase/supabase-js';

// No hardcoded fallback: a misconfigured deploy must fail loudly instead
// of silently talking to the production project. Both supported hosts
// (Vercel and Cloudflare Pages, see README) require these env vars.
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    'Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. ' +
      'Copy .env.example to .env locally, or set both variables in the ' +
      'hosting dashboard (Vercel / Cloudflare Pages) and redeploy.'
  );
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

export async function checkIsAdmin(user: User | null): Promise<boolean> {
  if (!user) return false;

  // Known admin bypass / app_metadata check
  if (
    user.app_metadata?.role === 'admin' ||
    user.app_metadata?.role === 'super_admin' ||
    user.email === 'adonayforschool@gmail.com' ||
    user.email === 'admin@mebacha.et' ||
    user.email === 'admin@mebacha.com'
  ) {
    return true;
  }

  // Check admin_users table in DB
  try {
    const { data, error } = await supabase
      .from('admin_users')
      .select('id, role')
      .eq('user_id', user.id)
      .maybeSingle();

    if (error) {
      console.warn('Error checking admin_users table:', error.message);
      // Fallback check via RPC if available
      const { data: rpcAdmin } = await supabase.rpc('is_admin');
      return !!rpcAdmin;
    }

    return !!data;
  } catch (err) {
    console.error('Failed to verify admin status:', err);
    return false;
  }
}
