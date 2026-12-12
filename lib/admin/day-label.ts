/** "Thu 10 Dec" for a plain YYYY-MM-DD day (UTC maths, so no timezone drift). */
export const dayLabel = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
