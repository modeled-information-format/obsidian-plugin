// The arithmetic of the expanded diagram view (src/diagramZoom.ts).

import { describe, expect, it } from "vitest";

import { centred, fit, FIT_MAX, MAX_K, MIN_K, PAD, pan, percent, zoomAt } from "../src/diagramZoom";

const stage = { w: 1000, h: 600 };

describe("fitting a drawing to the stage", () => {
  it("scales a wide drawing to the stage's width, less the padding, and centres it", () => {
    const v = fit({ w: 2000, h: 200 }, stage);
    expect(v.k).toBeCloseTo((1000 - 2 * PAD) / 2000);
    expect(v.x).toBeCloseTo(PAD);
    expect(v.y).toBeCloseTo((600 - 200 * v.k) / 2);
  });
  it("scales a tall drawing to the stage's height", () => {
    const v = fit({ w: 200, h: 2000 }, stage);
    expect(v.k).toBeCloseTo((600 - 2 * PAD) / 2000);
    expect(v.y).toBeCloseTo(PAD);
  });
  it("enlarges a small drawing no more than the limit", () => {
    expect(fit({ w: 50, h: 40 }, stage).k).toBe(FIT_MAX);
  });
  it("leaves a drawing or a stage with no size alone", () => {
    expect(fit({ w: 0, h: 0 }, stage)).toEqual({ k: 1, x: 0, y: 0 });
    expect(fit({ w: 100, h: 100 }, { w: 0, h: 0 })).toEqual({ k: 1, x: 0, y: 0 });
  });
});

describe("zooming and moving", () => {
  it("keeps the point under the pointer where it is", () => {
    const z = zoomAt({ k: 1, x: 100, y: 50 }, 2, 300, 200);
    // The drawing's point under (300, 200) was (200, 150); it is still under (300, 200).
    expect(z.k).toBe(2);
    expect(z.x + 200 * z.k).toBeCloseTo(300);
    expect(z.y + 150 * z.k).toBeCloseTo(200);
  });
  it("stops at the smallest and largest scale", () => {
    expect(zoomAt({ k: 1, x: 0, y: 0 }, 1000, 0, 0).k).toBe(MAX_K);
    expect(zoomAt({ k: 1, x: 0, y: 0 }, 0.0001, 0, 0).k).toBe(MIN_K);
  });
  it("does not move the drawing when the scale is already at its limit", () => {
    expect(zoomAt({ k: MAX_K, x: 10, y: 20 }, 2, 500, 300)).toEqual({ k: MAX_K, x: 10, y: 20 });
  });
  it("moves by what it is given and keeps the scale", () => {
    expect(pan({ k: 3, x: 1, y: 2 }, 10, -5)).toEqual({ k: 3, x: 11, y: -3 });
  });
  it("centres at a given scale and reads the scale as a percentage", () => {
    expect(centred({ w: 400, h: 200 }, stage, 1)).toEqual({ k: 1, x: 300, y: 200 });
    expect(percent({ k: 1.254, x: 0, y: 0 })).toBe("125%");
  });
});
