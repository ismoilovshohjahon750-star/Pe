# Security Specification: Allowlisted User Personalization (Firestore)

## 1. Data Invariants
1. Only authenticated users (`request.auth != null && request.auth.token.email_verified == true`) whose email strictly matches one of the two allowlisted operators (`husniddinbohodirov22@gmail.com` or `ismoilovshohjahon750@gmail.com`) can access any document.
2. No user can read, list, create, update, or delete another user's `/users/{userId}` document or subcollections (`/preferences`, `/notes`).
3. Every `/preferences/{prefId}` and `/notes/{noteId}` document requires its parent `/users/{userId}` document to exist (`exists(...)`), and `ownerUid == request.auth.uid` is immutable after creation.
4. `createdAt` is immutable and must equal `request.time` on creation; `updatedAt` must equal `request.time` on creation and every update.
5. No client-defined `role`, `isAdmin`, or undocumented shadow fields can be injected (`keys().hasOnly(...)` on create, `affectedKeys().hasOnly(...)` on update).

## 2. The "Dirty Dozen" Payloads (Must Return PERMISSION_DENIED)
1. Unauthenticated read/write to `/users/uid1`.
2. Verified Google user with non-allowlisted email (`attacker@gmail.com`) attempting `get` or `create` on `/users/uidAttacker`.
3. Allowlisted user with `email_verified: false` attempting email spoofing on `/users/uid1`.
4. User A (`ismoilovshohjahon750@gmail.com`) attempting `get` on User B's `/users/uidB` (PII isolation).
5. Any user attempting `list` on `/users` collection.
6. User creating `/users/{uid}` with shadow field `{ ..., "isAdmin": true }`.
7. User updating `/users/{uid}` changing immutable `uid`, `email`, or `createdAt`.
8. Oversized ID poisoning (`/users/uid/notes/<200-char-invalid-id>` or special chars `../`).
9. Creating `/users/{uid}/preferences/main` with `ownerUid` set to another user's UID.
10. Creating `/users/{uid}/preferences/main` with `quickPrompts` array exceeding 8 items or non-string element `[123]`.
11. Creating `/users/{uid}/notes/note1` when parent `/users/{uid}` does not exist (orphaned child write).
12. Spoofing `createdAt` or `updatedAt` with a client timestamp instead of `request.time`.
