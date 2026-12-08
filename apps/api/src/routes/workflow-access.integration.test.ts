import crypto from "node:crypto";
import http from "node:http";
import { beforeAll, afterAll, describe, it, expect } from "vitest";
import app from "../app.js";
import { prisma } from "../lib/prisma.js";
import { generateToken } from "../middleware/auth.js";
import {
  assertIsolatedIntegrationDatabase,
  createIntegrationFixtureScope,
  cleanupIntegrationFixture,
} from "../test/database-integration.js";
const databaseDescribe =
  process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" ? describe : describe.skip;
databaseDescribe(
  "Workflow approval and account-bound Advisio inbox invitations",
  () => {
    const marker = `workflow-access-${crypto.randomUUID().slice(0, 8)}`;
    const fixture = createIntegrationFixtureScope(marker);
    let server: http.Server,
      base: string,
      owner: string,
      other: string,
      one: string,
      two: string,
      three: string,
      outsider: string,
      typeId: string,
      version = 0;
    async function api(
      user: string,
      path: string,
      method = "GET",
      body?: unknown,
    ) {
      const r = await fetch(`${base}/api/workflows${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${generateToken(user)}`,
          "Content-Type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: r.status, body: await r.json() };
    }
    async function workflow() {
      const w = await prisma.workflow.create({
        data: {
          name: marker,
          researchTypeId: typeId,
          createdBy: owner,
          version: ++version,
          status: "PUBLISHED",
          inviteCode: crypto.randomBytes(5).toString("hex").toUpperCase(),
          inviteExpiresAt: new Date(Date.now() + 86400000),
        },
      });
      fixture.workflowIds.push(w.id);
      return w;
    }
    it("records published workflow edits atomically without duplicate notification events", async () => {
      const w = await workflow();
      const created = await api(owner, `/${w.id}/topics`, "POST", { title: "Audit phase" });
      expect(created.status).toBe(201);
      expect(await prisma.auditLog.count({ where: { entityType: "WorkflowTopic", entityId: created.body.topic.id } })).toBe(1);
      const functionName = `reject_topic_${crypto.randomUUID().replaceAll("-", "")}`;
      try {
        await prisma.$executeRawUnsafe(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Injected audit insert failure'; END $$`);
        await prisma.$executeRawUnsafe(`CREATE TRIGGER ${functionName} BEFORE INSERT ON audit_logs FOR EACH ROW WHEN (NEW.entity_type = 'WorkflowTopic' AND NEW.new_values->>'workflowId' = '${w.id}') EXECUTE FUNCTION ${functionName}()`);
        const failed = await api(owner, `/${w.id}/topics`, "POST", { title: "Must roll back" });
        expect(failed.status).toBe(500);
        expect(await prisma.workflowTopic.count({ where: { workflowId: w.id, title: "Must roll back" } })).toBe(0);
      } finally {
        await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${functionName} ON audit_logs`);
        await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${functionName}()`);
      }
    });
    beforeAll(async () => {
      await assertIsolatedIntegrationDatabase(prisma);
      fixture.databaseVerified = true;
      const c = await prisma.college.create({
        data: { code: marker.slice(-8), name: marker },
      });
      fixture.collegeIds.push(c.id);
      const p = await prisma.program.create({
        data: { code: marker.slice(-8), name: marker, collegeId: c.id },
      });
      fixture.programIds.push(p.id);
      const op = await prisma.program.create({
        data: {
          code: `O-${marker.slice(-8)}`,
          name: `${marker}-other`,
          collegeId: c.id,
        },
      });
      fixture.programIds.push(op.id);
      async function user(
        name: string,
        roleName: "RESEARCHER" | "RESEARCH_COORDINATOR",
        programId = p.id,
      ) {
        const role = await prisma.role.upsert({
          where: { name: roleName },
          update: {},
          create: { name: roleName },
        });
        const u = await prisma.user.create({
          data: {
            universityId: `${marker}-${name}`,
            email: `${marker}-${name}@isolated.test`,
            firstName: name,
            lastName: marker,
            status: "ACTIVE",
            collegeId: c.id,
            programId,
            roles: { create: { roleId: role.id } },
          },
        });
        if (["ADVISER", "PANELIST", "RESEARCH_COORDINATOR", "DEAN"].includes(roleName)) await prisma.collegeMembership.create({ data: { userId: u.id, collegeId: c.id, roleNames: [roleName] } });
      fixture.userIds.push(u.id);
        return u.id;
      }
      owner = await user("owner", "RESEARCH_COORDINATOR");
      other = await user("other", "RESEARCH_COORDINATOR");
      one = await user("one", "RESEARCHER");
      two = await user("two", "RESEARCHER");
      three = await user("three", "RESEARCHER");
      outsider = await user("outside", "RESEARCHER", op.id);
      const t = await prisma.researchType.create({
        data: { code: marker.slice(-8), name: marker, programId: p.id },
      });
      fixture.researchTypeIds.push(t.id);
      typeId = t.id;
      server = http.createServer(app);
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      base = `http://127.0.0.1:${(server.address() as any).port}`;
    }, 30000);
    afterAll(async () => {
      if (server) {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
      if (fixture.databaseVerified) {
        const createdProjects = await prisma.researchProject.findMany({ where: { createdBy: { in: fixture.userIds } }, select: { id: true } });
        const projectIds = createdProjects.map(p => p.id);
        if (projectIds.length) {
          await prisma.researchProject.updateMany({ where: { id: { in: projectIds } }, data: { workflowInstanceId: null } });
          await prisma.workflowInstance.deleteMany({ where: { researchId: { in: projectIds } } });
          await prisma.researchProject.deleteMany({ where: { id: { in: projectIds } } });
        }
        await prisma.researchWorkspace.deleteMany({ where: { createdBy: { in: fixture.userIds } } });
        await prisma.mailThread.deleteMany({
          where: { createdById: { in: fixture.userIds } },
        });
        await cleanupIntegrationFixture(prisma, fixture);
      }
    }, 30000);
    it("verifies academic snapshots only after approval and explicitly switches the current semester", async () => {
      const first = await workflow();
      const details = { researchCourse: "Research 1", yearLevel: "4th year", academicTerm: "First semester", academicYear: "2026-2027", section: "IT4A", effectiveFrom: null };
      expect((await api(owner, `/${first.id}/academic-defaults`, "PATCH", details)).status).toBe(200);
      expect((await api(other, `/${first.id}/academic-defaults`, "PATCH", details)).status).toBe(403);
      expect((await api(outsider, `/${first.id}/academics`)).status).toBe(403);
      const request = await api(one, `/join/${first.inviteCode}`, "POST", {});
      expect((await api(one, "/academics/me")).body.current).toBeNull();
      expect((await api(one, `/access/${request.body.entry.id}/decision`, "POST", { action: "approve" })).status).toBe(403);
      expect((await api(owner, `/access/${request.body.entry.id}/decision`, "POST", { action: "approve" })).status).toBe(200);
      const approved = (await api(one, "/academics/me")).body.current;
      expect(approved).toMatchObject({ workflowId: first.id, academicDetails: details, academicVerifiedBy: owner });
      await api(owner, `/${first.id}/academic-defaults`, "PATCH", { ...details, yearLevel: "3rd year" });
      expect((await api(one, "/academics/me")).body.current.academicDetails.yearLevel).toBe("4th year");
      const second = await workflow();
      const next = { ...details, researchCourse: "Research 2", academicTerm: "Second semester" };
      await api(owner, `/${second.id}/academic-defaults`, "PATCH", next);
      const nextRequest = await api(one, `/join/${second.inviteCode}`, "POST", {});
      await api(owner, `/access/${nextRequest.body.entry.id}/decision`, "POST", { action: "approve" });
      const profile = (await api(one, "/academics/me")).body;
      expect(profile.current.id).toBe(approved.id);
      expect(profile.history).toHaveLength(2);
      const nextEnrollment = profile.history.find((e: any) => e.workflowId === second.id);
      expect((await api(one, `/${second.id}/enrollments/${nextEnrollment.id}/academics`, "PATCH", { details: next, makeCurrent: true })).status).toBe(403);
      expect((await api(owner, `/${second.id}/enrollments/${approved.id}/academics`, "PATCH", { details: next, makeCurrent: true })).status).toBe(404);
      expect((await api(owner, `/${second.id}/enrollments/${nextEnrollment.id}/academics`, "PATCH", { details: next, makeCurrent: true })).status).toBe(200);
      expect((await api(one, "/academics/me")).body.current.academicDetails).toEqual(next);
      expect((await api(one, "/academics/me")).body.history.find((e: any) => e.id === approved.id).academicDetails).toEqual(details);
      expect((await api(one, "/academics/me", "PATCH", { yearLevel: "5th year", section: "IT4A", interests: [] })).status).toBe(409);
      expect((await api(one, "/academics/me", "PATCH", { yearLevel: "4th year", section: "IT4A", interests: ["Machine learning"] })).status).toBe(200);
      expect((await api(one, "/academics/me")).body.selfReport.interests).toEqual(["Machine learning"]);
      expect((await api(two, `/academics/${nextEnrollment.id}/correction`, "POST", { message: "Wrong year" })).status).toBe(404);
      expect((await api(one, `/academics/${nextEnrollment.id}/correction`, "POST", { message: "My year should be 5th year" })).status).toBe(200);
      expect((await api(owner, `/${second.id}/enrollments/${nextEnrollment.id}/academics`, "PATCH", { details: { ...next, yearLevel: "5th year" }, makeCurrent: true })).status).toBe(200);
      expect((await api(one, "/academics/me")).body.current).toMatchObject({ correctionRequest: null, academicDetails: { yearLevel: "5th year" } });
    });
    it("binds academic invitation snapshots to faculty and prevents future promotion or student overrides", async () => {
      const w = await workflow();
      const details = { researchCourse: "Research 2", yearLevel: "4th year", academicTerm: "Second semester", academicYear: "2026-2027", section: "IT4A", effectiveFrom: "2999-01-01" };
      await api(owner, `/${w.id}/academic-defaults`, "PATCH", details);
      await api(owner, `/${w.id}/access/invitations`, "POST", { userIds: [two] });
      const invitation = await prisma.workflowAccessEntry.findFirstOrThrow({ where: { workflowId: w.id, userId: two, kind: "INVITATION" } });
      await api(owner, `/${w.id}/academic-defaults`, "PATCH", { ...details, yearLevel: "3rd year" });
      expect((await api(two, `/access/${invitation.id}/decision`, "POST", { action: "accept", academicApproval: { details: { ...details, yearLevel: "9th year", effectiveFrom: null }, makeCurrent: true } })).status).toBe(200);
      const enrollment = await prisma.workflowEnrollment.findUniqueOrThrow({ where: { workflowId_userId: { workflowId: w.id, userId: two } } });
      expect(enrollment).toMatchObject({ academicDetails: details, academicVerifiedBy: owner, isCurrentAcademic: false });
      expect((await api(owner, `/${w.id}/enrollments/${enrollment.id}/academics`, "PATCH", { details, makeCurrent: true })).status).toBe(400);
      expect((await api(two, "/academics/me")).body.current).toBeNull();
    });
    it("serializes current academic selection across concurrent workflow approvals", async () => {
      const first = await workflow(); const second = await workflow();
      const details = { researchCourse: "Research 1", yearLevel: "4th year", academicTerm: "First semester", academicYear: "2026-2027" };
      const requests = [];
      for (const w of [first, second]) {
        await api(owner, `/${w.id}/academic-defaults`, "PATCH", details);
        requests.push((await api(three, `/join/${w.inviteCode}`, "POST", {})).body.entry.id);
      }
      const responses = await Promise.all(requests.map((id) => api(owner, `/access/${id}/decision`, "POST", { action: "approve" })));
      expect(responses.map((r) => r.status)).toEqual([200, 200]);
      expect(await prisma.workflowEnrollment.count({ where: { userId: three, isCurrentAcademic: true, status: "ACTIVE" } })).toBe(1);
    });
    it("deduplicates concurrent join requests and withholds protected workflow data", async () => {
      const w = await workflow();
      const preview = await api(one, `/invitation/${w.inviteCode}`);
      expect(preview.status).toBe(200);
      expect(preview.body.invitation).not.toHaveProperty("stages");
      expect(preview.body.invitation).not.toHaveProperty("description");
      const results = await Promise.all([
        api(one, `/join/${w.inviteCode}`, "POST", {}),
        api(one, `/join/${w.inviteCode}`, "POST", {}),
      ]);
      expect(results.map((r) => r.status)).toEqual([202, 202]);
      expect(results[0].body.entry.id).toBe(results[1].body.entry.id);
      expect(
        await prisma.workflowEnrollment.count({ where: { workflowId: w.id } }),
      ).toBe(0);
      expect(
        (await api(one, "/enrollments/me")).body.enrollments.some(
          (e: any) => e.workflowId === w.id,
        ),
      ).toBe(false);
      expect(
        (await api(one, "/")).body.workflows.some((e: any) => e.id === w.id),
      ).toBe(false);
      expect((await api(one, `/${w.id}/resources`)).status).toBe(404);
      const id = results[0].body.entry.id;
      expect(
        (
          await api(other, `/access/${id}/decision`, "POST", {
            action: "approve",
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await api(one, `/access/${id}/decision`, "POST", {
            action: "approve",
          })
        ).status,
      ).toBe(403);
      const approvals = await Promise.all([
        api(owner, `/access/${id}/decision`, "POST", { action: "approve" }),
        api(owner, `/access/${id}/decision`, "POST", { action: "approve" }),
      ]);
      expect(approvals.map((r) => r.status)).toEqual([200, 200]);
      expect(
        await prisma.workflowEnrollment.count({ where: { workflowId: w.id } }),
      ).toBe(1);
    });
    it("delivers multiple private inbox invitations and allows only the invited account to accept", async () => {
      const w = await workflow();
      const pending = await api(one, `/join/${w.inviteCode}`, "POST", {});
      const result = await api(owner, `/${w.id}/access/invitations`, "POST", {
        userIds: [one, two, one, outsider],
      });
      expect(result.body.results.map((r: any) => r.status)).toEqual([
        "Sent",
        "Sent",
        "Failed",
      ]);
      const entries = await prisma.workflowAccessEntry.findMany({
        where: { workflowId: w.id, kind: "INVITATION" },
      });
      expect(entries).toHaveLength(2);
      const invitation = entries.find((e) => e.userId === one)!;
      expect(await prisma.notification.findFirst({ where: { recipientId: one, entityId: invitation.id, emailTemplate: "workflow_invitation" } })).toMatchObject({ emailNextAttemptAt: expect.any(Date) });
      const inbox = await fetch(
        `${base}/api/mail/threads/${invitation.mailThreadId}`,
        { headers: { Authorization: `Bearer ${generateToken(one)}` } },
      );
      expect(inbox.status).toBe(200);
      const thread = (await inbox.json()).thread;
      expect(thread.workflowInvitation.id).toBe(invitation.id);
      expect(thread.participants.map((p: any) => p.user.id).sort()).toEqual(
        [owner, one].sort(),
      );
      const wrong = await fetch(
        `${base}/api/mail/threads/${invitation.mailThreadId}`,
        { headers: { Authorization: `Bearer ${generateToken(two)}` } },
      );
      expect(wrong.status).toBe(404);
      expect(
        (
          await api(two, `/access/${invitation.id}/decision`, "POST", {
            action: "accept",
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await api(one, `/access/${invitation.id}/decision`, "POST", {
            action: "accept",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await prisma.workflowAccessEntry.findUniqueOrThrow({
            where: { id: pending.body.entry.id },
          })
        ).status,
      ).toBe("APPROVED");
      expect(
        await prisma.workflowEnrollment.count({ where: { workflowId: w.id } }),
      ).toBe(1);
      const again = await api(owner, `/${w.id}/access/invitations`, "POST", {
        userIds: [one, two],
      });
      expect(again.body.results.map((r: any) => r.status)).toEqual([
        "Already a member",
        "Already invited",
      ]);
      const i2 = entries.find((e) => e.userId === two)!;
      expect(
        (
          await api(two, `/access/${i2.id}/decision`, "POST", {
            action: "decline",
          })
        ).status,
      ).toBe(200);
      expect(
        await prisma.workflowEnrollment.count({
          where: { workflowId: w.id, userId: two },
        }),
      ).toBe(0);
    });
    it("retains revocation until a professor explicitly sends a new invitation", async () => {
      const w = await workflow();
      await api(owner, `/${w.id}/access/invitations`, "POST", {
        userIds: [three],
      });
      const entry = await prisma.workflowAccessEntry.findFirstOrThrow({
        where: { workflowId: w.id, userId: three },
      });
      const enrollment = await prisma.workflowEnrollment.create({
        data: { workflowId: w.id, userId: three },
      });
      expect(
        (
          await api(owner, `/enrollments/${enrollment.id}`, "DELETE", {
            reason: "Test removal",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await api(three, `/access/${entry.id}/decision`, "POST", {
            action: "accept",
          })
        ).status,
      ).toBe(409);
      expect(
        (await api(three, `/join/${w.inviteCode}`, "POST", {})).status,
      ).toBe(403);
      expect((await api(three, `/invitation/${w.inviteCode}`)).status).toBe(
        403,
      );
      expect(
        (
          await prisma.workflowEnrollment.findUniqueOrThrow({
            where: { id: enrollment.id },
          })
        ).status,
      ).toBe("REVOKED");
      await api(owner, `/${w.id}/access/invitations`, "POST", {
        userIds: [three],
      });
      expect(
        (
          await api(three, `/access/${entry.id}/decision`, "POST", {
            action: "accept",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await prisma.workflowEnrollment.findUniqueOrThrow({
            where: { id: enrollment.id },
          })
        ).status,
      ).toBe("ACTIVE");
    });
    it("declines and cancels join requests without enrolling, and rechecks approval eligibility", async () => {
      const w = await workflow();
      const r = await api(one, `/join/${w.inviteCode}`, "POST", {});
      expect(
        (
          await api(owner, `/access/${r.body.entry.id}/decision`, "POST", {
            action: "decline",
          })
        ).status,
      ).toBe(200);
      expect((await api(one, `/join/${w.inviteCode}`, "POST", {})).status).toBe(
        409,
      );
      const c = await api(two, `/join/${w.inviteCode}`, "POST", {});
      expect(
        (
          await api(two, `/access/${c.body.entry.id}/decision`, "POST", {
            action: "cancel",
          })
        ).status,
      ).toBe(200);
      const r3 = await api(three, `/join/${w.inviteCode}`, "POST", {});
      await prisma.user.update({
        where: { id: three },
        data: { status: "SUSPENDED" },
      });
      expect(
        (
          await api(owner, `/access/${r3.body.entry.id}/decision`, "POST", {
            action: "approve",
          })
        ).status,
      ).toBe(403);
      await prisma.user.update({
        where: { id: three },
        data: { status: "ACTIVE" },
      });
      expect(
        await prisma.workflowEnrollment.count({ where: { workflowId: w.id } }),
      ).toBe(0);
    });
    it("rejects expired, disabled, and rotated codes while keeping submitted requests reviewable", async () => {
      const w = await workflow();
      expect(
        (await api(outsider, `/join/${w.inviteCode}`, "POST", {})).status,
      ).toBe(403);
      const pending = await api(one, `/join/${w.inviteCode}`, "POST", {});
      expect((await api(other, `/${w.id}/invitation`, "POST", {})).status).toBe(
        403,
      );
      const rotated = await api(owner, `/${w.id}/invitation`, "POST", {});
      expect((await api(two, `/join/${w.inviteCode}`, "POST", {})).status).toBe(
        404,
      );
      await api(owner, `/${w.id}/invitation`, "DELETE");
      expect(
        (
          await api(
            two,
            `/join/${rotated.body.invitation.inviteCode}`,
            "POST",
            {},
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await api(
            owner,
            `/access/${pending.body.entry.id}/decision`,
            "POST",
            { action: "approve" },
          )
        ).status,
      ).toBe(200);
      const expired = await workflow();
      await prisma.workflow.update({
        where: { id: expired.id },
        data: { inviteExpiresAt: new Date(0) },
      });
      expect(
        (await api(two, `/join/${expired.inviteCode}`, "POST", {})).status,
      ).toBe(404);
    });
    it("connects a saved project on approval without duplicate records or bypassing title review", async () => {
      const w = await workflow();
      const year = await prisma.academicYear.create({ data: { name: "2066-2067", startDate: new Date("2066-06-01"), endDate: new Date("2067-05-31") } });
      fixture.academicYearIds.push(year.id);
      await prisma.researcherProfile.create({ data: { userId: three, academicYearId: year.id, degreeLevel: "UNDERGRADUATE", academicTerm: "Second semester", yearLevel: "4th year", researchStatus: "HAS_PROJECT", tentativeTitle: "Student Attendance System", researchType: "INDIVIDUAL", groupSetup: "INDIVIDUAL" } });
      const researcherHeaders = { Authorization: `Bearer ${generateToken(three)}`, "X-Advisio-Panel": "researcher", "Content-Type": "application/json" };
      const savedResponse = await fetch(`${base}/api/research/onboarding`, { headers: researcherHeaders });
      expect(savedResponse.status).toBe(200);
      expect((await savedResponse.json()).profile.tentativeTitle).toBe("Student Attendance System");
      await prisma.academicSelfReport.upsert({ where: { userId: three }, create: { userId: three, yearLevel: "5th year", section: "" }, update: { yearLevel: "5th year", section: "" } });
      const role = await prisma.role.findUniqueOrThrow({ where: { name: "RESEARCHER" } });
      await prisma.workflowStage.create({ data: { workflowId: w.id, name: "Title Proposal", sequence: 1, responsibleRoleId: role.id, milestoneType: "TITLE_PROPOSAL" } });
      expect((await api(owner, `/${w.id}/academic-defaults`, "PATCH", { researchCourse: "Research 2", academicTerm: "Second semester", academicYear: "2066-2067" })).status).toBe(200);
      const request = await api(three, `/join/${w.inviteCode}`, "POST", {});
      expect(request.status).toBe(202);
      expect(await prisma.researchProject.count({ where: { createdBy: three } })).toBe(0);
      expect((await api(owner, `/access/${request.body.entry.id}/decision`, "POST", { action: "approve" })).status).toBe(200);
      const project = await prisma.researchProject.findFirstOrThrow({ where: { createdBy: three } });
      fixture.projectIds.push(project.id);
      expect(project).toMatchObject({ title: "Student Attendance System", workflowDraft: true, registeredAt: null });
      const enrollment = await prisma.workflowEnrollment.findUniqueOrThrow({ where: { workflowId_userId: { workflowId: w.id, userId: three } } });
      expect(enrollment.academicDetails).toMatchObject({ researchCourse: "Research 2", yearLevel: "5th year", section: "" });
      expect((await api(owner, `/access/${request.body.entry.id}/decision`, "POST", { action: "approve" })).status).toBe(200);
      expect(await prisma.researchProject.count({ where: { createdBy: three } })).toBe(1);
      expect((await prisma.researcherProfile.findUniqueOrThrow({ where: { userId: three } })).projectConnectedAt).toBeInstanceOf(Date);
      const retry = await fetch(`${base}/api/research/onboarding/connect`, { method: "POST", headers: researcherHeaders, body: JSON.stringify({ workflowId: w.id }) });
      expect(retry.status).toBe(200);
      expect((await retry.json()).project.id).toBe(project.id);
      expect(await prisma.researchProject.count({ where: { createdBy: three } })).toBe(1);
      const response = await fetch(`${base}/api/research`, { headers: { Authorization: `Bearer ${generateToken(three)}`, "X-Advisio-Panel": "researcher" } });
      expect(response.status).toBe(200);
      expect((await response.json()).projects.some((p: any) => p.id === project.id && p.title === project.title)).toBe(true);
    });
    it("lets the owner request corrections and only the requesting student resubmit", async () => {
      const w = await workflow();
      const request = await api(two, `/join/${w.inviteCode}`, "POST", {});
      const path = `/access/${request.body.entry.id}`;
      expect((await api(other, `${path}/correction`, "POST", { message: "Update your section" })).status).toBe(403);
      expect((await api(owner, `${path}/correction`, "POST", { message: "Please check your current year level." })).status).toBe(200);
      expect((await api(two, "/access/me")).body.entries.find((e: any) => e.id === request.body.entry.id).correctionRequest).toContain("year level");
      expect(await prisma.workflowEnrollment.count({ where: { workflowId: w.id, userId: two } })).toBe(0);
      expect((await api(one, `${path}/resubmit`, "POST", {})).status).toBe(404);
      expect((await api(two, `${path}/resubmit`, "POST", {})).status).toBe(200);
      expect((await prisma.workflowAccessEntry.findUniqueOrThrow({ where: { id: request.body.entry.id } })).correctionRequest).toBeNull();
      expect((await api(owner, `${path}/decision`, "POST", { action: "approve" })).status).toBe(200);
      expect((await api(two, `${path}/resubmit`, "POST", {})).status).toBe(409);
    });
    it("revokes direct invitations and rate-limits reminders", async () => {
      const w = await workflow();
      await api(owner, `/${w.id}/access/invitations`, "POST", {
        userIds: [two],
      });
      const e = await prisma.workflowAccessEntry.findFirstOrThrow({
        where: { workflowId: w.id, userId: two },
      });
      expect(
        (await api(other, `/access/${e.id}/resend`, "POST", {})).status,
      ).toBe(403);
      expect(
        (await api(owner, `/access/${e.id}/resend`, "POST", {})).status,
      ).toBe(429);
      await prisma.mailMessage.updateMany({
        where: { threadId: e.mailThreadId! },
        data: { createdAt: new Date(Date.now() - 120000) },
      });
      expect(
        (await api(owner, `/access/${e.id}/resend`, "POST", {})).status,
      ).toBe(200);
      expect(
        (
          await api(owner, `/access/${e.id}/decision`, "POST", {
            action: "revoke",
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await api(two, `/access/${e.id}/decision`, "POST", {
            action: "accept",
          })
        ).status,
      ).toBe(409);
    });
  },
);
