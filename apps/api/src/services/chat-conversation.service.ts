import { prisma, type Prisma } from "../lib/prisma.js";
import type { AuthenticatedUser } from "../middleware/auth.js";
import {
  chatDirectoryContext,
  chatError,
  chatPersonSelect,
  chatRecipientWhere,
  privateChatKey,
  studentChatWhere,
} from "./chat-directory.service.js";

type ConversationInput = {
  participantIds?: unknown;
  audience?: unknown;
  excludeIds?: unknown;
  programId?: unknown;
  title?: unknown;
  description?: unknown;
};
function parseSelection(user: AuthenticatedUser, input: ConversationInput) {
  const allStudents = input.audience === "students";
  if (input.audience !== undefined && !allStudents)
    chatError("Choose a supported audience.", 400);
  const ids = Array.isArray(input.participantIds)
    ? [...new Set(input.participantIds)].filter((id) => id !== user.id)
    : [];
  const excluded = Array.isArray(input.excludeIds)
    ? [...new Set(input.excludeIds)]
    : [];
  if (
    excluded.length > 1000 ||
    excluded.some(
      (id) =>
        typeof id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          id,
        ),
    )
  )
    chatError("Choose valid students to exclude.", 400);
  if (
    ids.some(
      (id) =>
        typeof id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          id,
        ),
    ) ||
    ids.length > 1000 ||
    (allStudents && ids.length)
  )
    chatError(
      "Choose valid recipients, or use Select all students for a large group.",
      400,
    );
  if (!allStudents && !ids.length)
    chatError("Select at least one person to start a chat.", 400);
  if (input.programId !== undefined && typeof input.programId !== "string")
    chatError("Choose a valid program.", 400);
  const requestedProgramId = input.programId as string | undefined;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const description =
    typeof input.description === "string" ? input.description.trim() : "";
  if (title.length > 200 || description.length > 2000)
    chatError(
      "Use a group name up to 200 characters and description up to 2,000 characters.",
      400,
    );
  return {
    allStudents,
    ids: ids as string[],
    excluded: excluded as string[],
    requestedProgramId,
    title,
    description,
  };
}
async function resolveSelection(
  tx: Prisma.TransactionClient,
  user: AuthenticatedUser,
  selection: ReturnType<typeof parseSelection>,
) {
  const { allStudents, ids, excluded, requestedProgramId } = selection;
  const scope = await chatDirectoryContext(tx, user, requestedProgramId);
  if (allStudents && !scope.canMessageStudents) chatError(scope.notice!);
  const candidates = await tx.user.findMany({
    where: allStudents
      ? {
          AND: [
            studentChatWhere(user, requestedProgramId),
            { id: { notIn: excluded } },
          ],
        }
      : {
          AND: [
            chatRecipientWhere(user, "eligible", requestedProgramId),
            { id: { in: ids } },
          ],
        },
    select: chatPersonSelect,
    orderBy: { id: "asc" },
  });
  if (!allStudents && candidates.length !== ids.length)
    chatError(
      "One or more people are unavailable or outside your college or program. Refresh the contact list.",
    );
  if (!candidates.length)
    chatError("There are no available recipients for this selection.", 400);
  return { scope, candidates };
}

