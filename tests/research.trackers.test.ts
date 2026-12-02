import { describe, expect, it } from "vitest";
import { isLivePage, liveTrackers, questionDate } from "../src/research/trackers";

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
