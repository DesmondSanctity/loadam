import { describe, expect, it } from "vitest";
import { compareVersions } from "../src/util/update.js";

describe("compareVersions", () => {
  it("orders X.Y.Z versions", () => {
    expect(compareVersions("0.2.4", "0.2.10")).toBe(-1);
    expect(compareVersions("1.0.0", "0.9.9")).toBe(1);
    expect(compareVersions("v0.2.4", "0.2.4")).toBe(0);
  });

  it("ignores pre-release suffixes", () => {
    expect(compareVersions("0.3.0-beta.1", "0.3.0")).toBe(0);
  });
});
