import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { digestK6Summary } from "../src/util/k6.js";

describe("digestK6Summary", () => {
  it("reads k6 --summary-export files, where `false` means the threshold held", async () => {
    const dir = await mkdtemp(join(tmpdir(), "loadam-digest-"));
    const path = join(dir, "k6-load-summary.json");
    await writeFile(
      path,
      JSON.stringify({
        metrics: {
          http_req_duration: { avg: 1, "p(95)": 0.25, thresholds: { "p(95)<1000": false } },
          http_req_failed: {
            passes: 1,
            fails: 99,
            value: 0.01,
            thresholds: { "rate<0.005": true },
          },
          http_reqs: { count: 100, rate: 10 },
          "loadam_op_latency{name:x}": { "p(95)": 1, thresholds: { "p(95)<999999": false } },
        },
      }),
    );
    const digest = await digestK6Summary(path);
    expect(digest?.passed).toEqual(["http_req_duration: p(95)<1000"]);
    expect(digest?.failed).toEqual(["http_req_failed: rate<0.005"]);
    expect(digest?.metrics["http_req_duration.p95"]).toBe(0.25);
    expect(digest?.metrics["http_reqs.count"]).toBe(100);
    expect(digest?.metrics["http_req_failed.rate"]).toBe(0.01);
  });
});
