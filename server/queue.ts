/**
 * One server render at a time per isolate.
 *
 * An engine laying out a 500-page document holds hundreds of MB. Several of
 * those at once in one isolate ended it: 24 simultaneous requests for the
 * 500-page sample (2026-11-16) got five `"socket hang up"` answers from the
 * platform and five folio pages cut off at 4 MB of 30. PageSpeed read those
 * as "not HTML" and "unable to resolve". Rendering is CPU work on one thread,
 * so doing them in turn loses no speed; it only keeps one document in memory.
 */

/** Thrown when too many renders are already waiting. */
export class Busy extends Error {
  constructor(public waiting: number) {
    super(`${waiting} renders are already waiting`);
  }
}

/** Thrown when a render held its turn longer than the queue allows. */
export class TookTooLong extends Error {
  constructor(public limitMs: number) {
    super(`the render did not finish within ${Math.round(limitMs / 1000)} s`);
  }
}

/**
 * A queue: `run(job)` starts `job` when every earlier one has ended, and
 * resolves with its value and how long it waited for its turn. With `limit`
 * jobs already waiting, `run` rejects with `Busy` without queueing.
 *
 * A job that has not ended after `turnMs` gives its turn back and `run`
 * rejects with `TookTooLong`: without that, one render waiting on something
 * that never answers would hold every later one (six would wait for ever,
 * the rest would be refused) until the isolate restarted. The job itself is
 * not stopped (nothing can stop it); it only stops holding the others.
 */
export function turns(limit: number, turnMs = 120_000, admit?: () => Promise<() => void>) {
  let last: Promise<unknown> = Promise.resolve();
  let pending = 0; // the one running, and those waiting behind it
  return async function run<T>(job: () => Promise<T>): Promise<{ value: T; waitedMs: number }> {
    if (pending > limit) throw new Busy(pending - 1);
    const asked = performance.now();
    const before = last;
    let done!: () => void;
    last = new Promise<void>((r) => (done = r));
    pending++;
    try {
      await before;
      // Admit before starting the deadline: a refused document must never begin downloading later.
      const leave = await admit?.();
      const waitedMs = Math.round(performance.now() - asked);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const running = Promise.resolve().then(job).finally(() => leave?.());
      const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new TookTooLong(turnMs)), turnMs)));
      try {
        return { value: await Promise.race([running, late]), waitedMs };
      } finally {
        clearTimeout(timer);
      }
    } finally {
      pending--;
      done();
    }
  };
}

/**
 * Room for `n` documents at once, from before one is downloaded until its render ends: a download is up to 25 MB
 * and even a timed-out render counts until it settles. `take()` resolves with the function that gives the room back; with
 * `limit` already waiting, or after `waitMs` without a place, it rejects with `Busy`.
 */
export function room(n: number, limit: number, waitMs = 120_000) {
  let free = n;
  const waiting: (() => void)[] = [];
  return async function take(): Promise<() => void> {
    if (free > 0) free--;
    else {
      if (waiting.length >= limit) throw new Busy(waiting.length);
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          waiting.splice(waiting.indexOf(go), 1);
          reject(new Busy(waiting.length));
        }, waitMs);
        waiting.push(go); // the room is handed over, never put back in between
      });
    }
    let given = false;
    return () => {
      if (given) return;
      given = true;
      const next = waiting.shift();
      if (next) next();
      else free++;
    };
  };
}
