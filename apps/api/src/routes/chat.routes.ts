import { Router, Request, Response } from "express";
import { prisma } from "../lib/prisma.js";
import { requireAuth } from "../middleware/auth";
import { sseManager } from "../realtime/sse";
import { planResearchGroupChat } from "../services/research-group-chat";

import { chatDirectoryContext, chatPersonSelect, chatRecipientWhere, chatSearchWhere, studentChatWhere } from "../services/chat-directory.service.js";
import { createFacultyConversation, addConversationPeople } from "../services/chat-conversation.service.js";

const router = Router();
const chatCollegeWhere = (req: Request) => ({ OR: [{ collegeId: null }, { collegeId: req.user!.collegeId || "00000000-0000-0000-0000-000000000000" }] });

const FACULTY_ROLES = ["ADVISER", "RESEARCH_COORDINATOR", "PANELIST", "DEAN"] as const;
const FACULTY_ROLE_SET = new Set<string>(FACULTY_ROLES);

const personSelect = {
  id: true,
  email: true,
  firstName: true,
  middleName: true,
  lastName: true,
  roles: { select: { role: { select: { name: true } } } },
} as const;

function fullName(user: { firstName: string; middleName?: string | null; lastName: string } | null | undefined) {
  return user ? [user.firstName, user.middleName, user.lastName].filter(Boolean).join(" ") : "Unavailable account";
}

function primaryRole(roles: string[]) {
  const role = roles.find((item) => FACULTY_ROLE_SET.has(item)) || roles[0] || "RESEARCHER";
  return role === "RESEARCH_COORDINATOR"
    ? "Professor"
    : role === "RESEARCHER"
      ? "Student"
      : role === "DEAN"
        ? "Dean"
        : role.charAt(0) + role.slice(1).toLowerCase();
}

async function databaseUser(req: Request) {
  if (!req.user) return null;
  return prisma.user.findUnique({ where: { id: req.user.id }, select: personSelect });
}

function mapMessage(message: any) {
  return {
    id: message.id,
    groupChatId: message.chatGroupId,
    senderId: message.senderUserId || message.senderId,
    senderName: message.senderName,
    senderRole: primaryRole([message.senderRole]),
    message: message.message,
    createdAt: message.createdAt.toISOString(),
  };
}

function mapParticipant(participant: any) {
  const roles = participant.user.roles.map((entry: any) => entry.role.name as string);
  return {
    id: participant.id,
    userId: participant.userId,
    name: fullName(participant.user),
    email: participant.user.email,
    role: primaryRole(roles.length ? roles : [participant.roleSnapshot]),
    roles,
    status: participant.status.toLowerCase(),
    isAdmin: participant.isAdmin,
    invitedAt: participant.invitedAt.toISOString(),
    respondedAt: participant.respondedAt?.toISOString(),
  };
}

async function notifyParticipants(chatGroupId: string, eventType: string, data: unknown) {
  const participants = await prisma.chatParticipant.findMany({
    where: { chatGroupId, status: { in: ["PENDING", "ACCEPTED"] } },
    select: { userId: true },
  });
  participants.forEach((participant) => sseManager.sendToUser(participant.userId, eventType, data));
}

router.use(requireAuth);

