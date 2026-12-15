import { describe, expect, it } from "vitest";
import { allocate, applyBps, assertCents, formatMoney, sumCents } from "./money";

describe("money", () => {
  it("assertCents rejects floats and negatives", () => {
    expect(() => { assertCents(1.5); }).toThrow(RangeError);
    expect(() => { assertCents(-1); }).toThrow(RangeError);
    expect(() => { assertCents(0); }).not.toThrow();
  });

  it("applyBps rounds half-up", () => {
    expect(applyBps(1000, 1000)).toBe(100);
    expect(applyBps(999, 1000)).toBe(100); // 99.9 -> 100
    expect(applyBps(994, 1000)).toBe(99); // 99.4 -> 99
    expect(applyBps(995, 1000)).toBe(100); // 99.5 -> 100
    expect(applyBps(12345, 0)).toBe(0);
    expect(applyBps(12345, 10000)).toBe(12345);
  });

  it("applyBps validates bps", () => {
    expect(() => applyBps(100, 10001)).toThrow(RangeError);
    expect(() => applyBps(100, 1.5)).toThrow(RangeError);
  });

  it("sumCents", () => {
    expect(sumCents([1, 2, 3])).toBe(6);
    expect(() => sumCents([1, 0.5])).toThrow(RangeError);
  });

  it("allocate always sums exactly to the total", () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(1000, [500, 300, 200])).toEqual([500, 300, 200]);
    expect(allocate(7, [1, 2])).toEqual([2, 5]);
    for (const total of [0, 1, 99, 12345]) {
      const parts = allocate(total, [3, 7, 11, 13]);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
    }
  });

  it("allocate edge cases", () => {
    expect(allocate(50, [])).toEqual([]);
    expect(allocate(50, [0, 0])).toEqual([50, 0]);
  });

  it("formats money", () => {
    expect(formatMoney(123456, "USD")).toBe("$1,234.56");
  });
});
