import { describe, expect, it } from "vitest";

import {
  MAX_FILE_BYTES,
  countInspectionFindings,
  getInspectionFindings,
  validateInspectionFile,
} from "./inspection-data";

describe("inspection demo findings", () => {
  it("always provides all three demo issues and the source uncertainty", () => {
    const findings = getInspectionFindings();
    expect(countInspectionFindings(findings)).toEqual({ issues: 3, reviews: 1 });
    expect(findings.map((finding) => finding.id)).toEqual(["COND-01", "GEO-02", "INT-03", "REF-04"]);
    expect(findings.find((finding) => finding.id === "REF-04")?.level).toBe("review");
  });

  it("identifies numerical inspection requirements as simulated rules", () => {
    for (const finding of getInspectionFindings()) {
      expect(finding.sourceTitle).toMatch(/^SIM-RULE-/);
      expect(finding.sourceType).toContain("模拟");
    }
  });

  it.each([
    [{ name: "file.pdf", size: 0 }, "errorEmpty"],
    [{ name: "file.md", size: MAX_FILE_BYTES + 1 }, "errorSize"],
    [{ name: "file.html", size: 20 }, "errorType"],
    [{ name: "file.PDF", size: MAX_FILE_BYTES }, null],
    [{ name: "file.md", size: 20 }, null],
  ] as const)("validates file constraints before reading %j", (file, error) => {
    expect(validateInspectionFile(file)).toBe(error);
  });
});
