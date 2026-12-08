# Security Specification & Red Team Audit (Firestore Rules)

## 1. Data Invariants
1. A chamber document (`/chambers/{chamberId}`) can only be created or modified by its `ownerId` or the verified platform admin (`kartashowyar777@gmail.com`).
2. User PII (`email`) is strictly isolated inside `/users/{userId}/private/profile` (readable only by `userId` or admin) and inside `/chambers/{chamberId}/invites/{inviteId}` (single-doc `get` only if verified email matches or wildcard invite token is known; never listable by non-owners).
3. Membership in `/chambers/{chamberId}/members/{memberUid}` grants read access to `/chambers/{chamberId}/acts` and `/chambers/{chamberId}/cases`. A user cannot self-assign `owner` or `editor` role without a matching active invite document in `/chambers/{chamberId}/invites/{inviteCode}` (verified via `get()`).
4. Every string field has strict `.size()` bounds and ID path parameters validate against `^[a-zA-Z0-9_\-]+$`.
5. Timestamps (`createdAt`, `updatedAt`) are strictly enforced against `request.time`.
6. Immutable ownership/parent fields (`ownerId`, `authorId`, `chamberId`, `actId`, `createdAt`) cannot be altered on update.
7. Shared chamber settings (`/chambers/{chamberId}/settings/charter`) are readable only by verified chamber members (`get` only, `list` disabled) and writable only by `owner` or `editor` roles.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated read/list on acts**: `GET /chambers/orlando/acts` with `auth == null`.
2. **Unverified email write**: `CREATE /chambers/orlando/acts/uk_sa` with `email_verified: false`.
3. **PII leak attempt**: User B calling `GET /users/userA/private/profile`.
4. **Invite scraping**: Non-owner calling `LIST /chambers/orlando/invites`.
5. **Self-assigned owner privilege escalation**: Outsider calling `CREATE /chambers/orlando/members/outsiderUid` with `role: 'owner'` and fake `inviteCode`.
6. **Role mismatch on invite redemption**: Invited `'analyst'` trying to write `role: 'editor'` in `members/{uid}`.
7. **Shadow field injection**: Editor creating `LawAct` with an extra undeclared field `{ isOfficial: true }`.
8. **ID Poisoning**: Creating an act with `{actId}` exceeding 128 chars or containing invalid symbols.
9. **Resource exhaustion**: Creating `LegalCase` with `inputFacts` > 40,000 chars or `citedActs` > 30 items.
10. **Immutable timestamp / author spoofing**: Creating `LegalCase` with `authorId: 'someone_else'` or `createdAt` in the past.
11. **Analyst mutating legislation**: Member with `role: 'analyst'` attempting `UPDATE` or `DELETE` on `/chambers/orlando/acts/uk_sa`.
12. **Blanket list / cross-chamber read**: Authenticated user not in `chambers/otherChamber/members` calling `LIST /chambers/otherChamber/cases`.