// Search is intersected with permissions; paging never widens the audience.
router.get("/recipients", async (req: Request, res: Response) => {
  try {
    const programId = typeof req.query.programId === "string" && req.query.programId ? req.query.programId : undefined;
    const scope = await chatDirectoryContext(prisma, req.user!, programId);
    const category = String(req.query.category || "eligible");
    const search = String(req.query.query || "").trim().slice(0, 100);
    const page = Math.max(1, Math.min(100000, parseInt(String(req.query.page), 10) || 1));
    const pageSize = 50;
    const where = { AND: [chatRecipientWhere(req.user!, category, programId), chatSearchWhere(search)] };
    const [users, total, studentCount, programs] = await Promise.all([
      prisma.user.findMany({ where, select: chatPersonSelect, orderBy: [{ lastName: "asc" }, { firstName: "asc" }, { id: "asc" }], skip: (page - 1) * pageSize, take: pageSize }),
      prisma.user.count({ where }),
      prisma.user.count({ where: studentChatWhere(req.user!, programId) }),
      scope.isDean ? prisma.program.findMany({ where: { collegeId: scope.college.id, isActive: true }, select: { id: true, name: true, code: true }, orderBy: { name: "asc" } }) : Promise.resolve([]),
    ]);
    res.json({ scope, programs, studentCount, pagination: { page, pageSize, total, hasMore: page * pageSize < total }, recipients: users.map(user => {
      const roles = user.roles.map(entry => entry.role.name as string);
      return { id: user.id, name: fullName(user), email: user.email, universityId: user.universityId, program: user.program, college: user.college,
        roles, role: primaryRole(roles), isStudent: roles.includes("RESEARCHER"), isAssignedStudent: false };
    }) });
  } catch (error: any) {
    if (!error.statusCode) console.error("[ChatRoutes] Failed to fetch recipients:", error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : "The contact list could not be loaded. Please try again." });
  }
});

router.get("/", async (req: Request, res: Response) => {
  try {
    const current = await databaseUser(req);
    if (!current) {
      res.status(403).json({ error: "A persisted user account is required" });
      return;
    }

    const groups = await prisma.chatGroup.findMany({
      where: { AND: [{ participants: { some: { userId: current.id, status: { in: ["PENDING", "ACCEPTED"] } } } }, { OR: [{ collegeId: null }, { collegeId: req.user!.collegeId || "00000000-0000-0000-0000-000000000000" }] }] },
      include: {
        participants: { include: { user: { select: personSelect } }, orderBy: { invitedAt: "asc" } },
        messages: { orderBy: { createdAt: "asc" } },
      },
      orderBy: { updatedAt: "desc" },
    });

    const chats: any[] = [];
    const invitations: any[] = [];
    const messages: any[] = [];
    for (const group of groups) {
      const mine = group.participants.find((participant) => participant.userId === current.id);
      if (!mine) continue;
      const accepted = mine.status === "ACCEPTED";
      const unreadCount = accepted
        ? group.messages.filter((message) => message.senderUserId !== current.id && (!mine.lastReadAt || message.createdAt > mine.lastReadAt)).length
        : 0;
      chats.push({
        id: group.id,
        title: group.kind === "DIRECT" ? fullName(group.participants.find(p => p.userId !== current.id)?.user) : group.title,
        kind: group.kind,
        lastMessage: accepted ? group.messages.at(-1)?.message.slice(0, 150) : undefined,
        description: group.description || "",
        createdByAdviserId: group.createdByAdviserId,
        adviserName: group.adviserName,
        createdByUserId: group.createdByUserId,
        relatedResearchGroupId: group.relatedResearchGroupId || undefined,
        isFacultyOnly: group.isFacultyOnly,
        isAdmin: mine.isAdmin,
        membershipStatus: mine.status.toLowerCase(),
        unreadCount,
        lastMessageAt: group.messages.at(-1)?.createdAt.toISOString(),
        createdAt: group.createdAt.toISOString(),
        participants: group.participants.filter((participant) => participant.status !== "REMOVED").map(mapParticipant),
      });
      if (mine.status === "PENDING") {
        invitations.push({
          id: mine.id,
          groupChatId: group.id,
          studentId: current.email,
          studentName: fullName(current),
          invitedByAdviserId: group.createdByAdviserId,
          role: primaryRole(req.user!.roles),
          status: "pending",
          invitedAt: mine.invitedAt.toISOString(),
        });
      }
      if (accepted) messages.push(...group.messages.map(mapMessage));
    }

    res.json({ chats, invitations, messages, notifications: [] });
  } catch (error: any) {
    console.error("[ChatRoutes] Failed to fetch chats:", error);
    res.status(500).json({ error: "Failed to fetch chats" });
  }
});

