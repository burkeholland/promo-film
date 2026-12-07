import { describe, expect, it } from "vitest";
import { renderStatus, timeLeft } from "@/components/render-status";

const start = Date.parse("2026-12-07T16:00:00Z");
const at = (minutes: number) => start + minutes * 60_000;
const running = (progress: number) => ({
  state: "running" as const,
  stage: "Rendering scene 3 of 6",
  progress,
  startedAt: new Date(start).toISOString(),
});

describe("render status", () => {
  it("says a machine is starting before one picks the render up", () => {
    expect(renderStatus({ state: "queued", stage: "Waiting", progress: 0 }, at(1))).toEqual({
      stage: "Starting a render machine…",
      detail: "",
    });
  });

  it("waits for a steady pace before guessing the time left", () => {
    expect(timeLeft(running(0.5), at(0.5))).toBeNull();
    expect(timeLeft(running(0.05), at(5))).toBeNull();
    expect(renderStatus(running(0.05), at(5))).toEqual({ stage: "Rendering scene 3 of 6", detail: "5%" });
  });

  it("guesses the time left from the pace so far", () => {
    expect(renderStatus(running(0.25), at(10))).toEqual({
      stage: "Rendering scene 3 of 6",
      detail: "25% · about 30 min left",
    });
    expect(timeLeft(running(0.99), at(10))).toBe("under a minute left");
    expect(timeLeft(running(0.2), at(20))).toBe("about 1 h 20 min left");
  });
});
