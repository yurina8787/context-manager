import type { Clock } from "../../src/domain/ports.js";

/** Advances one second per call so every write gets a distinct, predictable timestamp. */
export class FakeClock implements Clock {
  #now: number;

  constructor(start = "2026-01-01T00:00:00.000Z") {
    this.#now = Date.parse(start);
  }

  nowIso(): string {
    this.#now += 1_000;
    return new Date(this.#now).toISOString();
  }
}
