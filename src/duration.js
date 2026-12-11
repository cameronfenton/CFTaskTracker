// Shared human duration formatting for time tracking (Phase 13):
// 90 -> "1h 30m", 45 -> "45m", 120 -> "2h", 0 -> "0m". Used by the task-card
// time chip, the task-hub Time section, and the My Work "Logged this week" tile.
export const formatDuration = (minutes) => {
  const total = Math.max(0, Math.round(Number(minutes) || 0));
  const hours = Math.floor(total / 60);
  const mins = total % 60;
  if (hours > 0 && mins > 0) return `${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h`;
  return `${mins}m`;
};