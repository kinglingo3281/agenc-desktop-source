import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "../../../../../tests/helpers/mini-dom.js";
import type { Routine, RoutineRun } from "../../../../shared/routines.js";

const capabilities = {
  version: 1 as const,
  available: true as const,
  scheduleKinds: ["manual", "cron"] as const,
  permissionModes: ["default", "plan"] as const,
  timezone: "UTC",
  executionMode: "local" as const,
  maxRoutines: 20,
  maxRunsPerRoutine: 20,
};

const run = (routineId: string, status: RoutineRun["status"]): RoutineRun => ({
  id: `${routineId}-run`,
  routineId,
  status,
  trigger: "manual",
  startedAt: "2026-01-01T10:00:00.000Z",
  finishedAt: null,
  agentId: null,
  sessionId: null,
  coreRunId: null,
  error: null,
});

const routine = (id: string, name: string, lastRun: RoutineRun | null): Routine => ({
  id,
  name,
  description: "",
  instructions: `Instructions for ${name}`,
  cwd: "/workspace/project",
  schedule: { kind: "manual" },
  provider: "openai",
  model: "test-model",
  permissionMode: "default",
  enabled: true,
  notifyOnCompletion: false,
  createdAt: "2026-01-01T09:00:00.000Z",
  updatedAt: "2026-01-01T09:30:00.000Z",
  nextRunAt: null,
  lastRun,
});

let dom: MiniDom;
let root: { unmount(): void } | null;
let routines: readonly Routine[];
let calls: {
  routineRun: (...args: unknown[]) => Promise<{ run: RoutineRun }>;
  routineUpdate: (...args: unknown[]) => Promise<{ routine: Routine }>;
  routineRuns: (...args: unknown[]) => Promise<{ runs: readonly RoutineRun[] }>;
  routineDelete: (...args: unknown[]) => Promise<{ deleted: true }>;
};

