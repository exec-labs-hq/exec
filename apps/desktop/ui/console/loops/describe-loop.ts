/**
 * Turning a sentence into a filled-in Loop form.
 *
 * This reads the sentence for the two things a person almost always says out
 * loud - how often, and at what time - and fills those fields in. It does not
 * call a model, and it does not pretend to understand the work: the objective
 * is the person's own words, unchanged, and every field it sets is visible and
 * editable on the form before anything is created.
 *
 * That honesty is the whole design. A generated Loop that quietly rewrote
 * somebody's intent would be worse than an empty form, because they would only
 * discover it after the first Run.
 */
import { ALL_WEEKDAYS, type LoopSchedule } from "../../shared/loop-types.js";
import { WEEKDAYS_MASK } from "./loop-templates.js";
import { formatLocalTime } from "./schedule-preview.js";

export interface DescribedLoop {
  name: string;
  objective: string;
  type: "goal" | "scheduled";
  /** Only the parts a sentence can honestly determine. */
  schedule: Omit<LoopSchedule, "timezone"> | null;
  /** What was read out of the sentence, so the form can say so. */
  found: string[];
}

const WEEKDAY_WORDS: Array<[RegExp, number]> = [
  [/\bmondays?\b/i, 0],
  [/\btuesdays?\b/i, 1],
  [/\bwednesdays?\b/i, 2],
  [/\bthursdays?\b/i, 3],
  [/\bfridays?\b/i, 4],
  [/\bsaturdays?\b/i, 5],
  [/\bsundays?\b/i, 6],
];

const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

/** Times a person names rather than states. */
const NAMED_TIMES: Array<[RegExp, string]> = [
  [/\b(overnight|every night|nightly|at night)\b/i, "01:00"],
  [/\b(early morning)\b/i, "06:00"],
  [/\b(each|every)?\s?morning\b/i, "09:00"],
  [/\b(midday|noon|lunchtime)\b/i, "12:00"],
  [/\bafternoons?\b/i, "14:00"],
  [/\bevenings?\b/i, "18:00"],
  [/\bend of (the )?day\b/i, "18:00"],
];

/** `9am`, `9 am`, `09:30`, `5:45 pm`, `17:00`. */
function readClockTime(text: string): string | null {
  const match =
    /\b([01]?\d|2[0-3])\s*:\s*([0-5]\d)\s*(am|pm)?\b/i.exec(text) ??
    /\b([01]?\d|2[0-3])\s*(am|pm)\b/i.exec(text);
  if (!match) return null;
  let hours = Number(match[1]);
  const hasMinutes = match[2] !== undefined && /^\d{2}$/.test(match[2]);
  const minutes = hasMinutes ? Number(match[2]) : 0;
  const suffix = (hasMinutes ? match[3] : match[2])?.toLowerCase();
  if (suffix === "pm" && hours < 12) hours += 12;
  if (suffix === "am" && hours === 12) hours = 0;
  if (hours > 23 || minutes > 59) return null;
  return formatLocalTime(hours, minutes);
}

function readWeekdays(text: string): { mask: number; said: string } | null {
  const named = WEEKDAY_WORDS.filter(([pattern]) => pattern.test(text));
  if (named.length > 0) {
    const mask = named.reduce((total, [, index]) => total | (1 << index), 0);
    const words = named.map(([, index]) => WEEKDAY_NAMES[index]).join(" and ");
    return { mask, said: words };
  }
  if (/\b(weekdays?|working days|business days|mon(day)?\s*(to|-|through)\s*fri(day)?)\b/i.test(text)) {
    return { mask: WEEKDAYS_MASK, said: "weekdays" };
  }
  if (/\b(every day|each day|daily|nightly|every morning|every night)\b/i.test(text)) {
    return { mask: ALL_WEEKDAYS, said: "every day" };
  }
  if (/\bweekly\b/i.test(text)) {
    // Weekly with no day named is Monday, stated on the form so it can be moved.
    return { mask: 0b000_0001, said: "weekly" };
  }
  return null;
}

/**
 * A name, taken from the person's own words.
 *
 * The first clause, with a leading verb phrase like "every morning" removed,
 * capped at a length that still fits a row. Never invented: a name a person did
 * not write is a name they will not recognise in the list.
 */
export function nameFromSentence(sentence: string): string {
  const firstClause = sentence.split(/[.\n]/)[0] ?? sentence;
  const cleaned = firstClause
    .replace(/^\s*(please\s+)?/i, "")
    .replace(
      /\b(every|each)\s+(morning|night|day|week|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/gi,
      "",
    )
    .replace(/\b(daily|nightly|weekly|overnight|at\s+\d{1,2}(:\d{2})?\s*(am|pm)?)\b/gi, "")
    .replace(/\s{2,}/g, " ")
    .replace(/^[\s,;-]+|[\s,;-]+$/g, "");
  const words = cleaned.split(/\s+/).filter(Boolean).slice(0, 6);
  if (words.length === 0) return "";
  const name = words.join(" ");
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/**
 * Read a sentence into the fields of the form.
 *
 * A sentence with no cadence in it produces a Goal, which is the honest reading
 * of "check the dependencies": it says what, not when.
 */
export function describeLoop(sentence: string): DescribedLoop {
  const text = sentence.trim();
  const objective = text;
  const found: string[] = [];

  const days = readWeekdays(text);
  const clock = readClockTime(text);
  const named = clock
    ? null
    : NAMED_TIMES.find(([pattern]) => pattern.test(text))?.[1] ?? null;
  const localTime = clock ?? named ?? "09:00";

  if (days) found.push(`Repeats ${days.said}`);
  if (clock || named) found.push(`Runs at ${localTime}`);

  return {
    name: nameFromSentence(text),
    objective,
    type: days ? "scheduled" : "goal",
    schedule: days ? { weekdays: days.mask, localTime } : null,
    found,
  };
}
