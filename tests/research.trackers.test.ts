import { describe, expect, it } from "vitest";
import { isLivePage, isReusableLiveSource, liveTrackers, questionDate } from "../src/research/trackers";

describe("questionDate", () => {
  it("reads US and European date styles", () => {
    expect(questionDate("federal vote of Nov 29, 2026?")).toBe("20261129");
    expect(questionDate("the 19 Dec 2025 amendment")).toBe("20251219");
    expect(questionDate("no date here")).toBeNull();
  });
});

describe("liveTrackers", () => {
  it("adds Geneva's running turnout page for Swiss votes", () => {
    const t = liveTrackers({ question: "Will turnout in Switzerland's federal vote of Nov 29, 2026 be at least 50.0%?" });
    expect(t.map((x) => x.url)).toEqual(["https://www.ge.ch/votations/20261129/"]);
  });
  it("leaves other markets alone", () => {
    expect(liveTrackers({ question: "Will Vox win ≥60 seats in Spain's Nov 29, 2026 general election?" })).toEqual([]);
  });
});

describe("weather trackers", () => {
  it("adds the NWS point forecast for Central Park markets", () => {
    const t = liveTrackers({ question: "Will Central Park's minimum temperature on Dec 4, 2026 be 46°F or higher?" });
    expect(t[0].url).toMatch(/^https:\/\/forecast\.weather\.gov\/MapClick\.php\?lat=40\.7829/);
  });
  it("treats forecast and current-conditions pages as live", () => {
    expect(isLivePage("https://forecast.weather.gov/MapClick.php?lat=40.78&lon=-73.96")).toBe(true);
    expect(isLivePage("https://tgftp.nws.noaa.gov/weather/current/KNYC.html")).toBe(true);
    expect(isLivePage("https://www.weather.gov/okx/centralparkhistorical")).toBe(false);
  });
});

describe("release schedule trackers", () => {
  it("adds the Kubernetes patch schedule and reads it as live", () => {
    const t = liveTrackers({ question: "Will Kubernetes v1.37.4 be published as a GitHub release by Dec 10, 2026?" });
    expect(t.map((x) => x.url)).toContain("https://kubernetes.io/releases/patch-releases/");
    expect(isLivePage("https://www.kubernetes.io/releases/patch-releases/")).toBe(true);
  });
});

describe("isReusableLiveSource", () => {
  it("allows a fresh reading of a live API to be cited again", () => {
    expect(isReusableLiveSource("https://api.github.com/repos/oven-sh/bun/releases?per_page=15")).toBe(true);
    expect(isReusableLiveSource("https://en.wikipedia.org/w/api.php?action=query&meta=siteinfo&siprop=statistics")).toBe(true);
    expect(isReusableLiveSource("https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5")).toBe(false);
    expect(isReusableLiveSource("https://news.example.org/story")).toBe(false);
  });
});
