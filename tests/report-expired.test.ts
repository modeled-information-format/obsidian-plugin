// The bundle report's "Ignore expired": which warnings it leaves out, and that it says so.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { DEFAULT_SETTINGS, loadSettings } from "../src/settings";
import { installDom } from "./support/dom";
import { memoryApp } from "./support/obsidian-stub";

const head = (id: string, temporal = "") => `---\nid: ${id}\ntype: semantic\ncreated: 2025-01-01T00:00:00Z\n${temporal}`;
const uuid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const until = (date: string) => `temporal:\n  recordedAt: 2025-01-01T00:00:00Z\n  validFrom: 2025-01-01T00:00:00Z\n  validUntil: ${date}\n`;

const notes = {
  "current.md": `${head(uuid(1), until("2999-01-01T00:00:00Z"))}---\n# A\n\nSee [gone](/missing.md).\n`,
  "expired.md": `${head(uuid(2), until("2025-06-01T00:00:00Z"))}---\n# B\n\nSee [gone](/missing.md).\n`,
  "ttl.md": `${head(uuid(3), "temporal:\n  recordedAt: 2025-01-01T00:00:00Z\n  ttl: P1D\n")}---\n# C\n`,
  // Expired, and not a valid concept: its id is missing.
  "broken.md": `---\ntype: semantic\ncreated: 2025-01-01T00:00:00Z\n${until("2025-06-01T00:00:00Z")}---\n# D\n`,
};

async function report(on: boolean) {
  const { MifManager } = await import("../src/manager");
  const { ReportView } = await import("../src/views");
  const v = memoryApp(notes);
  (v.app as Record<string, unknown>).workspace = { on: () => ({}), getActiveFile: () => null, iterateAllLeaves: () => {} };
  const manager = new MifManager(v.app as never, () => DEFAULT_SETTINGS);
  await manager.loadBundles();
  await manager.scanAll();
  const settings = { ...DEFAULT_SETTINGS, reportIgnoreExpired: on };
  const saved: boolean[] = [];
  const host = { manager, settings, saveSettings: async () => void saved.push(settings.reportIgnoreExpired), cli: { unavailable: () => "none", onChange: () => () => {}, revision: 0 } };
  const view = new ReportView({ app: v.app } as never, host as never);
  await (view as unknown as { open(): Promise<void> }).open();
  const el = (view as unknown as { contentEl: HTMLElement }).contentEl;
  const box = (label: string) => Array.from(el.querySelectorAll("label")).find((l) => l.textContent!.includes(label))!.querySelector("input")!;
  const set = (label: string, value: boolean) => {
    box(label).checked = value;
    box(label).onchange!(new Event("change") as never);
  };
  const rows = () => Object.fromEntries(Array.from(el.querySelectorAll("tbody tr")).map((tr) => Array.from(tr.querySelectorAll("td")).map((td) => td.textContent!)).map((c) => [c[1], { errors: Number(c[4]), warnings: Number(c[5]) }]));
  const warnings = (path: string) => manager.get(path)!.diagnostics.filter((d) => d.severity === "warning").length;
  return { el, manager, saved, box, set, rows, warnings };
}

describe("Ignore expired", () => {
  beforeEach(() => void installDom());

  it("is off by default, and counts every warning", async () => {
    expect(DEFAULT_SETTINGS.reportIgnoreExpired).toBe(false);
    expect(loadSettings({}).reportIgnoreExpired).toBe(false);
    const { el, rows, warnings } = await report(false);
    for (const p of ["current.md", "expired.md", "ttl.md", "broken.md"]) {
      expect(warnings(p), p).toBeGreaterThan(0);
      expect(rows()[p]!.warnings, p).toBe(warnings(p));
    }
    expect(el.textContent).not.toContain("Ignoring");
  });

  it("leaves out every warning of an expired concept, by validUntil or ttl, and no other's", async () => {
    const { rows, warnings } = await report(true);
    expect(rows()["expired.md"]!.warnings).toBe(0);
    expect(rows()["ttl.md"]!.warnings).toBe(0);
    expect(rows()["current.md"]!.warnings).toBe(warnings("current.md"));
  });

  it("still counts an expired concept's errors, and keeps it under Issues only", async () => {
    const { rows, set } = await report(true);
    set("Issues only", true);
    expect(Object.keys(rows()).sort()).toEqual(["broken.md", "current.md"]);
    expect(rows()["broken.md"]!.errors).toBeGreaterThan(0);
  });

  it("says how much it leaves out", async () => {
    const { el, warnings } = await report(true);
    const n = warnings("expired.md") + warnings("ttl.md") + warnings("broken.md");
    expect(el.textContent).toContain(`Ignoring ${n} warnings on 3 expired concepts.`);
    expect(el.textContent).toContain(`${warnings("current.md")} warnings`);
  });

  it("is remembered, takes effect at once, and leaves the diagnostics themselves alone", async () => {
    const { el, set, box, saved, warnings } = await report(false);
    const before = warnings("expired.md");
    set("Ignore expired", true);
    expect(saved).toEqual([true]);
    expect(el.textContent).toContain("Ignoring");
    expect(warnings("expired.md")).toBe(before);
    set("Ignore expired", false);
    expect(saved).toEqual([true, false]);
    expect(el.textContent).not.toContain("Ignoring");
    expect((await report(true)).box("Ignore expired").checked).toBe(true);
    expect(box("Ignore expired").checked).toBe(false);
  });
});
