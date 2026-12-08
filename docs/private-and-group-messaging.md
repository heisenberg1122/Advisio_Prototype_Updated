# Private and group Messages

The Messages screen starts with **New message**. Selecting one person opens a private two-person chat without a title or description. Selecting several people creates an invitation-based group with an optional name. The formal Inbox remains a separate feature.

## Contact access

- Faculty with an active program assignment can contact active researchers in that program and college, even before project registration or workflow enrollment.
- Deans can contact active researchers across their selected college and optionally filter by a program in that college.
- Faculty colleagues are selected using the roles granted in the selected college, rather than roles held elsewhere.
- Faculty without a program can contact their college colleagues and see an instruction to complete their program assignment. They do not receive college-wide student access.
- Searching and paging always intersect with these rules. Starting a conversation and adding people revalidate recipients on the server.

Contacts are paged in batches of 50. **Select all students** resolves the complete authorized audience on the server, including contacts beyond the loaded page. Students can be excluded from that selection. No new group can be used to bypass college or program access.

## Conversations and privacy

Private chats use a unique key containing the college and both account IDs. A transaction lock and database unique index prevent duplicate chats under concurrent requests. Each participant sees the other person's name. Private chats cannot receive additional members or lose one of their two participants through group administration.

Group invitees must accept before reading or sending messages. Group administrators may invite additional authorized people; adding people never converts a private chat into a group. Existing research group chats and their invitation rules remain available.

New conversations record their college context. Switching colleges clears the composer and selection; conversations from another college are not listed and cannot be read, replied to, or administered using the wrong college context. Existing legacy groups retain their accepted memberships. Solo researchers can access Messages and reply to private chats.

## Rollout and verification

Apply `20261209000100_private_and_scoped_chats`, regenerate Prisma, and deploy the API and web app together. The migration adds columns and defaults existing chats to `GROUP`; it does not rename or delete existing conversations.

`chat-directory.integration.test.ts` uses the guarded isolated database to cover more than 200 students, search boundaries, professor/dean scope, suspended recipients, concurrent private-chat reuse, private student replies, group acceptance, and adding people. The suite is included in the sequential database runner. `NewChatDialog.test.tsx` covers single-person selection, group selection, full-audience selection, pagination, and failed-save recovery.
