// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const harness = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  offline: false,
  records: new Map(),
  user: { id: "student", college: { id: "college" } },
  session: { tokenHash: "session", scope: "college:student", token: "session" },
}));
vi.mock("@/lib/api-client", () => ({
  apiClient: { get: harness.get, post: harness.post },
}));
vi.mock("@/providers/auth-provider", () => ({
  useAuth: () => ({ user: harness.user }),
}));
vi.mock("@/components/offline/use-offline", () => ({
  useOfflineReadOnly: () => harness.offline,
  useOfflineSession: () => ({ session: harness.session, loading: false }),
}));
vi.mock("@/lib/offline/store", () => ({
  readOffline: async (_s: any, key: string) =>
    harness.records.has(key) ? { value: harness.records.get(key) } : undefined,
  writeOffline: async (_s: any, key: string, value: any) => {
    harness.records.set(key, value);
  },
  removeOffline: async (_s: any, key: string) => {
    harness.records.delete(key);
  },
}));
vi.mock("@/components/professor/SubmissionDocumentPreview", () => ({
  SubmissionDocumentPreview: () => <div>Submitted revision preview</div>,
}));
import { RevisionChecklist, type RevisionItem } from "./RevisionChecklist";
let host: HTMLDivElement, root: Root, queries: QueryClient, item: RevisionItem;
const version = {
  id: "v2",
  versionNumber: 2,
  fileName: "revised.pdf",
  mimeType: "application/pdf",
  document: { title: "Study" },
};
const draftKey = "draft:revision:project:comment:one";
const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 10));
};
beforeEach(() => {
  vi.clearAllMocks();
  harness.records.clear();
  harness.offline = false;
  item = {
    key: "comment:one",
    fingerprint: "f".repeat(64),
    text: "Clarify the sampling procedure.",
    label: "Released manuscript review",
    location: "Page 12",
    sourceVersionNumber: 1,
    sourceVersionId: "v1",
    releasedAt: "2026-11-01T08:00:00Z",
    status: "NEEDS_CHANGES",
    canRespond: true,
    canReview: false,
    outdated: false,
    eligibleVersions: [version],
    response: null,
  };
  harness.get.mockImplementation(async () => ({
    items: [item],
    summary: { total: 1, addressed: item.response ? 1 : 0, accepted: 0 },
  }));
  harness.post.mockResolvedValue({});
  queries = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  queries.clear();
  host.remove();
});
async function render() {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queries}>
        <RevisionChecklist projectId="project" taskId="task" />
      </QueryClientProvider>,
    );
    await settle();
  });
  await act(settle);
}
function button(text: string) {
  const result = [...host.querySelectorAll("button")].find(
    (b) => b.textContent === text,
  );
  if (!result) throw new Error(`Missing button: ${text}`);
  return result;
}
async function change(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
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
async function fillResponse() {
  await change(
    host.querySelector("textarea")!,
    "Added the sample size and selection procedure.",
  );
  await change(
    host.querySelector("input:not([type=checkbox])")!,
    "Pages 12–14",
  );
  await change(host.querySelector("select")!, "v2");
  await act(async () => {
    host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click();
  });
}
async function send() {
  await act(async () => {
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await settle();
  });
}
describe("on-page revision workflow", () => {
  it("keeps submission explicit and requires a response, location, revised version and confirmation", async () => {
    await render();
    expect(host.textContent).toContain("0/1 addressed · 0 accepted");
    expect(button("Send response for review").disabled).toBe(true);
    expect(harness.post).not.toHaveBeenCalled();
    await fillResponse();
    expect(button("Send response for review").disabled).toBe(false);
    await send();
    expect(harness.post).toHaveBeenCalledWith(
      "/api/research/project/revisions/responses",
      expect.objectContaining({
        expectedRevision: 0,
        sourceKey: item.key,
        sourceFingerprint: item.fingerprint,
        responseText: "Added the sample size and selection procedure.",
        pageReference: "Pages 12–14",
        versionId: "v2",
      }),
    );
    expect(harness.records.has(draftKey)).toBe(false);
    expect(host.textContent).toContain(
      "Response submitted for faculty review.",
    );
  });
  it("restores offline drafts and never sends them automatically on reconnect", async () => {
    harness.offline = true;
    harness.records.set(draftKey, {
      responseText: "Prepared offline.",
      pageReference: "Page 13",
      versionId: "v2",
      needsReview: true,
      requirementFingerprint: item.fingerprint,
      baseRevision: 0,
      text: "Prepared offline.",
    });
    await render();
    expect(host.querySelector("textarea")?.value).toBe("Prepared offline.");
    expect(button("Send response for review").disabled).toBe(true);
    harness.offline = false;
    await render();
    expect(harness.post).not.toHaveBeenCalled();
    await act(async () => {
      button("I’ve reviewed the current feedback").click();
      await settle();
    });
    await act(async () => {
      host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click();
    });
    expect(button("Send response for review").disabled).toBe(false);
    expect(harness.post).not.toHaveBeenCalled();
  });
  it("preserves the draft when another group member changes the response", async () => {
    harness.post.mockRejectedValue(
      new Error(
        "Another group member updated this response. Reload before submitting.",
      ),
    );
    await render();
    await fillResponse();
    await send();
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "Another group member",
    );
    expect(harness.records.get(draftKey).responseText).toContain("sample size");
    expect(host.querySelector("textarea")?.value).toContain("sample size");
  });
  it("requires renewed review when restored feedback or a group response has changed", async () => {
    harness.records.set(draftKey, {
      responseText: "Old response",
      pageReference: "Page 5",
      versionId: "v2",
      baseRevision: 0,
      requirementFingerprint: "old-feedback",
      text: "Old response",
    });
    await render();
    expect(button("Send response for review").disabled).toBe(true);
    expect(button("I’ve reviewed the current feedback")).toBeDefined();
  });
  it("offers faculty confirmation with a required explanation for further changes and an inline preview", async () => {
    item.canRespond = false;
    item.canReview = true;
    item.status = "READY_FOR_REVIEW";
    item.response = {
      id: "response",
      revision: 1,
      responseText: "Added the sample size.",
      pageReference: "Pages 12–14",
      status: "READY_FOR_REVIEW",
      versionId: "v2",
      version,
      events: [],
    };
    await render();
    expect(host.querySelector("form")).toBeNull();
    expect(button("Request more changes").disabled).toBe(true);
    await act(async () => {
      button("Preview revised manuscript v2").click();
    });
    expect(host.textContent).toContain("Submitted revision preview");
    await change(
      host.querySelector("textarea")!,
      "Please explain the sample-size calculation.",
    );
    await act(async () => {
      button("Request more changes").click();
      await settle();
    });
    expect(harness.post).toHaveBeenCalledWith(
      "/api/research/project/revisions/decisions",
      expect.objectContaining({
        expectedRevision: 1,
        status: "NEEDS_CHANGES",
        reviewerNote: "Please explain the sample-size calculation.",
      }),
    );
  });
  it("presents accepted changes as read-only with preserved response history", async () => {
    item.status = "ACCEPTED";
    item.response = {
      id: "response",
      revision: 2,
      responseText: "Updated methodology.",
      pageReference: "Page 12",
      status: "ACCEPTED",
      versionId: "v2",
      version,
      reviewerNote: "Verified.",
      events: [
        {
          id: "event",
          action: "ACCEPTED",
          createdAt: "2026-11-02T08:00:00Z",
          snapshot: { reviewerNote: "Verified." },
        },
      ],
    };
    await render();
    expect(host.querySelector("form")).toBeNull();
    const acceptedDetails =
      host.querySelector<HTMLDetailsElement>(".revision-accepted")!;
    expect(acceptedDetails.open).toBe(false);
    expect(acceptedDetails.querySelector("summary")?.textContent).toContain(
      "Revised manuscript v2",
    );
    await act(async () => {
      acceptedDetails.querySelector("summary")!.click();
    });
    expect(acceptedDetails.open).toBe(true);
    expect(host.textContent).toContain("Response history (1)");
    expect(host.textContent).toContain("Verified.");
  });
});
