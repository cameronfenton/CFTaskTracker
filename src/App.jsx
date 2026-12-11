import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './App.css';
import AuthScreen from './AuthScreen';
import KanbanBoard from './KanbanBoard';
import TaskForm from './TaskForm';
import TaskDetailsModal from './TaskDetailsModal';
import SprintModal from './SprintModal';
import WorkspaceMembersModal from './WorkspaceMembersModal';
import ProfileModal from './ProfileModal';
import ProfileViewer from './ProfileViewer';
import MyWorkView from './MyWorkView';
import CalendarView from './CalendarView';
import InsightsView from './InsightsView';
import ModalBackdrop from './ModalBackdrop';
import CommandPalette from './CommandPalette';
import ShortcutHelp from './ShortcutHelp';
import Avatar from './Avatar';
import { friendlyFetchError } from './requestError';

// In development the Vite dev server proxies /api to the backend (vite.config.mjs),
// so the API base stays relative and the app works from any origin — including
// http://<tailscale-ip>:3001 — without CORS. Set VITE_API_BASE to override.
const API_BASE = import.meta.env.VITE_API_BASE || (import.meta.env.PROD ? window.location.origin : '');
const GITHUB_REPOSITORY_URL = (import.meta.env.VITE_GITHUB_REPOSITORY_URL || 'https://github.com/cameronfenton/CFTaskTracker').replace(/\/+$/, '');
const featureRequestUrl = `${GITHUB_REPOSITORY_URL}/issues/new?template=feature_request.md`;
const bugReportUrl = `${GITHUB_REPOSITORY_URL}/issues/new?template=bug_report.md`;
const priorities = ['Lowest', 'Low', 'Medium', 'High', 'Highest', 'Urgent'];
const issueTypes = ['Task', 'Bug', 'Story', 'Epic'];
const sortLabels = { dueDate: 'Due date', priority: 'Priority', created: 'Date created', title: 'Title' };
const NOTIFICATION_KINDS = [['assignment', 'assignments'], ['comment', 'comments'], ['mention', 'mentions']];
// Local-date string: toISOString() is UTC and would be off by one near midnight.
const localDateKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
// YYYY-MM-DD strings compare lexicographically, so < is a safe date test.
const isOverdueTask = (task, today) => Boolean(task.dueDate) && task.dueDate < today && task.status !== 'Done Complete' && task.status !== 'Done Cancelled';
const formatNotificationTime = (value) => {
  if (!value) return '';
  const date = new Date(`${value.replace(' ', 'T')}Z`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date);
};

async function apiFetch(path, options = {}) {
  const { workspaceId, ...requestOptions } = options;
  const headers = {
    ...(requestOptions.headers || {}),
    ...(workspaceId ? { 'X-Workspace-ID': String(workspaceId) } : {}),
  };
  let response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...requestOptions, headers, credentials: 'include', cache: 'no-store',
    });
  } catch (error) {
    throw friendlyFetchError(error, API_BASE);
  }
  if (response.status === 204) return null;
  const data = (response.headers.get('content-type') || '').includes('application/json') ? await response.json() : null;
  if (!response.ok) {
    const error = new Error(data?.error || `Request failed (${response.status})`);
    error.status = response.status;
    throw error;
  }
  return data;
}

