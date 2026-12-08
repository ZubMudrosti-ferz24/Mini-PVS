import type { UserPermissions } from '../types/legal';

export const PRIMARY_OWNER_EMAIL = 'kartashowyar777@gmail.com';

export function isPrimaryOwnerEmail(email: string | null | undefined): boolean {
  return (email || '').trim().toLowerCase() === PRIMARY_OWNER_EMAIL;
}

export function createEmptyPermissions(): UserPermissions {
  return {
    fullOwner: false,
    analyze: false,
    viewLaws: false,
    editLaws: false,
    viewArchive: false,
    editArchive: false,
    viewCharter: false,
    editCharter: false,
    manageAccess: false,
  };
}

export function createFullOwnerPermissions(): UserPermissions {
  return {
    fullOwner: true,
    analyze: true,
    viewLaws: true,
    editLaws: true,
    viewArchive: true,
    editArchive: true,
    viewCharter: true,
    editCharter: true,
    manageAccess: true,
  };
}

export function normalizePermissions(raw: Partial<UserPermissions> | null | undefined): UserPermissions {
  if (!raw) return createEmptyPermissions();
  if (raw.fullOwner) {
    return createFullOwnerPermissions();
  }
  const editLaws = Boolean(raw.editLaws);
  const editArchive = Boolean(raw.editArchive);
  const editCharter = Boolean(raw.editCharter);

  return {
    fullOwner: false,
    analyze: Boolean(raw.analyze),
    viewLaws: editLaws || Boolean(raw.viewLaws),
    editLaws,
    viewArchive: editArchive || Boolean(raw.viewArchive),
    editArchive,
    viewCharter: editCharter || Boolean(raw.viewCharter),
    editCharter,
    manageAccess: Boolean(raw.manageAccess),
  };
}

export function hasEffectivePermission(
  permissions: UserPermissions | null | undefined,
  key: keyof UserPermissions,
): boolean {
  if (!permissions) return false;
  if (permissions.fullOwner) return true;
  if (key === 'viewLaws' && permissions.editLaws) return true;
  if (key === 'viewArchive' && permissions.editArchive) return true;
  if (key === 'viewCharter' && permissions.editCharter) return true;
  return Boolean(permissions[key]);
}

export function canReadLawsCorpus(permissions: UserPermissions | null | undefined): boolean {
  return (
    hasEffectivePermission(permissions, 'viewLaws') ||
    hasEffectivePermission(permissions, 'editLaws') ||
    hasEffectivePermission(permissions, 'analyze')
  );
}

export function canReadCharterConfig(permissions: UserPermissions | null | undefined): boolean {
  return (
    hasEffectivePermission(permissions, 'viewCharter') ||
    hasEffectivePermission(permissions, 'editCharter') ||
    hasEffectivePermission(permissions, 'analyze')
  );
}

export function canAccessAnyFeature(permissions: UserPermissions | null | undefined): boolean {
  if (!permissions) return false;
  return (
    permissions.fullOwner ||
    permissions.analyze ||
    permissions.viewLaws ||
    permissions.editLaws ||
    permissions.viewArchive ||
    permissions.editArchive ||
    permissions.viewCharter ||
    permissions.editCharter ||
    permissions.manageAccess
  );
}

export function formatPermissionSummary(permissions: UserPermissions): string {
  if (permissions.fullOwner) return 'Полный доступ (уровень владельца)';
  const parts: string[] = [];
  if (permissions.analyze) parts.push('Анализ');
  if (permissions.editLaws) parts.push('НПА (ред.)');
  else if (permissions.viewLaws) parts.push('НПА (просмотр)');
  if (permissions.editArchive) parts.push('Архив (ред.)');
  else if (permissions.viewArchive) parts.push('Архив (просмотр)');
  if (permissions.editCharter) parts.push('ТЗ (ред.)');
  else if (permissions.viewCharter) parts.push('ТЗ (просмотр)');
  if (permissions.manageAccess) parts.push('Заявки');
  return parts.length > 0 ? parts.join(' · ') : 'Права не выбраны';
}
