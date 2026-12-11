export function shouldSignOutAfterSessionCreation(status: number): boolean {
  return status === 401;
}
