import { isPrimaryOwnerEmail } from '../src/utils/permissions';

/**
 * OWNER_UID is the authoritative server-side owner identity when configured.
 * The legacy email fallback remains only for deployments not yet migrated.
 */
export function isPrimaryOwnerIdentity(
  uid: string,
  email: string | null | undefined,
  configuredOwnerUid = process.env.OWNER_UID,
): boolean {
  const ownerUid = typeof configuredOwnerUid === 'string' ? configuredOwnerUid.trim() : '';
  if (ownerUid) return uid === ownerUid;
  return isPrimaryOwnerEmail(email);
}
