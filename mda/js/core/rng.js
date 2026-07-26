/**
 * Deterministic PRNG.
 *
 * The whole simulation is seeded so a demo replays identically every time -
 * the same vessel appears in the same place doing the same suspicious thing.
 * Uses mulberry32: small, fast, good enough distribution for traffic jitter.
 */
export class Rng {
  /** @param {number} seed */
  constructor(seed = 0x5eed) {
    this.state = seed >>> 0;
  }

  /** Uniform in [0, 1). */
  next() {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Uniform in [min, max). */
  range(min, max) {
    return min + this.next() * (max - min);
  }

  /** Integer in [min, max]. */
  int(min, max) {
    return Math.floor(this.range(min, max + 1));
  }

  /** Approximately standard normal, via sum of uniforms. */
  normal(mean = 0, sd = 1) {
    const u = this.next() + this.next() + this.next() + this.next()
      + this.next() + this.next() + this.next() + this.next();
    return mean + (u - 4) * 0.6123724 * sd * 2;
  }

  /** Uniformly pick one element. */
  pick(arr) {
    return arr[Math.floor(this.next() * arr.length)];
  }

  /** True with probability p. */
  chance(p) {
    return this.next() < p;
  }
}