router.post("/", async (req: Request, res: Response) => {
  try {
    const result = await createFacultyConversation(req.user!, req.body || {});
    const event = { chatId: result.chat.id };
    sseManager.sendToUser(req.user!.id, "chat:updated", event);
    result.recipientIds.forEach(id => sseManager.sendToUser(id, result.direct ? "chat:updated" : "chat:invitation", event));
    res.status(result.reused ? 200 : 201).json({ chat: result.chat, reused: result.reused });
  } catch (error: any) {
    if (!error.statusCode) console.error("[ChatRoutes] Failed to create conversation:", error);
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : "The conversation could not be started. Your selection is still available; please try again." });
  }
});

/** Research groups the signed-in researcher belongs to, and whether each already has a chat. */
async function researcherGroups(userId: string) {
  const projects = await prisma.researchProject.findMany({
    where: { participationMode: "GROUP", members: { some: { userId, leftAt: null, projectRole: { in: ["LEADER", "MEMBER"] } } } },
    select: {
      id: true,
      title: true,
      groupName: true,
      participationMode: true,
      members: {
        select: {
          userId: true,
          projectRole: true,
          leftAt: true,
          user: { select: { firstName: true, middleName: true, lastName: true, status: true } },
        },
      },
    },
  });
  const chats = await prisma.chatGroup.findMany({
    where: { relatedResearchGroupId: { in: projects.map((project) => project.id) } },
    select: { id: true, relatedResearchGroupId: true },
  });
  return projects.map((project) => ({
    project,
    chatId: chats.find((chat) => chat.relatedResearchGroupId === project.id)?.id || null,
    members: project.members.map((member) => ({
      userId: member.userId,
      projectRole: member.projectRole as string,
      leftAt: member.leftAt,
      name: fullName(member.user),
      active: member.user.status === "ACTIVE",
    })),
  }));
}

router.get("/my-group", async (req: Request, res: Response) => {
  try {
    const current = await databaseUser(req);
    if (!current) {
      res.status(403).json({ error: "A persisted user account is required" });
      return;
    }
    const groups = await researcherGroups(current.id);
    res.json({
      groups: groups.map(({ project, chatId, members }) => {
        const plan = planResearchGroupChat({ requesterId: current.id, research: project, members, existingChatId: chatId });
        const others = members.filter((member) => !member.leftAt && member.active && member.userId !== current.id);
        return {
          researchId: project.id,
          name: (project.groupName || "").trim() || project.title,
          chatId,
          canStart: plan.ok,
          groupmates: others.filter((member) => member.projectRole === "LEADER" || member.projectRole === "MEMBER").map((member) => member.name),
          adviserName: others.find((member) => member.projectRole === "ADVISER")?.name || null,
        };
      }),
    });
  } catch (error: any) {
    console.error("[ChatRoutes] Failed to load research group chats:", error);
    res.status(500).json({ error: "Failed to load research group chats" });
  }
});

