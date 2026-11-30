// Review of what agents write straight into files, and the notice that says it waits.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", async () => {
  const stub = await import("./support/obsidian-stub");
  class Notice {
    static open: Notice[] = [];
    hidden = false;
    constructor(readonly body: HTMLElement, readonly time?: number) {
      document.body.appendChild(body);
      Notice.open.push(this);
    }
    hide() {
      this.hidden = true;
      this.body.remove();
      Notice.open = Notice.open.filter((n) => n !== this);
    }
  }
  return { ...stub, Notice };
});

import { FileReview, parseReview, REVIEW_FILE, serializeReview } from "../src/fileReview";
import { MifManager } from "../src/manager";
import { VaultMcpHost } from "../src/mcpHost";
import { clientOf } from "../src/mcp/guard";
import { DISMISSED_MS, LATER_MS, reviewBanners, ReviewNotice } from "../src/reviewNotice";
import { DEFAULT_SETTINGS } from "../src/settings";
import { installDom } from "./support/dom";
import { MarkdownView, memoryApp } from "./support/obsidian-stub";

const id = (n: number) => `e0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const note = (n: number, source = "agent_inferred", trust = "moderate_confidence", extra = "") =>
  `---\n${n ? `id: ${id(n)}\n` : ""}type: semantic\ncreated: 2026-01-01T00:00:00Z\ntitle: Note ${n}\nprovenance:\n  "@type": Provenance\n  sourceType: ${source}\n  trustLevel: ${trust}\n  agent: claude-code\n${extra}---\n# Note ${n}\n`;

async function vault(notes: Record<string, string> = { "old.md": note(1), "mine.md": note(2, "user_explicit", "user_stated") }, on = true, disk = new Map<string, string>(), roots = [""]) {
  const v = memoryApp(notes);
  Object.assign(v.app.vault.adapter, { exists: async (p: string) => disk.has(p) || p.endsWith(".mif"), read: async (p: string) => disk.get(p)!, write: async (p: string, t: string) => void disk.set(p, t), mkdir: async () => {}, append: async () => {} });
  const settings = { ...DEFAULT_SETTINGS, bundleRoots: roots, reviewFileWrites: on };
  const manager = new MifManager(v.app as never, () => settings);
  await manager.loadBundles();
  await manager.scanAll();
  const host = new VaultMcpHost(v.app as never, manager, { unavailable: () => "none" } as never, () => settings);
  const review = new FileReview(v.app as never, manager, () => settings.reviewFileWrites);
  host.fileReview = review;
  await review.load();
  const add = async (path: string, text: string) => {
    const f = await v.app.vault.create(path, text);
    await manager.analyzeFile(f as never);
    manager.rebuildIndexes();
  };
  const waiting = () => host.reviewItems().map((i) => i.concept.path).sort();
  const text = (p: string) => v.texts.get(p)!;
  /** The same vault after a restart. */
  const restart = () => vault(Object.fromEntries(v.texts), settings.reviewFileWrites, disk, roots);
  return { v, manager, host, review, settings, disk, add, waiting, text, restart };
}

