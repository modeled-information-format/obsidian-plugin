// Outstanding reviews are told, not only counted. A notice stays until it is
// answered, comes back later, and comes back at once when more arrive. An open
// note that waits for review says so at its top.

import { MarkdownView, Notice, type App } from "obsidian";

import type { VaultMcpHost } from "./mcpHost";

const MINUTE = 60_000;
/** How long "Remind me later" lasts, and a notice that was only clicked away. */
export const LATER_MS = 4 * 60 * MINUTE;
export const DISMISSED_MS = 15 * MINUTE;

export interface NoticeHost {
  /** How many concepts wait, through the server and past it. */
  count(): number;
  /** Notes agents wrote before review of files was on, when the user has not been asked about it; 0 otherwise. */
  unasked(): number;
  open(): void;
  /** The answer to whether notes written into files are to be listed. */
  answer(on: boolean): void;
  now?(): number;
}

interface Shown {
  notice: Notice;
  /** In the notice: gone from the page when the notice was clicked away. */
  mark: HTMLElement;
  text: HTMLElement;
}

export class ReviewNotice {
  private shown?: Shown;
  private asking?: Shown;
  private quietUntil = 0;
  /** How many were waiting when the user said later. */
  private known = 0;

  constructor(private readonly host: NoticeHost) {}

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  private show(message: string, buttons: Array<{ text: string; cta?: boolean; run: () => void }>): Shown {
    let mark!: HTMLElement;
    let text!: HTMLElement;
    const notice = new Notice(createFragment((f) => {
      mark = f.createDiv({ cls: "mif-review-notice" });
      mark.createDiv({ cls: "mif-review-notice-title", text: "MIF: waiting for your review" });
      text = mark.createDiv({ text: message });
      const row = mark.createDiv({ cls: "mif-review-notice-actions" });
      for (const b of buttons) row.createEl("button", { text: b.text, ...(b.cta ? { cls: "mod-cta" } : {}) }).onclick = (ev) => {
        ev.stopPropagation();
        notice.hide();
        b.run();
      };
    }), 0);
    return { notice, mark, text };
  }

  private later(ms: number): void {
    this.shown = undefined;
    this.quietUntil = this.now() + ms;
    this.known = this.host.count();
  }

  /** Bring what is shown into line with what waits. Called on every change, and each minute. */
  update(): void {
    const n = this.host.count();
    if (this.shown && !this.shown.mark.isConnected) this.later(DISMISSED_MS);
    if (!n) {
      this.shown?.notice.hide();
      this.shown = undefined;
      this.quietUntil = this.known = 0;
    } else {
      // Fewer wait: that many again would be new.
      this.known = Math.min(this.known, n);
      const message = `${n} concept${n === 1 ? "" : "s"} written or edited by an agent ${n === 1 ? "has" : "have"} not been reviewed. Until you do, what they say stands unchecked.`;
      if (this.shown) {
        if (this.shown.text.textContent !== message) this.shown.text.setText(message);
      } else if (this.now() >= this.quietUntil || n > this.known) {
        this.shown = this.show(message, [
          { text: "Review now", cta: true, run: () => {
            this.later(DISMISSED_MS);
            this.host.open();
          } },
          { text: "Remind me later", run: () => this.later(LATER_MS) },
        ]);
      }
    }
    const past = this.host.unasked();
    if (!past) {
      this.asking?.notice.hide();
      this.asking = undefined;
    } else if (!this.asking) {
      this.asking = this.show(`Agents have written ${past} note${past === 1 ? "" : "s"} straight into this vault's files, each with a trust level of the agent's own choosing, and nothing asked you. List new ones for review from now on?`, [
        { text: "Yes, from now on", cta: true, run: () => this.host.answer(true) },
        { text: "Not in this vault", run: () => this.host.answer(false) },
      ]);
    }
  }

  /** The plugin is unloading. */
  dispose(): void {
    this.shown?.notice.hide();
    this.asking?.notice.hide();
  }
}

export interface BannerActions {
  promote(path: string, title: string): void;
  accept(path: string): void;
  reject(path: string, title: string): void;
}

/** Put a banner at the top of every open note that waits for review, and take it from those that do not. */
export function reviewBanners(app: App, mcpHost: VaultMcpHost, actions: BannerActions): void {
  const items = new Map(mcpHost.reviewItems().map((i) => [i.concept.path, i]));
  app.workspace.iterateAllLeaves((leaf) => {
    const { view } = leaf;
    if (!(view instanceof MarkdownView)) return;
    const el = view.contentEl;
    const held = el.querySelector<HTMLElement>(":scope > .mif-review-banner");
    const item = view.file ? items.get(view.file.path) : undefined;
    const key = item ? `${item.concept.path}|${item.agent}|${item.direct}|${item.trust ?? ""}` : "";
    if (held?.dataset.key === key) return;
    held?.remove();
    if (!item) return;
    const { path, title } = item.concept;
    const banner = createDiv({ cls: "mif-review-banner", attr: { role: "status", "data-key": key } });
    banner.createSpan({ text: `Not reviewed: ${item.direct ? `${item.agent} wrote this into the file, as ${item.trust ?? "no trust level"}.` : `${item.agent} wrote or edited this.`}` });
    const row = banner.createSpan({ cls: "mif-review-banner-actions" });
    const button = (text: string, run: () => void, cls?: string) => (row.createEl("button", { text, ...(cls ? { cls } : {}) }).onclick = run);
    button("Promote…", () => actions.promote(path, title), "mod-cta");
    if (item.direct) button("Accept as is", () => actions.accept(path));
    button("Reject…", () => actions.reject(path, title), "mod-warning");
    el.prepend(banner);
  });
}
