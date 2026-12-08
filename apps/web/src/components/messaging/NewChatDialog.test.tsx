// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/api-client", () => ({ apiClient: api }));
vi.mock("@/providers/auth-provider", () => ({
  useAuth: () => ({
    user: {
      id: "professor",
      roles: ["RESEARCH_COORDINATOR"],
      college: { id: "college" },
      program: { id: "program" },
    },
  }),
}));
vi.mock("@/components/ui/Modal", () => ({
  Modal: ({ title, children, footer }: any) => (
    <div role="dialog">
      <h2>{title}</h2>
      {children}
      {footer}
    </div>
  ),
}));
import { NewChatDialog } from "./NewChatDialog";
const contact = (id: string, name: string) => ({
  id,
  name,
  email: `${id}@example.test`,
  isStudent: true,
  role: "Student",
  universityId: id,
  program: { code: "BSIT" },
});
const directory = () => ({
  recipients: [contact("one", "Juan Demo"), contact("two", "Maria Demo")],
  scope: {
    college: { id: "college", name: "College of IT" },
    program: { id: "program", name: "Information Technology", code: "BSIT" },
    isDean: false,
    canMessageStudents: true,
    notice: null,
  },
  programs: [],
  studentCount: 250,
  pagination: { page: 1, total: 250, hasMore: true },
});
let host: HTMLDivElement, root: Root;
const onCreated = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.get.mockResolvedValue(directory());
  api.post.mockResolvedValue({ chat: { id: "conversation" } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const buttons = () => [...host.querySelectorAll("button")];
const button = (label: string) =>
  buttons().find((b) => b.textContent === label)!;
async function mount() {
  await act(async () =>
    root.render(<NewChatDialog onClose={() => {}} onCreated={onCreated} />),
  );
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.querySelectorAll(".nc-contact")).toHaveLength(2);
  });
}
const check = async (index: number) => {
  await act(async () =>
    host.querySelectorAll<HTMLInputElement>(".nc-contact input")[index].click(),
  );
};
const submit = async () => {
  await act(async () =>
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
};
describe("private and group chat selection", () => {
  it("starts a private chat with one person without group fields", async () => {
    await mount();
    await check(0);
    expect(button("Start chat").disabled).toBe(false);
    expect(host.textContent).toContain("private conversation");
    expect(host.querySelector("details")).toBeNull();
    await submit();
    expect(api.post).toHaveBeenCalledWith(
      "/api/chats",
      expect.objectContaining({ participantIds: ["one"], title: "" }),
    );
    expect(onCreated).toHaveBeenCalledWith("conversation");
  });
  it("switches to a group only after selecting multiple people", async () => {
    await mount();
    await check(0);
    await check(1);
    expect(button("Create group").disabled).toBe(false);
    expect(host.querySelector("details")).not.toBeNull();
    expect(host.textContent).toContain("All group members can see");
    await check(1);
    expect(button("Start chat").disabled).toBe(false);
  });
  it("selects the complete student audience rather than just the loaded page", async () => {
    await mount();
    await act(async () =>
      button("Select all 250 students in my program").click(),
    );
    expect(host.textContent).toContain("250 people selected");
    await check(0);
    expect(host.textContent).toContain("249 people selected");
    await submit();
    expect(api.post).toHaveBeenCalledWith(
      "/api/chats",
      expect.objectContaining({ audience: "students", excludeIds: ["one"] }),
    );
    expect(api.post.mock.calls[0][1]).not.toHaveProperty("participantIds");
  });
  it("retains selected people while loading later pages", async () => {
    api.get.mockImplementation((_path, options) =>
      Promise.resolve(
        options.params.page === 2
          ? {
              ...directory(),
              recipients: [contact("three", "Later Student")],
              pagination: { page: 2, total: 3, hasMore: false },
            }
          : directory(),
      ),
    );
    await mount();
    await check(0);
    await act(async () => button("Load more contacts").click());
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(host.textContent).toContain("Later Student");
    });
    expect(
      host.querySelector<HTMLInputElement>(".nc-contact input")!.checked,
    ).toBe(true);
    await check(2);
    await submit();
    expect(api.post).toHaveBeenCalledWith(
      "/api/chats",
      expect.objectContaining({ participantIds: ["one", "three"] }),
    );
  });
  it("preserves the selection after a failed create", async () => {
    api.post.mockRejectedValue(new Error("Please retry"));
    await mount();
    await check(0);
    await submit();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Please retry",
    );
    expect(
      host.querySelector<HTMLInputElement>(".nc-contact input")!.checked,
    ).toBe(true);
    expect(onCreated).not.toHaveBeenCalled();
  });
});
