export const ACCESS_PERMISSION_KEYS = [
  'fullOwner',
  'analyze',
  'viewLaws',
  'editLaws',
  'viewArchive',
  'editArchive',
  'viewCharter',
  'editCharter',
  'manageAccess',
] as const;

export type AccessPermissionKey = typeof ACCESS_PERMISSION_KEYS[number];
export type AccessPermissionMap = Partial<Record<AccessPermissionKey, boolean>>;

/**
 * Non-owner access managers may delegate only permissions they personally hold.
 * Full owners retain the ability to assign any permission.
 */
export function canGrantAccessPermissions(
  actorPermissions: AccessPermissionMap,
  requestedPermissions: AccessPermissionMap,
  actorIsFullOwner: boolean,
): boolean {
  if (actorIsFullOwner) return true;
  return ACCESS_PERMISSION_KEYS.every((key) =>
    requestedPermissions[key] !== true || actorPermissions[key] === true,
  );
}
