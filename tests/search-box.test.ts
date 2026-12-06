// The clear button on the plugin's search and filter boxes.

import { beforeEach, describe, expect, it } from "vitest";

import { installDom } from "./support/dom";

describe("clearable search box", () => {
  beforeEach(() => void installDom());

  it("wraps the box where it stands and clears it as typing would", async () => {
    const { clearable } = await import("../src/searchBox");
    const row = document.createElement("div");
    const before = row.appendChild(document.createElement("span"));
    const input = row.appendChild(document.createElement("input"));
    const after = row.appendChild(document.createElement("span"));
    document.body.appendChild(row);
    const heard: string[] = [];
    input.oninput = () => heard.push(`on:${input.value}`);
    input.addEventListener("input", () => heard.push(`listener:${input.value}`));

    const wrap = clearable(input);
    expect(Array.from(row.children)).toEqual([before, wrap, after]);
    expect(wrap.firstElementChild).toBe(input);
    const clear = wrap.querySelector<HTMLElement>(".search-input-clear-button")!;
    expect(clear.getAttribute("aria-label")).toBe("Clear");

    input.value = "ewe";
    clear.click();
    expect(input.value).toBe("");
    expect(heard.sort()).toEqual(["listener:", "on:"]);

    input.value = "ram";
    clear.dispatchEvent(Object.assign(new Event("keydown"), { key: "Enter" }));
    expect(input.value).toBe("");
    input.value = "ram";
    clear.dispatchEvent(Object.assign(new Event("keydown"), { key: "a" }));
    expect(input.value).toBe("ram");
  });
});