describe("notes agents write into files", () => {
  beforeEach(() => void installDom());

  it("lists new ones, and none that were there when review began", async () => {
    const v = await vault();
    expect(v.waiting()).toEqual([]);
    await v.add("new.md", note(3));
    await v.add("by-hand.md", note(4, "user_explicit", "user_stated"));
    await v.add("import.md", note(5, "external_import", "high_confidence"));
    expect(v.host.reviewItems()).toMatchObject([{ concept: { path: "new.md" }, direct: true, agent: "claude-code", trust: "moderate_confidence" }]);
  });

  it("still lists them after a restart, and those written while the plugin was not running", async () => {
    const v = await vault();
    await v.add("new.md", note(3));
    v.v.texts.set("meanwhile.md", note(4));
    const later = await v.restart();
    expect(later.waiting()).toEqual(["meanwhile.md", "new.md"]);
  });

  it("does not list a known note again when it is edited, renamed, or moved", async () => {
    const v = await vault();
    await v.v.app.vault.process(v.v.files.get("old.md") as never, (t: string) => `${t}\nMore.\n`);
    await v.manager.analyzeFile(v.v.files.get("old.md") as never);
    expect(v.waiting()).toEqual([]);
    v.v.texts.set("moved/renamed.md", v.text("old.md"));
    v.v.texts.delete("old.md");
    expect((await v.restart()).waiting()).toEqual([]);
  });

  it("lists a note that comes to say an agent wrote it, and one that has no id", async () => {
    const v = await vault();
    await v.v.app.vault.process(v.v.files.get("mine.md") as never, () => note(2));
    await v.manager.analyzeFile(v.v.files.get("mine.md") as never);
    await v.add("no-id.md", note(0));
    expect(v.waiting()).toEqual(["mine.md", "no-id.md"]);
  });

  it("is done with a note once accepted, which changes nothing in it", async () => {
    const v = await vault();
    await v.add("new.md", note(3));
    const before = v.text("new.md");
    expect(await v.host.accept(["new.md"])).toBe(true);
    expect(v.waiting()).toEqual([]);
    expect(v.text("new.md")).toBe(before);
    expect((await v.restart()).waiting()).toEqual([]);
  });

  it("is done with a note once promoted, though it is agent-written still", async () => {
    const v = await vault();
    await v.add("new.md", note(3));
    expect(await v.host.promote("new.md", "verified")).toBe(true);
    expect(v.text("new.md")).toContain("trustLevel: verified");
    expect(v.text("new.md")).toContain("sourceType: agent_inferred");
    expect(v.waiting()).toEqual([]);
    expect((await v.restart()).waiting()).toEqual([]);
  });

  it("lists a note written through the server once, and not again as a file when it is promoted", async () => {
    const v = await vault();
    await v.add("mcp.md", note(3, "agent_inferred", "uncertain"));
    expect(v.host.reviewItems()).toMatchObject([{ direct: false }]);
    await v.host.promote("mcp.md", "user_stated");
    expect(v.waiting()).toEqual([]);
  });

  it("lists a reviewed note again when the server edits it", async () => {
    const v = await vault();
    await v.v.app.vault.process(v.v.files.get("old.md") as never, () => note(1, "agent_inferred", "uncertain"));
    await v.manager.analyzeFile(v.v.files.get("old.md") as never);
    expect(v.waiting()).toEqual(["old.md"]);
  });

  it("does nothing and writes nothing while off; turned on, begins with the next note", async () => {
    const v = await vault(undefined, false);
    expect(v.disk.size).toBe(0);
    await v.add("before.md", note(3));
    expect(v.waiting()).toEqual([]);
    expect(v.review.written()).toBe(2);
    v.settings.reviewFileWrites = true;
    await v.review.load();
    expect(v.waiting()).toEqual([]);
    await v.add("after.md", note(4));
    expect(v.waiting()).toEqual(["after.md"]);
  });

  it("keeps what another device recorded meanwhile", async () => {
    const v = await vault();
    await v.add("a.md", note(3));
    await v.add("b.md", note(4));
    const theirs = parseReview(v.disk.get(REVIEW_FILE)!);
    theirs.known.set(id(4), "reviewed");
    v.disk.set(REVIEW_FILE, serializeReview(theirs));
    await v.host.accept(["a.md"]);
    expect(v.waiting()).toEqual([]);
    expect([...parseReview(v.disk.get(REVIEW_FILE)!).known.keys()]).toEqual([id(1), id(3), id(4)]);
  });

  it("never overwrites a record it cannot read, and says so", async () => {
    for (const bad of ["{", '{"version":2}', '{"version":1,"since":"t","known":{"a":"maybe"}}', '<<<<<<< HEAD\n{}']) {
      const v = await vault(undefined, true, new Map([[REVIEW_FILE, bad]]));
      expect(v.review.problems()[0]).toContain("could not be read");
      await v.add("new.md", note(3));
      await v.host.accept(["new.md"]);
      expect(v.disk.get(REVIEW_FILE)).toBe(bad);
    }
  });

  it("keeps a record for each bundle", async () => {
    const v = await vault({ "x/a.md": note(1), "y/b.md": note(2) }, true, new Map(), ["x", "y"]);
    expect([...v.disk.keys()].sort()).toEqual([`x/${REVIEW_FILE}`, `y/${REVIEW_FILE}`]);
    await v.add("y/c.md", note(3));
    expect(v.waiting()).toEqual(["y/c.md"]);
  });

  it("writes ids and nothing of the notes", async () => {
    const v = await vault();
    expect(v.disk.get(REVIEW_FILE)).toBe(`{\n  "version": 1,\n  "since": ${JSON.stringify(parseReview(v.disk.get(REVIEW_FILE)!).since)},\n  "known": {\n    "${id(1)}": "before"\n  }\n}\n`);
  });
});

