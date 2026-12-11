import { useEffect, useMemo, useState } from 'react';
import { formatDuration } from './duration';

// Personal dashboard (todo.md #6): three buckets derived entirely from the
// already-loaded task list — assigned-to-me, overdue, recently updated — plus
// one backend-derived tile: "Logged this week" (Phase 13 time tracking, via
// GET /api/me/time-entries?since=<this Monday UTC>). The board's loaded page
// (100 tasks + "Load more") is the scope for the task buckets, same as every
// other client-side view.
const priorities = ['Lowest', 'Low', 'Medium', 'High', 'Highest', 'Urgent'];
const doneStatuses = ['Done Complete', 'Done Cancelled'];
const RECENT_LIMIT = 12;
const priorityClass = (priority) => String(priority || 'medium').toLowerCase().replace(/\s+/g, '-');
const issueTypeClass = (issueType) => String(issueType || 'task').toLowerCase().replace(/\s+/g, '-');
const isOpenTask = (task) => !doneStatuses.includes(task.status);

// Local-date string: toISOString() is UTC and would be off by one near
// midnight (same reasoning as the status strip in App.jsx).
const localToday = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
};

// Timestamps are UTC TEXT ('YYYY-MM-DD HH:MM:SS'); the Z restores real instants.
const relativeTime = (value) => {
  if (!value) return '';
  const date = new Date(`${value.replace(' ', 'T')}Z`);
  if (Number.isNaN(date.getTime())) return value;
  const minutes = Math.round((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date);
};

const formatDue = (dueDate) => {
  const date = new Date(`${dueDate}T00:00:00`);
  if (Number.isNaN(date.getTime())) return dueDate;
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(date);
};

const daysOverdue = (dueDate, today) => Math.round((new Date(`${today}T00:00:00`) - new Date(`${dueDate}T00:00:00`)) / 86_400_000);

// YYYY-MM-DD strings compare lexicographically, so < is a safe date test.
const isOverdueTask = (task, today) => Boolean(task.dueDate) && task.dueDate < today && isOpenTask(task);

function MyWorkRow({ task, today, showTime, onOpen }) {
  const overdue = isOverdueTask(task, today);
  return (
    <button type="button" className="mywork-row" data-testid="mywork-task-row" data-task-id={task.id} title={`Open “${task.title || 'task'}”`} onClick={() => onOpen?.(task)}>
      <span className="mywork-row-top">
        <span className="mywork-row-title" data-testid="mywork-row-title">{task.title || 'Untitled task'}</span>
        <span className={`issue-badge issue-${issueTypeClass(task.issueType)}`}>{task.issueType || 'Task'}</span>
      </span>
      <span className="mywork-row-meta">
        <span className={`priority-badge priority-${priorityClass(task.priority)}`}>{task.priority || 'Medium'}</span>
        <span className="mywork-row-status">{task.status}</span>
        {task.dueDate && (
          <span className={`mywork-row-due${overdue ? ' is-overdue' : ''}`}>
            <span aria-hidden="true">◷</span> {overdue ? `Due ${formatDue(task.dueDate)} · ${daysOverdue(task.dueDate, today)}d overdue` : `Due ${formatDue(task.dueDate)}`}
          </span>
        )}
        {showTime && <span className="mywork-row-time" data-testid="mywork-row-time" title={task.updatedAt}>{relativeTime(task.updatedAt)}</span>}
      </span>
    </button>
  );
}

function MyWorkSection({ title, count, emptyLabel, hint, testId, children }) {
  return (
    <section className="mywork-section" data-testid={testId} aria-label={title}>
      <div className="mywork-section-head">
        <h2>{title}</h2>
        <span className="mywork-count" data-testid={`${testId}-count`}>{count}</span>
      </div>
      {count > 0
        ? <div className="mywork-grid">{children}</div>
        : <p className="mywork-empty" data-testid={`${testId}-empty`}>{emptyLabel}</p>}
      {hint && count > 0 ? <p className="mywork-hint">{hint}</p> : null}
    </section>
  );
}

// UTC Monday of the current week ('YYYY-MM-DD'). The backend compares entry
// dates as fixed-width UTC strings, so the week boundary must be UTC too —
// localToday() would be off by a day near midnight.
const weekStartUtc = () => {
  const now = new Date();
  const offset = (now.getUTCDay() + 6) % 7; // 0 = Monday
  return new Date(now.getTime() - offset * 86_400_000).toISOString().slice(0, 10);
};

export default function MyWorkView({ tasks, currentUserId, onTaskOpen, apiRequest, workspaceId }) {
  const today = useMemo(localToday, []);

  // Phase 13: "Logged this week" tile. null = still loading or the fetch
  // failed (the tile then shows an em dash instead of a wrong number).
  const [weeklyMinutes, setWeeklyMinutes] = useState(null);
  useEffect(() => {
    if (!apiRequest || !workspaceId) return undefined;
    let cancelled = false;
    apiRequest(`/api/me/time-entries?since=${weekStartUtc()}`, { workspaceId })
      .then((data) => {
        if (!cancelled) setWeeklyMinutes(Number(data?.totalMinutes) || 0);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [apiRequest, workspaceId]);
  const mine = useMemo(() => tasks.filter((task) => task.assigneeId === currentUserId), [tasks, currentUserId]);

  // Urgency-first within the assigned bucket: highest priority, then earliest
  // due date (undated last), then insertion order.
  const assigned = useMemo(() => mine.filter(isOpenTask).sort((a, b) => {
    const byPriority = priorities.indexOf(b.priority || 'Medium') - priorities.indexOf(a.priority || 'Medium');
    if (byPriority !== 0) return byPriority;
    return String(a.dueDate || '9999-12-31').localeCompare(String(b.dueDate || '9999-12-31')) || a.id - b.id;
  }), [mine]);

  const overdue = useMemo(() => mine.filter((task) => isOverdueTask(task, today))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id - b.id), [mine, today]);

  const recent = useMemo(() => [...mine]
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')) || b.id - a.id)
    .slice(0, RECENT_LIMIT), [mine]);

  const inProgress = useMemo(() => mine.filter((task) => task.status === 'In Progress').length, [mine]);

  const tiles = [
    { key: 'open', label: 'Open tasks', value: assigned.length, testId: 'mywork-tile-open' },
    { key: 'progress', label: 'In progress', value: inProgress, testId: 'mywork-tile-progress' },
    { key: 'overdue', label: 'Overdue', value: overdue.length, testId: 'mywork-tile-overdue', alert: overdue.length > 0 },
    { key: 'logged', label: 'Logged this week', value: weeklyMinutes === null ? '—' : formatDuration(weeklyMinutes), testId: 'mywork-tile-logged' },
  ];

  return (
    <div className="my-work-view" data-testid="my-work-view">
      <div className="mywork-summary" data-testid="mywork-summary">
        {tiles.map((tile) => (
          <div key={tile.key} className={`mywork-tile${tile.alert ? ' is-alert' : ''}`}>
            <strong data-testid={tile.testId}>{tile.value}</strong>
            <span>{tile.label}</span>
          </div>
        ))}
      </div>

      <MyWorkSection title="Assigned to me" count={assigned.length} testId="mywork-section-assigned" emptyLabel="No open tasks are assigned to you in this workspace.">
        {assigned.map((task) => <MyWorkRow key={task.id} task={task} today={today} onOpen={onTaskOpen} />)}
      </MyWorkSection>

      <MyWorkSection title="Overdue" count={overdue.length} testId="mywork-section-overdue" emptyLabel="Nothing you own is overdue. Nice." hint="Open tasks past their due date, oldest first.">
        {overdue.map((task) => <MyWorkRow key={task.id} task={task} today={today} onOpen={onTaskOpen} />)}
      </MyWorkSection>

      <MyWorkSection title="Recently updated" count={recent.length} testId="mywork-section-recent" emptyLabel="No recent activity on your tasks." hint={`The ${Math.min(RECENT_LIMIT, recent.length)} most recently updated tasks assigned to you, newest first.`}>
        {recent.map((task) => <MyWorkRow key={task.id} task={task} today={today} showTime onOpen={onTaskOpen} />)}
      </MyWorkSection>
    </div>
  );
}