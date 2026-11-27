/**
 * Storage budget arithmetic.
 *
 * The rule the user asked for is plain: when the bucket goes over its cap, the
 * oldest files go first until it is back under. This lives in its own module so
 * the decision can be tested without an R2 bucket or a D1 database.
 */

/** R2 list objects carry `uploaded` as a Date. An unknown date is treated as
 * newest, so a file we cannot age is evicted last rather than first. */
function uploadedAt(object) {
  const value = object?.uploaded;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  const time = value ? new Date(value).getTime() : Number.NaN;
  return Number.isFinite(time) ? time : Date.now();
}

/**
 * Choose files to delete, oldest first, until `total` is at or below `target`.
 *
 * `max` bounds how many are chosen in one run: Workers Free has a small CPU
 * budget, and the caller retries while the bucket is still over.
 */
export function planEviction(objects, total, target, max = Number.POSITIVE_INFINITY) {
  const victims = [];
  let remaining = total;
  if (remaining <= target) return { victims, remaining };

  const oldest = [...objects].sort((a, b) => uploadedAt(a) - uploadedAt(b));
  for (const object of oldest) {
    if (remaining <= target || victims.length >= max) break;
    victims.push(object.key);
    remaining -= Number(object.size || 0);
  }
  return { victims, remaining };
}
