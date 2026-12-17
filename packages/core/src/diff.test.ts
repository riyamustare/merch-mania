import { describe, expect, it } from "vitest";
import { jsonDiff } from "./diff";

describe("jsonDiff", () => {
  it("returns only changed keys, sorted", () => {
    expect(jsonDiff({ a: 1, b: 2, c: "x" }, { a: 1, b: 3, c: "x" })).toEqual([{ key: "b", kind: "changed", before: 2, after: 3 }]);
  });
  it("reports added and removed keys (insert / delete rows)", () => {
    expect(jsonDiff(null, { title: "T" })).toEqual([{ key: "title", kind: "added", before: undefined, after: "T" }]);
    expect(jsonDiff({ title: "T" }, null)).toEqual([{ key: "title", kind: "removed", before: "T", after: undefined }]);
  });
  it("compares nested values structurally, ignoring key order", () => {
    expect(jsonDiff({ o: { x: 1, y: [1, { z: 2 }] } }, { o: { y: [1, { z: 2 }], x: 1 } })).toEqual([]);
    expect(jsonDiff({ o: { x: 1 } }, { o: { x: 2 } })).toHaveLength(1);
    expect(jsonDiff({ l: [1, 2] }, { l: [2, 1] })).toHaveLength(1);
  });
  it("distinguishes null from absent, and honours ignore", () => {
    expect(jsonDiff({ a: null }, {})[0]?.kind).toBe("removed");
    expect(jsonDiff({ a: 1, updated_at: "1" }, { a: 1, updated_at: "2" }, { ignore: ["updated_at"] })).toEqual([]);
  });
  it("treats non-objects as empty records", () => {
    expect(jsonDiff("x", [1])).toEqual([]);
  });
});
