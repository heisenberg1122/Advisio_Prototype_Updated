// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ThemeProvider, useTheme } from "./theme-provider";

it("switches college/program colors while retaining dark mode and the default-theme choice", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  localStorage.setItem("advisio_token", "workspace-test-session");
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  function Appearance() { const { collegeTheme, theme, isDark } = useTheme(); return <span>{collegeTheme.key}:{theme}:{String(isDark)}</span>; }
  const render = (college: string, program: string, preference = "COLLEGE_PROGRAM") => <ThemeProvider userId="faculty" college={{ code: college }} program={{ code: program }} roles={["ADVISER"]} appearancePreference="DARK" colorThemePreference={preference}><Appearance /></ThemeProvider>;
  try {
    await act(async () => root.render(render("CIT", "BSIT")));
    expect(container.textContent).toBe("bsit:dark:true");
    await act(async () => root.render(render("COA", "BSA")));
    expect(container.textContent).toBe("bsa:dark:true");
    await act(async () => root.render(render("CIT", "BSIT", "DEFAULT_ADVISIO")));
    expect(container.textContent).toBe("default:dark:true");
  } finally { await act(async () => root.unmount()); container.remove(); localStorage.clear(); vi.unstubAllGlobals(); }
});
