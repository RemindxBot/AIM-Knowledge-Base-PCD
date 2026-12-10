import { describe, expect, it } from "vitest";
import { conditionTotal, createBlank, createSample, matchesCase, matchesToolCase, thicknessRange, thicknessText, validateForm } from "./generate-data";

describe("PCD generation data", () => {
  it("retains all seven material/thickness pairs and derives the product range", () => {
    const form = createSample();
    expect(form.conditions.map(conditionTotal)).toEqual([2.6, 2.8, 3, 3, 3.2, 3.4, 3.6]);
    expect(thicknessRange(form.conditions)).toBe("2.60–3.60");
    expect(validateForm(form)).toBeNull();
    expect(matchesCase(form)).toBe(true);
  });

  it("does not merge duplicate totals or cross-pair two different conditions", () => {
    const form = createSample();
    expect(form.conditions.filter((condition) => conditionTotal(condition) === 3)).toHaveLength(2);
    form.conditions[0].exitThickness = "1.4";
    expect(matchesCase(form)).toBe(false);
  });

  it.each(["0", "-1", "", "NaN", "Infinity"])("rejects invalid condition thickness %s", (value) => {
    const form = createSample();
    form.conditions[0].entryThickness = value;
    expect(validateForm(form)).toEqual({ field: "condition-0-entryThickness", code: "positive" });
  });

  it("validates required product fields and returns a focusable field name", () => {
    expect(validateForm(createBlank())).toEqual({field: "model", code: "required"});
    const form = createSample();
    form.conditions[2].exitMaterial = " ";
    expect(validateForm(form)).toEqual({field: "condition-2-exitMaterial", code: "required"});
  });

  it("requires confirmation when material or fastener no longer matches the case", () => {
    const form = createSample();
    form.fastener = "SIM-FST-05";
    expect(matchesCase(form)).toBe(false);
    form.fastener = createSample().fastener;
    form.conditions[0].entryMaterial = "SIM-MC";
    expect(matchesCase(form)).toBe(false);
  });

  it("keeps generated snapshots independent from subsequent form editing", () => {
    const form = createSample();
    const snapshot = structuredClone(form);
    form.conditions[0].entryThickness = "1.6";
    expect(conditionTotal(snapshot.conditions[0])).toBe(2.6);
    expect(conditionTotal(form.conditions[0])).toBe(2.8);
    expect(snapshot).not.toEqual(form);
  });

  it("does not derive reference tool features or lifetime for a changed tool", () => {
    const form = createSample();
    expect(matchesToolCase(form)).toBe(true);
    form.tool = "SIM-TL-050";
    expect(matchesCase(form)).toBe(true);
    expect(matchesToolCase(form)).toBe(false);
    expect(form.tool).toBe("SIM-TL-050");
  });

  it("rejects inverted theoretical limits and invalid process parameters", () => {
    const form = createSample();
    form.theoryMin = "5";
    expect(validateForm(form)?.code).toBe("range");
    form.theoryMin = "2.5";
    form.airPressure = "-0.2";
    expect(validateForm(form)).toEqual({field: "airPressure", code: "positive"});
  });

  it("preserves supported precision and rejects thickness that would round away", () => {
    const form = createSample();
    form.conditions[0].entryThickness = "1.234";
    expect(validateForm(form)).toBeNull();
    expect(thicknessText(conditionTotal(form.conditions[0]))).toBe("2.434");
    form.conditions[0].entryThickness = "0.0001";
    expect(validateForm(form)?.code).toBe("precision");
  });
});