router.post("/my-group", async (req: Request, res: Response) => {
  try {
    const current = await databaseUser(req);
    const researchId = String(req.body.researchId || "");
    if (!current || !researchId) {
      res.status(400).json({ error: "A research group is required" });
      return;
    }
    const group = (await researcherGroups(current.id)).find(({ project }) => project.id === researchId);
    if (!group) {
      res.status(403).json({ error: "Only a member of this research group can start its chat" });
      return;
    }
    const plan = planResearchGroupChat({
      requesterId: current.id,
      research: group.project,
      members: group.members,
      existingChatId: group.chatId,
    });
    if (!plan.ok) {
      res.status(plan.status).json({ error: plan.error });
      return;
    }
    const creatorRoles = current.roles.map((entry) => entry.role.name as string);
    const now = new Date();
    const created = await prisma.chatGroup.create({
      data: {
        title: plan.title,
        description: "Research group chat",
        createdByAdviserId: current.email,
        adviserName: plan.adviserName || fullName(current),
        relatedResearchGroupId: researchId,
        createdByUserId: current.id,
        isFacultyOnly: false,
        participants: {
          create: [
            {
              userId: current.id,
              roleSnapshot: creatorRoles.includes("RESEARCHER") ? "RESEARCHER" : creatorRoles[0] || "RESEARCHER",
              status: "ACCEPTED",
              isAdmin: true,
              respondedAt: now,
              lastReadAt: now,
            },
            ...plan.studentIds.map((userId) => ({
              userId,
              roleSnapshot: "RESEARCHER",
              status: "ACCEPTED" as const,
              invitedByUserId: current.id,
              respondedAt: now,
            })),
            ...plan.adviserIds.map((userId) => ({
              userId,
              roleSnapshot: "ADVISER",
              status: "PENDING" as const,
              invitedByUserId: current.id,
            })),
          ],
        },
      },
    });
    const event = { chatId: created.id };
    [current.id, ...plan.studentIds].forEach((userId) => sseManager.sendToUser(userId, "chat:updated", event));
    plan.adviserIds.forEach((userId) => sseManager.sendToUser(userId, "chat:invitation", event));
    res.status(201).json({ chat: created });
  } catch (error: any) {
    console.error("[ChatRoutes] Failed to start research group chat:", error);
    res.status(500).json({ error: "Failed to start the group chat" });
  }
});

router.patch("/invitations/:invId", async (req: Request<{ invId: string }>, res: Response) => {
  try {
    const current = await databaseUser(req);
    const status = req.body.status === "accepted" ? "ACCEPTED" : req.body.status === "declined" ? "DECLINED" : null;
    if (!current || !status) {
      res.status(400).json({ error: "A valid invitation response is required" });
      return;
    }
    const invitation = await prisma.chatParticipant.findFirst({
      where: { id: req.params.invId, userId: current.id, status: "PENDING", chatGroup: chatCollegeWhere(req) },
    });
    if (!invitation) {
      res.status(404).json({ error: "Invitation not found" });
      return;
    }
    const updated = await prisma.chatParticipant.update({
      where: { id: invitation.id },
      data: { status, respondedAt: new Date(), lastReadAt: status === "ACCEPTED" ? new Date() : null },
    });
    await notifyParticipants(invitation.chatGroupId, "chat:updated", { chatId: invitation.chatGroupId });
    res.json({ invitation: { id: updated.id, status: updated.status.toLowerCase() } });
  } catch (error: any) {
    console.error("[ChatRoutes] Failed to update invitation:", error);
    res.status(500).json({ error: "Failed to update invitation" });
  }
});

router.get("/:id/messages", async (req: Request<{ id: string }>, res: Response) => {
  try {
    const current = await databaseUser(req);
    const membership = current && await prisma.chatParticipant.findUnique({
      where: { chatGroupId_userId: { chatGroupId: req.params.id, userId: current.id }, chatGroup: chatCollegeWhere(req) },
    });
    if (!membership || membership.status !== "ACCEPTED") {
      res.status(404).json({ error: "Conversation not found" });
      return;
    }
    const dbMessages = await prisma.chatMessage.findMany({ where: { chatGroupId: req.params.id }, orderBy: { createdAt: "asc" } });
    await prisma.chatParticipant.update({ where: { id: membership.id }, data: { lastReadAt: new Date() } });
    res.json({ messages: dbMessages.map(mapMessage) });
  } catch (error: any) {
    console.error("[ChatRoutes] Failed to fetch messages:", error);
    res.status(500).json({ error: "Failed to fetch messages" });
  }
});

