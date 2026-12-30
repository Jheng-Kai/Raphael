import { describe, expect, it } from "vitest";
import { report, shareCount, summary, tempArgs } from "./pytest-shards.mjs";

describe("pytest-shards", () => {
  it("runs half the cores in shares, at most eight, or what RAPHAEL_VERIFY_SHARES says", () => {
    expect(shareCount({}, 20)).toBe(8);
    expect(shareCount({}, 6)).toBe(3);
    expect(shareCount({}, 1)).toBe(1);
    expect(shareCount({ RAPHAEL_VERIFY_SHARES: "1" }, 20)).toBe(1);
    expect(shareCount({ RAPHAEL_VERIFY_SHARES: "12" }, 4)).toBe(12);
    expect(shareCount({ RAPHAEL_VERIFY_SHARES: "many" }, 8)).toBe(4);
  });

  it("honors an explicit temporary directory only for a single share", () => {
    expect(tempArgs("base", 1, 1, "-q --basetemp=tests")).toEqual([]);
    expect(tempArgs("base", 1, 2, "--basetemp=tests")[0]).toBe("--basetemp");
  });

  it("names each share's failures and its summary line", () => {
    const log = ["....F..", "FAILED tests/agent/test_a.py::test_one - AssertionError", "ERROR tests/agent/test_b.py::test_two",
      "=========== 1 failed, 5 passed, 1 error in 12.34s ===========", ""].join("\n");
    expect(summary(log)).toEqual({ failures: ["FAILED tests/agent/test_a.py::test_one - AssertionError", "ERROR tests/agent/test_b.py::test_two"],
      last: "1 failed, 5 passed, 1 error in 12.34s" });
    expect(summary("....\n4 passed in 1.00s\n").last).toBe("4 passed in 1.00s");
  });

  it("shows why a failed share failed, not only which test, since the share's own log is removed", () => {
    const log = ["..F", "=================================== FAILURES ===================================",
      "___________________________________ test_one ___________________________________", "    def test_one():",
      ">       assert 1 == 2", "E       assert 1 == 2", "tests/test_a.py:3: AssertionError",
      "=========================== short test summary info ============================",
      "FAILED tests/test_a.py::test_one - assert 1 == 2", "========== 1 failed, 2 passed in 1.00s ==========", ""].join("\n");
    const failed = report(2, 8, 1, log);
    expect(failed.ok).toBe(false);
    expect(failed.lines[0]).toBe("share 2/8: FAIL (exit 1) 1 failed, 2 passed in 1.00s");
    expect(failed.lines.join("\n")).toContain("E       assert 1 == 2");
    expect(failed.lines.join("\n")).toContain("tests/test_a.py:3: AssertionError");
    expect(report(1, 8, 0, "...\n3 passed in 1.00s\n")).toEqual({ ok: true, lines: ["share 1/8: PASS 3 passed in 1.00s"] });
    expect(report(3, 8, 5, "no tests ran in 0.10s\n").ok).toBe(true);
  });
});
