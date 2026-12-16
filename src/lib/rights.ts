// Rights rules for the music bank. US terms only, and not legal advice: the
// app enforces these rules and records evidence; the owner decides each track.
//
// A track is usable only when both the composition and the specific recording
// are free. With Y as the current year (computed at validation time, so the
// cutoffs advance every 1 January without a code change):
//   composition passes when composition_year <= Y - 96
//   recording passes when   recording_year   <= Y - 101
//
// Every track has exactly one rights basis:
//   pd_recording   composition PD by year; recording PD by year.
//                  Evidence: label and catalogue number, both years, source URL.
//   cc0_recording  composition PD by year, or itself released under CC0;
//                  recording released under CC0 or an explicit PD dedication.
//                  Evidence: source URL, licence URL, date checked.
//   own_recording  composition PD by year; recording made by the app's owner.
//                  Evidence: a short note on how it was made.
// Not accepted: royalty-free library music, Creative Commons licences other
// than CC0, and any file without a source URL.
//
// Ambience (rain, fire crackle) lives under the same rules, except that a
// field recording has no composition, so the composition test does not apply.

export const RIGHTS_BASES = ["pd_recording", "cc0_recording", "own_recording"] as const;
export type RightsBasis = (typeof RIGHTS_BASES)[number];

export type RightsInput = {
  kind: "music" | "ambience";
  rightsBasis: RightsBasis | string;
  compositionYear?: number | null;
  recordingYear?: number | null;
  compositionCc0?: boolean | null;
  sourceUrl?: string | null;
  licenceUrl?: string | null;
  evidenceNote?: string | null;
  checkedOn?: string | null;
};

export type RightsIssue = { field: keyof RightsInput; message: string };

export function cutoffs(year = new Date().getUTCFullYear()) {
  return { composition: year - 96, recording: year - 101 };
}

function isUrl(s: string | null | undefined) {
  if (!s) return false;
  try {
    const u = new URL(s);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

const blank = (s: string | null | undefined) => !s || !s.trim();

/** Returns every problem with a track's rights fields; an empty list means it passes. */
export function validateRights(t: RightsInput, now = new Date()): RightsIssue[] {
  const Y = now.getUTCFullYear();
  const cut = cutoffs(Y);
  const issues: RightsIssue[] = [];
  const add = (field: keyof RightsInput, message: string) => issues.push({ field, message });

  if (!(RIGHTS_BASES as readonly string[]).includes(t.rightsBasis)) {
    add("rightsBasis", "choose a rights basis: public-domain recording, CC0 recording or own recording");
    return issues;
  }
  if (!isUrl(t.sourceUrl)) add("sourceUrl", "every track needs a source URL (http or https)");

  const music = t.kind === "music";
  const compositionPdByYear = (required: boolean) => {
    if (!music) return;
    if (t.compositionYear == null) {
      if (required) add("compositionYear", "enter the composition's publication year");
      return;
    }
    if (t.compositionYear > cut.composition) {
      add(
        "compositionYear",
        `a composition published in ${t.compositionYear} is not in the US public domain in ${Y} (the cutoff is ${cut.composition} or earlier)`,
      );
    }
  };

  switch (t.rightsBasis as RightsBasis) {
    case "pd_recording": {
      compositionPdByYear(true);
      if (t.recordingYear == null) add("recordingYear", "enter the recording's publication year");
      else if (t.recordingYear > cut.recording) {
        add(
          "recordingYear",
          `a recording published in ${t.recordingYear} is not in the US public domain in ${Y} (the cutoff is ${cut.recording} or earlier)`,
        );
      }
      if (blank(t.evidenceNote)) add("evidenceNote", "enter the label and catalogue number");
      break;
    }
    case "cc0_recording": {
      if (music && !t.compositionCc0) compositionPdByYear(true);
      if (!isUrl(t.licenceUrl)) add("licenceUrl", "enter the URL of the CC0 licence or public-domain dedication");
      if (blank(t.checkedOn) || !/^\d{4}-\d{2}-\d{2}$/.test(t.checkedOn!.trim())) {
        add("checkedOn", "enter the date you checked the licence (YYYY-MM-DD)");
      }
      break;
    }
    case "own_recording": {
      compositionPdByYear(true);
      if (blank(t.evidenceNote)) add("evidenceNote", "add a short note on how the recording was made");
      break;
    }
  }
  return issues;
}