export async function createFacultyConversation(
  user: AuthenticatedUser,
  input: ConversationInput,
) {
  const selection = parseSelection(user, input);
  const { allStudents, title, description } = selection;
  return prisma.$transaction(
    async (tx) => {
      const { scope, candidates } = await resolveSelection(tx, user, selection);
      const direct = candidates.length === 1;
      const key = direct
        ? privateChatKey(scope.college.id, user.id, candidates[0].id)
        : null;
      if (key) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
        const existing = await tx.chatGroup.findUnique({
          where: { directKey: key },
          include: { participants: true },
        });
        if (existing) {
          if (
            existing.participants.length !== 2 ||
            !existing.participants.every((p) => p.status === "ACCEPTED")
          )
            chatError(
              "This private conversation is no longer available. Contact your administrator.",
              409,
            );
          return {
            chat: existing,
            reused: true,
            recipientIds: candidates.map((c) => c.id),
            direct: true,
          };
        }
      }
      const creator = await tx.user.findUnique({
        where: { id: user.id },
        select: { firstName: true, lastName: true },
      });
      if (!creator) chatError("Your account is unavailable.");
      const names = candidates.map((c) => `${c.firstName} ${c.lastName}`);
      const now = new Date();
      const chat = await tx.chatGroup.create({
        data: {
          kind: direct ? "DIRECT" : "GROUP",
          directKey: key,
          collegeId: scope.college.id,
          programId: scope.program?.id,
          title: direct
            ? names[0].slice(0, 200)
            : title ||
              (allStudents
                ? `${scope.program?.code || scope.college.name} students`.slice(
                    0,
                    200,
                  )
                : names.slice(0, 3).join(", ").slice(0, 200)),
          description: direct ? null : description || null,
          createdByAdviserId: user.email,
          adviserName: `${creator.firstName} ${creator.lastName}`,
          createdByUserId: user.id,
          isFacultyOnly: candidates.every(
            (c) => !c.roles.some((r) => r.role.name === "RESEARCHER"),
          ),
        },
      });
      await tx.chatParticipant.createMany({
        data: [
          {
            chatGroupId: chat.id,
            userId: user.id,
            roleSnapshot: user.roles[0] || "RESEARCH_COORDINATOR",
            status: "ACCEPTED",
            isAdmin: !direct,
            respondedAt: now,
            lastReadAt: now,
          },
          ...candidates.map((c) => ({
            chatGroupId: chat.id,
            userId: c.id,
            roleSnapshot: c.roles[0]?.role.name || "RESEARCHER",
            status: direct ? ("ACCEPTED" as const) : ("PENDING" as const),
            isAdmin: false,
            invitedByUserId: user.id,
            respondedAt: direct ? now : null,
          })),
        ],
      });
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "CREATE",
          entityType: "ChatGroup",
          entityId: chat.id,
          newValues: {
            kind: chat.kind,
            collegeId: scope.college.id,
            programId: scope.program?.id || null,
            recipientCount: candidates.length,
          },
        },
      });
      return {
        chat,
        reused: false,
        recipientIds: candidates.map((c) => c.id),
        direct,
      };
    },
    { timeout: 20000 },
  );
}

export async function addConversationPeople(
  user: AuthenticatedUser,
  chatId: string,
  input: ConversationInput,
) {
  const selection = parseSelection(user, input);
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`chat-members:${chatId}`}))`;
      const chat = await tx.chatGroup.findFirst({
        where: {
          id: chatId,
          OR: [
            { collegeId: null },
            {
              collegeId:
                user.collegeId || "00000000-0000-0000-0000-000000000000",
            },
          ],
          participants: {
            some: { userId: user.id, status: "ACCEPTED", isAdmin: true },
          },
        },
        include: { participants: true },
      });
      if (!chat)
        chatError("Only a group administrator in this college can add people.");
      if (chat.kind === "DIRECT")
        chatError(
          "Private chats always contain two people. Create a new group instead.",
          400,
        );
      const { candidates } = await resolveSelection(tx, user, selection);
      const recipientIds: string[] = [];
      for (const candidate of candidates) {
        const prior = chat.participants.find((p) => p.userId === candidate.id);
        if (prior && ["ACCEPTED", "PENDING"].includes(prior.status)) continue;
        await tx.chatParticipant.upsert({
          where: {
            chatGroupId_userId: { chatGroupId: chat.id, userId: candidate.id },
          },
          create: {
            chatGroupId: chat.id,
            userId: candidate.id,
            roleSnapshot: candidate.roles[0]?.role.name || "RESEARCHER",
            invitedByUserId: user.id,
          },
          update: {
            status: "PENDING",
            isAdmin: false,
            invitedByUserId: user.id,
            invitedAt: new Date(),
            respondedAt: null,
            lastReadAt: null,
          },
        });
        recipientIds.push(candidate.id);
      }
      await tx.chatGroup.update({
        where: { id: chat.id },
        data: { updatedAt: new Date() },
      });
      await tx.auditLog.create({
        data: {
          userId: user.id,
          action: "UPDATE",
          entityType: "ChatGroup",
          entityId: chat.id,
          newValues: {
            action: "INVITE_PEOPLE",
            recipientCount: recipientIds.length,
          },
        },
      });
      return { chat, recipientIds };
    },
    { timeout: 20000 },
  );
}
