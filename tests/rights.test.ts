import { describe, it, expect } from "vitest";
import { validateRights, cutoffs, type RightsInput } from "@/lib/rights";

const at = (y: number) => new Date(Date.UTC(y, 5, 1));
const pd: RightsInput = {
  kind: "music",
  rightsBasis: "pd_recording",
  compositionYear: 1920,
  recordingYear: 1922,
  sourceUrl: "https://example.org/rec",
  evidenceNote: "Victor 18512",
};

describe("rights rules", () => {
  it("matches the spec's table for 2026 and 2027", () => {
    expect(cutoffs(2026)).toEqual({ composition: 1930, recording: 1925 });
    expect(cutoffs(2027)).toEqual({ composition: 1931, recording: 1926 });
  });

  it("PHASE 3 CHECK: rejects a pd_recording with recording year 1950", () => {
    const issues = validateRights({ ...pd, recordingYear: 1950 }, at(2026));
    expect(issues.map((i) => i.field)).toEqual(["recordingYear"]);
    expect(issues[0].message).toMatch(/1950.*not in the US public domain/);
  });

  it("accepts a valid pd_recording and moves the cutoffs each January", () => {
    expect(validateRights(pd, at(2026))).toEqual([]);
    expect(validateRights({ ...pd, recordingYear: 1926 }, at(2026))).toHaveLength(1);
    expect(validateRights({ ...pd, recordingYear: 1926 }, at(2027))).toEqual([]);
    expect(validateRights({ ...pd, compositionYear: 1931, recordingYear: 1925 }, at(2026))).toHaveLength(1);
    expect(validateRights({ ...pd, compositionYear: 1931, recordingYear: 1925 }, at(2027))).toEqual([]);
  });

  it("needs a source URL for every basis", () => {
    for (const rightsBasis of ["pd_recording", "cc0_recording", "own_recording"]) {
      const issues = validateRights({ ...pd, rightsBasis, sourceUrl: "" }, at(2026));
      expect(issues.some((i) => i.field === "sourceUrl")).toBe(true);
    }
  });

  it("cc0_recording: modern recording OK, needs licence URL and date; composition PD or CC0", () => {
    const cc0: RightsInput = {
      kind: "music",
      rightsBasis: "cc0_recording",
      compositionYear: 1741,
      recordingYear: 2012,
      sourceUrl: "https://example.org/goldberg",
      licenceUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
      checkedOn: "2026-12-16",
    };
    expect(validateRights(cc0, at(2026))).toEqual([]);
    expect(validateRights({ ...cc0, licenceUrl: null, checkedOn: "" }, at(2026)).map((i) => i.field)).toEqual([
      "licenceUrl",
      "checkedOn",
    ]);
    expect(validateRights({ ...cc0, compositionYear: 2010 }, at(2026))).toHaveLength(1);
    expect(validateRights({ ...cc0, compositionYear: 2010, compositionCc0: true }, at(2026))).toEqual([]);
  });

  it("own_recording: composition PD by year plus a note", () => {
    const own: RightsInput = {
      kind: "music",
      rightsBasis: "own_recording",
      compositionYear: 1880,
      sourceUrl: "https://imslp.org/score",
      evidenceNote: "Played on my upright piano",
    };
    expect(validateRights(own, at(2026))).toEqual([]);
    expect(validateRights({ ...own, evidenceNote: " " }, at(2026))).toHaveLength(1);
    expect(validateRights({ ...own, compositionYear: 1990 }, at(2026))).toHaveLength(1);
  });

  it("ambience has no composition to test", () => {
    expect(
      validateRights(
        { kind: "ambience", rightsBasis: "own_recording", sourceUrl: "https://example.org/rain", evidenceNote: "Recorded on my porch" },
        at(2026),
      ),
    ).toEqual([]);
  });

  it("rejects unknown bases such as royalty-free or CC-BY", () => {
    expect(validateRights({ ...pd, rightsBasis: "cc_by" }, at(2026)).map((i) => i.field)).toEqual(["rightsBasis"]);
  });
});
