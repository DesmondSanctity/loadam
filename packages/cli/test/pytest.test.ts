import { describe, expect, it } from "vitest";
import { parseJunit } from "../src/util/pytest.js";

const XML = `<?xml version="1.0" encoding="utf-8"?>
<testsuites><testsuite name="pytest" errors="0" failures="2" skipped="1" tests="4">
<testcase classname="test_contract" name="test_contract[GET /pets]" time="0.1" />
<testcase classname="test_contract" name="test_contract[POST /pets]" time="0.2"><failure message="short">- ST101 Server error
&lt;curl -X POST &amp;&gt;</failure></testcase>
<testcase classname="test_contract" name="test_stateful" time="1.0"><error message="ST301 use after free" /></testcase>
<testcase classname="test_contract" name="test_contract[GET /x]" time="0"><skipped message="no auth" /></testcase>
</testsuite></testsuites>`;

describe("parseJunit", () => {
  it("counts results and keeps failure text", () => {
    const r = parseJunit(XML);
    expect(r).toMatchObject({ tests: 4, passed: 1, failed: 2, skipped: 1 });
    expect(r.failures[0]).toEqual({
      test: "test_contract[POST /pets]",
      message: "- ST101 Server error\n<curl -X POST &>",
    });
    expect(r.failures[1]).toEqual({ test: "test_stateful", message: "ST301 use after free" });
  });

  it("handles an empty run", () => {
    expect(parseJunit("<testsuites/>")).toMatchObject({ tests: 0, failures: [] });
  });
});
