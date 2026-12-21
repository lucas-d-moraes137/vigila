import { createClient } from '@supabase/supabase-js';

const supabaseUrl =
  import.meta.env.VITE_SUPABASE_URL ||
  'https://vcxdudaligwfbejpgdsu.supabase.co';

const supabaseAnonKey =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  'sb_publishable_bj6JXCNwuuwiVNLCiBxjbw_XnI7CtTI';

export const supabase = createClient(supabaseUrl, supabaseAnonKey);