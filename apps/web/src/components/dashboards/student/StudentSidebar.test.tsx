// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { StudentSidebar, ResearchWorkspaceNavigation } from "./StudentSidebar";

const state = vi.hoisted(() => ({ mode: "SOLO" as "SOLO" | "GROUP" }));
vi.mock("@/providers/active-project-provider", () => ({ useActiveProjectContext: () => ({ activeParticipationMode: state.mode, projectHref: (href: string) => `${href}${href.includes("?") ? "&" : "?"}projectId=${state.mode}` }) }));
vi.mock("@/hooks/use-sidebar-collapsed", () => ({ useSidebarCollapsed: () => ({ collapsed: false, toggle: () => {} }) }));
vi.mock("@/components/layout/AppSidebar", () => ({ AppSidebar: ({ renderNavigation }: any) => renderNavigation({ collapsed: false, onNavigate: () => {} }) }));

it("retains private Messages and adviser Inbox for solo research while switching group navigation", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const render = () => <MemoryRouter initialEntries={["/student/dashboard?tab=group"]}><StudentSidebar /><ResearchWorkspaceNavigation /></MemoryRouter>;
  try {
    await act(async () => root.render(render()));
    expect(host.querySelector('[data-guide="nav-group"]')).toBeNull();
    expect(host.querySelector('[data-guide="nav-messages"]')?.getAttribute("href")).toBe("/student/dashboard?tab=group-chats&projectId=SOLO");
    expect(host.querySelector('[data-guide="nav-documents"]')?.textContent).toBe("Documents & Files");
    expect(host.querySelector('[data-guide="nav-inbox"]')?.getAttribute("href")).toBe("/student/inbox?projectId=SOLO");
    expect(host.querySelector('[aria-label="Research Workspace sections"]')?.textContent).not.toContain("Group");
    state.mode = "GROUP";
    await act(async () => root.render(render()));
    expect(host.querySelector('[data-guide="nav-group"]')?.textContent).toBe("Group & Members");
    expect(host.querySelector('[data-guide="nav-messages"]')).not.toBeNull();
    expect(host.querySelector('[data-guide="nav-documents"]')?.textContent).toBe("Documents & Group Files");
    expect(host.querySelector('[aria-label="Research Workspace sections"]')?.textContent).toContain("Group");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    state.mode = "SOLO";
    vi.unstubAllGlobals();
  }
});
