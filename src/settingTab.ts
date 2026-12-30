// The settings tab. Its rows are definitions, which Obsidian 1.13 and later
// draws and searches itself; an older Obsidian has them drawn by display().

import { Notice, Platform, PluginSettingTab, Setting, type App, type SettingDefinitionItem } from "obsidian";

import { BUILD_ID } from "./build";
import { ontologyScopeText, slugify, vaultOverride, type RetrievalKey, type VaultOverride } from "./engine";
import type MifPlugin from "./main";
import { newToken } from "./mcp/guard";
import { mcpServing, SwitchMirror } from "./mcpHost";
import type { FoldMode } from "./frontmatterFold";
import { parseLines, type NestedMode, type SyncMode } from "./settings";

/** One setting: what a settings search finds it by, and its controls. */
interface Row {
  name: string;
  desc: string;
  render(setting: Setting): void;
}

interface Section {
  heading?: string;
  rows: Row[];
}

export class MifSettingTab extends PluginSettingTab {
  constructor(app: App, private readonly plugin: MifPlugin) {
    super(app, plugin);
  }

  override getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      { name: `MIF build ${BUILD_ID}`, searchable: false },
      ...this.sections().map(({ heading, rows }): SettingDefinitionItem => ({ type: "group", ...(heading ? { heading } : {}), items: rows.map((row) => ({ name: row.name, desc: row.desc, render: (setting) => row.render(setting) })) })),
    ];
  }

  /** Obsidian before 1.13, which knows no definitions. */
  override display(): void {
    this.draw();
  }

  private draw(): void {
    const { containerEl } = this;
    containerEl.empty();
    containerEl.createEl("p", { cls: "mif-build", text: `MIF build ${BUILD_ID}` });
    for (const { heading, rows } of this.sections()) {
      if (heading) new Setting(containerEl).setName(heading).setHeading();
      for (const row of rows) row.render(new Setting(containerEl).setName(row.name).setDesc(row.desc));
    }
  }

  /** Draw the tab again, when what it says has changed. */
  private redraw(): void {
    // Not in Obsidian before 1.13.
    const { update } = this as { update?: () => void };
    if (update) update.call(this);
    else this.draw();
  }

  /** What each bundle has loaded now, for the description of the scope setting. */
  private ontologyLine(): string {
    const manager = this.plugin.manager;
    return manager
      .bundleRoots()
      .flatMap((root) => {
        const status = manager.ontologyStatus(root);
        return status ? [`${root ? `Bundle "${root}"` : "The vault bundle"} now: ${ontologyScopeText(status.selection, 8)}`] : [];
      })
      .join(" ");
  }

  private sections(): Section[] {
    const s = this.plugin.settings;
    const status = this.plugin.store.status;
    // A retrieval setting a bundle's .mif/config.yaml sets is shown as the file has it, says so, and cannot be changed here.
    const held = (key: RetrievalKey): VaultOverride => vaultOverride(this.plugin.manager.retrievalAcross(key));
    const says = (desc: string, ...keys: RetrievalKey[]) => [desc, ...keys.map((key) => (keys.length > 1 && held(key).note ? `${key}: ${held(key).note}` : held(key).note))].filter(Boolean).join(" ");
    /** What a text control shows for a setting: the file's value when every bundle's file agrees, nothing when they differ, else this device's. */
    const shown = (key: RetrievalKey, o: VaultOverride) => (o.locked ? (o.value === undefined ? "" : String(o.value)) : String(s[key]));
    const DIFFERS = "Differs by bundle";
    const threshold = (name: string, desc: string, key: "duplicateThreshold" | "similarThreshold" | "mislinkThreshold"): Row => ({
      name,
      desc: says(desc, key),
      render: (setting) => {
        const o = held(key);
        setting.addText((t) =>
          t.setPlaceholder(o.locked && o.value === undefined ? DIFFERS : "").setValue(shown(key, o)).setDisabled(o.locked).onChange(async (v) => {
            const n = Number(v);
            if (!o.locked && v.trim() !== "" && n >= 0 && n <= 1) {
              s[key] = n;
              await this.plugin.saveSettings();
            }
          }),
        );
      },
    });
    const retrievalToggle = (name: string, desc: string, key: "accessTracking" | "accessReinforcesFreshness" | "backgroundIngest" | "writeEmbeddingReference" | "contextLines" | "keywordFusion" | "relationshipExpansion", after?: (on: boolean) => Promise<void> | void): Row => ({
      name,
      desc: says(desc, key),
      render: (setting) => {
        const o = held(key);
        setting.addToggle((t) =>
          t.setValue(o.locked && typeof o.value === "boolean" ? o.value : s[key]).setDisabled(o.locked).onChange(async (v) => {
            if (o.locked) return;
            s[key] = v;
            await this.plugin.saveSettings();
            await after?.(v);
          }),
        );
      },
    });
    const whole = (name: string, desc: string, key: "mcpWriteLimit" | "mcpWriteWindowMinutes" | "bulkAddLimit", max: number): Row => ({
      name,
      desc,
      render: (setting) => {
        setting.addText((t) => {
          t.setValue(String(s[key]));
          t.inputEl.addEventListener("blur", () => {
            const n = Number(t.getValue());
            if (!Number.isInteger(n) || n < 1 || n > max || n === s[key]) return void t.setValue(String(s[key]));
            s[key] = n;
            void this.plugin.saveSettings();
          });
        });
      },
    });
    const mcpStatus = () => {
      const st = this.plugin.mcp.status;
      return st.state === "running" ? `Running at ${st.url}.` : st.state === "failed" ? st.reason : "Off.";
    };
    const mcpDesc = () => `Serve this vault's concepts, typed relationships, and semantic search to MCP clients on this computer only (127.0.0.1). ${s.mcpAllowWrites ? "Clients may read and write." : "Read-only."} Each vault has its own port and token. ${mcpStatus()}`;
    // The switch shows whether the server is serving, not only whether it is
    // wanted: after a start that failed (a port in use) it reads off, and the
    // description says why. The setting stays on, so a free port, or the
    // switch, starts it.
    const serving = () => mcpServing(s.mcpEnabled, this.plugin.mcp.status);
    let mcpSetting: Setting | undefined;
    let mcpSwitch: SwitchMirror | undefined;
    const mcpApply = async () => {
      await this.plugin.saveSettings();
      const now = await this.plugin.mcp.sync();
      if (now.state === "failed") new Notice(`MIF: ${now.reason}`, 10_000);
      mcpSetting?.setDesc(mcpDesc());
      mcpSwitch?.show(serving());
    };

    return [
      { rows: [
        {
          name: "Mode",
          desc: "Both modes update `modified` on a concept you edited, once you leave it. Observe otherwise validates and offers fixes. Sync also updates the ## Relationships mirror and an existing ## Citations section then.",
          render: (setting) => {
            setting.addDropdown((d) =>
              d.addOptions({ observe: "Observe", sync: "Sync" }).setValue(s.mode).onChange(async (value) => {
                s.mode = value as SyncMode;
                await this.plugin.saveSettings();
              }),
            );
          },
        },
        {
          name: "Bundle roots",
          desc: "One folder per line. An empty line means the whole vault. A note belongs to the deepest matching root.",
          render: (setting) => {
            setting.addTextArea((t) => {
              t.setValue(s.bundleRoots.join("\n")).onChange(async (value) => {
                s.bundleRoots = [...new Set(parseLines(value))];
                if (s.bundleRoots.length === 0) s.bundleRoots = [""];
                await this.plugin.saveSettings();
              });
              t.inputEl.rows = 3;
              t.inputEl.addEventListener("blur", () => void this.plugin.reloadBundles().then(() => this.redraw()));
            });
            if (s.bundleRoots.some((x) => x !== "")) {
              setting.descEl.createEl("p", {
                cls: "mif-warning-text",
                text: "A bundle in a subfolder loses Obsidian's native backlinks for relationship targets, because /path targets resolve from the vault root.",
              });
            }
          },
        },
        {
          name: "Excluded folders",
          desc: "One folder per line. Notes here are never treated as MIF.",
          render: (setting) => {
            setting.addTextArea((t) => {
              t.setValue(s.excludedFolders.join("\n")).onChange(async (value) => {
                s.excludedFolders = parseLines(value).filter(Boolean);
                await this.plugin.saveSettings();
              });
              t.inputEl.rows = 3;
              t.inputEl.addEventListener("blur", () => void this.plugin.reloadBundles());
            });
          },
        },
      ] },
      { heading: "Ontologies", rows: [
        {
          name: "Download ontologies from mif-spec.dev",
          desc: `When a concept declares an ontology the vault doesn't have, download it (and what it extends) from mif-spec.dev, check it against the catalog's sha256, and cache it in the plugin folder. Bundle .mif/ontologies/ files always take precedence. Cached: ${status.cached.length ? status.cached.sort().join(", ") : "none"}${status.catalogVersion ? ` (corpus ${status.catalogVersion})` : ""}.`,
          render: (setting) => {
            setting.addToggle((t) =>
              t.setValue(s.downloadOntologies).onChange(async (value) => {
                s.downloadOntologies = value;
                await this.plugin.saveSettings();
                if (value) void this.plugin.manager.ensureOntologies();
              }),
            )
              .addExtraButton((b) =>
              b.setIcon("trash").setTooltip("Clear the downloaded ontology cache").onClick(async () => {
                await this.plugin.store.clearCache();
                this.plugin.manager.refreshCorpora();
                this.redraw();
              }),
            );
          },
        },
        {
          name: "Default ontology",
          desc: "Used for namespace hints on concepts that declare no ontology. Entity types are only checked against a declared ontology.",
          render: (setting) => {
            setting.addText((t) =>
              t.setPlaceholder("mif-base").setValue(s.defaultOntology).onChange(async (value) => {
                s.defaultOntology = value.trim();
                await this.plugin.saveSettings();
                // The default ontology is one of those a bundle loads under either scope.
                this.plugin.manager.refreshCorpora();
              }),
            );
          },
        },
        {
          name: "Ontologies to load",
          desc: says(`Which downloaded ontologies a bundle works with. All: every ontology in this device's cache, so what is loaded depends on what this device has downloaded. Only those the vault uses: the ontologies the bundle's concepts declare, the default ontology, and everything those extend; no other cached ontology. A bundle's own .mif/ontologies files are loaded either way. It decides which entity types, namespaces, traits, and relationship types are offered and checked, here and to MCP clients. ${this.ontologyLine()}`, "ontologyScope"),
          render: (setting) => {
            const o = held("ontologyScope");
            setting.addDropdown((d) =>
              d.addOptions({ all: "All cached ontologies", vault: "Only those the vault uses" }).setValue(o.locked && typeof o.value === "string" ? o.value : s.ontologyScope).setDisabled(o.locked).onChange(async (value) => {
                if (o.locked) return;
                s.ontologyScope = value === "vault" ? "vault" : "all";
                await this.plugin.saveSettings();
                this.plugin.manager.refreshCorpora();
                this.redraw();
              }),
            );
          },
        },
        {
          name: "Note folders for the ontology views",
          desc: "One folder per line, relative to the bundle. The ontology health board, atlas, lens, and diagrams count concepts here as notes and every other concept as a document, so the diagrams can show the documents alone.",
          render: (setting) => {
            setting.addTextArea((t) => {
              t.setPlaceholder("Notes").setValue(s.ontologyNoteFolders.join("\n")).onChange(async (value) => {
                s.ontologyNoteFolders = parseLines(value).filter(Boolean);
                await this.plugin.saveSettings();
              });
              t.inputEl.rows = 2;
            });
          },
        },
      ] },
      { heading: "Freshness", rows: [
        {
          name: "Thresholds",
          desc: says("Decay strength for “fresh” and “ageing”; below the second is “stale”. The spec defines no bands.", "freshThreshold", "ageingThreshold"),
          render: (setting) => {
            const fresh = held("freshThreshold");
            const ageing = held("ageingThreshold");
            setting.addText((t) =>
              t.setPlaceholder(fresh.locked && fresh.value === undefined ? DIFFERS : "").setValue(shown("freshThreshold", fresh)).setDisabled(fresh.locked).onChange(async (v) => {
                const n = Number(v);
                if (!fresh.locked && n > 0 && n <= 1) {
                  s.freshThreshold = n;
                  await this.plugin.saveSettings();
                  this.plugin.manager.trigger("changed", null);
                }
              }),
            )
              .addText((t) =>
              t.setPlaceholder(ageing.locked && ageing.value === undefined ? DIFFERS : "").setValue(shown("ageingThreshold", ageing)).setDisabled(ageing.locked).onChange(async (v) => {
                const n = Number(v);
                if (!ageing.locked && n >= 0 && n < s.freshThreshold) {
                  s.ageingThreshold = n;
                  await this.plugin.saveSettings();
                  this.plugin.manager.trigger("changed", null);
                }
              }),
            );
          },
        },
        {
          name: "Freshness dots in the file explorer",
          desc: "Colours concepts by freshness. Uses an undocumented Obsidian API and turns itself off quietly if that changes.",
          render: (setting) => {
            setting.addToggle((t) =>
              t.setValue(s.explorerBadges).onChange(async (v) => {
                s.explorerBadges = v;
                await this.plugin.saveSettings();
                this.plugin.manager.trigger("changed", null);
              }),
            );
          },
        },
        {
          name: "Linked folders outside the vault",
          desc: "Desktop only. One absolute path per line. A bundle's .mif/config.yaml can name a linked bundle anywhere on this computer; the plugin reads one outside the vault only if it is in a folder that you list here. Linked bundles inside the vault need no entry.",
          render: (setting) => {
            setting.addTextArea((t) => {
              t.setValue(s.linkedFolders.join("\n")).onChange(async (value) => {
                s.linkedFolders = value.split("\n").map((p) => p.trim()).filter(Boolean);
                await this.plugin.saveSettings();
              });
              t.inputEl.rows = 2;
              t.inputEl.addEventListener("blur", () => void this.plugin.manager.reloadBundleFiles());
            });
          },
        },
        {
          name: "Strict mode",
          desc: "Do not save a record or a new entity file that has errors: the plugin's commands, dialogs and panels, and MCP clients, get the reasons instead. A change that repairs an error and adds none is saved. An attribute or a namespace that the ontology does not declare is then an error and not a warning. What you type in the editor is never held back.",
          render: (setting) => {
            setting.addToggle((t) =>
              t.setValue(s.strictMode).onChange(async (v) => {
                s.strictMode = v;
                await this.plugin.saveSettings();
                this.plugin.manager.recomputeSemantics();
              }),
            );
          },
        },
        {
          name: "Check figures and dates against linked concepts",
          desc: "Report, as information, a line that links a concept and states a figure or date that concept does not state. Off by default: where links are cross-references and not sources, most of what it reports is not a fault. An MCP client can run the same check on request either way.",
          render: (setting) => {
            setting.addToggle((t) =>
              t.setValue(s.claimDiagnostics).onChange(async (v) => {
                s.claimDiagnostics = v;
                await this.plugin.saveSettings();
                this.plugin.manager.rebuildIndexes();
              }),
            );
          },
        },
        {
          name: "Nested properties in Obsidian's Properties panel",
          desc: "Obsidian shows temporal, provenance, entity, citations and the other nested MIF properties as a line of JSON. Fields draws each as the fields it holds, edited in place. Hidden removes those rows and points to the MIF properties panel. Fields uses an undocumented Obsidian API and hides the rows instead if that changes.",
          render: (setting) => {
            setting.addDropdown((d) =>
              d.addOptions({ fields: "Fields", hide: "Hidden", off: "As Obsidian shows them" }).setValue(s.nestedProperties).onChange(async (value) => {
                s.nestedProperties = value as NestedMode;
                await this.plugin.saveSettings();
                this.plugin.applyNested();
              }),
            );
          },
        },
        {
          name: "Fold frontmatter",
          desc: "Concepts open with their Properties block folded to its one-line heading; click the heading to open it. In Reading view folds it there only, and what you open stays open while the tab shows the note. Always folds it in Live Preview too, and folds it again when you change view or come back to the tab. Source mode and notes that are not concepts are left alone, and no note is changed. Uses an undocumented Obsidian API and does nothing if that changes.",
          render: (setting) => {
            setting.addDropdown((d) =>
              d.addOptions({ off: "Off", reading: "In Reading view", always: "Always" }).setValue(s.foldFrontmatter).onChange(async (value) => {
                s.foldFrontmatter = value as FoldMode;
                await this.plugin.saveSettings();
                this.plugin.applyFold();
              }),
            );
          },
        },
        {
          name: "Search inside nested properties",
          desc: "Lets Obsidian's search, query blocks and graph groups take a dotted property name, as in [provenance.trustLevel:user_stated] or [entity.family:verification]. Off by default: it patches an undocumented part of search and turns itself off if that changes. Find concepts by property needs no patch.",
          render: (setting) => {
            setting.addToggle((t) =>
              t.setValue(s.nestedSearch).onChange(async (v) => {
                s.nestedSearch = v;
                await this.plugin.saveSettings();
                this.plugin.applyNested();
              }),
            );
          },
        },
        {
          name: "Relationship types on Obsidian's graph",
          desc: "Writes each relationship's type on its edge in the graph and local graph. Off by default: it draws into the graph's undocumented renderer and stops if that changes. The typed relationship graph needs no patch.",
          render: (setting) => {
            setting.addToggle((t) =>
              t.setValue(s.graphLinkTypes).onChange(async (v) => {
                s.graphLinkTypes = v;
                await this.plugin.saveSettings();
                this.plugin.applyNested();
              }),
            );
          },
        },
        {
          name: "Folder for bases",
          desc: "Where Create or update the concepts base and Find concepts by property write their base files. Empty means the vault root.",
          render: (setting) => {
            setting.addText((t) =>
              t.setValue(s.basesFolder).onChange(async (v) => {
                s.basesFolder = v.trim().replace(/^\/+|\/+$/g, "");
                await this.plugin.saveSettings();
              }),
            );
          },
        },
        retrievalToggle("Track access", "Count how often and how lately each concept is read: when you open it, and when an MCP client reads it. At most once an hour per concept. The counts are kept on this device in each bundle's .mif/local/access.json, which git ignores; no note is written. Off records nothing.", "accessTracking"),
        // Freshness is computed from the setting: analyse again so that every view and diagnostic agrees.
        retrievalToggle("Access keeps concepts fresh", "A concept with a decay model decays from the last time it was read on this device, as it does from temporal.lastAccessed in the note. Off, recorded reads never change freshness. Fields already in a note are read either way.", "accessReinforcesFreshness", () => this.plugin.manager.scanAll()),
      ] },
      { heading: "Export and interoperability", rows: [
        {
          name: "JSON-LD export folder",
          desc: "Exports go to <folder>/<bundle name>/<path>.jsonld (spec §3.2). They are derived output: if this vault is a git repository, ignore this folder rather than committing it with the bundle.",
          render: (setting) => {
            setting.addText((t) =>
              t.setPlaceholder("dist/jsonld").setValue(s.exportFolder).onChange(async (v) => {
                s.exportFolder = v.trim().replace(/^\/+|\/+$/g, "") || "dist/jsonld";
                await this.plugin.saveSettings();
              }),
            );
          },
        },
        {
          name: "mif-cli path (desktop)",
          desc: "Optional. Absolute path to mif-rs's mif-cli, version 0.15.0 or later, for ingest, semantic search, find-similar, the coverage panel, and the gap report. When empty, the plugin looks for mif-cli on the system search path, then in ~/.cargo/bin, /opt/homebrew/bin, and /usr/local/bin, and the mif-cli commands stay hidden until it is found. Test shows which binary is used. On first ingest mif-cli downloads its embedding model (all-MiniLM-L6-v2) from Hugging Face.",
          render: (setting) => {
            setting.addText((t) =>
              t.setPlaceholder("Empty: look it up").setValue(s.mifCliPath).onChange(async (v) => {
                s.mifCliPath = v.trim();
                await this.plugin.saveSettings();
              }),
            )
              .addButton((b) =>
              b.setButtonText("Test").onClick(async () => {
                const found0 = this.plugin.cli.lookup();
                if ("searched" in found0) {
                  new Notice(`MIF: ${this.plugin.cli.unavailable() ?? "mif-cli was not found."}`);
                  return;
                }
                try {
                  const found = this.plugin.cli.lookup();
                  const version = await this.plugin.cli.version();
                  const old = this.plugin.cli.unavailable();
                  new Notice(`MIF: found ${version}${"bin" in found ? ` at ${found.bin}` : ""}.${old ? ` ${old}` : ""}`, old ? 10_000 : undefined);
                } catch (err) {
                  new Notice(`MIF: mif-cli did not run — ${(err as Error).message}`, 10_000);
                }
              }),
            );
            if (!Platform.isDesktopApp) setting.setDisabled(true);
          },
        },
        retrievalToggle("Background ingest", "Keep a bundle's existing vector store current: ingest a concept a few seconds after it is added or changed, and catch up when Obsidian starts. It updates the store only and never writes to a note. It does not start a store: ingest the bundle once first.", "backgroundIngest", (on) => {
          if (on) void this.plugin.reconcileStores();
        }),
        retrievalToggle("Write the embedding reference into notes", "On: every concept the active vector index holds carries an `embedding` block naming the index's model, its version, the dimensions, and the vector's address. An ingest of the bundle that you start writes it on every such note that lacks it or names another model, and ingesting one note writes that note's, once you have left the note. A background ingest never writes a note, so the set can be incomplete until then; the bundle report counts them. Off: no block is ever written, and “Remove embedding blocks from notes” takes existing ones out. The vector store is the same either way.", "writeEmbeddingReference"),
        {
          name: "Expected embedding model",
          desc: says("The embedding model this vault's vector index is expected to be built with, as mif-cli names it. When it is set, search is refused while the active index or the installed mif-cli uses another model, and an ingest with another model goes to a second index. Empty expects whatever the index records. mif-cli has no model option, so this names a model and does not choose one.", "embeddingModel"),
          render: (setting) => {
            const o = held("embeddingModel");
            setting.addText((t) =>
              t.setPlaceholder(o.locked && o.value === undefined ? DIFFERS : "Empty: whatever mif-cli uses").setValue(shown("embeddingModel", o)).setDisabled(o.locked).onChange(async (v) => {
                if (o.locked || v.trim().length > 200) return;
                s.embeddingModel = v.trim();
                await this.plugin.saveSettings();
              }),
            );
          },
        },
        retrievalToggle("Context lines in search results", "Search results carry one line in front of the matching passage, composed from the concept's type, entity type, title, namespace, tags, key fields, validity dates and typed relationships. No model is called. It does not change what mif-cli embeds or how the vector store ranks; with keyword fusion on, the keyword ranking also reads the line. Off by default: keep it on only if “Run the retrieval evaluation” shows it helps this vault's own kinds of question.", "contextLines"),
        retrievalToggle("Keyword fusion", "Search also ranks the bundle's concepts by the words they share with the query (title, body, and the context line when that is on), and fuses that ranking with the vector store's by reciprocal rank fusion. A concept only the keyword ranking finds is listed as a keyword match with no cosine. The keyword index is built in memory from the notes when a search first needs it; nothing is written. mif-cli's hybrid ranking already fuses meaning with exact terms in passage text: this adds the fields it does not read. Off by default: such a change commonly helps some kinds of question and hurts others, so keep it on only if the evaluation shows it helps this vault.", "keywordFusion"),
        retrievalToggle("Relationship expansion", "Search attaches to its first five results the concepts one typed relationship away, up to four each, with the relationship's type and direction and the start of each neighbour's text. They are attached to the result, not listed as results. Answers get longer. Off by default: keep it on only if the evaluation shows it helps this vault's own kinds of question.", "relationshipExpansion"),
        threshold("Duplicate threshold", "Cosine similarity, 0 to 1, at or above which a new concept is reported as a likely duplicate of an existing one.", "duplicateThreshold"),
        threshold("Similar threshold", "Cosine similarity at or above which two concepts with no typed relationship appear in the relationship gap report and the related panel offers to link them.", "similarThreshold"),
        threshold("Mislink threshold", "Cosine similarity at or below which a typed relationship appears in the gap report as a possible mislink.", "mislinkThreshold"),
        whole("Bulk add limit", "How many relationships Add to all may add at once before you must type the number to go ahead. Each pair is two. It holds for MCP clients too.", "bulkAddLimit", 1_000_000),
        {
          name: "MCP server (desktop)",
          desc: mcpDesc(),
          render: (setting) => {
            mcpSetting = setting;
            setting.addToggle((t) => {
              mcpSwitch = new SwitchMirror(t);
              t.setValue(serving()).onChange(async (v) => {
                if (mcpSwitch?.showing) return;
                s.mcpEnabled = v;
                if (v && !s.mcpToken) s.mcpToken = newToken();
                await mcpApply();
              });
            });
            if (!Platform.isDesktopApp) setting.setDisabled(true);
          },
        },
        {
          name: "MCP port",
          desc: "The port this vault's MCP server listens on. Two open vaults need two different ports. If the port is in use, the server stays off.",
          render: (setting) => {
            setting.addText((t) => {
              t.setValue(String(s.mcpPort));
              t.inputEl.addEventListener("blur", () => {
                const n = Number(t.getValue());
                if (!Number.isInteger(n) || n < 1024 || n > 65535 || n === s.mcpPort) return void t.setValue(String(s.mcpPort));
                s.mcpPort = n;
                void mcpApply();
              });
            });
          },
        },
        {
          name: "MCP token",
          desc: "An MCP client must send this token. Regenerate replaces it at once; clients using the old one stop working.",
          render: (setting) => {
            setting.addButton((b) =>
              b.setButtonText("Copy client command").onClick(async () => {
                if (!s.mcpToken) return void new Notice("MIF: turn the MCP server on first; that creates the token.");
                const name = `mif-vault-${slugify(this.app.vault.getName()) || "vault"}`;
                await navigator.clipboard.writeText(`claude mcp add --transport http ${name} http://127.0.0.1:${s.mcpPort}/mcp --header "Authorization: Bearer ${s.mcpToken}"`);
                new Notice("MIF: copied the command that adds this vault to Claude Code. It contains the token.");
              }),
            )
              .addButton((b) =>
              b.setButtonText("Regenerate").onClick(async () => {
                s.mcpToken = newToken();
                await mcpApply();
              }),
            );
          },
        },
        {
          name: "Allow MCP writes",
          desc: "Let MCP clients create, edit, merge, and supersede concepts, and change relationships, citations, and entity references. Off by default. A concept a client writes or edits is marked with trust \"uncertain\" until you review it in the agent review panel; every write shows a notice and is logged to mcp-audit.log in the plugin folder.",
          render: (setting) => {
            setting.addToggle((t) =>
              t.setValue(s.mcpAllowWrites).onChange(async (v) => {
                s.mcpAllowWrites = v;
                await mcpApply();
              }),
            );
          },
        },
        {
          name: "MCP graph tools",
          desc: "Offer MCP clients two more read tools: one returns the concepts around a concept with the relationships among them, the other the shortest paths between two concepts. Both are bounded and take concept ids only, so search also gains finding a concept's id from a name that is only roughly right. Their descriptions list the relationship types the loaded ontologies define. Off by default; with it off, clients are offered exactly the tools they were before.",
          render: (setting) => {
            setting.addToggle((t) =>
              t.setValue(s.mcpGraphTools).onChange(async (v) => {
                s.mcpGraphTools = v;
                await mcpApply();
              }),
            );
          },
        },
        {
          name: "Review notes agents write into files",
          desc: "List in the agent review panel the notes an agent writes straight into the vault's files, past the MCP server, as well as those it writes through it. It begins with notes written after this is turned on; the notes agents wrote before are recorded, by id, in .mif/agent-review.json.",
          render: (setting) => {
            setting.addToggle((t) => t.setValue(s.reviewFileWrites).onChange((v) => void this.plugin.setFileReview(v)));
          },
        },
        whole("MCP write limit", "How many writes MCP clients may make within the write window. Past it, a write is refused until earlier ones age out.", "mcpWriteLimit", 10_000),
        whole("MCP write window", "The length of the write window, in minutes.", "mcpWriteWindowMinutes", 1_440),
        {
          name: "Vault purpose",
          desc: "One line telling an agent what this vault's memory is for, so it can choose between vaults.",
          render: (setting) => {
            setting.addText((t) =>
              t.setValue(s.mcpPurpose).onChange(async (v) => {
                s.mcpPurpose = v;
                await this.plugin.saveSettings();
              }),
            );
          },
        },
        {
          name: "Developer commands",
          desc: "Show the developer spike commands. They write only under _spike/.",
          render: (setting) => {
            setting.addToggle((t) =>
              t.setValue(s.showDevCommands).onChange(async (value) => {
                s.showDevCommands = value;
                await this.plugin.saveSettings();
              }),
            );
          },
        },
      ] },
    ];
  }
  }
