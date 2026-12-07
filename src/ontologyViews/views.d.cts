// Types for views.cjs: pure functions that render an ontology profile
// (ontology-profile.schema.json, profileVersion 1) as HTML, SVG, or Markdown.

import type { OntologyProfile } from "../engine/ontologyProfile";

type Profile = OntologyProfile;

export interface LensAction {
  id: string;
  label: string;
}

export interface LensOptions {
  follow?: boolean;
  followOn?: boolean;
  actions?: LensAction[];
}

export interface DiagramOptions {
  scope?: "kit" | "all";
  level?: number;
  palette?: Array<[string, string]>;
}

export interface Neighbor {
  type: string;
  count: number;
  declared: boolean;
  rels: Array<{ rel: string; dir: "in" | "out"; count: number; declared: boolean }>;
}

declare const views: {
  PROFILE_VERSION: 1;
  /** How the views that redraw themselves put markup into an element; the host may replace it. */
  setHTML(el: HTMLElement, html: string): void;
  healthTiles(p: Profile): string;
  linkMix(p: Profile, opts?: { width?: number }): string;
  usageMatrix(p: Profile, opts?: { limit?: number }): string;
  undeclaredList(p: Profile, opts?: { files?: number }): string;
  statedList(p: Profile, opts?: { stated?: number }): string;
  growth(p: Profile, opts?: { width?: number }): string;
  healthBoard(p: Profile, opts?: { width?: number; limit?: number; files?: number; stated?: number }): string;
  bind(el: HTMLElement, p: Profile, host: { open?: (path: string) => void }): () => void;
  layers(p: Profile): string[][];
  atlasMap(p: Profile): string;
  typeCard(p: Profile, name: string): string;
  atlas(p: Profile, opts?: { type?: string }): string;
  bindAtlas(el: HTMLElement, p: Profile): () => void;
  neighborhood(p: Profile, center: string): { neighbors: Neighbor[]; self: Array<{ rel: string; count: number; declared: boolean }> };
  lensGraph(p: Profile, center: string, opts?: LensOptions): string;
  lensInspector(p: Profile, center: string, opts?: LensOptions): string;
  lens(p: Profile, center: string | null, opts?: LensOptions): string;
  bindLens(
    el: HTMLElement,
    p: Profile,
    host: { action?: (id: string, type: string) => void; center?: (type: string) => void; follow?: (on: boolean) => void },
    opts?: LensOptions,
  ): { draw: (type: string) => void; unbind: () => void };
  mermaidOverview(p: Profile, opts?: DiagramOptions): { mermaid: string; alone: string[] };
  mermaidLegend(p: Profile, opts?: DiagramOptions): string;
  mermaidOntology(p: Profile, id: string, opts?: DiagramOptions): string;
  diagramsMarkdown(p: Profile, opts?: DiagramOptions): string;
  /** The views' stylesheet; colors come only from --ov-* variables. */
  CSS: string;
  esc(s: unknown): string;
};

export = views;