router.post("/:id/messages", async (req: Request<{ id: string }>, res: Response) => {
  try {
    const current = await databaseUser(req);
    const message = String(req.body.message || "").trim();
    if (!message || message.length > 10000) {
      res.status(400).json({ error: "Enter a message of up to 10,000 characters." });
      return;
    }
    const membership = current && await prisma.chatParticipant.findUnique({
      where: { chatGroupId_userId: { chatGroupId: req.params.id, userId: current.id }, chatGroup: chatCollegeWhere(req) },
    });
    if (!current || !membership || membership.status !== "ACCEPTED") {
      res.status(404).json({ error: "Conversation not found" });
      return;
    }
    const roles = current.roles.map((entry) => entry.role.name as string);
    const created = await prisma.chatMessage.create({
      data: {
        chatGroupId: req.params.id,
        senderId: current.email,
        senderUserId: current.id,
        senderName: fullName(current),
        senderRole: roles[0] || "RESEARCHER",
        message,
      },
    });
    await prisma.chatParticipant.update({ where: { id: membership.id }, data: { lastReadAt: new Date() } });
    const mapped = mapMessage(created);
    await notifyParticipants(req.params.id, "chat:message", mapped);
    res.status(201).json({ message: mapped });
  } catch (error: any) {
    console.error("[ChatRoutes] Failed to send message:", error);
    res.status(500).json({ error: "Failed to send message" });
  }
});

router.post("/:id/read", async (req: Request<{ id: string }>, res: Response) => {
  const current = await databaseUser(req);
  if (!current) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }
  const result = await prisma.chatParticipant.updateMany({
    where: { chatGroupId: req.params.id, userId: current.id, status: "ACCEPTED", chatGroup: chatCollegeWhere(req) },
    data: { lastReadAt: new Date() },
  });
  if (!result.count) {
    res.status(404).json({ error: "Conversation not found" });
    return;
  }
  res.json({ ok: true });
});

router.post("/:id/participants", async (req, res) => {
  try {
    const result = await addConversationPeople(req.user!, String(req.params.id), req.body || {});
    await notifyParticipants(result.chat.id, "chat:updated", { chatId: result.chat.id });
    result.recipientIds.forEach(id => sseManager.sendToUser(id, "chat:invitation", { chatId: result.chat.id }));
    res.json({ chat: { id: result.chat.id }, invited: result.recipientIds.length });
  } catch (error: any) {
    res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : "People could not be added. Please try again." });
  }
});

router.delete("/:id/participants/:participantId", async (req: Request<{ id: string; participantId: string }>, res: Response) => {
  try {
    const current = await databaseUser(req);
    const admin = current && await prisma.chatParticipant.findUnique({
      where: { chatGroupId_userId: { chatGroupId: req.params.id, userId: current.id }, chatGroup: chatCollegeWhere(req) },
    });
    const target = await prisma.chatParticipant.findFirst({
      where: { id: req.params.participantId, chatGroupId: req.params.id },
    });
    if (!current || !admin?.isAdmin || admin.status !== "ACCEPTED") {
      res.status(403).json({ error: "Group administrator access is required" });
      return;
    }
    const chat = await prisma.chatGroup.findUnique({ where: { id: req.params.id }, select: { kind: true } });
    if (chat?.kind === "DIRECT") { res.status(400).json({ error: "Private chats always contain two people. Create a group to include others." }); return; }
    if (!target || target.userId === current.id) {
      res.status(400).json({ error: "This member cannot be removed" });
      return;
    }
    await prisma.chatParticipant.update({ where: { id: target.id }, data: { status: "REMOVED", respondedAt: new Date() } });
    sseManager.sendToUser(target.userId, "chat:updated", { chatId: req.params.id });
    await notifyParticipants(req.params.id, "chat:updated", { chatId: req.params.id });
    res.json({ ok: true });
  } catch (error: any) {
    console.error("[ChatRoutes] Failed to remove participant:", error);
    res.status(500).json({ error: "Failed to remove participant" });
  }
});

export default router;
