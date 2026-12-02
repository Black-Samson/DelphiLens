import { isStance, type Stance } from "../guardrails";
import type { MarketInfo } from "../markets/types";
import { splitSentences, type LLMProvider } from "./llm";
import type { SearchResult } from "./search";
import { marketOpenedAt } from "./sources";

export const MAX_BRIEF_CHARS = 700;
const MAX_TEXT_CHARS = 6000;

const VERIFY_SYSTEM =
  "You are a strict evidence checker for a prediction-market evidence competition. " +
  "Only public information counts. Reply with one JSON object and nothing else.";
const BRIEF_SYSTEM =
  "You write crisp, objective evidence notes for a forecaster. Never invent facts. " +
  "Reply with one JSON object and nothing else.";

export class LLMOutputError extends Error {}
export class BriefError extends Error {}

export interface Verification {
  publiclyAccessible: boolean;
  verifiable: boolean;
  shiftsProbability: boolean;
  stance: Stance | null;
  confidence: number;
  reason: string;
  /** The fact in one plain sentence, used to spot repeats. */
  fact: string;
  /** The AI's view: a forecaster researching the question would already have found this. */
  likelyKnown: boolean;
  /** A sentence copied word for word from the source, or null if the LLM's quote was not found in it. */
  quote: string | null;
  passed: boolean;
}

export function parseJsonObject(raw: string): Record<string, unknown> {
  const cleaned = raw.replace(/```(?:json)?/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) throw new LLMOutputError("No JSON object in LLM reply");
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch (err) {
    throw new LLMOutputError(`Invalid JSON from LLM: ${(err as Error).message}`);
  }
}

const asBool = (v: unknown) => (typeof v === "string" ? ["true", "yes", "1"].includes(v.trim().toLowerCase()) : Boolean(v));

const MAX_CRITERIA_CHARS = 1500;

/** The next 10 days as "Wed 2026-12-02, Thu 2026-12-03, ..." so the AI never guesses weekdays. */
export function calendar(nowIso: string, days = 10): string {
  const start = Date.parse(nowIso);
  return Array.from({ length: days }, (_, i) => {
    const d = new Date(start + i * 86_400_000);
    return `${d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })} ${d.toISOString().slice(0, 10)}`;
  }).join(", ");
}

function header(task: string, market: MarketInfo, result: SearchResult): string {
  const now = new Date().toISOString();
  const lines = [
    `TASK: ${task}`,
    `NOW: ${now} (${new Date(now).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })} UTC; the current time. Anything after it has not happened yet: never state that something did or did not happen in a period that has not finished.)`,
    `CALENDAR: ${calendar(now)} (use it to match forecast periods such as "Thursday Night" to dates; an overnight low listed under a day's "Night" falls mostly after midnight, on the next date)`,
    `QUESTION: ${market.question}`,
    `CURRENT_YES_ODDS: ${market.yesOdds ?? "unknown"}`,
    `EVIDENCE_CUTOFF: ${market.evidenceCutoff ?? "unknown"}`,
  ];
  const opened = marketOpenedAt(market.resolutionCriteria, new Date(now));
  if (opened) lines.push(`MARKET_OPENED: ${opened} (facts public before this are presumed already priced)`);
  if (market.resolutionCriteria) {
    lines.push(`RESOLUTION_CRITERIA: ${market.resolutionCriteria.replace(/\s+/g, " ").slice(0, MAX_CRITERIA_CHARS)}`);
  }
  lines.push(`SOURCE_URL: ${result.url}`, `PUBLISHED: ${result.published ?? ""}`);
  return lines.join("\n");
}

const squash = (t: string) => t.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, " ").trim();

/**
 * Keep the LLM's quote only if it really appears in the source text, so a note
 * never puts invented words in quotation marks. Returns the source's own wording.
 */
