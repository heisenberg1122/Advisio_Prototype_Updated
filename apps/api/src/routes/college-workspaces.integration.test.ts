import crypto from "node:crypto";
import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import app from "../app.js";
import { prisma } from "../lib/prisma.js";
import { generateToken } from "../middleware/auth.js";
import { assertIsolatedIntegrationDatabase, cleanupIntegrationFixture, createIntegrationFixtureScope } from "../test/database-integration.js";

const databaseDescribe = process.env.RUN_DATABASE_INTEGRATION_TESTS === "1" ? describe : describe.skip;
databaseDescribe("college role and program workspaces", () => {
  const marker = `college-workspaces-${crypto.randomUUID().slice(0, 8)}`;
  const scope = createIntegrationFixtureScope(marker);
  let server: http.Server, base: string, adminToken: string, deanToken: string;
  let a: string, b: string, pa: string, pb: string, adminId: string;
  const request = (path: string, method = "GET", body?: unknown, token = adminToken) => fetch(base + path, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const rolesBody = (collegeId: string, programId: string | null, roleNames: string[]) => ({ collegeId, programId, roleNames, verificationConfirmed: true, verificationNote: "Institutional faculty appointment verified for isolated testing." });
  const user = async (roles: ("ADVISER" | "DEAN" | "PANELIST" | "SYSTEM_ADMIN")[], home = a) => {
    const id = crypto.randomUUID();
    const roleRows = await prisma.role.findMany({ where: { name: { in: roles } } });
    const account = await prisma.user.create({ data: { id, email: `${marker}-${id}@integration.test`, universityId: `${marker}-${id.slice(0, 12)}`, firstName: "College", lastName: "Fixture", status: "ACTIVE", collegeId: home, programId: home === a ? pa : pb, roles: { create: roleRows.map((role) => ({ roleId: role.id })) }, ...(roles.includes("SYSTEM_ADMIN") ? {} : { collegeMemberships: { create: { collegeId: home, roleNames: roles.filter((role) => role !== "SYSTEM_ADMIN"), programId: home === a ? pa : pb } } }) } });
    scope.userIds.push(account.id); return account;
  };
  const tokenFor = async (id: string, collegeId?: string) => {
    const account = await prisma.user.findUniqueOrThrow({ where: { id } });
    return generateToken(id, account.sessionVersion, collegeId);
  };
  beforeAll(async () => {
    await assertIsolatedIntegrationDatabase(prisma); scope.databaseVerified = true;
    for (const name of ["SYSTEM_ADMIN", "ADVISER", "DEAN", "PANELIST"] as const) {
      await prisma.role.upsert({ where: { name }, update: {}, create: { name } });
    }
    for (const code of ["A", "B"]) {
      const college = await prisma.college.create({ data: { code: `${code}-${crypto.randomUUID().slice(0, 8)}`, name: `${marker}-${code}` } });
      scope.collegeIds.push(college.id);
      const program = await prisma.program.create({ data: { collegeId: college.id, code: "PROGRAM", name: `${marker}-${code}-program` } });
      scope.programIds.push(program.id);
    }
    [a, b] = scope.collegeIds; [pa, pb] = scope.programIds;
    const administrator = await user(["SYSTEM_ADMIN"]); adminId = administrator.id; adminToken = await tokenFor(adminId);
    const dean = await user(["DEAN"]); deanToken = await tokenFor(dean.id, a);
    server = app.listen(0, "127.0.0.1"); await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  });
  afterAll(async () => {
    server?.closeAllConnections();
    if (server?.listening) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (scope.databaseVerified) await cleanupIntegrationFixture(prisma, scope);
    await prisma.$disconnect();
  });

  it("assigns another college and program while retaining the original roles and password", async () => {
    const faculty = await user(["ADVISER"]);
    const oldToken = await tokenFor(faculty.id, a);
    const response = await request(`/users/${faculty.id}/roles`, "PUT", rolesBody(b, pb, ["PANELIST"]));
    expect(response.status, await response.text()).toBe(200);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: faculty.id }, include: { collegeMemberships: true, roles: { include: { role: true } } } });
    expect(stored.passwordHash).toBe(faculty.passwordHash);
    expect(stored.collegeId).toBe(a);
    expect(stored.collegeMemberships).toEqual(expect.arrayContaining([expect.objectContaining({ collegeId: a, programId: pa, roleNames: ["ADVISER"] }), expect.objectContaining({ collegeId: b, programId: pb, roleNames: ["PANELIST"] })]));
    expect(stored.roles.map((row) => row.role.name).sort()).toEqual(["ADVISER", "PANELIST"]);
    expect((await request("/auth/me", "GET", undefined, oldToken)).status).toBe(401);
    const token = await tokenFor(faculty.id, a);
    const before = await (await request("/auth/me", "GET", undefined, token)).json();
    expect(before.user).toMatchObject({ college: { id: a }, program: { id: pa }, roles: ["ADVISER"] });
    const switched = await (await request("/auth/active-college", "POST", { collegeId: b }, token)).json();
    const after = await (await request("/auth/me", "GET", undefined, switched.token)).json();
    expect(after.user).toMatchObject({ college: { id: b }, program: { id: pb }, roles: ["PANELIST"] });
    expect(after.user.collegeMemberships).toHaveLength(2);
  });
  it("rejects wrong-college programs at both the API and database layers", async () => {
    const faculty = await user(["ADVISER"]);
    expect((await request(`/users/${faculty.id}/roles`, "PUT", rolesBody(b, pa, ["PANELIST"]))).status).toBe(400);
    expect(await prisma.collegeMembership.count({ where: { userId: faculty.id } })).toBe(1);
    await expect(prisma.collegeMembership.create({ data: { userId: faculty.id, collegeId: b, programId: pa, roleNames: ["PANELIST"] } })).rejects.toMatchObject({ code: "P2003" });
  });
  it("requires an institution administrator and explicit verification for direct grants", async () => {
    const faculty = await user(["ADVISER"]);
    expect((await request(`/users/${faculty.id}/roles`, "PUT", rolesBody(b, pb, ["DEAN"]), deanToken)).status).toBe(403);
    expect((await request(`/users/${faculty.id}/roles`, "PUT", { ...rolesBody(b, pb, ["DEAN"]), verificationConfirmed: false })).status).toBe(400);
    expect((await request(`/users/${faculty.id}/roles`, "PUT", { ...rolesBody(b, pb, ["DEAN"]), verificationConfirmed: "false" })).status).toBe(400);
    expect((await request(`/users/${faculty.id}/roles`, "PUT", { ...rolesBody(b, pb, ["DEAN"]), roleNames: undefined })).status).toBe(400);
    expect(await prisma.collegeMembership.count({ where: { userId: faculty.id } })).toBe(1);
  });
  it("moves the original faculty assignment when changing to a new home college", async () => {
    const faculty = await user(["ADVISER", "DEAN"]);
    const response = await request(`/users/${faculty.id}/college`, "PATCH", { collegeId: b, programId: pb, reason: "Verified transfer of existing faculty assignment." });
    expect(response.status, await response.text()).toBe(200);
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: faculty.id }, include: { collegeMemberships: true } });
    expect(stored).toMatchObject({ collegeId: b, programId: pb, sessionVersion: 1 });
    expect(stored.collegeMemberships).toHaveLength(1);
    expect(stored.collegeMemberships[0]).toMatchObject({ collegeId: b, programId: pb, roleNames: ["ADVISER", "DEAN"] });
  });
  it("repairs an earlier home-only transfer and preserves both grants on a default-only change", async () => {
    const faculty = await user(["ADVISER"]);
    await prisma.user.update({ where: { id: faculty.id }, data: { collegeId: b, programId: pb } });
    expect((await request(`/users/${faculty.id}/college`, "PATCH", { collegeId: b, programId: pb, reason: "Repair the earlier home-only transfer." })).status).toBe(200);
    expect(await prisma.collegeMembership.findMany({ where: { userId: faculty.id } })).toEqual([expect.objectContaining({ collegeId: b, programId: pb })]);
    expect((await request(`/users/${faculty.id}/roles`, "PUT", rolesBody(a, pa, ["PANELIST"]))).status).toBe(200);
    expect((await request(`/users/${faculty.id}/college`, "PATCH", { collegeId: a, reason: "Choose another approved default workspace." })).status).toBe(200);
    expect(await prisma.collegeMembership.count({ where: { userId: faculty.id } })).toBe(2);
    expect(await prisma.user.findUnique({ where: { id: faculty.id } })).toMatchObject({ collegeId: a, programId: pa });
  });
  it("preserves the final administrator and rolls back an attempted empty assignment", async () => {
    expect((await request(`/users/${adminId}/roles`, "PUT", rolesBody(a, pa, ["ADVISER"]))).status).toBe(409);
    expect(await prisma.collegeMembership.count({ where: { userId: adminId } })).toBe(0);
    const faculty = await user(["ADVISER"]);
    expect((await request(`/users/${faculty.id}/roles`, "PUT", rolesBody(a, pa, []))).status).toBe(400);
    expect(await prisma.collegeMembership.count({ where: { userId: faculty.id } })).toBe(1);
  });
  it("keeps the home college workspace program in sync with Dean adviser settings", async () => {
    const faculty = await user(["ADVISER"]);
    const alternate = await prisma.program.create({ data: { collegeId: a, code: "ALTERNATE", name: `${marker}-alternate-program` } });
    scope.programIds.push(alternate.id);
    const token = await tokenFor(faculty.id, a);
    const response = await request(`/dean/advisers/${faculty.id}`, "PATCH", {
      programId: alternate.id, maxAdviseeGroups: 3, isAcceptingAdvisees: true,
      note: "Verified faculty program adjustment within the Dean's college.",
    }, deanToken);
    expect(response.status, await response.text()).toBe(200);
    expect(await prisma.collegeMembership.findUnique({ where: { userId_collegeId: { userId: faculty.id, collegeId: a } } })).toMatchObject({ programId: alternate.id });
    expect((await (await request("/auth/me", "GET", undefined, token)).json()).user.program.id).toBe(alternate.id);
  });
});
