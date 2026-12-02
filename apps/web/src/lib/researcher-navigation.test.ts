import { describe, expect, it } from "vitest";
import { withProjectContext } from "./active-project";
import { researcherDestination, WORKSPACE_SECTIONS, workspaceSectionsFor } from "./researcher-navigation";
import { isSoloResearch, researchProjectLabel } from "./research-participation";

function destination(href: string) {
  const url = new URL(href, "https://advisio.test");
  return researcherDestination(url.pathname, url.searchParams);
}

describe("researcher navigation", () => {
  it("uses the saved mode rather than guessing from a missing group name or member count", () => {
    expect(isSoloResearch({ participationMode: "SOLO" })).toBe(true);
    expect(isSoloResearch({ participationMode: "GROUP" })).toBe(false);
    expect(isSoloResearch({})).toBe(false);
    expect(workspaceSectionsFor("SOLO").map(({ id }) => id)).toEqual(["overview", "tasks", "documents", "timeline"]);
    expect(workspaceSectionsFor("SOLO").find(({ id }) => id === "documents")?.sidebarLabel).toBe("Documents & Files");
    expect(workspaceSectionsFor("GROUP").map(({ id }) => id)).toEqual(WORKSPACE_SECTIONS.map(({ id }) => id));
  });

  it("never renders blank project names and ignores old group names for solo projects", () => {
    expect(researchProjectLabel({ participationMode: "SOLO", title: "  ", groupName: "Old team" })).toBe("Solo research project");
    expect(researchProjectLabel({ participationMode: "SOLO", title: " Thesis ", groupName: "Old team" })).toBe("Thesis");
    expect(researchProjectLabel({ participationMode: "GROUP", groupName: "  ", title: " Research " })).toBe("Research");
    expect(researchProjectLabel({ participationMode: "GROUP", groupName: null, title: null })).toBe("Untitled research project");
  });
  it("keeps each workspace link tied to its existing project route", () => {
    for (const section of WORKSPACE_SECTIONS) {
      const href = withProjectContext(section.href, "project-2");
      expect(destination(href)).toBe(section.id);
      expect(new URL(href, "https://advisio.test").searchParams.get("projectId")).toBe("project-2");
    }
    expect(destination("/student/dashboard?projectId=project-2")).toBe("home");
  });

  it.each([
    ["/student/dashboard?tab=my-group&researchId=p", "group"],
    ["/student/tasks/task-id?projectId=p", "tasks"],
    ["/student/documents?tab=reviews&documentId=d&versionId=v", "documents"],
    ["/student/dashboard?tab=version-control", "documents"],
    ["/student/group-files?projectId=p", "documents"],
    ["/student/dashboard?tab=progress", "timeline"],
    ["/student/defense/session-id", "defense"],
    ["/student/grades", "grades"],
    ["/student/dashboard?tab=history", "consultations"],
    ["/student/calendar", "calendar"],
    ["/student/dashboard?tab=chat", "messages"],
    ["/student/inbox?threadId=t", "inbox"],
    ["/student/notifications", "notifications"],
  ])("recognizes the direct route %s as %s", (href, expected) => {
    expect(destination(href)).toBe(expected);
  });

  it("leaves other roles and settings outside the workspace navigation", () => {
    expect(destination("/adviser/dashboard")).toBeNull();
    expect(destination("/student/settings")).toBeNull();
  });
});
