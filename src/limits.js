/**
 * What one turn is allowed to do, by plan.
 *
 * Workers Free allows 50 subrequests per request, 10 ms of CPU and 128 MB of
 * memory, so a turn budgets 42 calls and 150 seconds. Workers Paid raises the
 * subrequest ceiling to 1,000 and CPU to 30 s, which is what makes a real
 * multi-minute task possible: PLAN=paid gives the same loop ten minutes, 200
 * tool calls and 80 model rounds.
 *
 * These are runaway guards, not a working limit: a task that needs forty reads
 * gets them, and a model stuck repeating itself is stopped instead of burning
 * quota.
 */
export function limitsFor(env) {
  // No product level search or read quotas. The model decides how much work a
  // question needs; the guards that remain are the platform's own ceilings
  // (subrequests per invocation) and a runaway call count, not a cap on how
  // many sources an answer may consult.
  if (env?.PLAN === "paid") {
    return {
      subrequests: 900,
      turnMs: 600_000,
      toolMs: 480_000,
      rounds: 80,
      calls: 400,
      callsPerRound: 24,
      search: 100,
      images: 20,
      reads: 100,
    };
  }
  return {
    subrequests: 42,
    turnMs: 150_000,
    toolMs: 120_000,
    rounds: 24,
    calls: 200,
    callsPerRound: 12,
    search: 100,
    images: 20,
    reads: 100,
  };
}
