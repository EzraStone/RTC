/**
 * Simulation clock.
 *
 * Wall-clock frames are decoupled from simulation time: the clock accumulates
 * real elapsed milliseconds, multiplies by the time-compression rate, and hands
 * the caller a whole number of fixed-size steps. Fixed steps keep vessel
 * integration and detector windows stable no matter how the browser schedules
 * frames.
 */

export class SimClock {
  /**
   * @param {object} opts
   * @param {number} opts.startEpochSec Simulation start, epoch seconds.
   * @param {number} [opts.stepSec]     Fixed integration step, simulation seconds.
   * @param {number} [opts.rate]        Time compression (sim seconds per real second).
   * @param {number} [opts.maxStepsPerFrame] Guard against death-spiral catch-up.
   */
  constructor({ startEpochSec, stepSec = 10, rate = 60, maxStepsPerFrame = 60 }) {
    this.startEpochSec = startEpochSec;
    this.now = startEpochSec;
    this.stepSec = stepSec;
    this.rate = rate;
    this.maxStepsPerFrame = maxStepsPerFrame;
    this.running = true;
    this.accumulator = 0;
    this.stepCount = 0;
  }

  /** Simulation seconds since start. */
  get elapsedSec() {
    return this.now - this.startEpochSec;
  }

  play() { this.running = true; }
  pause() { this.running = false; }
  toggle() { this.running = !this.running; }

  setRate(rate) {
    this.rate = rate;
  }

  /**
   * Advance by one real frame.
   * @param {number} realDtMs
   * @returns {number[]} the simulation timestamps of each step taken
   */
  advance(realDtMs) {
    if (!this.running) return [];
    // Clamp: a backgrounded tab hands back a huge dt on return, and replaying
    // ten minutes of simulation in one frame is worse than dropping it.
    this.accumulator += Math.min(realDtMs, 250) / 1000 * this.rate;
    const steps = [];
    while (this.accumulator >= this.stepSec && steps.length < this.maxStepsPerFrame) {
      this.accumulator -= this.stepSec;
      this.now += this.stepSec;
      this.stepCount++;
      steps.push(this.now);
    }
    if (this.accumulator > this.stepSec * this.maxStepsPerFrame) this.accumulator = 0;
    return steps;
  }

  /** Run forward `sec` simulation seconds immediately, ignoring pause state. */
  fastForward(sec, onStep) {
    const target = this.now + sec;
    while (this.now < target) {
      this.now += this.stepSec;
      this.stepCount++;
      onStep?.(this.now);
    }
  }
}

const pad = (n) => String(n).padStart(2, '0');

/** `14 MAR 06:42:10Z` - the compact zulu stamp used across the console. */
export function formatZulu(epochSec) {
  const d = new Date(epochSec * 1000);
  const month = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'][d.getUTCMonth()];
  return `${pad(d.getUTCDate())} ${month} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}Z`;
}

/** `06:42:10` - time only, for dense table cells. */
export function formatTime(epochSec) {
  const d = new Date(epochSec * 1000);
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** `2h 14m`, `14m 03s`, `42s` - elapsed durations. */
export function formatDuration(sec) {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${pad(s % 60)}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${pad(m % 60)}m`;
}
