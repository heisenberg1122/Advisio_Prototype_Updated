# Revision checklist and researcher responses

The checklist appears in a submitted requirement's **Tasks** detail and in
**Documents → Feedback**. Faculty use the same checklist within manuscript and
task review workspaces. It does not require a separate workspace or page.

## Researcher flow

1. Read the released revision request. Each submitted manuscript review's overall
   feedback and detailed comments become separate items. Reviewed task-attempt
   revision notes and officially released defense revision instructions also
   appear. An exact copy of a review note mirrored into an attempt is counted once.
2. Revise the manuscript and submit the new version through the existing task.
   Working files and the reviewed version cannot serve as revision evidence.
3. Explain the change, identify its pages or section, and select the revised
   submitted version. The server requires a preserved version from the same
   document, submitted after the feedback. Defense instructions without a linked
   manuscript require a new submitted version from that project.
4. Confirm the selected response and manuscript, then select **Send response for
   review**. Responses become **Ready for review**.
5. Read the faculty response. A returned item becomes **Needs changes**; update the
   response and explicitly submit it again. An accepted item becomes read-only.

The summary separates changes addressed by researchers from changes accepted by
faculty. Each response retains its linked version and a history of submitted
responses and reviewer decisions.

Accepted items start collapsed with the request, acceptance status and revised
version visible. Expand an item to read its responses and history. Items that
still need changes stay open, and **How revisions work** provides guidance on
demand.

## Faculty authority

The original manuscript reviewer confirms their released review items, while the
authorized requirement reviewer handles task feedback. The workflow's professor
or coordinator confirms official defense instructions. College, current project
relationships, active researcher enrollment, and revised-version file access are
checked on the server. An old review assignment does not grant access to a new
manuscript version. Researchers cannot confirm their own changes, and broad
administrator permissions do not grant academic acceptance authority.

**Request more changes** requires an explanation. Acceptance records a decision
about that checklist item; it does not approve the manuscript, advance a workflow,
or clear an official defense result. Those actions keep their existing controls.
Private reviewer notes, unpublished checklists, draft reviews, and unreleased
defense deliberations are not projected into the checklist. Feedback is kept as
released text rather than automatically interpreting prose into new instructions.

## Offline and conflicting updates

Enable **Offline settings** and open the relevant checklist while connected before
disconnecting. Saved checklist reads use the existing researcher-only, scoped
offline cache. Response text, page references, and the selected version autosave
to the existing device storage. Local drafts remain personal until submitted;
group members share only submitted responses.

Offline drafts can be exported individually or through the existing draft export
control. Reconnecting never sends a response. Offline or outdated drafts require
review before explicit confirmation and submission. The server checks the
feedback fingerprint and response revision within a serializable transaction;
conflicting group edits and reviewer decisions return a conflict instead of
overwriting another person's work.

## Database and deployment

Migration `20261130000000_revision_responses` adds `revision_responses` and
`revision_response_events`, with project, submitted-version and actor foreign
keys. It does not rewrite existing feedback, submissions, grades, or defense
decisions. Apply migrations before serving the updated API and frontend. Keep
the new tables if rolling application code back so the recorded responses remain
available when the feature is restored.

## Validation

Unit coverage exercises access boundaries, eligible versions, stale feedback,
concurrent-edit detection, explicit researcher submission, reviewer-only
confirmation, and offline draft recovery. The existing formal manuscript
integration suite exercises a real revision response, return, resubmission,
acceptance and concurrent group response against PostgreSQL, and verifies that
the official document record is unchanged. Local browser QA uses fictional data
to inspect the real component in light/dark and narrow layouts, including draft
restoration through the actual IndexedDB storage.