describe("the notice", () => {
  beforeEach(async () => {
    installDom();
    (await notices()).open = [];
  });
  type N = { body: HTMLElement; time?: number; hidden: boolean; hide(): void };
  const notices = async () => ((await import("obsidian")) as unknown as { Notice: { open: N[] } }).Notice;
  const make = () => {
    const s = { count: 0, unasked: 0, now: 1_000_000, opened: 0, answers: [] as boolean[] };
    const n = new ReviewNotice({ count: () => s.count, unasked: () => s.unasked, open: () => s.opened++, answer: (on) => { s.answers.push(on); s.unasked = 0; }, now: () => s.now });
    return { s, n };
  };
  const press = (n: N, t: string) => ([...n.body.querySelectorAll("button")].find((b) => b.textContent === t) as HTMLButtonElement).onclick!({ stopPropagation() {} } as never);

  it("is there as long as something waits, and never times out", async () => {
    const { s, n } = make();
    const N = await notices();
    n.update();
    expect(N.open).toHaveLength(0);
    s.count = 2;
    n.update();
    n.update();
    expect(N.open).toHaveLength(1);
    expect(N.open[0]!.time).toBe(0);
    expect(N.open[0]!.body.textContent).toContain("2 concepts written or edited by an agent have not been reviewed");
    s.count = 1;
    n.update();
    expect(N.open[0]!.body.textContent).toContain("1 concept written or edited by an agent has not been reviewed");
    s.count = 0;
    n.update();
    expect(N.open).toHaveLength(0);
  });

  it("comes back after later, after it was clicked away, and after Review now when they are still waiting", async () => {
    for (const [how, wait] of [["Remind me later", LATER_MS], ["Review now", DISMISSED_MS], ["", DISMISSED_MS]] as const) {
      const { s, n } = make();
      const N = await notices();
      s.count = 3;
      n.update();
      if (how) press(N.open[0]!, how);
      else N.open[0]!.hide();
      n.update();
      expect(N.open, how).toHaveLength(0);
      s.now += wait - 1;
      n.update();
      expect(N.open, how).toHaveLength(0);
      s.now += 1;
      n.update();
      expect(N.open, how).toHaveLength(1);
      n.dispose();
    }
  });

  it("comes back at once when more arrive, also when some were reviewed in between", async () => {
    const { s, n } = make();
    const N = await notices();
    s.count = 3;
    n.update();
    press(N.open[0]!, "Remind me later");
    s.count = 1;
    n.update();
    expect(N.open).toHaveLength(0);
    s.count = 2;
    n.update();
    expect(N.open).toHaveLength(1);
  });

  it("asks about notes nobody was asked about, until it is answered", async () => {
    const { s, n } = make();
    const N = await notices();
    s.unasked = 1221;
    n.update();
    n.update();
    expect(N.open).toHaveLength(1);
    expect(N.open[0]!.time).toBe(0);
    expect(N.open[0]!.body.textContent).toContain("1221 notes");
    press(N.open[0]!, "Not in this vault");
    expect(s.answers).toEqual([false]);
    n.update();
    expect(N.open).toHaveLength(0);
  });

  it("opens the panel from Review now", async () => {
    const { s, n } = make();
    s.count = 1;
    n.update();
    press((await notices()).open[0]!, "Review now");
    expect(s.opened).toBe(1);
  });
});

describe("the banner on a note", () => {
  it("is at the top of an open note that waits, with what can be done, and goes when it is seen to", async () => {
    installDom();
    (globalThis as Record<string, unknown>).createDiv = (o: { cls?: string; attr?: Record<string, string> }) => document.createElement("div").createDiv(o as never);
    const v = await vault();
    await v.add("new.md", note(3));
    const pane = (path: string) => Object.assign(new MarkdownView(v.v.files.get(path) as never), { contentEl: document.createElement("div") });
    const panes = [pane("new.md"), pane("old.md")];
    (v.v.app.workspace as { views: unknown[] }).views = panes;
    const did: string[] = [];
    const draw = () => reviewBanners(v.v.app as never, v.host, { promote: (p) => did.push(`promote ${p}`), accept: (p) => did.push(`accept ${p}`), reject: (p) => did.push(`reject ${p}`) });
    draw();
    draw();
    expect(panes[0]!.contentEl.querySelectorAll(".mif-review-banner")).toHaveLength(1);
    expect(panes[0]!.contentEl.textContent).toContain("Not reviewed: claude-code wrote this into the file, as moderate_confidence.");
    expect(panes[1]!.contentEl.childElementCount).toBe(0);
    for (const b of panes[0]!.contentEl.querySelectorAll("button")) b.click();
    expect(did).toEqual(["promote new.md", "accept new.md", "reject new.md"]);
    await v.host.accept(["new.md"]);
    draw();
    expect(panes[0]!.contentEl.childElementCount).toBe(0);
  });
});

it("takes a client's name from its User-Agent, but not a library's", () => {
  expect(clientOf("claude-code/2.1.330 (cli)")).toEqual({ name: "claude-code", version: "2.1.330" });
  for (const ua of [undefined, null, "", "node", "node/26.10.0", "undici/7", "Mozilla/5.0 (Macintosh)", "python-httpx/0.28", "no version", "a/b/c", "x\n/1"]) expect(clientOf(ua), String(ua)).toBeUndefined();
});