export function findQuote(text: string, quote: unknown): string | null {
  if (typeof quote !== "string") return null;
  const wanted = squash(quote).replace(/^["']|["']$/g, "");
  if (wanted.length < 12) return null;
  const haystack = squash(text);
  const at = haystack.toLowerCase().indexOf(wanted.toLowerCase());
  return at === -1 ? null : haystack.slice(at, at + wanted.length);
}

export async function verifyEvidence(
  llm: LLMProvider,
  market: MarketInfo,
  result: SearchResult,
  text: string,
  lessons: string[] = [],
): Promise<Verification> {
  const prompt = [
    header("VERIFY", market, result),
    "Check three things about the TEXT:",
    "1. publicly_accessible: readable by anyone, no paywall, no confidential, leaked or private personal data.",
    "2. verifiable: a specific, dated fact that can be checked in the source (not rumor or opinion).",
    "   A claim that states the very figure or result the question waits for, before the official source has",
    "   published it (for example a November CPI value before the statistics office's November release date),",
    "   is not real: set verifiable false. So is a figure that contradicts the official series by a wide margin",
    "   with no explanation; low-quality explainer or aggregator sites often carry such errors.",
    "3. shifts_probability: new information that should move the probability of the question resolving YES",
    "   under the RESOLUTION_CRITERIA, beyond what the current odds already reflect. It does NOT have to settle",
    "   the question: partial progress counts. Results so far, current standings or scores, early or partial",
    "   figures, official schedules, previews and leading indicators all move the probability.",
    "   Example: for 'will X lead after game 8', the result of game 2 shifts the probability.",
    "   For a numeric threshold with a deadline (a count, a price, a rate), a value that is still moving is",
    "   not evidence by itself: below the threshold today is not NO if normal growth would reach it in time.",
    "   Give a stance only when the TEXT shows the trend or rate, or the gap clearly cannot (or surely will)",
    "   be closed in the time left. Otherwise set shifts_probability false.",
    "   If the TEXT starts with a CHANGE SINCE DELPHILENS'S EARLIER READING section, that is the measured pace from",
    "   two readings of the same official source: project it to the deadline (pace per day x days left from NOW)",
    "   and compare with the gap. A clear surplus or shortfall is a stance; a near miss is not.",
    "   The projection from a measured recent pace is new and easy to miss (likely_known false), the bare value is not.",
    "   For 'will X happen between A and B' questions, 'it has not happened yet' is NOT evidence for NO while the",
    "   window is still open or has not started. What matters is the usual rhythm (how often X happens, the",
    "   longest gap) and any scheduled or announced date. A regular rhythm shorter than the window points to YES.",
    "   A fact that only restates the status quo, with nothing that changes the outlook, does not shift the",
    "   probability: set shifts_probability false.",
    "   Facts that were public before MARKET_OPENED, opinions and predictions do not count.",
    "4. likely_known: Delphi's forecaster researches every question itself. Would it already have this fact?",
    "   true if the fact is on the main official page for the question, in the top search results, in a summary",
    "   of public data anyone can look up (release lists, schedules, background), or widely reported in English.",
    "   false only for facts that are new and easy to miss: published in the last day or two, local-language or",
    "   regional reporting, niche communities, a specific detail inside a long document, or early/partial data.",
    "   The judge pays nothing for facts it already has, so when in doubt, true.",
    "Rewards grow with how much a fact moves the forecast. Hints, cautious statements and commentary move it",
    "little and earn nothing; decisions, official dates, hard numbers, early or partial results move it a lot.",
    "Set confidence to reflect how decisive the fact is, not only how sure you are it is true.",
    ...(lessons.length
      ? ["What Delphi's judge said about our earlier submissions that earned nothing (avoid the same mistakes):", ...lessons.map((l) => `- ${l}`)]
      : []),
    'Reply with JSON keys: publicly_accessible (bool), verifiable (bool), shifts_probability (bool), likely_known (bool),',
    'stance ("YES" if it makes YES more likely than the current odds, "NO" if less likely, or null), confidence (0 to 1),',
    "reason (one sentence),",
    "fact (the fact in one plain sentence, with its date), and quote (the single sentence from the TEXT that states",
    "the fact, copied exactly, word for word).",
    "TEXT:",
    text.slice(0, MAX_TEXT_CHARS),
  ].join("\n");
  const data = parseJsonObject(await llm.complete(VERIFY_SYSTEM, prompt));
  const rawStance = typeof data.stance === "string" ? data.stance.trim().toUpperCase() : null;
  const stance = isStance(rawStance) ? rawStance : null;
  const confidence = Math.max(0, Math.min(1, Number(data.confidence) || 0));
  const v = {
    publiclyAccessible: asBool(data.publicly_accessible),
    verifiable: asBool(data.verifiable),
    shiftsProbability: asBool(data.shifts_probability),
    stance,
    confidence,
    reason: String(data.reason ?? ""),
    fact: String(data.fact ?? "").trim(),
    // Missing answers count as "known": the judge pays nothing for facts the forecaster has.
    likelyKnown: data.likely_known === undefined ? true : asBool(data.likely_known),
    quote: findQuote(text, data.quote),
  };
  if (v.likelyKnown && v.shiftsProbability) v.reason = `Likely already known to the forecaster. ${v.reason}`.trim();
  return {
    ...v,
    passed: v.publiclyAccessible && v.verifiable && v.shiftsProbability && !v.likelyKnown && stance !== null,
  };
}

/** Brief rules: 2 or 3 sentences, short, factual, no first person, no hype. */
export function validateBrief(brief: string, now = new Date()): string[] {
  const problems: string[] = [];
  const n = splitSentences(brief).length;
  if (n < 2 || n > 3) problems.push(`Brief must be 2-3 sentences, got ${n}`);
  if (brief.length > MAX_BRIEF_CHARS) problems.push(`Brief must be under ${MAX_BRIEF_CHARS} characters`);
  if (brief.includes("!")) problems.push("No exclamation marks");
  if (/\b(I (think|believe|feel|expect)|we|our|my)\b/i.test(brief)) problems.push("No first person or opinions");
  if (/\b(unlikely|likely|probably|expected to|is set to|bound to|almost certainly|indicating that .* will)\b/i.test(brief)) {
    problems.push(
      "No predictions or likelihood words (likely, unlikely, probably...): state facts and the measurable gap to the threshold, and let the forecaster judge",
    );
  }
  if (/\b(cannot (yet )?be (evaluated|determined|assessed)|no (new )?(relevant )?information|does not (include|provide|contain) any|not enough information|no data (yet|available))\b/i.test(brief)) {
    problems.push("NO_EVIDENCE: the note says there is no usable fact");
  }
  const future = futureClaims(brief, now);
  if (future.length) {
    problems.push(
      `Do not say what has or has not happened on or after ${future[0]}: that date is in the future. Say the window is still open instead`,
    );
  }
  return problems;
}

/**
 * Sentences that describe a future date in the past tense ("no release has been
 * published after 2026-11-28" written on the 26th). Returns the future dates found.
 */
export function futureClaims(brief: string, now = new Date()): string[] {
  const today = now.toISOString().slice(0, 10);
  const found: string[] = [];
  for (const sentence of splitSentences(brief)) {
    const pastTense =
      /\b(has|have|had|was|were|records?|recorded|reports?|reported|shows?|showed|occurred|happened)\b(?! (?:still|yet) (?:to|open))/i.test(
        sentence,
      ) && /\b(no|not|never|none|without|occurred|happened|been)\b/i.test(sentence);
    const forward = /\b(remains? open|still open|has not (?:started|begun|opened)|will|opens|starts|begins)\b/i.test(sentence);
    if (!pastTense || forward) continue;
    for (const [date] of sentence.matchAll(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/g)) {
      if (date > today && !found.includes(date)) found.push(date);
    }
    // Written-out dates too: "28 Nov 2026", "Nov 28, 2026".
    const months = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
    const written = new RegExp(`\\b(?:(\\d{1,2}) (${months})[a-z]*\\.? (\\d{4})|(${months})[a-z]*\\.? (\\d{1,2}),? (\\d{4}))\\b`, "gi");
    for (const m of sentence.matchAll(written)) {
      const [day, mon, year] = m[1] ? [m[1], m[2], m[3]] : [m[5], m[4], m[6]];
      const month = months.split("|").indexOf(mon.slice(0, 3).toLowerCase()) + 1;
      const iso = `${year}-${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
      if (iso > today && !found.includes(iso)) found.push(iso);
    }
  }
  return found;
}

export interface BriefSource {
  result: SearchResult;
  text: string;
  fact: string;
}

/** One 2 to 3 sentence summary written from every chosen source together. */
export async function writeBrief(
  llm: LLMProvider,
  market: MarketInfo,
  sources: BriefSource[],
  stance: Stance,
  retries = 1,
): Promise<string> {
  if (!sources.length) throw new BriefError("No sources to summarize");
  const share = Math.floor(MAX_TEXT_CHARS / sources.length);
  const body = sources
    .map((s, i) => `SOURCE ${i + 1}: ${s.result.url} (published ${s.result.published ?? "unknown"})\nFACT: ${s.fact}\n${s.text.slice(0, share)}`)
    .join("\n\n");
  let feedback = "";
  let problems: string[] = [];
  for (let attempt = 0; attempt <= retries; attempt++) {
    const prompt = [
      header("BRIEF", market, sources[0].result),
      `STANCE: ${stance}`,
      `Write a 2 to 3 sentence note for the forecaster that combines the ${sources.length} source(s) below:`,
      "state the dated facts, name who published them, and say how they bear on the question.",
      "Use only facts from the sources. Objective, specific, no opinions, no first person, and no predictions",
      "(never write likely, unlikely or probably: the forecaster judges likelihood).",
      "If the question has a numeric threshold and a deadline, give the measurable gap instead: the current value,",
      "the threshold, the difference, the time left and the average rate per day needed. Do the arithmetic carefully.",
      "For live data read from an API or data page, say 'as read at <time> UTC', not 'published'.",
      "Describe only what has happened up to NOW. If the question's window is still open or has not started,",
      "say what is known so far (latest value, latest release and its date, the usual interval) and that the window is still open.",
      "If the source gives a release rhythm (average, shortest and longest gap), include it: it is the key fact.",
      'Reply with JSON: {"brief": "..."}',
      feedback,
      "TEXT:",
      body,
    ].join("\n");
    const brief = String(parseJsonObject(await llm.complete(BRIEF_SYSTEM, prompt)).brief ?? "").trim();
    problems = validateBrief(brief);
    if (!problems.length) return brief;
    // A note that admits there is no usable fact won't get better by rewording: stop.
    if (problems.some((p) => p.startsWith("NO_EVIDENCE"))) throw new BriefError("The sources contain no usable new fact");
    feedback = `FIX: ${problems.join("; ")}`;
  }
  throw new BriefError(problems.join("; "));
}
