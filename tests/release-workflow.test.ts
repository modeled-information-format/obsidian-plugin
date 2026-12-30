// Only the push of a version tag signs or publishes a release. A run of release.yml
// that somebody starts by hand is a dry run on every ref, on a version tag too.
// No workflow is started: the test evaluates the conditions for each event.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Step { name?: string; if?: string; uses?: string; run?: string }
interface Job { if?: string; needs?: string | string[]; uses?: string; steps?: Step[] }
interface Github { event_name: string; ref: string }

const text = readFileSync(join(__dirname, "../.github/workflows/release.yml"), "utf8");
const jobsOf = (workflow: string) => (parse(workflow) as { jobs: Record<string, Job> }).jobs;

const GUARD = "github.event_name == 'push' && ";
const ACTION = /attest|sign|vex|release|publish/i;
const COMMAND = /\bgh (attestation|release|api|workflow)\b(?! verify)|\bgit push\b|\bnpm publish\b|\bcosign\b/;

/** Whether a condition holds: `&&` of comparisons and `startsWith`, which is all that release.yml uses. */
const holds = (condition: string | undefined, github: Github): boolean =>
  (condition ?? "").split("&&").map((part) => part.trim()).filter(Boolean).every((part) => {
    const compared = /^github\.event_name == '(\w+)'$/.exec(part);
    if (compared) return github.event_name === compared[1];
    const started = /^startsWith\(github\.ref, '([^']+)'\)$/.exec(part);
    if (started) return github.ref.startsWith(started[1]!);
    throw new Error(`a condition this test cannot read: ${part}`);
  });

interface Place {
  /** The job, and the step if it is one. */
  name: string;
  /** Whether its own conditions let it run for the event. */
  open: boolean;
  /** Whether it runs: a job whose needs are skipped is skipped as well. */
  runs: boolean;
}

/** Each place that signs or publishes, and the job that checks the signatures for the release. */
function places(workflow: string, github: Github): Place[] {
  const jobs = jobsOf(workflow);
  const runs = (name: string): boolean => holds(jobs[name]!.if, github) && [jobs[name]!.needs ?? []].flat().every(runs);
  const found: Place[] = [];
  for (const [name, job] of Object.entries(jobs)) {
    const open = holds(job.if, github);
    if (name === "verify" || ACTION.test((job.uses ?? "").split("/").pop()!)) found.push({ name, open, runs: runs(name) });
    for (const step of job.steps ?? []) {
      if (!ACTION.test((step.uses ?? "").split("@")[0]!) && !COMMAND.test(step.run ?? "")) continue;
      const own = holds(step.if, github);
      found.push({ name: `${name}: ${step.name}`, open: open && own, runs: runs(name) && own });
    }
  }
  return found;
}

const openPlaces = (workflow: string, github: Github) => places(workflow, github).filter((p) => p.open).map((p) => p.name);

describe("release.yml", () => {
  const byHand = (ref: string) => ({ event_name: "workflow_dispatch", ref });
  const all = [
    "build: Attest build provenance",
    "source: Attest build provenance",
    "sbom: Attest SBOM (binds each plugin file to the SBOM)",
    "attest-sast",
    "attest-sca",
    "attest-iac-license",
    "vex",
    "verify",
    "release: Create GitHub Release",
  ];

  it("signs, verifies and publishes everything for a pushed version tag", () => {
    for (const ref of ["refs/tags/1.2.3", "refs/tags/1.2.3-beta.1"]) {
      const found = places(text, { event_name: "push", ref });
      expect(found.map((p) => p.name)).toEqual(all);
      expect(found.filter((p) => !p.runs)).toEqual([]);
    }
  });

  it("signs and publishes nothing for a run by hand, on any ref", () => {
    for (const ref of ["refs/tags/1.2.3", "refs/heads/main", "refs/heads/1.2.3"]) expect(openPlaces(text, byHand(ref)), ref).toEqual([]);
  });

  it("starts for the push of a version tag and by hand only, and a push to a branch would open nothing", () => {
    const on = (parse(text) as { on: Record<string, unknown> }).on;
    expect(on).toEqual({ push: { tags: ["[0-9]+.[0-9]+.[0-9]+", "[0-9]+.[0-9]+.[0-9]+-*"] }, workflow_dispatch: null });
    expect(openPlaces(text, { event_name: "push", ref: "refs/heads/main" })).toEqual([]);
  });

  it("notices each guard that is taken away", () => {
    const pieces = text.split(GUARD);
    const missed = pieces.slice(1).map((_, i) => {
      const without = pieces.slice(0, i + 1).join(GUARD) + pieces.slice(i + 1).join(GUARD);
      return openPlaces(without, byHand("refs/tags/1.2.3"));
    });
    expect(missed).toEqual(all.map((place) => [place]));
  });
});
