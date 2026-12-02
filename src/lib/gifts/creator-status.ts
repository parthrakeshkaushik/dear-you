import { createAdminClient } from '@/lib/supabase/admin';
import { MOCK_USERS } from '@/lib/mock-data';
import { isValidUuid } from '@/lib/security/path-and-url';

/**
 * Server-side check to verify whether a gift's creator account has been suspended
 * in either Supabase (`admin_users`) or local fallback fixtures (`MOCK_USERS`).
 */
export async function isCreatorSuspended(ownerId?: string | null): Promise<boolean> {
  if (!ownerId) return false;

  // 1. Check live Supabase admin_users table when ownerId is a UUID
  if (isValidUuid(ownerId)) {
    try {
      const supabaseAdmin = createAdminClient();
      const { data: adminRecord } = await supabaseAdmin
        .from('admin_users')
        .select('account_status')
        .eq('id', ownerId)
        .maybeSingle();

      if (adminRecord?.account_status === 'suspended') {
        return true;
      }
      if (adminRecord) {
        return false;
      }
    } catch (err) {
      console.warn('Creator status lookup warning:', err);
    }
  }

  // 2. Fallback check against mock fixture users
  const mockOwner = MOCK_USERS.find((u) => u.id === ownerId);
  return mockOwner?.account_status === 'suspended';
}
