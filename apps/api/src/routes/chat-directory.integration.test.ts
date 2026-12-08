import crypto from "node:crypto";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../app.js";
import { prisma } from "../lib/prisma.js";
import { generateToken } from "../middleware/auth.js";
import {
  assertIsolatedIntegrationDatabase,
  cleanupIntegrationFixture,
  createIntegrationFixtureScope,
} from "../test/database-integration.js";

const databaseDescribe =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" ? describe : describe.skip;
databaseDescribe("scoped private and group messaging", () => {
  const marker = `chat-directory-${crypto.randomUUID().slice(0, 8)}`;
  const fixture = createIntegrationFixtureScope(marker);
  let server: Server,
    base: string,
    college: string,
    otherCollege: string,
    program: string,
    otherProgram: string,
    foreignProgram: string;
  let professor: string,
    dean: string,
    student: string,
    otherStudent: string,
    outsider: string,
    unassigned: string;
  const students: string[] = [];
  const api = async (
    userId: string,
    path: string,
    method = "GET",
    body?: unknown,
    activeCollegeId?: string,
  ) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        Authorization: `Bearer ${generateToken(userId, 0, activeCollegeId)}`,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  beforeAll(async () => {
    await assertIsolatedIntegrationDatabase(prisma);
    fixture.databaseVerified = true;
    for (const name of ["RESEARCHER", "RESEARCH_COORDINATOR", "DEAN"] as const)
      await prisma.role.upsert({
        where: { name },
        create: { name },
        update: {},
      });
    for (const name of ["A", "B"]) {
      const c = await prisma.college.create({
        data: { code: `${name}${marker.slice(-8)}`, name: `${marker}-${name}` },
      });
      fixture.collegeIds.push(c.id);
    }
    [college, otherCollege] = fixture.collegeIds;
    for (const [i, c] of [college, college, otherCollege].entries()) {
      const p = await prisma.program.create({
        data: { collegeId: c, code: `P${i}`, name: `${marker}-program-${i}` },
      });
      fixture.programIds.push(p.id);
    }
    [program, otherProgram, foreignProgram] = fixture.programIds;
    const createUser = async (
      label: string,
      roleName: "RESEARCHER" | "RESEARCH_COORDINATOR" | "DEAN",
      c = college,
      p: string | null = program,
    ) => {
      const role = await prisma.role.findUniqueOrThrow({
        where: { name: roleName },
      });
      const user = await prisma.user.create({
        data: {
          email: `${label}-${marker}@isolated.test`,
          universityId: `${label}-${marker}`,
          firstName: label,
          lastName: "Fixture",
          status: "ACTIVE",
          collegeId: c,
          programId: p,
          roles: { create: { roleId: role.id } },
          ...(roleName !== "RESEARCHER" && {
            collegeMemberships: {
              create: { collegeId: c, programId: p, roleNames: [roleName] },
            },
          }),
        },
      });
      fixture.userIds.push(user.id);
      return user.id;
    };
    professor = await createUser("Professor", "RESEARCH_COORDINATOR");
    dean = await createUser("Dean", "DEAN");
    unassigned = await createUser(
      "Unassigned",
      "RESEARCH_COORDINATOR",
      college,
      null,
    );
    student = await createUser("Student", "RESEARCHER");
    students.push(student);
    otherStudent = await createUser(
      "OtherProgram",
      "RESEARCHER",
      college,
      otherProgram,
    );
    outsider = await createUser(
      "OutsideCollege",
      "RESEARCHER",
      otherCollege,
      foreignProgram,
    );
    const role = await prisma.role.findUniqueOrThrow({
      where: { name: "RESEARCHER" },
    });
    const many = Array.from({ length: 205 }, (_, i) => ({
      id: crypto.randomUUID(),
      email: `bulk-${i}-${marker}@isolated.test`,
      universityId: `${marker}-${i}`,
      firstName: "Student",
      lastName: String(i).padStart(4, "0"),
      status: "ACTIVE" as const,
      collegeId: college,
      programId: program,
    }));
    await prisma.user.createMany({ data: many });
    fixture.userIds.push(...many.map((u) => u.id));
    students.push(...many.map((u) => u.id));
    await prisma.userRole.createMany({
      data: many.map((u) => ({ userId: u.id, roleId: role.id })),
    });
    await prisma.collegeMembership.create({
      data: {
        userId: professor,
        collegeId: otherCollege,
        programId: foreignProgram,
        roleNames: ["RESEARCH_COORDINATOR"],
      },
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/chats`;
  }, 30000);
  afterAll(async () => {
    server?.closeAllConnections();
    if (server?.listening)
      await new Promise<void>((resolve) => server.close(() => resolve()));
    if (fixture.databaseVerified) {
      await prisma.chatGroup.deleteMany({
        where: { createdByUserId: { in: fixture.userIds } },
      });
      await cleanupIntegrationFixture(prisma, fixture);
    }
  }, 30000);

  it("lists all active students in the professor's program without requiring projects and pages beyond 200", async () => {
    const first = await api(professor, "/recipients?category=students");
    expect(first.status).toBe(200);
    expect(first.body.studentCount).toBe(206);
    expect(first.body.pagination.total).toBe(206);
    expect(first.body.recipients).toHaveLength(50);
    const last = await api(professor, "/recipients?category=students&page=5");
    expect(last.body.recipients).toHaveLength(6);
    expect(last.body.pagination.hasMore).toBe(false);
    expect((await api(student, "/recipients")).status).toBe(403);
  });
  it("keeps search and explicit IDs inside the program and college", async () => {
    const search = await api(
      professor,
      "/recipients?category=students&query=OutsideCollege",
    );
    expect(search.body.recipients).toEqual([]);
    expect(
      (await api(professor, "/", "POST", { participantIds: [outsider] }))
        .status,
    ).toBe(403);
    expect(
      (await api(professor, "/", "POST", { participantIds: [otherStudent] }))
        .status,
    ).toBe(403);
    expect(
      (await api(professor, `/recipients?programId=${otherProgram}`)).status,
    ).toBe(403);
    const missing = await api(unassigned, "/recipients?category=students");
    expect(missing.body.recipients).toEqual([]);
    expect(missing.body.scope.notice).toContain("assign your program");
  });
  it("allows the dean's whole college or a single program, but never another college", async () => {
    expect(
      (await api(dean, "/recipients?category=students")).body.studentCount,
    ).toBe(207);
    expect(
      (
        await api(
          dean,
          `/recipients?category=students&programId=${otherProgram}`,
        )
      ).body.studentCount,
    ).toBe(1);
    expect(
      (await api(dean, `/recipients?programId=${foreignProgram}`)).status,
    ).toBe(403);
  });
  it("creates one private chat without a title, reuses it concurrently, and lets the student reply privately", async () => {
    const responses = await Promise.all([
      api(professor, "/", "POST", { participantIds: [student] }),
      api(professor, "/", "POST", { participantIds: [student] }),
    ]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 201]);
    const id = responses[0].body.chat.id;
    expect(responses[1].body.chat.id).toBe(id);
    const members = await prisma.chatParticipant.findMany({
      where: { chatGroupId: id },
    });
    expect(members).toHaveLength(2);
    expect(members.every((m) => m.status === "ACCEPTED" && !m.isAdmin)).toBe(
      true,
    );
    expect(
      (
        await api(professor, `/${id}/messages`, "POST", {
          message: "Hello student",
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await api(student, `/${id}/messages`, "POST", {
          message: "Hello professor",
        })
      ).status,
    ).toBe(201);
    expect((await api(otherStudent, `/${id}/messages`)).status).toBe(404);
    const own = (await api(student, "/")).body.chats.find(
      (c: any) => c.id === id,
    );
    expect(own.kind).toBe("DIRECT");
    expect(own.title).toBe("Professor Fixture");
    expect(own.lastMessage).toBe("Hello professor");
    expect(
      (
        await api(professor, `/${id}/participants`, "POST", {
          participantIds: [students[1]],
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api(
          professor,
          `/${id}/messages`,
          "POST",
          { message: "Wrong college" },
          otherCollege,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await api(professor, "/", "GET", undefined, otherCollege)
      ).body.chats.some((c: any) => c.id === id),
    ).toBe(false);
  });
  it("creates a group from the full program audience and preserves invitation gates", async () => {
    const result = await api(professor, "/", "POST", {
      audience: "students",
      excludeIds: [student],
    });
    expect(result.status).toBe(201);
    expect(result.body.chat.kind).toBe("GROUP");
    const id = result.body.chat.id;
    expect(
      await prisma.chatParticipant.count({ where: { chatGroupId: id } }),
    ).toBe(206);
    expect(
      await prisma.chatParticipant.count({
        where: { chatGroupId: id, status: "PENDING" },
      }),
    ).toBe(205);
    expect((await api(students[1], `/${id}/messages`)).status).toBe(404);
    expect((await api(student, `/${id}/messages`)).status).toBe(404);
    const invitation = await prisma.chatParticipant.findUniqueOrThrow({
      where: { chatGroupId_userId: { chatGroupId: id, userId: students[1] } },
    });
    expect(
      (
        await api(students[1], `/invitations/${invitation.id}`, "PATCH", {
          status: "accepted",
        })
      ).status,
    ).toBe(200);
    expect(
      (await api(students[1], `/${id}/messages`, "POST", { message: "Joined" }))
        .status,
    ).toBe(201);
    expect(
      (
        await api(professor, `/${id}/participants`, "POST", {
          participantIds: [outsider],
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await api(professor, `/${id}/participants`, "POST", {
          participantIds: [student],
        })
      ).status,
    ).toBe(200);
    expect((await api(student, `/${id}/messages`)).status).toBe(404);
    expect(
      (
        await api(student, `/${id}/participants`, "POST", {
          participantIds: [students[2]],
        })
      ).status,
    ).toBe(403);
  });
  it("rechecks account status when starting a conversation", async () => {
    await prisma.user.update({
      where: { id: students[2] },
      data: { status: "SUSPENDED" },
    });
    expect(
      (await api(professor, "/", "POST", { participantIds: [students[2]] }))
        .status,
    ).toBe(403);
    expect(
      (await api(professor, "/recipients?category=students")).body.studentCount,
    ).toBe(205);
  });
});