export default function App() {
  const [authStatus, setAuthStatus] = useState('checking');
  const [user, setUser] = useState(null);
  const [workspaces, setWorkspaces] = useState([]);
  const [workspaceId, setWorkspaceId] = useState(null);
  const [members, setMembers] = useState([]);
  const [selectedProject, setSelectedProject] = useState('');
  const [tasks, setTasks] = useState([]);
  const [taskTotal, setTaskTotal] = useState(0);
  const [nextCursor, setNextCursor] = useState(null);
  const [query, setQuery] = useState('');
  const [priorityFilters, setPriorityFilters] = useState([]);
  const [issueTypeFilter, setIssueTypeFilter] = useState('');
  const [sortBy, setSortBy] = useState('none');
  const [showForm, setShowForm] = useState(false);
  const [openTask, setOpenTask] = useState(null);
  const [showTeam, setShowTeam] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  // Read-only profile card for ANY user (member rows, comment authors,
  // activity actors). Stacks over whatever modal opened it; Escape closes the
  // top of the stack only (ModalBackdrop tracks the stack).
  const [viewProfile, setViewProfile] = useState(null);
  // Bumped whenever the profile changes so the header chip's avatar <img>
  // refetches: the avatar URL itself never changes and the server caches it.
  const [avatarNonce, setAvatarNonce] = useState(0);
  const [showWorkspaceForm, setShowWorkspaceForm] = useState(false);
  const [workspaceName, setWorkspaceName] = useState('');
  const [workspaceError, setWorkspaceError] = useState('');
  const [sprints, setSprints] = useState([]);
  const [sprintFilter, setSprintFilter] = useState('');
  // Clickable status-strip stats double as quick filters (Power UX).
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [inProgressOnly, setInProgressOnly] = useState(false);
  // Phase 12: show only tasks with at least one blocking dependency.
  const [blockedOnly, setBlockedOnly] = useState(false);
  // WIP limits per board column: { "<status>": n }. Absent status = no limit.
  const [wipLimits, setWipLimits] = useState({});
  const [showSprints, setShowSprints] = useState(false);
  // Power UX: Ctrl/Cmd+K command palette, `?` shortcut overlay, and a counter
  // the `/` shortcut bumps to focus the board search input after the render.
  const [showPalette, setShowPalette] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const [projects, setProjects] = useState([]);
  const [showProjectForm, setShowProjectForm] = useState(false);
  const [projectFormId, setProjectFormId] = useState(null);
  const [projectName, setProjectName] = useState('');
  const [projectDescription, setProjectDescription] = useState('');
  const [projectError, setProjectError] = useState('');
  const [toast, setToast] = useState(null);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notificationSettings, setNotificationSettings] = useState(null);
  // Theme mode: 'auto' follows the OS prefers-color-scheme; 'light'/'dark' are
  // manual overrides persisted across reloads. Unknown/absent stored values
  // fall back to auto so new installs match the system.
  const [theme, setTheme] = useState(() => {
    try {
      const stored = localStorage.getItem('cftasktracker-theme');
      return stored === 'light' || stored === 'dark' ? stored : 'auto';
    } catch { return 'auto'; }
  });
  const [systemDark, setSystemDark] = useState(() => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!query) return undefined;
    const onChange = (event) => setSystemDark(event.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  const effectiveTheme = theme === 'auto' ? (systemDark ? 'dark' : 'light') : theme;
  // Toggle cycle: from auto, jump to the opposite of what is showing; explicit
  // modes alternate light/dark, then return to auto. The button icon and label
  // always describe the mode the click will switch TO (old convention).
  const nextTheme = theme === 'auto'
    ? (effectiveTheme === 'dark' ? 'light' : 'dark')
    : (theme === 'dark' ? 'light' : 'auto');
  const nextThemeLabel = nextTheme === 'auto' ? 'auto mode (follow system)' : `${nextTheme} mode`;
  // Board vs. personal dashboard (My Work view, todo.md #6). Persisted like
  // the theme so a reload lands back in the same view.
  const [view, setView] = useState(() => {
    try {
      const stored = localStorage.getItem('cf-view');
      return stored === 'mywork' || stored === 'calendar' || stored === 'insights' ? stored : 'board';
    } catch { return 'board'; }
  });
  const loadSequence = useRef(0);
  const inviteHandled = useRef(false);
  const notificationMenuRef = useRef(null);
  const inviteToken = useMemo(() => new URLSearchParams(window.location.search).get('invite') || '', []);
  const resetToken = useMemo(() => new URLSearchParams(window.location.search).get('reset') || '', []);

  const notify = useCallback((message, type = 'success') => {
    setToast({ message, type });
    window.setTimeout(() => setToast(null), 3200);
  }, []);

  const acceptSession = useCallback((payload) => {
    const nextWorkspaces = payload.workspaces || [];
    setUser(payload.user);
    setWorkspaces(nextWorkspaces);
    let preferred = 0;
    try { preferred = Number(localStorage.getItem('cf-active-workspace')); } catch { /* Storage may be disabled. */ }
    const selected = nextWorkspaces.find((workspace) => workspace.id === payload.activeWorkspaceId)
      || nextWorkspaces.find((workspace) => workspace.id === preferred)
      || nextWorkspaces[0];
    setWorkspaceId(selected?.id || null);
    setAuthStatus('signedIn');
    if (window.location.search) window.history.replaceState({}, '', window.location.pathname);
  }, []);

  // Profile-modal saves (name / bio / links / avatar) feed back into the
  // header chip; the nonce busts the avatar image cache (?v= query).
  const applyProfileUpdate = useCallback((profile) => {
    setUser((current) => (current
      ? { ...current, name: profile.name, avatarUrl: profile.avatarUrl || null }
      : current));
    setAvatarNonce((current) => current + 1);
  }, []);

  // Any avatar/name in the app can open the read-only viewer for that person.
  const openProfile = useCallback((person) => {
    if (!person?.id) return;
    setViewProfile({ id: person.id, name: person.name || null, avatarUrl: person.avatarUrl || null });
  }, []);

  useEffect(() => {
    try { localStorage.setItem('cftasktracker-theme', theme); } catch { /* Storage may be unavailable. */ }
  }, [theme]);

  useEffect(() => {
    try { localStorage.setItem('cf-view', view); } catch { /* Storage may be unavailable. */ }
  }, [view]);

  useEffect(() => {
    apiFetch('/api/auth/me').then(async (session) => {
      if (!inviteToken) return acceptSession(session);
      if (inviteHandled.current) return;
      inviteHandled.current = true;
      try {
        const accepted = await apiFetch('/api/invitations/accept', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ inviteToken }),
        });
        acceptSession(accepted);
      } catch (error) {
        acceptSession(session);
        notify(error.message || 'Could not accept this invitation.', 'error');
      }
    }).catch(() => setAuthStatus('signedOut'));
  }, [acceptSession, inviteToken, notify]);

  const loadNotifications = useCallback(async () => {
    try {
      const data = await apiFetch('/api/notifications');
      setNotifications(data.items || []);
      setUnreadCount(data.unreadCount || 0);
    } catch { /* Notification polling is best-effort. */ }
  }, []);

  // The SSE stream replaces the old 60s poll: the server pushes a wake-up
  // event on every new notification and every 15s keep-alive ping, and each
  // event triggers a list refetch so the panel stays exact.
  useEffect(() => {
    if (authStatus !== 'signedIn') return undefined;
    loadNotifications();
    const source = new EventSource(`${API_BASE}/api/notifications/stream`, { withCredentials: true });
    source.addEventListener('notification', () => { loadNotifications(); });
    return () => source.close();
  }, [authStatus, loadNotifications]);

  const markAllNotificationsRead = useCallback(async () => {
    try {
      await apiFetch('/api/notifications', { method: 'POST' });
      await loadNotifications();
    } catch { /* Best-effort; the next stream event will resync. */ }
  }, [loadNotifications]);

  useEffect(() => {
    if (authStatus !== 'signedIn') { setNotificationSettings(null); return undefined; }
    let cancelled = false;
    apiFetch('/api/notifications/settings')
      .then((data) => { if (!cancelled) setNotificationSettings(data.settings || null); })
      .catch(() => { /* Per-kind settings are a nicety; the panel works without them. */ });
    return () => { cancelled = true; };
  }, [authStatus]);

  // Optimistic toggle: flip the local state, send the merged change, then
  // resync from the server's answer so concurrent updates converge.
  const toggleNotificationKind = useCallback(async (kind) => {
    const current = notificationSettings?.[kind] ?? true;
    const next = !current;
    setNotificationSettings((prev) => ({ ...(prev || {}), [kind]: next }));
    try {
      const data = await apiFetch('/api/notifications/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { [kind]: next } }),
      });
      if (data?.settings) setNotificationSettings(data.settings);
    } catch (error) {
      setNotificationSettings((prev) => ({ ...(prev || {}), [kind]: current }));
      notify(error?.message || 'Could not update notification settings.', 'error');
    }
  }, [notificationSettings, notify]);

  const loadTasks = useCallback(async (append = false, cursor = null) => {
    if (!workspaceId) return;
    const sequence = ++loadSequence.current;
    const params = new URLSearchParams({ limit: '100' });
    if (append && cursor) params.set('cursor', String(cursor));
    try {
      const result = await apiFetch(`/api/tasks?${params.toString()}`, { workspaceId });
      if (sequence !== loadSequence.current) return;
      setTasks((current) => append ? [...current, ...(result.items || [])] : (result.items || []));
      setTaskTotal(result.total || 0);
      setNextCursor(result.nextCursor || null);
    } catch (error) {
      if (error.status === 401) {
        setUser(null);
        setAuthStatus('signedOut');
      } else notify(error.message || 'Could not load tasks.', 'error');
    }
  }, [workspaceId, notify]);

  const loadProjects = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const data = await apiFetch('/api/projects', { workspaceId });
      const items = Array.isArray(data) ? data : [];
      setProjects(items);
      setSelectedProject((current) => items.some((project) => String(project.id) === String(current)) ? current : String(items[0]?.id || ''));
    } catch (error) {
      if (error.status === 401) setAuthStatus('signedOut');
    }
  }, [workspaceId]);

  const loadSprints = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const data = await apiFetch('/api/sprints', { workspaceId });
      const items = Array.isArray(data) ? data : [];
      setSprints(items);
      setSprintFilter((current) => items.some((sprint) => String(sprint.id) === current) ? current : '');
    } catch (error) {
      if (error.status === 401) setAuthStatus('signedOut');
    }
  }, [workspaceId]);

  const loadWipLimits = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const data = await apiFetch('/api/wip-limits', { workspaceId });
      setWipLimits(data?.limits || {});
    } catch { /* Limits are best-effort; the board works without them. */ }
  }, [workspaceId]);

  // The PUT endpoint replaces the whole set, so the edited column's value is
  // merged into the current map (null clears that column's limit).
  const saveWipLimit = useCallback(async (status, limit) => {
    try {
      const data = await apiFetch('/api/wip-limits', {
        workspaceId, method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limits: { ...wipLimits, [status]: limit } }),
      });
      setWipLimits(data?.limits || {});
    } catch (error) {
      notify(error.message || 'Could not save the WIP limit.', 'error');
    }
  }, [workspaceId, wipLimits, notify]);

  useEffect(() => {
    if (authStatus !== 'signedIn' || !workspaceId) return undefined;
    try { localStorage.setItem('cf-active-workspace', String(workspaceId)); } catch { /* Storage may be unavailable. */ }
    setTasks([]);
    setTaskTotal(0);
    setNextCursor(null);
    setMembers([]);
    setProjects([]);
    setSprints([]);
    setSprintFilter('');
    setWipLimits({});
    loadTasks(false);
    loadProjects();
    loadSprints();
    loadWipLimits();
    apiFetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/members`, { workspaceId }).then((data) => {
      setMembers(Array.isArray(data?.members) ? data.members : []);
    }).catch(() => setMembers([]));
    return () => { loadSequence.current += 1; };
  }, [authStatus, workspaceId, loadTasks, loadProjects, loadSprints, loadWipLimits]);

  const visibleTasks = useMemo(() => {
    const search = query.trim().toLowerCase();
    const today = localDateKey(new Date());
    let result = tasks.filter((task) => {
      const matchesSearch = !search || [task.title, task.description, task.priority, task.status, task.assigneeName, task.issueType, task.labels]
        .some((value) => String(value || '').toLowerCase().includes(search));
      const matchesPriority = priorityFilters.length === 0 || priorityFilters.includes(task.priority);
      const matchesIssueType = !issueTypeFilter || task.issueType === issueTypeFilter;
      const matchesSprint = !sprintFilter
        || (sprintFilter === 'none' ? !task.sprintId : String(task.sprintId) === sprintFilter);
      // Quick filters toggled from the clickable status-strip stats.
      const matchesOverdue = !overdueOnly || isOverdueTask(task, today);
      const matchesInProgress = !inProgressOnly || task.status === 'In Progress';
      const matchesBlocked = !blockedOnly || Number(task.blockedCount || 0) > 0;
      return matchesSearch && matchesPriority && matchesIssueType && matchesSprint && matchesOverdue && matchesInProgress && matchesBlocked;
    });
    if (sortBy !== 'none') {
      result = [...result].sort((a, b) => {
        if (sortBy === 'title') return String(a.title || '').localeCompare(String(b.title || ''));
        if (sortBy === 'priority') return priorities.indexOf(a.priority) - priorities.indexOf(b.priority);
        const left = String(sortBy === 'dueDate' ? a.dueDate || '9999-12-31' : a.createdAt || '');
        const right = String(sortBy === 'dueDate' ? b.dueDate || '9999-12-31' : b.createdAt || '');
        return left.localeCompare(right);
      });
    }
    return result;
  }, [tasks, query, priorityFilters, issueTypeFilter, sprintFilter, sortBy, overdueOnly, inProgressOnly, blockedOnly]);

  // The task hub opens as { task, focusComment }: 💬 sets focusComment so the
  // modal scrolls to Comments and focuses the textarea (U2 quick-comment).
  const openTaskHub = useCallback((task, options = {}) => {
    setOpenTask({ task, focusComment: Boolean(options.focusComment) });
  }, []);

  // Clicking a notification deep-links to its task: close the menu, mark the
  // notification read (best-effort), fetch the task, and open the hub.
  const openNotification = useCallback(async (notification) => {
    if (notificationMenuRef.current) notificationMenuRef.current.open = false;
    try {
      await apiFetch(`/api/notifications/${encodeURIComponent(notification.id)}/read`, { method: 'POST' });
      loadNotifications();
    } catch { /* Best-effort; unread count resyncs on the next stream event. */ }
    try {
      const task = await apiFetch(`/api/tasks/${encodeURIComponent(notification.taskId)}`, { workspaceId });
      openTaskHub(task);
    } catch (error) {
      notify(error?.message || 'Could not open the task for that notification.', 'error');
    }
  }, [workspaceId, openTaskHub, notify, loadNotifications]);

  const createTask = async (newTask) => {
    const payload = { ...newTask, ...(selectedProject ? { projectId: selectedProject } : {}) };
    try {
      const created = await apiFetch('/api/tasks', {
        workspaceId, method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      setTasks((current) => [...current, created]);
      setTaskTotal((count) => count + 1);
      notify('Task created');
    } catch (error) { notify(error.message || 'Could not create task.', 'error'); }
  };

  const updateTask = async (updatedTask) => {
    const originalTask = tasks.find((task) => task.id === updatedTask.id);
    setTasks((current) => current.map((task) => task.id === updatedTask.id ? updatedTask : task));
    try {
      const payload = { ...updatedTask };
      // Board cards carry labels as a comma-joined string (TaskView shape); the
      // PUT endpoint expects an array. The task hub saves a real array, which
      // must survive to the wire.
      if (typeof payload.labels === 'string') delete payload.labels;
      await apiFetch(`/api/tasks/${encodeURIComponent(updatedTask.id)}`, {
        workspaceId, method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      notify('Task updated');
      return true;
    } catch (error) {
      if (originalTask) setTasks((current) => current.map((task) => task.id === updatedTask.id ? originalTask : task));
      notify(error.message || 'Could not update task.', 'error');
      return false;
    }
  };

  // Drag-to-reorder on the board: `beforeId` is the card the dragged task lands
  // directly above (null = end of the target column). Optimistic — the moved
  // task and the whole target column get fresh ranks in state immediately; a
  // failed request restores the pre-drag snapshot.
  // Position PUTs are serialized through a promise chain: two rapid moves in a
  // row (Ctrl+arrows on the keyboard, or quick successive drags) would
  // otherwise overlap server-side, and the second request's `beforeId`
  // validation can run before the first move's column change commits — the
  // server then rejects it (the card is not in the target column yet) and the
  // move is rolled back. The optimistic state update stays immediate; only the
  // request is queued.
  const reorderQueueRef = useRef(Promise.resolve());
  const reorderTask = async (task, { status, beforeId }) => {
    const previousTasks = tasks;
    setTasks((current) => {
      // Display order is (rank, id) — the same comparator KanbanBoard sorts by.
      // `beforeId` names a card by its on-screen position, so it must be
      // resolved against that order; filtering the raw state array leaves the
      // column in fetch order and lands the card at the wrong slot whenever
      // the two diverge (e.g. after earlier reorders moved ranks around).
      const column = current
        .filter((item) => item.status === status && item.id !== task.id)
        .sort((a, b) => ((a.rank ?? 0) - (b.rank ?? 0)) || ((a.id ?? 0) - (b.id ?? 0)));
      let index = column.length;
      if (beforeId != null) {
        const position = column.findIndex((item) => item.id === beforeId);
        if (position >= 0) index = position;
      }
      column.splice(index, 0, { ...task, status });
      const rankById = new Map(column.map((item, position) => [item.id, position + 1]));
      return current.map((item) => (rankById.has(item.id) ? { ...item, status, rank: rankById.get(item.id) } : item));
    });
    const send = () => apiFetch(`/api/tasks/${encodeURIComponent(task.id)}/position`, {
      workspaceId, method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status, beforeId: beforeId ?? null }),
    });
    const request = reorderQueueRef.current.then(send, send);
    // Keep the chain alive regardless of this request's outcome.
    reorderQueueRef.current = request.then(() => undefined, () => undefined);
    try {
      await request;
    } catch (error) {
      setTasks(previousTasks);
      notify(error.message || 'Could not move task.', 'error');
    }
  };

  const deleteTask = async (task) => {
    setTasks((current) => current.filter((item) => item.id !== task.id));
    setTaskTotal((count) => Math.max(0, count - 1));
    try {
      await apiFetch(`/api/tasks/${encodeURIComponent(task.id)}`, { workspaceId, method: 'DELETE' });
      notify('Task deleted');
    } catch (error) { notify(error.message || 'Could not delete task.', 'error'); await loadTasks(false); }
  };

  const openProjectForm = useCallback((project = null) => {
    setProjectFormId(project?.id ?? null);
    setProjectName(project?.name || '');
    setProjectDescription(project?.description || '');
    setProjectError('');
    setShowProjectForm(true);
  }, []);

  const submitProjectForm = async (event) => {
    event.preventDefault();
    setProjectError('');
    try {
      if (projectFormId) {
        const updated = await apiFetch(`/api/projects/${encodeURIComponent(projectFormId)}`, {
          workspaceId, method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: projectName, description: projectDescription }),
        });
        setProjects((current) => current.map((project) => project.id === updated.id ? updated : project));
        notify('Project updated');
      } else {
        const created = await apiFetch('/api/projects', {
          workspaceId, method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: projectName, description: projectDescription }),
        });
        setProjects((current) => [...current, created]);
        setSelectedProject(String(created.id));
        notify('Project created');
      }
      setShowProjectForm(false);
    } catch (error) { setProjectError(error.message); }
  };

  const deleteProject = async (projectId) => {
    const project = projects.find((item) => String(item.id) === String(projectId));
    const label = project?.name || `project ${projectId}`;
    if (!window.confirm(`Delete ${label}? Its tasks will stay in the workspace without a project.`)) return;
    try {
      await apiFetch(`/api/projects/${encodeURIComponent(projectId)}`, { workspaceId, method: 'DELETE' });
      notify('Project deleted');
      await loadProjects();
    } catch (error) { notify(error.message || 'Could not delete project.', 'error'); }
  };

  const createWorkspace = async (event) => {
    event.preventDefault();
    setWorkspaceError('');
    try {
      const created = await apiFetch('/api/workspaces', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: workspaceName }),
      });
      setWorkspaces((current) => [...current, created]);
      setWorkspaceId(created.id);
      setSelectedProject('');
      setWorkspaceName('');
      setShowWorkspaceForm(false);
      notify('Workspace created');
    } catch (error) { setWorkspaceError(error.message); }
  };

  const downloadExport = async (format) => {
    try {
      let response;
      try {
        response = await fetch(`${API_BASE}/api/export/tasks?format=${format}`, {
          credentials: 'include', cache: 'no-store',
          headers: workspaceId ? { 'X-Workspace-ID': String(workspaceId) } : {},
        });
      } catch (error) {
        throw friendlyFetchError(error, API_BASE);
      }
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || `Export failed (${response.status})`);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `cftasktracker-tasks.${format}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      notify(`Exported tasks as ${format.toUpperCase()}`);
    } catch (error) {
      notify(error.message || 'Could not export tasks.', 'error');
    }
  };

  const signOut = async () => {
    try { await apiFetch('/api/auth/logout', { method: 'POST' }); } catch { /* Always clear local state. */ }
    setUser(null);
    setWorkspaces([]);
    setWorkspaceId(null);
    setTasks([]);
    setAuthStatus('signedOut');
  };

  const clearFilters = useCallback(() => {
    setQuery(''); setPriorityFilters([]); setIssueTypeFilter(''); setSprintFilter(''); setSortBy('none');
    setOverdueOnly(false); setInProgressOnly(false); setBlockedOnly(false);
  }, []);
  const activeWorkspace = workspaces.find((workspace) => workspace.id === workspaceId);
  // Status-strip stats derive from visibleTasks so they always match the board.
  const strip = useMemo(() => {
    const now = new Date();
    const today = localDateKey(now);
    const total = visibleTasks.length;
    const done = visibleTasks.filter((task) => task.status === 'Done Complete').length;
    const inProgress = visibleTasks.filter((task) => task.status === 'In Progress').length;
    const overdue = visibleTasks.filter((task) => isOverdueTask(task, today)).length;
    const blocked = visibleTasks.filter((task) => Number(task.blockedCount || 0) > 0).length;
    const activeSprint = sprints.find((sprint) => sprint.status === 'active');
    let sprintLabel = '';
    if (activeSprint?.endsOn) {
      const daysLeft = Math.round((new Date(`${activeSprint.endsOn}T00:00:00`) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
      sprintLabel = daysLeft === 0 ? `${activeSprint.name} · ends today` : daysLeft > 0 ? `${activeSprint.name} · ${daysLeft}d left` : `${activeSprint.name} · ${-daysLeft}d past end`;
    }
    return { total, done, percent: total ? Math.round((done / total) * 100) : 0, inProgress, overdue, blocked, sprintLabel };
  }, [visibleTasks, sprints]);

  // --- Power UX: command palette, global shortcuts, active-filter chips -----
  // Any open dialog suppresses the single-key shortcuts; Ctrl/Cmd+K still
  // toggles the palette (closing it when the palette is what is open).
  const anyDialogOpen = showPalette || showHelp || showForm || Boolean(openTask) || showSprints
    || showTeam || showProfile || Boolean(viewProfile) || showWorkspaceForm || showProjectForm;
  const hasActiveFilters = Boolean(query || priorityFilters.length > 0 || issueTypeFilter || sprintFilter
    || sortBy !== 'none' || overdueOnly || inProgressOnly || blockedOnly);

  useEffect(() => {
    if (authStatus !== 'signedIn') return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') return; // ModalBackdrop's stack owns Escape.
      const target = event.target;
      const inTextField = target instanceof HTMLElement
        && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (!anyDialogOpen || showPalette) setShowPalette((current) => !current);
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey || inTextField || anyDialogOpen) return;
      if (event.key.toLowerCase() === 'c') { setShowForm(true); return; }
      if (event.key === '/') {
        event.preventDefault();
        setView('board');
        setSearchFocusRequest((current) => current + 1);
        return;
      }
      if (event.key === '?') setShowHelp(true);
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [authStatus, anyDialogOpen, showPalette]);

  // `/` bumps this counter; the effect runs after the render that mounted the
  // board search input (view switched to 'board' in the same batch), so the
  // focus always lands on a mounted element.
  useEffect(() => {
    if (searchFocusRequest === 0) return undefined;
    const input = document.querySelector('[data-testid="task-search"]');
    if (!input) return undefined;
    input.focus();
    input.select?.();
    return undefined;
  }, [searchFocusRequest]);

  const paletteCommands = useMemo(() => {
    const commands = [
      { id: 'new-task', label: 'Create a new task', hint: 'C', keywords: ['create', 'add', 'task', 'new'], onRun: () => setShowForm(true) },
      { id: 'new-project', label: 'Create a project', keywords: ['project', 'new', 'create'], onRun: () => openProjectForm() },
      { id: 'go-board', label: 'Go to Board', keywords: ['view', 'kanban', 'board', 'navigate'], onRun: () => setView('board') },
      { id: 'go-mywork', label: 'Go to My Work', keywords: ['view', 'dashboard', 'personal', 'my work', 'navigate'], onRun: () => setView('mywork') },
      { id: 'go-calendar', label: 'Go to Calendar', keywords: ['view', 'calendar', 'month', 'due dates', 'navigate'], onRun: () => setView('calendar') },
      { id: 'go-insights', label: 'Go to Insights', keywords: ['view', 'insights', 'stats', 'analytics', 'throughput', 'cycle time', 'navigate'], onRun: () => setView('insights') },
      { id: 'open-sprints', label: 'Manage sprints', keywords: ['sprint', 'manage', 'plan'], onRun: () => setShowSprints(true) },
      { id: 'open-people', label: 'Manage people', keywords: ['people', 'team', 'members', 'invite'], onRun: () => setShowTeam(true) },
      { id: 'toggle-theme', label: `Theme: switch to ${nextThemeLabel}`, keywords: ['theme', 'dark', 'light', 'appearance', 'toggle'], onRun: () => setTheme(nextTheme) },
      { id: 'shortcut-help', label: 'Keyboard shortcuts', hint: '?', keywords: ['help', 'shortcuts', 'keys', 'keyboard'], onRun: () => setShowHelp(true) },
    ];
    if (hasActiveFilters) {
      commands.push({ id: 'clear-filters', label: 'Clear all filters', keywords: ['filters', 'clear', 'reset'], onRun: clearFilters });
    }
    return commands;
  }, [nextTheme, nextThemeLabel, hasActiveFilters, openProjectForm, clearFilters]);

  // One chip per active filter (toolbar + status-strip quick filters), each
  // removable individually, plus a Clear-all affordance.
  const activeFilterChips = useMemo(() => {
    const chips = [];
    if (query.trim()) chips.push({ key: 'query', label: `Search: ${query.trim()}`, onRemove: () => setQuery('') });
    for (const priority of priorityFilters) {
      chips.push({ key: `priority-${priority}`, label: `Priority: ${priority}`, onRemove: () => setPriorityFilters((current) => current.filter((item) => item !== priority)) });
    }
    if (issueTypeFilter) chips.push({ key: 'issue-type', label: `Type: ${issueTypeFilter}`, onRemove: () => setIssueTypeFilter('') });
    if (sprintFilter) {
      const sprintName = sprintFilter === 'none' ? 'No sprint' : sprints.find((sprint) => String(sprint.id) === sprintFilter)?.name || 'Sprint';
      chips.push({ key: 'sprint', label: `Sprint: ${sprintName}`, onRemove: () => setSprintFilter('') });
    }
    if (sortBy !== 'none') chips.push({ key: 'sort', label: `Sort: ${sortLabels[sortBy] || sortBy}`, onRemove: () => setSortBy('none') });
    if (overdueOnly) chips.push({ key: 'overdue', label: 'Overdue only', onRemove: () => setOverdueOnly(false) });
    if (inProgressOnly) chips.push({ key: 'in-progress', label: 'In progress only', onRemove: () => setInProgressOnly(false) });
    if (blockedOnly) chips.push({ key: 'blocked', label: 'Blocked only', onRemove: () => setBlockedOnly(false) });
    return chips;
  }, [query, priorityFilters, issueTypeFilter, sprintFilter, sprints, sortBy, overdueOnly, inProgressOnly, blockedOnly]);

  if (authStatus === 'checking') return <main className="auth-page"><div className="auth-loading">Opening your workspace…</div></main>;
  if (authStatus !== 'signedIn') return <AuthScreen onAuthenticate={acceptSession} apiRequest={apiFetch} inviteToken={inviteToken} resetToken={resetToken} theme={effectiveTheme} />;

  return (
    <main className={`app-shell ${effectiveTheme === 'dark' ? 'theme-dark' : ''}`} data-theme={effectiveTheme}>
      <header className="app-header">
        <a className="brand" href="/" aria-label="CFTaskTracker home"><span className="brand-mark" aria-hidden="true">CF</span><span><strong>CFTaskTracker</strong><small>Project workspace</small></span></a>
        <div className="header-actions">
          <label className="project-select-wrap workspace-select-wrap" aria-label="Select workspace">
            <span className="sr-only">Workspace</span>
            <select aria-label="Select workspace" value={workspaceId || ''} onChange={(event) => { setTasks([]); setSelectedProject(''); setSprints([]); setSprintFilter(''); setWorkspaceId(Number(event.target.value)); }}>
              {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
            </select>
          </label>
          <label className="project-select-wrap workspace-select-wrap" aria-label="Select project">
            <span className="sr-only">Project</span>
            <select data-testid="project-select" aria-label="Select project" value={selectedProject} onChange={(event) => setSelectedProject(event.target.value)}>
              <option value="">No project</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
          </label>
          {selectedProject && (
            <div className="project-actions">
              <button type="button" className="icon-button" aria-label="Rename selected project" data-testid="rename-project-button" onClick={() => openProjectForm(projects.find((project) => String(project.id) === String(selectedProject)))}>✎</button>
              <button type="button" className="icon-button" aria-label="Delete selected project" data-testid="delete-project-button" onClick={() => deleteProject(selectedProject)}>×</button>
            </div>
          )}
          <button type="button" className="button button-quiet workspace-create-button" data-testid="new-project-button" onClick={() => openProjectForm()}>New project</button>
          <button type="button" className="button button-quiet workspace-create-button" onClick={() => setShowWorkspaceForm(true)}>New workspace</button>
          <details className="export-menu" data-testid="export-menu">
            <summary className="button button-quiet" data-testid="export-button">Export</summary>
            <div className="export-menu-panel">
              <button type="button" data-testid="export-csv-button" onClick={() => downloadExport('csv')}>Download CSV</button>
              <button type="button" data-testid="export-json-button" onClick={() => downloadExport('json')}>Download JSON</button>
            </div>
          </details>
          <button type="button" className="button button-quiet sprints-button" data-testid="sprints-button" onClick={() => setShowSprints(true)}>Sprints</button>
          <button type="button" className="button button-quiet team-button" onClick={() => setShowTeam(true)}>People</button>
          <button className="button button-quiet theme-toggle" type="button" data-testid="theme-toggle" title={`Switch to ${nextThemeLabel}`} aria-label={`Switch to ${nextThemeLabel}`} aria-pressed={effectiveTheme === 'dark'} onClick={() => setTheme(nextTheme)}><span aria-hidden="true">{nextTheme === 'dark' ? '☾' : nextTheme === 'light' ? '☀' : '◐'}</span></button>
          <details className="notification-menu" data-testid="notification-menu" ref={notificationMenuRef}>
            <summary className="icon-button notification-bell" data-testid="notification-bell" aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}>
              <span aria-hidden="true">🔔</span>
              {unreadCount > 0 && <span className="notification-badge" data-testid="notification-badge">{unreadCount > 99 ? '99+' : unreadCount}</span>}
            </summary>
            <div className="notification-panel">
              <div className="notification-panel-header">
                <strong>Notifications</strong>
                {unreadCount > 0 && <button type="button" data-testid="notification-mark-all-read" onClick={markAllNotificationsRead}>Mark all read</button>}
              </div>
              <ul className="notification-list" data-testid="notification-list">
                {notifications.length ? notifications.map((notification) => (
                  <li key={notification.id} className={notification.readAt ? 'is-read' : 'is-unread'} data-testid="notification-item">
                    <button type="button" className="notification-summary" data-testid={`notification-read-${notification.id}`} onClick={() => openNotification(notification)}>{notification.summary}</button>
                    <span className="notification-time">{formatNotificationTime(notification.createdAt)}</span>
                  </li>
                )) : <li className="notification-empty">No notifications yet.</li>}
              </ul>
              {notificationSettings && (
                <div className="notification-settings" data-testid="notification-settings">
                  {NOTIFICATION_KINDS.map(([kind, label]) => (
                    <label key={kind} className="notification-setting">
                      <input type="checkbox" data-testid={`notification-setting-${kind}`} checked={notificationSettings[kind] ?? true} onChange={() => toggleNotificationKind(kind)} />
                      {label}
                    </label>
                  ))}
                </div>
              )}
            </div>
          </details>
          <button type="button" className="user-chip" data-testid="user-chip" title={user.email} aria-label={`Edit profile for ${user.name}`} onClick={() => setShowProfile(true)}><Avatar name={user.name} src={user.avatarUrl ? `${user.avatarUrl}?v=${avatarNonce}` : null} className="user-avatar" /><span className="user-name">{user.name}</span></button>
          <button type="button" className="button button-quiet sign-out-button" title="Sign out" aria-label="Sign out" onClick={signOut}>Sign out</button>
          <button type="button" className="button button-primary" data-testid="add-task-button" onClick={() => setShowForm(true)}><span aria-hidden="true">＋</span> Add Task</button>
        </div>
      </header>

      <section className="workspace">
        <section className="status-strip" data-testid="status-strip" aria-label="Workspace status">
          <div className="status-strip-scope">
            <strong data-testid="status-strip-name">{activeWorkspace?.name || 'Your workspace'}</strong>
            <span className="status-strip-loaded" data-testid="status-strip-loaded">{nextCursor ? `${tasks.length} of ${taskTotal} loaded` : `${taskTotal} task${taskTotal === 1 ? '' : 's'}`}</span>
          </div>
          <ul className="status-strip-stats">
            <li>
              <button type="button" className={`status-stat ${inProgressOnly ? 'is-active' : ''}`} aria-pressed={inProgressOnly} title="Show only tasks in progress" onClick={() => setInProgressOnly((current) => !current)}>
                <strong data-testid="status-strip-in-progress">{strip.inProgress}</strong> in progress
              </button>
            </li>
            <li className={strip.overdue > 0 ? 'is-alert' : ''}>
              <button type="button" className={`status-stat ${overdueOnly ? 'is-active' : ''}`} aria-pressed={overdueOnly} title="Show only overdue tasks" onClick={() => setOverdueOnly((current) => !current)}>
                <strong data-testid="status-strip-overdue">{strip.overdue}</strong> overdue
              </button>
            </li>
            <li className={strip.blocked > 0 ? 'is-alert' : ''}>
              <button type="button" className={`status-stat ${blockedOnly ? 'is-active' : ''}`} aria-pressed={blockedOnly} title="Show only tasks blocked by other tasks" onClick={() => setBlockedOnly((current) => !current)}>
                <strong data-testid="status-strip-blocked">{strip.blocked}</strong> blocked
              </button>
            </li>
            {strip.sprintLabel ? <li data-testid="status-strip-sprint">{strip.sprintLabel}</li> : null}
          </ul>
        </section>

        <section className="board-toolbar" aria-label="Board tools">
          <fieldset className="view-switch" aria-label="Switch view" data-testid="view-switch">
            <button type="button" data-testid="view-board-button" className={view === 'board' ? 'is-active' : ''} aria-pressed={view === 'board'} onClick={() => setView('board')}>Board</button>
            <button type="button" data-testid="view-mywork-button" className={view === 'mywork' ? 'is-active' : ''} aria-pressed={view === 'mywork'} onClick={() => setView('mywork')}>My Work</button>
            <button type="button" data-testid="view-calendar-button" className={view === 'calendar' ? 'is-active' : ''} aria-pressed={view === 'calendar'} onClick={() => setView('calendar')}>Calendar</button>
            <button type="button" data-testid="view-insights-button" className={view === 'insights' ? 'is-active' : ''} aria-pressed={view === 'insights'} onClick={() => setView('insights')}>Insights</button>
          </fieldset>
          {view === 'board' && (
            <>
              <div className="search-field"><span aria-hidden="true">⌕</span><input data-testid="task-search" type="search" value={query} placeholder="Search loaded tasks..." aria-label="Search tasks" onChange={(event) => setQuery(event.target.value)} /></div>
              <fieldset className="priority-filters" data-testid="priority-filters"><legend className="sr-only">Filter by priority</legend>{priorities.map((priority) => <button type="button" key={priority} className={`filter-chip ${priorityFilters.includes(priority) ? 'is-active' : ''}`} aria-pressed={priorityFilters.includes(priority)} onClick={() => setPriorityFilters((current) => current.includes(priority) ? current.filter((item) => item !== priority) : [...current, priority])}>{priority}</button>)}</fieldset>
              <select className="sort-select" aria-label="Sort tasks by" value={sortBy} onChange={(event) => setSortBy(event.target.value)}><option value="none">Sort: Default</option><option value="dueDate">Due date</option><option value="priority">Priority</option><option value="created">Date created</option><option value="title">Title</option></select>
              <select className="issue-type-select" data-testid="issue-type-filters" aria-label="Filter by issue type" value={issueTypeFilter} onChange={(event) => setIssueTypeFilter(event.target.value)}><option value="">All types</option>{issueTypes.map((issueType) => <option key={issueType} value={issueType}>{issueType}</option>)}</select>
              <select className="issue-type-select" data-testid="sprint-filter" aria-label="Filter by sprint" value={sprintFilter} onChange={(event) => setSprintFilter(event.target.value)}><option value="">All sprints</option><option value="none">No sprint</option>{sprints.map((sprint) => <option key={sprint.id} value={String(sprint.id)}>{sprint.name}</option>)}</select>
              <div className="toolbar-progress" data-testid="board-progress" title={`${strip.done} of ${strip.total} visible tasks complete`}><span className="toolbar-progress-bar" aria-hidden="true"><span style={{ width: `${strip.percent}%` }} /></span><span className="toolbar-progress-text">{strip.percent}% done</span></div>
              {hasActiveFilters && <button type="button" className="button button-quiet clear-filters" onClick={clearFilters}>Clear</button>}
            </>
          )}
        </section>

        {view === 'board' && activeFilterChips.length > 0 && (
          <fieldset className="filter-chips-row" data-testid="active-filters" aria-label="Active filters">
            {activeFilterChips.map((chip) => (
              <span key={chip.key} className="active-filter-chip" data-testid="active-filter-chip">
                {chip.label}
                <button type="button" aria-label={`Remove filter: ${chip.label}`} data-testid="active-filter-chip-remove" onClick={chip.onRemove}>×</button>
              </span>
            ))}
            <button type="button" className="button button-quiet filter-chips-clear" data-testid="active-filters-clear" onClick={clearFilters}>Clear all</button>
          </fieldset>
        )}

        {view === 'board' ? (
          <>
            <section className="board-wrap" data-testid="task-board" aria-label="Kanban task board"><KanbanBoard tasks={visibleTasks} onTaskUpdate={updateTask} onTaskReorder={reorderTask} onTaskDelete={deleteTask} onTaskOpen={openTaskHub} onViewProfile={openProfile} manualOrder={sortBy === 'none'} wipLimits={wipLimits} onWipLimitChange={saveWipLimit} workspaceId={workspaceId} /></section>
            {nextCursor && <div className="load-more-wrap"><button type="button" className="button button-quiet" onClick={() => loadTasks(true, nextCursor)}>Load more tasks ({tasks.length} of {taskTotal})</button></div>}
          </>
        ) : view === 'calendar' ? (
          <CalendarView tasks={visibleTasks} onTaskOpen={openTaskHub} onTaskUpdate={updateTask} onOpenBoard={() => setView('board')} />
        ) : view === 'insights' ? (
          <InsightsView apiRequest={apiFetch} workspaceId={workspaceId} />
        ) : (
          <MyWorkView tasks={tasks} currentUserId={user?.id} onTaskOpen={openTaskHub} apiRequest={apiFetch} workspaceId={workspaceId} />
        )}
        <footer className="feedback-footer"><span>Help shape CFTaskTracker</span><button type="button" className="button button-quiet footer-shortcuts" data-testid="shortcut-help-button" title="Show keyboard shortcuts" onClick={() => setShowHelp(true)}>⌨ Shortcuts <kbd>?</kbd></button><a href={featureRequestUrl} target="_blank" rel="noreferrer">Request a feature <span aria-hidden="true">↗</span></a><a href={bugReportUrl} target="_blank" rel="noreferrer">Report a bug <span aria-hidden="true">↗</span></a></footer>
      </section>

      {showForm && <ModalBackdrop onClose={() => setShowForm(false)}><TaskForm members={members} sprints={sprints} onCreate={createTask} onClose={() => setShowForm(false)} /></ModalBackdrop>}
      {openTask && <ModalBackdrop onClose={() => setOpenTask(null)}><TaskDetailsModal task={openTask.task} focusComment={openTask.focusComment} tasks={tasks} members={members} sprints={sprints} onTaskUpdate={updateTask} workspaceId={workspaceId} apiRequest={apiFetch} apiBase={API_BASE} currentUserId={user?.id} onViewProfile={openProfile} canManageWorkspace={activeWorkspace?.role === 'owner' || activeWorkspace?.role === 'admin'} onClose={() => setOpenTask(null)} /></ModalBackdrop>}
      {showSprints && <ModalBackdrop onClose={() => setShowSprints(false)}><SprintModal sprints={sprints} workspaceId={workspaceId} apiRequest={apiFetch} onSprintsChanged={loadSprints} onClose={() => setShowSprints(false)} /></ModalBackdrop>}
      {showTeam && activeWorkspace && <WorkspaceMembersModal workspace={activeWorkspace} apiRequest={apiFetch} onViewProfile={openProfile} onClose={() => setShowTeam(false)} />}
      {showProfile && <ModalBackdrop onClose={() => setShowProfile(false)}><ProfileModal user={user} apiRequest={apiFetch} onProfileSaved={applyProfileUpdate} onClose={() => setShowProfile(false)} /></ModalBackdrop>}
      {showWorkspaceForm && <ModalBackdrop onClose={() => setShowWorkspaceForm(false)}><form className="task-form-modal workspace-create-modal" onSubmit={createWorkspace}><h2>Create a workspace</h2><label>Workspace name<input required minLength="2" maxLength="80" value={workspaceName} onChange={(event) => setWorkspaceName(event.target.value)} placeholder="Studio North" /></label>{workspaceError && <p role="alert">{workspaceError}</p>}<button type="submit">Create workspace</button><button type="button" onClick={() => setShowWorkspaceForm(false)}>Cancel</button></form></ModalBackdrop>}
      {showProjectForm && <ModalBackdrop onClose={() => setShowProjectForm(false)}><form className="task-form-modal workspace-create-modal" data-testid="project-form-modal" onSubmit={submitProjectForm}><h2>{projectFormId ? 'Edit project' : 'Create a project'}</h2><label>Project name<input data-testid="project-name-input" required minLength="2" maxLength="80" value={projectName} onChange={(event) => setProjectName(event.target.value)} placeholder="Studio North" /></label><label>Description<input maxLength="2000" value={projectDescription} onChange={(event) => setProjectDescription(event.target.value)} placeholder="What is this project about?" /></label>{projectError && <p role="alert">{projectError}</p>}<button type="submit" data-testid="project-submit-button">{projectFormId ? 'Save project' : 'Create project'}</button><button type="button" onClick={() => setShowProjectForm(false)}>Cancel</button></form></ModalBackdrop>}
      {viewProfile && <ModalBackdrop onClose={() => setViewProfile(null)}><ProfileViewer userId={viewProfile.id} name={viewProfile.name} avatarUrl={viewProfile.avatarUrl} apiRequest={apiFetch} onClose={() => setViewProfile(null)} /></ModalBackdrop>}
      {showPalette && <ModalBackdrop onClose={() => setShowPalette(false)}><CommandPalette tasks={tasks} commands={paletteCommands} onSelectTask={openTaskHub} onClose={() => setShowPalette(false)} /></ModalBackdrop>}
      {showHelp && <ModalBackdrop onClose={() => setShowHelp(false)}><ShortcutHelp onClose={() => setShowHelp(false)} /></ModalBackdrop>}
      {/* The live region stays mounted so screen readers announce toasts that
          appear inside it; a region created at the same moment as its content
          is often skipped. */}
      <div className="toast-region" role="status" aria-live="polite" aria-atomic="true">
        {toast && <div className={`toast toast-${toast.type}`} data-testid="toast">{toast.message}</div>}
      </div>
    </main>
  );
}
