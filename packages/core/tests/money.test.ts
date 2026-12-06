import { describe, expect, it } from "vitest";
import { addMoney, formatBDT, formatBDTBn, multiplyMoney, percentOf, toPaisa } from "../src/money.js";

describe("toPaisa — integer money, no floats", () => {
  it("parses whole BDT", () => { expect(toPaisa("1250")).toBe(125000); expect(toPaisa("0")).toBe(0); });
  it("parses decimals exactly", () => {
    expect(toPaisa("1250.50")).toBe(125050);
    expect(toPaisa("0.10")).toBe(10);
    expect(toPaisa("0.01")).toBe(1);
  });
  it("accepts comma separators and currency prefixes", () => {
    expect(toPaisa("1,250")).toBe(125000);
    expect(toPaisa("Tk 1,250.75")).toBe(125075);
    expect(toPaisa("৳ 99")).toBe(9900);
  });
  it("rejects floats with >2 decimals, negatives, garbage", () => {
    expect(() => toPaisa("1.234")).toThrow();
    expect(() => toPaisa("-5")).toThrow();
    expect(() => toPaisa("abc")).toThrow();
    expect(() => toPaisa("")).toThrow();
  });
  it("never produces a float", () => {
    // The classic float trap: 0.1 + 0.2 must not leak into money.
    expect(toPaisa("0.10") + toPaisa("0.20")).toBe(30);
  });
});

describe("formatBDT", () => {
  it("formats with taka sign and grouping", () => {
    expect(formatBDT(125000)).toBe("৳1,250");
    expect(formatBDT(125050)).toBe("৳1,250.50");
    expect(formatBDT(0)).toBe("৳0");
  });
  it("supports Tk code style and negatives", () => {
    expect(formatBDT(125000, "code")).toBe("Tk 1,250");
    expect(formatBDT(-500)).toBe("-৳5");
  });
  it("formats Bengali digits", () => { expect(formatBDTBn(125000)).toBe("৳১,২৫০"); });
  it("rejects non-integer paisa", () => { expect(() => formatBDT(10.5)).toThrow(); });
});

describe("money arithmetic", () => {
  it("adds and multiplies in integers", () => {
    expect(addMoney(125000, 5000)).toBe(130000);
    expect(multiplyMoney(125000, 3)).toBe(375000);
    expect(multiplyMoney(125000, 0)).toBe(0);
  });
  it("percentOf rounds half-up in integers", () => {
    expect(percentOf(10000, 10)).toBe(1000);
    expect(percentOf(999, 50)).toBe(500); // 499.5 -> 500
    expect(() => percentOf(100, 101)).toThrow();
  });
});
