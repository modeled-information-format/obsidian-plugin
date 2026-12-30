// Strict mode for the files of .mif/entities/: a new one is saved only if its
// `id` and `type` describe the entity it is made for.

import { beforeEach, describe, expect, it, vi } from "vitest";

const buttons: Array<{ text: string; click?: () => unknown }> = [];
let typed: ((value: string) => unknown) | undefined;

vi.mock("obsidian", async () => {
  const stub = await import("./support/obsidian-stub");
  /** Obsidian's row of controls: it keeps its buttons, and what the "Name" box reports to. */
  class Setting {
    constructor() {
      let label = "";
      const chain = (own: Record<string, unknown>): unknown => {
        const self: unknown = new Proxy(own, { get: (_, k) => own[k as string] ?? (() => self) });
        return self;
      };
      const row = chain({
        setName: (name: string) => ((label = name), row),
        addText: (draw: (t: unknown) => unknown) => {
          const box: unknown = chain({ setPlaceholder: () => box, onChange: (fn: (value: string) => unknown) => (label === "Name" && (typed = fn), box) });
          draw(box);
          return row;
        },
        addButton: (draw: (b: unknown) => unknown) => {
          const made: { text: string; click?: () => unknown } = { text: "" };
          buttons.push(made);
          const button: unknown = chain({ setButtonText: (text: string) => ((made.text = text), button), onClick: (fn: () => unknown) => ((made.click = fn), button) });
          draw(button);
          return row;
        },
      });
      return row as Setting;
    }
  }
  return { ...stub, Setting };
});

import { entityFileFault } from "../src/engine/ontology-check";
import { MifManager } from "../src/manager";
import { addEntityReference, NewEntityModal } from "../src/semanticViews";
import { DEFAULT_SETTINGS } from "../src/settings";
import { installDom } from "./support/dom";
import { FuzzySuggestModal, memoryAdapter, memoryApp, notices } from "./support/obsidian-stub";

beforeEach(() => {
  installDom();
  buttons.splice(0);
  notices.splice(0);
  typed = undefined;
});

const note = (entities = "") => `---\nid: 00000000-0000-4000-8000-000000000001\ntype: semantic\ncreated: 2026-01-01T00:00:00Z\ntitle: Quay\n${entities}---\n\n# Quay\n`;
const reference = (urn: string, entityType: string) => `entities:\n  - "@type": EntityReference\n    entity: { "@id": ${urn} }\n    entityType: ${entityType}\n    name: Ada\n`;

async function open(strictMode: boolean, text = note()) {
  const v = memoryApp({ "a.md": text });
  const dot = new Map<string, string>();
  Object.assign(v.app.vault, { adapter: memoryAdapter(dot) });
  const manager = new MifManager(v.app as never, () => ({ ...DEFAULT_SETTINGS, strictMode }));
  await manager.loadBundles();
  await manager.scanAll();
  return { v, dot, manager, file: v.files.get("a.md") as never };
}

describe("what is wrong with an entity file", () => {
  const URN = "urn:mif:entity:harbor-pilot:ada";
  it.each([
    ["id: ada\ntype: HarborPilot\n", undefined],
    ["id: ada\ntype: harbor-pilot\n", undefined],
    ["id: ada\n", "it has no usable id and type"],
    ["id: ada\ntype: '  '\n", "it has no usable id and type"],
    ["id: 7\ntype: HarborPilot\n", "it has no usable id and type"],
    ["id: [\n", "it has no usable id and type"],
    ["id: eve\ntype: HarborPilot\n", "its id and type describe urn:mif:entity:harbor-pilot:eve"],
    ["id: ada\ntype: Person\n", "its id and type describe urn:mif:entity:person:ada"],
  ])("%j", (text, fault) => {
    expect(entityFileFault(text, "x.yaml", URN)).toBe(fault);
  });
});

