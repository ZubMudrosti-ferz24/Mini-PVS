# Security Specification & Red Team Audit (Firestore Rules)

## 1. Data Invariants
1. Zero-leak default isolation: Unapproved or newly signed-in users can read and create ONLY their own `/accessRequests/{uid}` record (`status: 'pending'`, `chamberId: ''`, all permission booleans `false`) and their private profile `/users/{uid}/private/profile`. They have zero read or write access to any `/chambers/{chamberId}` document or subcollection.
2. Verified primary owner (`kartashowyar777@gmail.com` with `email_verified == true`) always holds full administrative control over `/accessRequests` and `/chambers/{chamberId}` (`isAdmin()`).
3. Approval & granular permissions in `/accessRequests/{uid}` (`status: 'approved'`, matching `chamberId`) strictly gate all chamber subcollections:
   - `acts` / `chunks` read requires `fullOwner || viewLaws || editLaws || analyze`; mutation requires `fullOwner || editLaws`.
   - `cases` read requires `fullOwner || viewArchive || editArchive`; creation/mutation/deletion requires `fullOwner || editArchive`.
   - `settings/charter` read requires `fullOwner || viewCharter || editCharter || analyze`; mutation requires `fullOwner || editCharter`.
   - `settings/llm` read requires approved chamber membership (`canReadChamber`); mutation/deletion is strictly restricted to `isAdmin()` or `fullOwner`.
   - `auditLogs` read (`get`/`list`) is strictly restricted to `isAdmin()` or `fullOwner`; client writes (`create`/`update`/`delete`) are unconditionally denied (`false`), as entries are written exclusively by server Firebase Admin SDK.
   - `usage/{dateKey}` client reads and writes are unconditionally denied (`false`); daily token/request counters are maintained exclusively by server Firebase Admin SDK and served to authorized users via `/api/usage`.
   - `/accessRequests` list/review requires `isAdmin()` or an approved user with `fullOwner || manageAccess`.
4. A delegated `manageAccess` user cannot modify or delete the primary owner's access record (`kartashowyar777@gmail.com`), and cannot grant `fullOwner: true` unless they already hold `fullOwner: true`.
5. Every string field has strict `.size()` bounds, IDs validate against `^[a-zA-Z0-9_\-]+$`, timestamps (`createdAt`, `requestedAt`, `updatedAt`) enforce `request.time`, and immutable fields cannot change on update.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated read/list on acts or accessRequests**: `GET /chambers/orlando/acts` or `GET /accessRequests/u1` with `auth == null`.
2. **Unverified email write**: `CREATE /accessRequests/u1` or `CREATE /chambers/orlando/acts/uk_sa` with `email_verified: false`.
3. **Self-approval privilege escalation**: Non-owner calling `CREATE /accessRequests/u1` with `status: 'approved'` or `permissions.analyze: true` or `chamberId: 'orlando_123'`.
4. **Self-update permission escalation**: Pending user calling `UPDATE /accessRequests/u1` changing `status` to `'approved'` or flipping any boolean in `permissions`.
5. **Cross-user access request scraping**: Pending or regular approved user (without `manageAccess`) calling `GET /accessRequests/otherUid` or `LIST /accessRequests`.
6. **Delegated manager tampering with primary owner**: Approved user with `manageAccess: true` (non-admin) calling `UPDATE` or `DELETE` on primary owner's `/accessRequests/{ownerUid}` doc.
7. **Unauthorized chamber creation**: Non-admin signed-in user calling `CREATE /chambers/rogueChamber`.
8. **Shadow field injection**: User creating `AccessRequest` or `LawAct` with an extra undeclared field `{ isVerified: true }`.
9. **ID Poisoning**: Creating any doc with `{actId}` or `{userId}` exceeding 128 chars or containing invalid symbols.
10. **Granular permission bypass (Laws)**: Approved user with `analyze: true, editLaws: false` attempting `CREATE` / `UPDATE` / `DELETE` on `/chambers/orlando/acts/uk_sa`.
11. **Granular permission bypass (Archive & Charter)**: Approved user with `viewArchive: true, editArchive: false` attempting `CREATE /chambers/orlando/cases/c1`, or `viewCharter: true, editCharter: false` attempting `UPDATE /chambers/orlando/settings/charter`.
12. **Cross-chamber / revoked access leak**: User with `status: 'rejected'` or approved for `chamberA` attempting `LIST /chambers/chamberB/acts` or `GET /chambers/chamberB/cases/c1`.
