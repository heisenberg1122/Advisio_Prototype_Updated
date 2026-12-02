# Faculty invitations and college access

One person has one account, one password, and a separate set of approved faculty roles for each college. Accepting an invitation adds college access; it never transfers the home college or replaces credentials. A person may be an Adviser in one college and a Panelist in another.

## Where to use it

- **System Admin → User Management → Manage roles:** review current college assignments, choose an active college and its program, check the faculty roles for that workspace, and confirm institutional verification with a note before saving. This can add another college to an existing account without replacing its other assignments. The program applies to the faculty roles in that college. Researcher access remains tied to the home college; System Admin authority remains institution-wide. Existing sessions expire after role changes.
- **System Admin → User Management → Invite user:** invite an Adviser, Professor Coordinator, Panelist, or Dean to an active college. Use the recipient’s institutional email. Invitations remain available for onboarding and recipient acceptance.
- **Dean → Faculty Access:** invite Advisers or request Professor Coordinator and Panelist access in the Dean's active college. The sender confirms eligibility using institutional records and adds a verification note when the request requires System Admin review. Deans cannot appoint Deans or choose another college. Adviser invitations for an existing person outside the college also require System Admin approval.
- **System Admin → User Management → Invitations:** review Dean requests, confirm institutional verification, and record an approval or rejection note. Approval sends the invitation; it does not immediately grant access.
- **Recipient:** open the email link. New users enter their first name, last name, and institutional ID and set their password. Existing users sign in to the matching account and accept the college roles using their saved profile. Earlier links can use the profile supplied by the sender. Then choose **Open approved college**. With multiple colleges, use **profile menu → Active college** to switch.

Public password and Google registration create Researcher accounts only. Faculty self-registration is removed from both interfaces and rejected by the API. An existing Researcher may accept a faculty invitation on the same account after institutional verification; researcher access remains in the home college. Existing faculty access is preserved by a migration backfill.

## Authorization and records

`CollegeMembership` is authoritative for faculty access, including the optional program assigned within that college. The database rejects a program from another college. `UserRole` retains the account's union of roles for compatibility and institution-wide System Admin access, but cannot itself grant a faculty role in another college. Grants come from accepted invitations or an explicitly verified System Admin role assignment. Deans still use the existing invitation/approval process and cannot use the direct admin assignment endpoint.

Changing the default college to another already-approved workspace preserves both assignments. A transfer to a new college moves only the home-college faculty grant, preserving unrelated college access. An explicit transfer option can merge that grant into another existing workspace. Earlier home-only changes with one unambiguous faculty grant can be repaired by saving the academic assignment again. Transfers with conflicting active research assignments are refused. Every assignment is audited and old sessions expire after a college transfer.

One account uses a college workspace switcher. Its active college determines available roles, program, project scope, and college/program colors. The person's light/dark preference and explicit Default Advisio theme choice remain unchanged. Query caches are isolated by account, college, program, roles, and portal. Visible online sessions refresh their profile periodically as well as on focus/reconnection.

Switching colleges produces a signed session token bound to the selected college. The server validates membership, scopes permissions and academic directories, and checks document, project, review, task, workflow, and defense boundaries. Workflow ownership and project membership do not bypass the active college. The frontend clears queries when account, college, role, or portal changes and asks about unsaved forms before a college switch. Personal inbox conversations remain private to the account; academic contact directories use the active college.

Adviser capacity is an existing person-wide limit. Deans manage capacity for home-college faculty; System Admin manages shared faculty settings. Removing one college role preserves that person's other approved colleges and roles.

## Delivery and deployment

Invitation emails use the shared Advisio notification layout with the logo, recipient greeting, college and assigned roles, an **Accept invitation** button, a fallback link, and a plain-text alternative. The message explains the 48-hour, single-use link and the acceptance steps for new and existing accounts. Invitations are sent directly, independently of the notification email worker.

Configure `WEB_URL` with the web application URL (HTTPS in production), plus an existing supported email provider:

- Gmail: `EMAIL_PROVIDER=gmail`, `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `GMAIL_SENDER_EMAIL`.
- Resend: `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM` with a verified sender.

Mock delivery is refused. Missing configuration or delivery failure reports an error and grants no access. Invitations expire 48 hours after sending. Resend rotates the token and invalidates the old link, with a one-minute cooldown. Revoke cancels pending invitations or requests. Rejected requests grant nothing.

Apply these migrations before serving the feature: `20261101000000_account_invitations`, `20261101010000_college_memberships`, `20261101010100_college_invitation_uniqueness`, `20261124090000_defer_invitation_profile`, and `20261202010000_college_membership_program`. The API deployment start command already runs `prisma migrate deploy`. Local verification uses a separate test database; deployment and real email delivery are separate steps.

Tokens contain 256 random bits, are stored only as SHA-256 hashes, and are consumed atomically. Links keep tokens in a fragment, including during sign-in, so HTTP access logs and referrers do not receive them. Token operations are rate limited. Issuer authority and college status are rechecked at acceptance; suspended accounts cannot be restored through invitations. Creation, review, acceptance, role changes, and revocation are audited.

## Verification

Tests cover new and existing accounts, same-person invitations from different colleges, Dean scope, admin approval and rejection, scoped role switching, cross-college record denial, password preservation, public faculty registration rejection, expired and revoked tokens, resend rotation, failed delivery, concurrent acceptance, and rate limits. Email transport is mocked in integration tests, so tests send no real invitations.