describe("a new entity file", () => {
  const URN = "urn:mif:entity:person:ada";
  const PATH = ".mif/entities/person/ada.yaml";
  const fix = async (strict: boolean, entityType: string) => {
    const { dot, manager, file } = await open(strict, note(reference(URN, entityType)));
    const d = manager.get("a.md")!.diagnostics.find((x) => x.code === "entity-unresolved")!;
    await manager.applyFix(file, d.fixes[0]!);
    return dot;
  };

  it("is not saved in strict mode when it describes another entity, and the reason is told", async () => {
    expect([...(await fix(true, "Organization")).keys()]).toEqual([]);
    expect(notices).toEqual([`MIF: not saved — strict mode saves no entity file with errors, and the one for ${URN} would have one: its id and type describe urn:mif:entity:organization:ada. Correct the id or the entityType of the reference.`]);
  });

  it.each([
    ["Step2", "type: step-2"],
    ["step-2", "type: step-2"],
    [" ", "type: step-2"],
    [undefined, "type: step-2"],
  ])("gets the type of its id in strict mode when the name of the type, %j, is only spelled otherwise", async (typeName, line) => {
    const { dot, manager } = await open(true);
    expect(await manager.createEntity("", "urn:mif:entity:step-2:weigh", "Weigh", typeName)).toBe(true);
    expect(dot.get(".mif/entities/step-2/weigh.yaml")).toContain(line);
    expect(notices).toEqual([]);
  });

  it("is saved without strict mode, faulty or not", async () => {
    expect((await fix(false, "Organization")).get(PATH)).toContain("type: Organization");
    expect((await fix(false, "Person")).get(PATH)).toContain("type: Person");
    expect(notices).toEqual([]);
  });

  it("is saved in strict mode when it describes its entity", async () => {
    expect((await fix(true, "Person")).get(PATH)).toBe("id: ada\ntype: Person\nname: Ada\naliases: []\nproperties: {}\n");
    expect(notices).toEqual([]);
  });

  it("leaves a file that is there as it is", async () => {
    const { dot, manager } = await open(true);
    dot.set(PATH, "name: Ada\n");
    expect(await manager.createEntity("", URN, "Ada", "Person")).toBe(true);
    expect(dot.get(PATH)).toBe("name: Ada\n");
  });
});

describe("the dialog for a new entity", () => {
  /** Choose "New entity…" for a reference on a.md, enter the name, and press Add. */
  async function add(strict: boolean, name: string) {
    const at = await open(strict);
    const closed = vi.spyOn(NewEntityModal.prototype, "close").mockImplementation(() => {});
    const shown = vi.spyOn(NewEntityModal.prototype, "open").mockImplementation(function (this: NewEntityModal) {
      this.onOpen();
    });
    const picked = vi.spyOn(FuzzySuggestModal.prototype as unknown as { open(): void }, "open").mockImplementation(function (this: { onChooseItem(e: unknown): void }) {
      this.onChooseItem("new");
    });
    shown.mockClear();
    addEntityReference(at.v.app as never, at.manager, at.file);
    typed!(name);
    await buttons.find((b) => b.text === "Add")!.click!();
    const times = closed.mock.calls.length;
    for (const spy of [closed, shown, picked]) spy.mockRestore();
    return { closed: times, files: [...at.dot.keys()], entities: at.manager.get("a.md")!.frontmatter!.entities };
  }

  it("stays open in strict mode when no file is made, and adds no reference", async () => {
    expect(await add(true, "???")).toEqual({ closed: 0, files: [], entities: undefined });
    expect(notices).toEqual(["MIF: urn:mif:entity:person: is not a urn:mif:entity:<type>:<slug> id."]);
  });

  it("closes when the file and the reference are saved", async () => {
    expect(await add(true, "Ada")).toMatchObject({ closed: 1, files: [".mif/entities/person/ada.yaml"], entities: [{ name: "Ada" }] });
    expect(notices).toEqual([]);
  });
});
