// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ apiClient: api }));
vi.mock("@/components/ui/Modal", () => ({
  Modal: ({ isOpen, title, subtitle, children, footer }: any) =>
    isOpen ? (
      <div role="dialog">
        <h2>{title}</h2>
        <p>{subtitle}</p>
        {children}
        {footer}
      </div>
    ) : null,
}));
import {
  CoordinatorAdviserChanges,
  EndAdvisingAssignment,
  StudentAdviserChange,
} from "./AdviserChanges";

let host: HTMLDivElement, root: Root, client: QueryClient;
const person = {
  id: "adviser",
  firstName: "Alex",
  lastName: "Faculty",
  email: "faculty@test.invalid",
};
const request = {
  id: "change",
  research: { id: "project", title: "Study" },
  adviser: person,
  requestedBy: { ...person, firstName: "Student" },
  status: "PENDING",
  kind: "STUDENT_CHANGE",
  reason: "Need a different area of expertise.",
  createdAt: "2026-12-02T01:00:00Z",
};
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 15));
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.get.mockResolvedValue({ requests: [] });
  api.post.mockResolvedValue({});
  api.patch.mockResolvedValue({});
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  vi.unstubAllGlobals();
});
async function render(node: ReactNode) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>{node}</QueryClientProvider>,
    );
    await settle();
  });
  await act(settle);
}
function button(label: string) {
  const found = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}
async function click(label: string) {
  await act(async () => {
    button(label).click();
    await settle();
  });
  await act(settle);
}
async function fill(
  element: HTMLTextAreaElement | HTMLSelectElement,
  value: string,
) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element),
      "value",
    )!.set!.call(element, value);
    element.dispatchEvent(
      new Event(element.tagName === "SELECT" ? "change" : "input", {
        bubbles: true,
      }),
    );
    await settle();
  });
}