beforeEach(() => {
  dom = installMiniDom();
  vi.stubGlobal("Event", MiniEvent);
  const active = routine("routine-active", "Active review", run("routine-active", "running"));
  const idle = routine("routine-idle", "Idle review", null);
  routines = [active, idle];
  calls = {
    routineRun: vi.fn(async () => ({ run: run("routine-idle", "starting") })),
    routineUpdate: vi.fn(async () => ({ routine: idle })),
    routineRuns: vi.fn(async () => ({ runs: [] })),
    routineDelete: vi.fn(async () => ({ deleted: true as const })),
  };
  dom.window.agenc = {
    platform: "linux",
    routineCapabilities: vi.fn(async () => capabilities),
    routineList: vi.fn(async () => ({ routines })),
    routineRun: calls.routineRun,
    routineUpdate: calls.routineUpdate,
    routineRuns: calls.routineRuns,
    routineDelete: calls.routineDelete,
    routineCancel: vi.fn(async () => ({ run: run("routine-active", "cancelled") })),
    pickDirectory: vi.fn(async () => null),
    trustWorkspace: vi.fn(async () => true),
    onEvent: vi.fn(() => () => {}),
  };
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  root = null;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const cards = (): MiniElement[] => dom.document.querySelectorAll(".routine-card");
const opener = (index: number): MiniElement => {
  const button = cards()[index]?.querySelector(".routine-row-menu-btn");
  expect(button, `row ${index} menu opener`).toBeDefined();
  return button!;
};
const menu = (): MiniElement => {
  const node = dom.document.querySelector(".routine-row-menu");
  expect(node, "routine row menu").toBeDefined();
  return node!;
};
const items = (): MiniElement[] => menu().querySelectorAll('[role="menuitem"]');
const item = (label: string): MiniElement => {
  const node = items().find(each => each.textContent.trim() === label);
  expect(node, `menu item ${label}`).toBeDefined();
  return node!;
};
const activeText = (): string => (dom.document.activeElement?.textContent ?? "").trim();
const dispatch = async (target: MiniElement, type: string, key?: string): Promise<void> => {
  await act(async () => { target.dispatchEvent(new MiniEvent(type, { key })); });
};
const key = async (value: string): Promise<void> => {
  const target = dom.document.activeElement;
  expect(target, "focused element").toBeDefined();
  await dispatch(target!, "keydown", value);
};
const openMenu = async (index: number): Promise<void> => {
  const button = opener(index);
  button.focus();
  await dispatch(button, "keydown", "Enter");
  menu();
};

async function renderPane(): Promise<void> {
  const [{ createRoot }, { RoutinesPane: Pane }] = await Promise.all([
    import("react-dom/client"),
    import("./RoutinesPane.js"),
  ]);
  const container = dom.document.body.appendChild(dom.document.createElement("div"));
  const created = createRoot(container as unknown as Element);
  root = created;
  await act(async () => created.render(createElement(Pane, {
    cwd: "/workspace/project",
    models: [],
    defaultModel: { provider: "openai", model: "test-model" },
    notificationsEnabled: false,
    onOpenSession: vi.fn(async () => {}),
  })));
  await act(async () => {});
  expect(cards()).toHaveLength(2);
}

it("moves focus through enabled actions only, including first and last, without running anything", async () => {
  await renderPane();
  await openMenu(0);

  expect(item("Run now").hasAttribute("disabled")).toBe(true);
  expect(item("Delete").hasAttribute("disabled")).toBe(true);
  expect(dom.document.activeElement).toBe(item("Edit"));

  await key("ArrowDown");
  expect(activeText()).toBe("Pause");
  await key("ArrowDown");
  expect(activeText()).toBe("History");
  await key("ArrowDown");
  expect(activeText()).toBe("Edit");
  await key("ArrowUp");
  expect(activeText()).toBe("History");
  await key("End");
  expect(activeText()).toBe("History");
  await key("Home");
  expect(activeText()).toBe("Edit");

  expect(calls.routineRun).not.toHaveBeenCalled();
  expect(calls.routineUpdate).not.toHaveBeenCalled();
  expect(calls.routineRuns).not.toHaveBeenCalled();
  expect(dom.document.querySelector(".routine-editor")).toBeNull();
  expect(dom.document.querySelector(".routine-history")).toBeNull();

  await key("Escape");
  await openMenu(1);
  expect(item("Run now").hasAttribute("disabled")).toBe(false);
  expect(item("Delete").hasAttribute("disabled")).toBe(false);
  expect(activeText()).toBe("Run now");
  await key("End");
  expect(activeText()).toBe("Delete");
  await key("Home");
  expect(activeText()).toBe("Run now");
  expect(calls.routineRun).not.toHaveBeenCalled();
  expect(calls.routineDelete).not.toHaveBeenCalled();
});

it("restores focus to the correct opener on Escape across repeated openings", async () => {
  await renderPane();
  for (const index of [0, 1, 0, 1]) {
    await openMenu(index);
    expect(menu().getAttribute("aria-label")).toBe(`Options for ${routines[index]!.name}`);
    await key("Escape");
    expect(dom.document.querySelector(".routine-row-menu")).toBeNull();
    expect(dom.document.activeElement).toBe(opener(index));
  }
});

it("keeps pointer dismissal, normal activation, and the delete confirmation", async () => {
  await renderPane();
  await openMenu(0);
  await dispatch(dom.document.querySelector(".routine-row-menu-scrim")!, "pointerdown");
  expect(dom.document.querySelector(".routine-row-menu")).toBeNull();

  await openMenu(1);
  await key("ArrowDown");
  expect(activeText()).toBe("Edit");
  await dispatch(dom.document.activeElement!, "click");
  expect(dom.document.querySelector(".routine-editor")).not.toBeNull();
  await act(async () => root?.unmount());
  root = null;

  await renderPane();
  await openMenu(1);
  await key("End");
  expect(activeText()).toBe("Delete");
  await dispatch(dom.document.activeElement!, "click");
  const confirmation = dom.document.querySelector("dialog");
  expect(confirmation?.open).toBe(true);
  expect(confirmation?.textContent).toContain("Delete routine?");
  expect(calls.routineDelete).not.toHaveBeenCalled();
});
