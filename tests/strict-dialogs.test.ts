// What a person sees when strict mode refuses a change: dialogs stay open with
// what was entered, and an entity file that was made for nothing is named.

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Button { text: string; click?: () => unknown }
const buttons: Button[] = [];

vi.mock("obsidian", async () => {
  const stub = await import("./support/obsidian-stub");
  /** Obsidian's row of controls: it keeps its buttons, and a text box reports nothing. */
  class Setting {
    constructor() {
      const self: unknown = new Proxy(this, { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : () => self) });
      return self as Setting;
    }
    addButton(draw: (b: unknown) => unknown) {
      const made: Button = { text: "" };
      buttons.push(made);
      const own: Record<string, unknown> = { setButtonText: (text: string) => ((made.text = text), self), onClick: (fn: () => unknown) => ((made.click = fn), self) };
      const self: unknown = new Proxy(own, { get: (t, k) => (k in t ? t[k as string] : () => self) });
      draw(self);
      return this;
    }
  }
  return { ...stub, Setting };
});

import { entityReference } from "../src/engine";
import { MifManager } from "../src/manager";
import { ConvertModal, TitleModal } from "../src/modals";
import { RelationshipModal } from "../src/relations";
import { addEntityReference } from "../src/semanticViews";
import { DEFAULT_SETTINGS } from "../src/settings";
import { installDom } from "./support/dom";
import { FuzzySuggestModal, memoryAdapter, memoryApp, notices } from "./support/obsidian-stub";

beforeEach(() => {
  installDom();
  buttons.splice(0);
  notices.splice(0);
});

describe("a dialog whose change is refused", () => {
  const answers = [false, true];
  const dialogs: Array<[string, string, (save: () => Promise<boolean>) => { onOpen(): void; close(): void }]> = [
    ["adding a relationship", "Save", (save) => new RelationshipModal({} as never, [], [], "a.md", { type: "relates-to", rawTarget: "/b.md", style: "path" }, save)],
    ["converting a note", "Convert", (save) => new ConvertModal({} as never, "a", save)],
    ["superseding a concept", "Create", (save) => new TitleModal({} as never, "Supersede", "", "The new one", "Create", save)],
  ];

  it.each(dialogs)("stays open, and closes once it is saved: %s", async (_name, button, dialog) => {
    const save = vi.fn(async () => answers[save.mock.calls.length - 1]!);
    const modal = dialog(save);
    const close = vi.spyOn(modal, "close");
    modal.onOpen();
    const press = async () => {
      buttons.find((b) => b.text === button)!.click!();
      await new Promise((done) => setTimeout(done, 0));
    };
    await press();
    expect([save.mock.calls.length, close.mock.calls.length]).toEqual([1, 0]);
    await press();
    expect([save.mock.calls.length, close.mock.calls.length]).toEqual([2, 1]);
  });
});

describe("an entity reference", () => {
  const NOTE = "---\nid: 00000000-0000-4000-8000-000000000001\ntype: semantic\ncreated: 2026-01-01T00:00:00Z\ntitle: Quay\n---\n\n# Quay\n";
  const URN = "urn:mif:entity:person:ada";

  async function add(refused: boolean) {
    const v = memoryApp({ "a.md": NOTE });
    Object.assign(v.app.vault, { adapter: memoryAdapter(new Map()) });
    const manager = new MifManager(v.app as never, () => ({ ...DEFAULT_SETTINGS, strictMode: true }));
    await manager.loadBundles();
    await manager.scanAll();
    if (refused) vi.spyOn(manager, "refusal").mockReturnValue("strict mode says no");
    const opened = vi.spyOn(FuzzySuggestModal.prototype as unknown as { open(): void }, "open").mockImplementation(function (this: { onChooseItem(e: unknown): void }) {
      this.onChooseItem({ urn: URN, name: "Ada", type: "Person", aliases: [] });
    });
    addEntityReference(v.app as never, manager, v.files.get("a.md") as never);
    await vi.waitFor(() => expect(refused ? notices.length === 2 : manager.get("a.md")!.frontmatter!.entities !== undefined).toBe(true));
    opened.mockRestore();
    return manager.get("a.md")!.frontmatter!.entities;
  }

  it("says that its entity file is kept when the reference is refused, and nothing when it is saved", async () => {
    expect(await add(true)).toBeUndefined();
    expect(notices).toEqual(["MIF: not saved — strict mode says no", 'MIF: the reference to "Ada" was not added. Its entity file is still in the bundle.']);
    notices.splice(0);
    expect(await add(false)).toMatchObject([{ entity: entityReference({ urn: URN, name: "Ada", entityType: "Person" }).entity }]);
    expect(notices).toEqual([]);
  });
});
