import { describe, expect, test } from "bun:test";
import { COLOURS, parseGcode } from "../src/gcode.ts";

describe("parseGcode", () => {
  test("bounds and depth come from cutting moves, not rapids", () => {
    const { summary } = parseGcode("G90 G21\nG0 X-50 Y50 Z5\nG0 X0 Y0\nG1 Z-1 F100\nG1 X10 Y-5\n");
    expect(summary.bounds).toEqual({ x0: 0, y0: -5, x1: 10, y1: 0 });
    expect(summary.zMin).toBe(-1);
  });

  test("modal motion: a bare coordinate line repeats the last G", () => {
    const { summary } = parseGcode("G0 X0 Y0 Z0\nG1 X5 F100\nY5\n");
    expect(summary.bounds).toEqual({ x0: 0, y0: 0, x1: 5, y1: 5 });
  });

  test("arcs are expanded, so a full circle has its full extent", () => {
    // CCW full circle of radius 10 round (10, 0), starting at the origin
    const { summary } = parseGcode("G0 X0 Y0 Z0\nG1 Z-1 F100\nG3 X0 Y0 I10 J0\n");
    const b = summary.bounds!;
    expect(b.x1).toBeCloseTo(20, 1);
    expect(b.y0).toBeCloseTo(-10, 1);
    expect(b.y1).toBeCloseTo(10, 1);
  });

  test("G20 inches and G91 incremental", () => {
    const { summary } = parseGcode("G20\nG0 X0 Y0 Z0\nG91\nG1 X1 Y1 F10\nG1 X1\n");
    expect(summary.bounds!.x1).toBeCloseTo(50.8);
    expect(summary.bounds!.y1).toBeCloseTo(25.4);
  });

  test("comments are not code", () => {
    const { summary } = parseGcode("G0 X0 Y0 Z0 (X99)\nG1 X1 F1 ; Y99\n");
    expect(summary.bounds).toEqual({ x0: 0, y0: 0, x1: 1, y1: 0 });
  });

  test("reads the Makera header and the setup notes", () => {
    const text = [
      ";@MKR|BEGIN",
      ";@MKR|MATERIAL|id=|name3=other|name1=Other|name2=Aluminium",
      ";@MKR|STOCK|id=cuboid|length=100|width=80|height=10|diameter=50",
      ";@MKR|ORIGIN|id=0|type_name=topFrontLeft|x=-50|y=40|z=5",
      ";@MKR|TOOL|number=32|id=|name=3.175*12mm Flat End|type=Flat End",
      ";@MKR|TIME|seconds=600",
      ";@MKR|END",
      "(Origin: BACK-left corner)",
      "G90 G21",
      "T32 M6",
      "G0 X10 Y-10 Z1",
      "T25 M6",
    ].join("\r\n");
    const { summary } = parseGcode(text);
    expect(summary.material).toBe("Aluminium");
    expect(summary.seconds).toBe(600);
    expect(summary.tools).toEqual([32, 25]);
    expect(summary.toolNames[32]).toBe("3.175*12mm Flat End");
    // origin at the stock's back-left corner: the stock spans X 0..100, Y -80..0
    expect(summary.stock).toEqual({ x0: 0, x1: 100, y0: -80, y1: 0 });
    expect(summary.notes).toEqual(["Origin: BACK-left corner"]);
  });

  test("repeated layers collapse in the preview, keeping the deepest colour", () => {
    const layer = (z: number) => `G1 Z${z} F100\nG1 X10 Y0\nG1 X10 Y10\nG1 X0 Y10\nG1 X0 Y0\n`;
    const one = parseGcode(`G0 X0 Y0 Z0\n${layer(-1)}`).svg;
    const many = parseGcode(`G0 X0 Y0 Z0\n${[-1, -2, -3, -4, -5].map(layer).join("")}`).svg;
    const count = (s: string) => (s.match(/M/g) ?? []).length;
    expect(count(many)).toBe(count(one));
    expect(many).toContain(COLOURS.at(-1)!); // the deepest colour
  });

  test("a file with no cuts still gives an svg", () => {
    expect(parseGcode("G0 X1 Y1\n").svg).toContain("no cutting moves");
  });
});