describe("adviser assignment controls", () => {
  it.each(["SOLO", "GROUP"])(
    "identifies affected researchers in the queue and review dialog for %s projects",
    async (participationMode) => {
      const researchers = [
        {
          id: "researcher",
          firstName: "Jimuel",
          lastName: "Castro",
          email: "jimuel@test.invalid",
        },
      ];
      const detail = {
        ...request,
        kind: "ADVISER_WITHDRAWAL",
        research: {
          ...request.research,
          title: "",
          groupName: participationMode === "GROUP" ? "Team Alpha" : "",
          participationMode,
          members: researchers.map((user) => ({ user })),
        },
      };
      api.get.mockImplementation(async (path) =>
        path.includes("candidates")
          ? { candidates: [] }
          : { requests: [detail] },
      );
      await render(<CoordinatorAdviserChanges />);
      expect(host.textContent).toContain("Jimuel Castro");
      expect(host.textContent).toContain(
        participationMode === "SOLO" ? "Solo research project" : "Team Alpha",
      );
      await click("Review reassignment");
      const dialog = host.querySelector('[role="dialog"]')!;
      expect(dialog.textContent).toContain("Jimuel Castro");
      expect(dialog.textContent).toContain("jimuel@test.invalid");
      expect(dialog.textContent).toContain(
        participationMode === "SOLO"
          ? "Individual researcher"
          : "Research group",
      );
      expect(dialog.textContent).toContain("Previous adviser");
    },
  );
  it("requires a reason before a leader can submit and shows the pending state afterwards", async () => {
    api.post.mockImplementation(async () => {
      api.get.mockResolvedValue({ requests: [request] });
      return {};
    });
    await render(
      <StudentAdviserChange researchId="project" canRequest hasAdviser />,
    );
    await click("Request adviser change");
    expect(button("Submit request").disabled).toBe(true);
    expect(host.textContent).toContain("current adviser remains assigned");
    await fill(host.querySelector("textarea")!, request.reason);
    await click("Submit request");
    expect(api.post).toHaveBeenCalledWith("/api/adviser-changes", {
      researchId: "project",
      reason: request.reason,
    });
    expect(host.textContent).toContain("Awaiting coordinator reassignment");
    expect(button("Request adviser change").disabled).toBe(true);
  });

  it("shows status to group members without granting request controls", async () => {
    api.get.mockResolvedValue({ requests: [request] });
    await render(
      <StudentAdviserChange
        researchId="project"
        canRequest={false}
        hasAdviser
      />,
    );
    expect(host.textContent).toContain("Your current adviser stays assigned");
    expect(
      [...host.querySelectorAll("button")].some(
        (b) => b.textContent === "Request adviser change",
      ),
    ).toBe(false);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("keeps a failed request open with a retryable error", async () => {
    api.post.mockRejectedValue(new Error("A request is already pending."));
    await render(
      <StudentAdviserChange researchId="project" canRequest hasAdviser />,
    );
    await click("Request adviser change");
    await fill(host.querySelector("textarea")!, request.reason);
    await click("Submit request");
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(
      "A request is already pending.",
    );
    expect(button("Submit request").disabled).toBe(false);
  });

  it("requires an available replacement and review note before coordinator approval", async () => {
    api.get.mockImplementation(async (path) =>
      path.includes("candidates")
        ? { candidates: [{ ...person, id: "replacement" }] }
        : { requests: [request] },
    );
    await render(<CoordinatorAdviserChanges />);
    await click("Review reassignment");
    expect(button("Approve replacement").disabled).toBe(true);
    await fill(host.querySelectorAll("select")[1], "replacement");
    expect(button("Approve replacement").disabled).toBe(true);
    await fill(
      host.querySelector("textarea")!,
      "Approved with a suitable replacement.",
    );
    await click("Approve replacement");
    expect(api.patch).toHaveBeenCalledWith(
      "/api/adviser-changes/change/review",
      {
        decision: "approve",
        replacementId: "replacement",
        note: "Approved with a suitable replacement.",
      },
    );
  });

  it("allows declining a student request without selecting a replacement", async () => {
    api.get.mockImplementation(async (path) =>
      path.includes("candidates")
        ? { candidates: [] }
        : { requests: [request] },
    );
    await render(<CoordinatorAdviserChanges />);
    await click("Review reassignment");
    await fill(host.querySelector("select")!, "reject");
    await fill(
      host.querySelector("textarea")!,
      "Continue with the current adviser.",
    );
    await click("Decline request");
    expect(api.patch).toHaveBeenCalledWith(
      "/api/adviser-changes/change/review",
      { decision: "reject", note: "Continue with the current adviser." },
    );
  });

  it("keeps withdrawal requests pending when no eligible replacement is available", async () => {
    api.get.mockImplementation(async (path) =>
      path.includes("candidates")
        ? { candidates: [] }
        : { requests: [{ ...request, kind: "ADVISER_WITHDRAWAL" }] },
    );
    await render(<CoordinatorAdviserChanges />);
    await click("Review reassignment");
    expect(host.querySelectorAll("select")).toHaveLength(1);
    expect(host.textContent).toContain(
      "No eligible adviser currently has capacity",
    );
    expect(button("Approve replacement").disabled).toBe(true);
    expect(host.textContent).not.toContain("Decline request");
  });

  it("requires an explicit reason before ending an advising assignment", async () => {
    const ended = vi.fn();
    await render(
      <EndAdvisingAssignment researchId="project" onEnded={ended} />,
    );
    await click("End advising assignment");
    expect(button("End assignment").disabled).toBe(true);
    expect(host.textContent).toContain("research records are preserved");
    await fill(
      host.querySelector("textarea")!,
      "I am unavailable for the upcoming term.",
    );
    await click("End assignment");
    expect(api.post).toHaveBeenCalledWith(
      "/api/research/project/adviser-withdrawal",
      { reason: "OTHER", note: "I am unavailable for the upcoming term." },
    );
    expect(ended).toHaveBeenCalledOnce();
  });
});
