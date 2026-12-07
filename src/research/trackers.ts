import type { MarketInfo } from "../markets/types";

/**
 * Official pages that publish a running count before the outcome is known.
 * They are undated as a whole, but every update carries its own date, so the
 * reading is treated like live data: observed when DelphiLens reads it.
 */
export interface Tracker {
  url: string;
  title: string;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

/** First "Nov 29, 2026" / "29 Nov 2026" style date in a question, as YYYYMMDD. */
export function questionDate(question: string): string | null {
  const pad = (n: number) => String(n).padStart(2, "0");
  let m = /\b([A-Z][a-z]{2})[a-z]*\.? (\d{1,2}), (20\d\d)\b/.exec(question);
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}${pad(MONTHS[m[1].toLowerCase()])}${pad(Number(m[2]))}`;
  m = /\b(\d{1,2}) ([A-Z][a-z]{2})[a-z]* (20\d\d)\b/.exec(question);
  if (m && MONTHS[m[2].toLowerCase()]) return `${m[3]}${pad(MONTHS[m[2].toLowerCase()])}${pad(Number(m[1]))}`;
  return null;
}

export function liveTrackers(market: Pick<MarketInfo, "question">): Tracker[] {
  const q = market.question;
  const trackers: Tracker[] = [];
  // Swiss federal votes: Geneva publishes daily postal-vote turnout ("participation à J-n") before vote day.
  if (/\b(Swiss|Switzerland)\b/i.test(q) && /\b(vote|referendum|turnout)\b/i.test(q)) {
    const date = questionDate(q);
    if (date) trackers.push({ url: `https://www.ge.ch/votations/${date}/`, title: "Canton of Geneva: running turnout before vote day" });
  }
  // Kubernetes release markets: the official monthly patch-release schedule.
  if (/\bKubernetes\b/i.test(q) && /\brelease/i.test(q)) {
    trackers.push({ url: "https://kubernetes.io/releases/patch-releases/", title: "Kubernetes patch release schedule" });
  }
  // NYC Central Park weather markets: the NWS point forecast for the park (updated several times a day).
  if (/\bCentral Park\b/i.test(q) && /\b(temperature|°F|snow|rain|precipitation)\b/i.test(q)) {
    trackers.push({
      url: "https://forecast.weather.gov/MapClick.php?lat=40.7829&lon=-73.9654&unit=0&lg=english&FcstType=text",
      title: "NWS point forecast for Central Park, New York",
    });
  }
  return trackers;
}

/**
 * Pages that are a live reading by nature: a forecast or current-conditions page shows what is
 * true at the moment it is read, so it is dated by when DelphiLens read it.
 */
const LIVE_PAGES: RegExp[] = [
  /^https?:\/\/forecast\.weather\.gov\/MapClick\.php/i,
  /^https?:\/\/tgftp\.nws\.noaa\.gov\/weather\/current\//i,
  /^https?:\/\/services\.swpc\.noaa\.gov\/text\//i,
  /^https?:\/\/www\.pegelonline\.wsv\.de\//i,
  // Release schedules: the page shows the current plan ("Next patch release is ...") when read.
  /^https?:\/\/(www\.)?kubernetes\.io\/releases\/patch-releases\/?$/i,
];

export function isLivePage(url: string): boolean {
  return LIVE_PAGES.some((re) => re.test(url));
}

/**
 * Sources whose content is a fresh reading every time (live data APIs, forecasts, schedules).
 * Reusing the URL in a later submission is fine: the reading, not the link, is the evidence,
 * and duplicate claims are still caught by the note's own hash.
 */
const LIVE_APIS: RegExp[] = [
  /^https?:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/releases/i,
  /^https?:\/\/[a-z-]+\.wikipedia\.org\/w\/api\.php\?.*siteinfo/i,
  /^https?:\/\/services\.swpc\.noaa\.gov\//i,
  /^https?:\/\/nodejs\.org\/dist\/index\.json/i,
];

export function isReusableLiveSource(url: string): boolean {
  return isLivePage(url) || LIVE_APIS.some((re) => re.test(url));
}
