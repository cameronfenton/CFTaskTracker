import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Avatar from './Avatar';
import AttachmentLightbox from './AttachmentLightbox';
import renderCommentBody, { mentionCandidates } from './CommentMarkup';
import { friendlyFetchError } from './requestError';
import { formatDuration } from './duration';

// Mirrors KanbanBoard's columns and TaskForm's option lists — the hub edits the
// same fields the board and create-form expose, with the same validation rules.
const statusOptions = ['Backlog', 'Waiting for Development', 'In Progress', 'On Hold', 'Done Complete', 'Done Cancelled'];
const priorityOptions = ['Lowest', 'Low', 'Medium', 'High', 'Highest', 'Urgent'];
const issueTypeOptions = ['Task', 'Bug', 'Story', 'Epic'];

const issueTypeClass = (issueType) => String(issueType || 'task').toLowerCase().replace(/\s+/g, '-');
const priorityClass = (priority) => String(priority || 'medium').toLowerCase().replace(/\s+/g, '-');
// Case-insensitive key so label edits that only change case/spacing compare equal.
const labelKey = (text) => String(text || '').split(',').map((label) => label.trim()).filter(Boolean).map((label) => label.toLowerCase()).join('|');
const formatTimestamp = (value) => {
  if (!value) return '';
  const date = new Date(`${value.replace(' ', 'T')}Z`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date);
};
const formatBytes = (bytes) => {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
};
// Images get a thumbnail grid + lightbox; every other file stays a plain list
// row. The stored content type wins; the filename extension is the fallback
// for rows uploaded before the column existed. SVGs are safe here: rendered
// through <img>, scripts inside them never execute.
const IMAGE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'avif', 'ico'];
const isImageAttachment = (attachment) => {
  const contentType = String(attachment.contentType || '').toLowerCase();
  if (contentType.startsWith('image/')) return true;
  const extension = String(attachment.originalFilename || '').split('.').pop()?.toLowerCase() || '';
  return IMAGE_EXTENSIONS.includes(extension);
};
const activitySentence = (entry) => {
  if (entry.action === 'created') return 'created this task';
  if (entry.action === 'commented') return 'added a comment';
  return 'updated this task';
};
const isValidDueDate = (value) => {
  if (!value) return true;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
// Normalized snapshot of every editable field; the save button stays disabled
// while the draft matches the baseline, and saving re-baselines to the new values.
const deriveBaseline = (source) => ({
  title: String(source.title || '').trim(),
  description: String(source.description || '').trim(),
  status: source.status || 'Backlog',
  priority: source.priority || 'Medium',
  issueType: source.issueType || 'Task',
  assigneeId: source.assigneeId ? String(source.assigneeId) : '',
  sprintId: source.sprintId ? String(source.sprintId) : '',
  dueDate: source.dueDate || '',
  labels: labelKey(source.labels),
});

// Avatar + name that opens the read-only profile viewer. Renders plain markup
// when there is no author id to resolve (system-authored activity) or the hub
// was mounted without profile click-throughs.
function PersonButton({ id, name, avatarUrl, avatarClass, labelClass, label, onViewProfile, testId }) {
  const avatar = <Avatar name={label} src={avatarUrl || null} className={avatarClass} />;
  const text = <strong className={labelClass}>{label}</strong>;
  if (!id || !onViewProfile) return <>{avatar}{text}</>;
  return (
    <button type="button" className="person-button" data-testid={testId} onClick={() => onViewProfile({ id, name, avatarUrl })}>
      {avatar}{text}
    </button>
  );
}

const TaskDetailsModal = ({ task, tasks = [], workspaceId, apiRequest, apiBase, currentUserId, canManageWorkspace, members = [], sprints = [], onTaskUpdate, focusComment = false, onViewProfile, onClose }) => {
  const [fields, setFields] = useState(() => ({ ...deriveBaseline(task), labels: String(task.labels || '') }));
  const [baseline, setBaseline] = useState(() => deriveBaseline(task));
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [comments, setComments] = useState([]);
  const [activity, setActivity] = useState([]);
  const [subtasks, setSubtasks] = useState([]);
  const [attachments, setAttachments] = useState([]);
  // Phase 12: dependency graph (blocked by / blocking) + the add-row picker.
  const [dependencies, setDependencies] = useState({ blockedBy: [], blocking: [] });
  const [depQuery, setDepQuery] = useState('');
  const [depPickerOpen, setDepPickerOpen] = useState(false);
  const [depPickerIndex, setDepPickerIndex] = useState(0);
  const [addingDependency, setAddingDependency] = useState(false);
  // Phase 13: time entries + the log-time form. Dates are UTC ISO strings,
  // matching the backend's entry_date convention (defaults to today in UTC).
  const [timeData, setTimeData] = useState({ totalMinutes: 0, entries: [] });
  const [timeDate, setTimeDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [timeMinutes, setTimeMinutes] = useState('');
  const [timeNote, setTimeNote] = useState('');
  const [submittingTime, setSubmittingTime] = useState(false);
  const [deletingTimeId, setDeletingTimeId] = useState(null);
  const [draft, setDraft] = useState('');
  // @mention autocomplete state: { query, from, to, index, candidates } — from/to
  // are the draft indices of the "@query" text being replaced on insert.
  const [mention, setMention] = useState(null);
  const [previewing, setPreviewing] = useState(false);
  // Caret position to apply after an insert re-renders the textarea.
  const [caretRequest, setCaretRequest] = useState(null);
  const [subtaskDraft, setSubtaskDraft] = useState('');
  const [submittingSubtask, setSubmittingSubtask] = useState(false);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const attachmentInput = useRef(null);
  // Attachment lightbox + drag-and-drop upload state.
  const [previews, setPreviews] = useState({});
  const [lightboxIndex, setLightboxIndex] = useState(null);
  const [dragActive, setDragActive] = useState(false);
  const dragDepth = useRef(0);
  const previewsRef = useRef({});
  const commentsSectionRef = useRef(null);
  const commentInputRef = useRef(null);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadDiscussion = useCallback(async () => {
    try {
      const [commentList, activityList, subtaskList, attachmentList, dependencyList, timeList] = await Promise.all([
        apiRequest(`/api/tasks/${task.id}/comments`, { workspaceId }),
        apiRequest(`/api/tasks/${task.id}/activity`, { workspaceId }),
        apiRequest(`/api/tasks/${task.id}/subtasks`, { workspaceId }),
        apiRequest(`/api/tasks/${task.id}/attachments`, { workspaceId }),
        apiRequest(`/api/tasks/${task.id}/dependencies`, { workspaceId }),
        apiRequest(`/api/tasks/${task.id}/time-entries`, { workspaceId }),
      ]);
      setComments(commentList);
      setActivity(activityList);
      setSubtasks(subtaskList);
      setAttachments(attachmentList);
      setDependencies(dependencyList || { blockedBy: [], blocking: [] });
      setTimeData(timeList || { totalMinutes: 0, entries: [] });
    } catch (loadError) {
      setError(loadError.message);
    }
  }, [apiRequest, task.id, workspaceId]);

  useEffect(() => { loadDiscussion(); }, [loadDiscussion]);

  const imageAttachments = useMemo(() => attachments.filter(isImageAttachment), [attachments]);
  const fileAttachments = useMemo(() => attachments.filter((attachment) => !isImageAttachment(attachment)), [attachments]);
  // Signature so the blob effect only re-fetches when the image set actually
  // changes — posting a comment reloads `attachments` with identical content.
  const previewSignature = imageAttachments.map((attachment) => `${attachment.id}:${attachment.sizeBytes}`).join('|');
  const imageAttachmentsRef = useRef(imageAttachments);
  imageAttachmentsRef.current = imageAttachments;

  // The download endpoint requires the session cookie AND the X-Workspace-ID
  // header, so a plain <img src> cannot render attachments — fetch each image
  // as a blob and point the tiles/lightbox at object URLs instead.
  // biome-ignore lint/correctness/useExhaustiveDependencies: previewSignature is an intentional trigger — the effect re-runs only when the image set changes; the body reads the list through a ref so unrelated reloads never re-fetch blobs
  useEffect(() => {
    const wanted = imageAttachmentsRef.current;
    let cancelled = false;
    const created = {};
    const load = async () => {
      for (const attachment of wanted) {
        try {
          const response = await fetch(`${apiBase}/api/tasks/${task.id}/attachments/${attachment.id}/download`, {
            credentials: 'include',
            headers: { 'X-Workspace-ID': String(workspaceId) },
          });
          if (!response.ok) continue;
          const blob = await response.blob();
          created[attachment.id] = URL.createObjectURL(blob);
        } catch {
          // Blob unavailable — the tile keeps its placeholder; the file itself
          // is still downloadable from the server.
        }
      }
      if (cancelled) {
        for (const url of Object.values(created)) URL.revokeObjectURL(url);
        return;
      }
      const previous = previewsRef.current;
      previewsRef.current = created;
      for (const url of Object.values(previous)) URL.revokeObjectURL(url);
      setPreviews(created);
    };
    load();
    return () => { cancelled = true; };
  }, [previewSignature, apiBase, task.id, workspaceId]);

  // Release every blob URL when the hub unmounts.
  useEffect(() => () => {
    for (const url of Object.values(previewsRef.current)) URL.revokeObjectURL(url);
    previewsRef.current = {};
  }, []);

  // Lightbox items: images whose blob has loaded, in grid order.
  const lightboxItems = useMemo(
    () => imageAttachments
      .filter((attachment) => Boolean(previews[attachment.id]))
      .map((attachment) => ({ attachment, url: previews[attachment.id] })),
    [imageAttachments, previews],
  );

  // Keep the open lightbox in range when the image set shrinks (deletes).
  useEffect(() => {
    if (lightboxIndex === null) return;
    if (lightboxIndex >= lightboxItems.length) {
      setLightboxIndex(lightboxItems.length ? lightboxItems.length - 1 : null);
    }
  }, [lightboxIndex, lightboxItems.length]);

  // 💬 quick-comment shortcut (U2): scroll the Comments section into view and
  // focus the textarea. preventScroll keeps the focus itself from jumping —
  // the smooth scroll above does the moving. Honors reduced-motion.
  useEffect(() => {
    if (!focusComment) return undefined;
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    commentsSectionRef.current?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
    commentInputRef.current?.focus({ preventScroll: true });
    return undefined;
  }, [focusComment]);

  // Apply a pending caret position (after inserting a mention) once the new
  // draft has re-rendered into the textarea.
  useEffect(() => {
    if (caretRequest === null) return undefined;
    const el = commentInputRef.current;
    if (el) {
      el.focus();
      el.setSelectionRange(caretRequest, caretRequest);
    }
    setCaretRequest(null);
    return undefined;
  }, [caretRequest]);

  const updateField = (name, value) => {
    setFields((current) => ({ ...current, [name]: value }));
    setError('');
  };

  const parseLabels = () => {
    const seen = new Set();
    const labels = [];
    for (const raw of fields.labels.split(',')) {
      const label = raw.trim();
      if (!label) continue;
      const key = label.toLowerCase();
      if (seen.has(key)) continue;
      if (label.length > 32) return null;
      seen.add(key);
      labels.push(label);
      if (labels.length > 10) return null;
    }
    return labels;
  };

  const isDirty =
    fields.title.trim() !== baseline.title
    || fields.description.trim() !== baseline.description
    || fields.status !== baseline.status
    || fields.priority !== baseline.priority
    || fields.issueType !== baseline.issueType
    || fields.assigneeId !== baseline.assigneeId
    || fields.sprintId !== baseline.sprintId
    || fields.dueDate !== baseline.dueDate
    || labelKey(fields.labels) !== baseline.labels;

  const validateFields = () => {
    if (!fields.title.trim()) return 'Title is required.';
    if (!statusOptions.includes(fields.status)) return 'Please select a valid status.';
    if (!priorityOptions.includes(fields.priority)) return 'Please select a valid priority.';
    if (!issueTypeOptions.includes(fields.issueType)) return 'Please select a valid issue type.';
    if (!isValidDueDate(fields.dueDate)) return 'Due date must be in YYYY-MM-DD format.';
    if (!parseLabels()) return 'Labels must be unique, 32 characters or fewer, and at most 10 per task.';
    return '';
  };

  // Saves through App's updateTask (PUT /api/tasks/{id}); explicit nulls clear
  // dueDate/assigneeId/sprintId per the Phase-1 serde nullable fix. parentTaskId
  // rides along unchanged from the task snapshot — the hub does not edit it.
  const saveChanges = async () => {
    if (!onTaskUpdate || saving) return;
    const message = validateFields();
    if (message) {
      setError(message);
      return;
    }
    setSaving(true);
    const saved = await onTaskUpdate({
      ...task,
      title: fields.title.trim(),
      description: fields.description.trim(),
      status: fields.status,
      priority: fields.priority,
      issueType: fields.issueType,
      dueDate: fields.dueDate || null,
      assigneeId: fields.assigneeId ? Number(fields.assigneeId) : null,
      sprintId: fields.sprintId ? Number(fields.sprintId) : null,
      labels: parseLabels() || [],
    });
    setSaving(false);
    // updateTask surfaces server errors as a toast and returns false; keep the
    // draft intact so the user can retry without retyping.
    if (saved === false) return;
    const labels = parseLabels() || [];
    const normalized = { ...fields, title: fields.title.trim(), description: fields.description.trim(), labels: labels.join(', ') };
    setFields(normalized);
    setBaseline(deriveBaseline(normalized));
    setError('');
    setSavedFlash(true);
    window.setTimeout(() => setSavedFlash(false), 2200);
    await loadDiscussion();
  };

  // @mention autocomplete: detect "@query" at the caret, rank workspace
  // members whose name/email tokens match (same variants the backend
  // notification matcher uses), and expose them in a dropdown.
  const syncMention = (value, caret) => {
    const match = /@([A-Za-z0-9._+-]*)$/.exec(value.slice(0, caret));
    if (!match) {
      setMention(null);
      return;
    }
    const candidates = mentionCandidates(members, match[1]);
    if (!candidates.length) {
      setMention(null);
      return;
    }
    setMention({ query: match[1], from: caret - match[0].length, to: caret, index: 0, candidates });
  };

  const handleCommentChange = (event) => {
    const value = event.target.value;
    setDraft(value);
    setError('');
    syncMention(value, event.target.selectionStart ?? value.length);
  };

  const insertMention = (entry) => {
    if (!mention) return;
    const insert = `@${entry.token} `;
    setDraft(draft.slice(0, mention.from) + insert + draft.slice(mention.to));
    setMention(null);
    setCaretRequest(mention.from + insert.length);
  };

  const handleCommentKeyDown = (event) => {
    if (!mention) return;
    const count = mention.candidates.length;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setMention((current) => ({ ...current, index: (current.index + 1) % count }));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setMention((current) => ({ ...current, index: (current.index - 1 + count) % count }));
    } else if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault();
      insertMention(mention.candidates[mention.index]);
    } else if (event.key === 'Escape') {
      // Close the dropdown only — stopPropagation keeps the event from the
      // document-level listener in ModalBackdrop, so the hub stays open.
      event.stopPropagation();
      setMention(null);
    }
  };

  const submitComment = async (event) => {
    event.preventDefault();
    const body = draft.trim();
    if (!body) {
      setError('Comment cannot be empty.');
      return;
    }
    setSubmitting(true);
    try {
      await apiRequest(`/api/tasks/${task.id}/comments`, {
        method: 'POST',
        workspaceId,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ body }),
      });
      setDraft('');
      setMention(null);
      setPreviewing(false);
      setError('');
      await loadDiscussion();
    } catch (commentError) {
      setError(commentError.message);
    } finally {
      setSubmitting(false);
    }
  };

  const submitSubtask = async (event) => {
    event.preventDefault();
    const title = subtaskDraft.trim();
    if (!title) {
      setError('Subtask title cannot be empty.');
      return;
    }
    setSubmittingSubtask(true);
    try {
      await apiRequest('/api/tasks', {
        method: 'POST',
        workspaceId,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, parentTaskId: task.id }),
      });
      setSubtaskDraft('');
      setError('');
      await loadDiscussion();
    } catch (subtaskError) {
      setError(subtaskError.message);
    } finally {
      setSubmittingSubtask(false);
    }
  };

  // Sequential so a large drop does not stampede the request body limits; one
  // failing file does not block the rest — the last error surfaces once.
  const uploadFiles = async (fileList) => {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length) return;
    setUploadingAttachment(true);
    let lastError = '';
    for (const file of files) {
      try {
        // No Content-Type header: fetch sets the multipart boundary itself.
        const formData = new FormData();
        formData.append('file', file);
        await apiRequest(`/api/tasks/${task.id}/attachments`, {
          method: 'POST',
          workspaceId,
          body: formData,
        });
      } catch (uploadError) {
        lastError = uploadError.message;
      }
    }
    setUploadingAttachment(false);
    setError(lastError);
    await loadDiscussion();
  };

  const submitAttachment = async (event) => {
    event.preventDefault();
    const input = attachmentInput.current;
    const files = input?.files;
    if (!files?.length) {
      setError('Choose a file to attach.');
      return;
    }
    await uploadFiles(files);
    if (input) input.value = '';
  };

  // Drag-and-drop upload zone: a depth counter keeps the highlight stable while
  // the pointer crosses child elements (dragenter/dragleave fire per child).
  const handleDragEnter = (event) => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragActive(true);
  };

  const handleDragLeave = () => {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragActive(false);
  };

  const handleDrop = (event) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragActive(false);
    uploadFiles(event.dataTransfer?.files);
  };

  const downloadAttachment = async (attachment) => {
    try {
      let response;
      try {
        response = await fetch(`${apiBase}/api/tasks/${task.id}/attachments/${attachment.id}/download`, {
          credentials: 'include',
          headers: { 'X-Workspace-ID': String(workspaceId) },
        });
      } catch (error) {
        throw friendlyFetchError(error, apiBase);
      }
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || `Download failed (${response.status})`);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = attachment.originalFilename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (downloadError) {
      setError(downloadError.message);
    }
  };

  const deleteAttachment = async (attachment) => {
    try {
      await apiRequest(`/api/tasks/${task.id}/attachments/${attachment.id}`, {
        method: 'DELETE',
        workspaceId,
      });
      setError('');
      await loadDiscussion();
    } catch (deleteError) {
      setError(deleteError.message);
    }
  };

  // --- Phase 12: task dependencies -------------------------------------
  // Candidate blockers for the add row: same search surface as the command
  // palette, minus the open task and anything already linked in either
  // direction. Mirrors CommandPalette's taskMatchesSearch (not exported).
  const depCandidates = useMemo(() => {
    const search = depQuery.trim().toLowerCase();
    if (!search) return [];
    const linked = new Set([...dependencies.blockedBy, ...dependencies.blocking].map((dep) => dep.taskId));
    return tasks
      .filter((candidate) => candidate.id !== task.id && !linked.has(candidate.id)
        && [candidate.title, candidate.description, candidate.status, candidate.assigneeName, candidate.issueType, candidate.labels, candidate.priority]
          .some((value) => String(value || '').toLowerCase().includes(search)))
      .slice(0, 8);
  }, [tasks, depQuery, dependencies, task.id]);

  const addDependency = async (blocker) => {
    if (!blocker || addingDependency) return;
    setAddingDependency(true);
    try {
      await apiRequest(`/api/tasks/${task.id}/dependencies`, {
        method: 'POST',
        workspaceId,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ blockerTaskId: blocker.id }),
      });
      setDepQuery('');
      setDepPickerOpen(false);
      setDepPickerIndex(0);
      setError('');
      await loadDiscussion();
    } catch (depError) {
      setError(depError.message);
    } finally {
      setAddingDependency(false);
    }
  };

  const removeDependency = async (dep) => {
    try {
      await apiRequest(`/api/tasks/${task.id}/dependencies/${dep.id}`, {
        method: 'DELETE',
        workspaceId,
      });
      setError('');
      await loadDiscussion();
    } catch (deleteError) {
      setError(deleteError.message);
    }
  };

  // Phase 13: log-time form. Mirrors the backend's validation (1–1440 minutes,
  // no future dates) client-side so the common mistakes surface before a round
  // trip; the API remains the source of truth.
  const submitTimeEntry = async (event) => {
    event.preventDefault();
    if (submittingTime) return;
    const minutes = Number(timeMinutes);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
      setError('Minutes must be between 1 and 1440 (one full day).');
      return;
    }
    setSubmittingTime(true);
    try {
      await apiRequest(`/api/tasks/${task.id}/time-entries`, {
        method: 'POST',
        workspaceId,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minutes, entryDate: timeDate || null, note: timeNote.trim() || null }),
      });
      setTimeMinutes('');
      setTimeNote('');
      setTimeDate(new Date().toISOString().slice(0, 10));
      setError('');
      await loadDiscussion();
    } catch (timeError) {
      setError(timeError.message);
    } finally {
      setSubmittingTime(false);
    }
  };

  const deleteTimeEntry = async (entry) => {
    if (deletingTimeId) return;
    setDeletingTimeId(entry.id);
    try {
      await apiRequest(`/api/time-entries/${entry.id}`, {
        method: 'DELETE',
        workspaceId,
      });
      setError('');
      await loadDiscussion();
    } catch (deleteError) {
      setError(deleteError.message);
    } finally {
      setDeletingTimeId(null);
    }
  };

  const handleDepQueryChange = (event) => {
    setDepQuery(event.target.value);
    setDepPickerIndex(0);
    setDepPickerOpen(true);
  };

  const handleDepKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      setDepPickerOpen(false);
      return;
    }
    if (!depPickerOpen || !depCandidates.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setDepPickerIndex((current) => (current + 1) % depCandidates.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setDepPickerIndex((current) => (current - 1 + depCandidates.length) % depCandidates.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      addDependency(depCandidates[depPickerIndex]);
    }
  };

  const lightboxCurrent = lightboxIndex !== null ? lightboxItems[lightboxIndex] : null;

  return (
    // preventDefault on dragover/drop stops the browser from navigating away
    // when a file is dropped somewhere outside the upload zone.
    <div className="task-details-modal task-hub" data-testid="task-details-modal" role="dialog" aria-label={`Task hub for ${fields.title || task.title || 'task'}`} onDragOver={(event) => event.preventDefault()} onDrop={(event) => event.preventDefault()}>
      <div className="task-details-header">
        <div className="task-details-badges">
          <span className={`issue-badge issue-${issueTypeClass(fields.issueType)}`}>{fields.issueType || 'Task'}</span>
          <span className={`priority-badge priority-${priorityClass(fields.priority)}`}><span>{fields.priority || 'Medium'}</span></span>
        </div>
        <button type="button" className="icon-button" aria-label="Close task hub" data-testid="task-details-close" onClick={onClose}>×</button>
      </div>

      <div className="task-hub-fields" data-testid="task-hub-fields">
        <input className="task-hub-title" data-testid="task-hub-title" aria-label="Task title" placeholder="Task title" value={fields.title} onChange={(event) => updateField('title', event.target.value)} />
        <textarea className="task-hub-description" data-testid="task-hub-description" aria-label="Task description" placeholder="Add a description…" maxLength={10000} value={fields.description} onChange={(event) => updateField('description', event.target.value)} />
        <div className="task-hub-grid">
          <label>Status
            <select data-testid="task-hub-status" aria-label="Status" value={fields.status} onChange={(event) => updateField('status', event.target.value)}>
              {statusOptions.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
          <label>Priority
            <select data-testid="task-hub-priority" aria-label="Priority" value={fields.priority} onChange={(event) => updateField('priority', event.target.value)}>
              {priorityOptions.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
          <label>Issue type
            <select data-testid="task-hub-issue-type" aria-label="Issue type" value={fields.issueType} onChange={(event) => updateField('issueType', event.target.value)}>
              {issueTypeOptions.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
          <label>Assignee
            <select data-testid="task-hub-assignee" aria-label="Assignee" value={fields.assigneeId} onChange={(event) => updateField('assigneeId', event.target.value)}>
              <option value="">Unassigned</option>
              {members.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}
            </select>
          </label>
          <label>Sprint
            <select data-testid="task-hub-sprint" aria-label="Sprint" value={fields.sprintId} onChange={(event) => updateField('sprintId', event.target.value)}>
              <option value="">No sprint</option>
              {sprints.map((sprint) => <option key={sprint.id} value={sprint.id}>{sprint.name}</option>)}
            </select>
          </label>
          <label>Due date
            <input type="date" data-testid="task-hub-due-date" aria-label="Due date" value={fields.dueDate} onChange={(event) => updateField('dueDate', event.target.value)} />
          </label>
        </div>
        <label className="task-hub-labels">Labels
          <input type="text" data-testid="task-hub-labels" aria-label="Labels (comma separated)" placeholder="Labels (comma separated)" value={fields.labels} onChange={(event) => updateField('labels', event.target.value)} />
        </label>
        <div className="task-hub-actions">
          <button type="button" className="task-hub-save" data-testid="task-hub-save" disabled={!isDirty || saving} onClick={saveChanges}>{saving ? 'Saving…' : 'Save changes'}</button>
          {savedFlash && <span className="task-hub-saved" role="status" data-testid="task-hub-saved">✓ Saved</span>}
        </div>
      </div>

      <section className="task-details-section">
        <h3>Subtasks</h3>
        <ul className="subtask-list" data-testid="task-subtask-list">
          {subtasks.length ? subtasks.map((subtask) => (
            <li key={subtask.id} className={subtask.status === 'Done Complete' ? 'is-done' : ''} data-testid="task-subtask-item">
              <span className="subtask-status" aria-hidden="true">{subtask.status === 'Done Complete' ? '✓' : '○'}</span>
              <span className="subtask-title">{subtask.title}</span>
              <span className="comment-meta">{subtask.status}</span>
            </li>
          )) : <li className="task-details-empty">No subtasks yet.</li>}
        </ul>
        <form className="subtask-form" data-testid="task-subtask-form" onSubmit={submitSubtask}>
          <input data-testid="task-subtask-input" aria-label="New subtask title" placeholder="Add a subtask…" maxLength={200} value={subtaskDraft} onChange={(event) => { setSubtaskDraft(event.target.value); setError(''); }} />
          <button type="submit" data-testid="task-subtask-submit" disabled={submittingSubtask || !subtaskDraft.trim()}>{submittingSubtask ? 'Adding…' : 'Add subtask'}</button>
        </form>
      </section>
      <section className="task-details-section" data-testid="task-dependencies-section">
        <h3>Dependencies</h3>
        <div className="dependency-groups">
          <div className="dependency-group">
            <h4>Blocked by</h4>
            <ul className="dependency-list" data-testid="task-dependency-blocked-by-list">
              {dependencies.blockedBy.length ? dependencies.blockedBy.map((dep) => (
                <li key={dep.id} className={`dependency-item${dep.done ? ' is-done' : ''}`} data-testid="task-dependency-item">
                  <span className={`dependency-status${dep.done ? ' is-done' : ''}`}>{dep.done ? '✓ Done' : dep.status}</span>
                  <span className="dependency-title">{dep.title}</span>
                  {dep.assigneeName && <span className="comment-meta">{dep.assigneeName}</span>}
                  <button type="button" className="icon-button dependency-remove" aria-label={`Remove dependency on ${dep.title}`} data-testid="task-dependency-remove" onClick={() => removeDependency(dep)}>×</button>
                </li>
              )) : <li className="task-details-empty">Nothing blocks this task.</li>}
            </ul>
          </div>
          <div className="dependency-group">
            <h4>Blocking</h4>
            <ul className="dependency-list" data-testid="task-dependency-blocking-list">
              {dependencies.blocking.length ? dependencies.blocking.map((dep) => (
                <li key={dep.id} className={`dependency-item${dep.done ? ' is-done' : ''}`} data-testid="task-dependency-item">
                  <span className={`dependency-status${dep.done ? ' is-done' : ''}`}>{dep.done ? '✓ Done' : dep.status}</span>
                  <span className="dependency-title">{dep.title}</span>
                  {dep.assigneeName && <span className="comment-meta">{dep.assigneeName}</span>}
                  <button type="button" className="icon-button dependency-remove" aria-label={`Remove dependency on ${dep.title}`} data-testid="task-dependency-remove" onClick={() => removeDependency(dep)}>×</button>
                </li>
              )) : <li className="task-details-empty">This task blocks nothing.</li>}
            </ul>
          </div>
        </div>
        <div className="dependency-add">
          <input
            type="text"
            data-testid="task-dependency-search"
            aria-label="Search tasks to add as a blocker"
            placeholder="Blocked by… search for a task"
            value={depQuery}
            disabled={addingDependency}
            onChange={handleDepQueryChange}
            onKeyDown={handleDepKeyDown}
            onFocus={() => setDepPickerOpen(true)}
            onBlur={() => setDepPickerOpen(false)}
          />
          {depPickerOpen && depCandidates.length > 0 && (
            // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: listbox semantics for screen readers; keyboard interaction lives in the search input's keydown handler (arrows/Enter/Escape keep focus there), so the picker itself is not a tab stop
            <ul className="dependency-picker" role="listbox" data-testid="task-dependency-picker">
              {depCandidates.map((candidate, index) => (
                // biome-ignore lint/a11y/useFocusableInteractive: options are driven by the search input's keydown handler, not by focus; mouse/touch selection uses onPointerDown below
                <li
                  key={candidate.id}
                  // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: option semantics pair with the listbox above; activation is pointer-based with keyboard parity via the input
                  role="option"
                  aria-selected={index === depPickerIndex}
                  data-testid="task-dependency-candidate"
                  className={index === depPickerIndex ? 'is-active' : ''}
                  // preventDefault keeps focus (and the open picker) alive so the
                  // click lands; onBlur alone would close before it fires.
                  onPointerDown={(event) => { event.preventDefault(); addDependency(candidate); }}
                >
                  <span className="dependency-title">{candidate.title}</span>
                  <span className="comment-meta">{candidate.status}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
      <section className="task-details-section" data-testid="task-time-section">
        <h3>Time</h3>
        {timeData.totalMinutes > 0 && (
          <p className="time-total" data-testid="task-time-total"><span aria-hidden="true">⏱</span> {formatDuration(timeData.totalMinutes)} logged</p>
        )}
        <ul className="time-entry-list" data-testid="task-time-entry-list">
          {timeData.entries.length ? timeData.entries.map((entry) => (
            <li key={entry.id} className="time-entry-item" data-testid="task-time-entry-item">
              <span className="time-entry-date">{entry.entryDate}</span>
              <span className="time-entry-minutes" data-testid={`task-time-entry-minutes-${entry.id}`}>{formatDuration(entry.minutes)}</span>
              <PersonButton id={entry.userId} name={entry.userName} avatarUrl={entry.userAvatarUrl} label={entry.userName} labelClass="time-entry-author" testId={`task-time-entry-author-${entry.id}`} onViewProfile={onViewProfile} />
              {entry.note ? <span className="time-entry-note">{entry.note}</span> : null}
              {entry.userId === currentUserId || canManageWorkspace ? (
                <button type="button" className="icon-button time-entry-delete" aria-label={`Delete time entry: ${formatDuration(entry.minutes)} on ${entry.entryDate}`} data-testid={`task-time-entry-delete-${entry.id}`} disabled={deletingTimeId === entry.id} onClick={() => deleteTimeEntry(entry)}>×</button>
              ) : null}
            </li>
          )) : <li className="task-details-empty">No time logged yet.</li>}
        </ul>
        <form className="time-entry-form" data-testid="task-time-form" onSubmit={submitTimeEntry}>
          <input type="date" className="time-entry-date-input" data-testid="task-time-date" aria-label="Entry date" value={timeDate} max={new Date().toISOString().slice(0, 10)} onChange={(event) => { setTimeDate(event.target.value); setError(''); }} />
          <input type="number" className="time-entry-minutes-input" data-testid="task-time-minutes" aria-label="Minutes logged" placeholder="Minutes" min={1} max={1440} step={5} value={timeMinutes} onChange={(event) => { setTimeMinutes(event.target.value); setError(''); }} />
          <input type="text" className="time-entry-note-input" data-testid="task-time-note" aria-label="Note (optional)" placeholder="Note (optional)" maxLength={500} value={timeNote} onChange={(event) => { setTimeNote(event.target.value); setError(''); }} />
          <button type="submit" data-testid="task-time-submit" disabled={submittingTime || !timeMinutes.trim()}>{submittingTime ? 'Logging…' : 'Log time'}</button>
        </form>
      </section>
      <section className="task-details-section">
        <h3>Attachments</h3>
        {!imageAttachments.length && !fileAttachments.length ? (
          <ul className="attachment-list" data-testid="task-attachment-list">
            <li className="task-details-empty">No attachments yet.</li>
          </ul>
        ) : (
          <>
            {imageAttachments.length > 0 && (
              <div className="attachment-preview-grid" data-testid="attachment-preview-grid">
                {imageAttachments.map((attachment) => {
                  const url = previews[attachment.id];
                  return (
                    <button
                      key={attachment.id}
                      type="button"
                      className="attachment-preview-tile"
                      data-testid={`attachment-preview-${attachment.id}`}
                      aria-label={`Preview ${attachment.originalFilename}`}
                      disabled={!url}
                      onClick={() => setLightboxIndex(lightboxItems.findIndex((item) => item.attachment.id === attachment.id))}
                    >
                      {url ? <img src={url} alt="" /> : <span className="attachment-preview-loading">Loading…</span>}
                      <span className="attachment-preview-caption">{attachment.originalFilename}</span>
                    </button>
                  );
                })}
              </div>
            )}
            {fileAttachments.length > 0 && (
              <ul className="attachment-list" data-testid="task-attachment-list">
                {fileAttachments.map((attachment) => (
                  <li key={attachment.id} className="attachment-item" data-testid="task-attachment-item">
                    <button type="button" className="attachment-name" data-testid={`task-attachment-download-${attachment.id}`} onClick={() => downloadAttachment(attachment)}>{attachment.originalFilename}</button>
                    <span className="comment-meta">{formatBytes(attachment.sizeBytes)} · {attachment.uploaderName} · {formatTimestamp(attachment.createdAt)}</span>
                    {attachment.uploaderId === currentUserId || canManageWorkspace ? (
                      <button type="button" className="icon-button attachment-delete" aria-label={`Delete attachment ${attachment.originalFilename}`} data-testid={`task-attachment-delete-${attachment.id}`} onClick={() => deleteAttachment(attachment)}>×</button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: drag-and-drop is a pointer convenience; the file input + Attach button right inside the zone provide the keyboard-accessible path */}
        <div
          className={`attachment-dropzone${dragActive ? ' is-dragging' : ''}`}
          data-testid="attachment-dropzone"
          onDragEnter={handleDragEnter}
          onDragOver={(event) => event.preventDefault()}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <form className="attachment-form" data-testid="task-attachment-form" onSubmit={submitAttachment}>
            <input ref={attachmentInput} type="file" multiple data-testid="task-attachment-input" aria-label="Attachment file" />
            <button type="submit" data-testid="task-attachment-submit" disabled={uploadingAttachment}>{uploadingAttachment ? 'Uploading…' : 'Attach file'}</button>
          </form>
          <p className="attachment-drop-hint">{dragActive ? 'Drop to upload' : 'or drag & drop files here'}</p>
        </div>
      </section>
      <section className="task-details-section" ref={commentsSectionRef}>
        <h3>Comments</h3>
        <ul className="comment-list" data-testid="task-comment-list">
          {comments.length ? comments.map((comment) => (
            <li key={comment.id} data-testid="task-comment">
              <PersonButton id={comment.authorId} name={comment.authorName} avatarUrl={comment.authorAvatarUrl} avatarClass="comment-avatar" labelClass="comment-author" label={comment.authorName} onViewProfile={onViewProfile} testId="comment-author-button" />
              <span className="comment-meta">{formatTimestamp(comment.createdAt)}</span>
              <p className="comment-body" data-testid="task-comment-body">{renderCommentBody(comment.body, { members, onViewProfile })}</p>
            </li>
          )) : <li className="task-details-empty">No comments yet.</li>}
        </ul>
        <form className="comment-form" data-testid="task-comment-form" onSubmit={submitComment}>
          <div className="comment-form-head">
            <span className="comment-hint">Supports **bold**, `code`, [links](https://…), and @mentions.</span>
            <button type="button" className="comment-preview-toggle" data-testid="task-comment-preview-toggle" aria-pressed={previewing} onClick={() => { setPreviewing((current) => !current); setMention(null); }}>
              {previewing ? 'Write' : 'Preview'}
            </button>
          </div>
          {previewing ? (
            <div className="comment-preview comment-body" data-testid="task-comment-preview">
              {draft.trim()
                ? renderCommentBody(draft, { members, onViewProfile })
                : <span className="task-details-empty">Nothing to preview yet.</span>}
            </div>
          ) : (
            <div className="comment-input-wrap">
              <textarea ref={commentInputRef} data-testid="task-comment-input" aria-label="Write a comment" placeholder="Write a comment… Use @ to mention a teammate." maxLength={5000} value={draft} onChange={handleCommentChange} onKeyDown={handleCommentKeyDown} onBlur={() => setMention(null)} />
              {mention && (
                // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: listbox semantics for screen readers; keyboard interaction lives in the textarea's keydown handler (arrows/Enter/Tab/Escape keep focus there), so the menu itself is not a tab stop
                <ul className="mention-menu" id="mention-menu" role="listbox" aria-label="Mention suggestions" data-testid="mention-menu">
                  {mention.candidates.map((entry, index) => (
                    // biome-ignore lint/a11y/useFocusableInteractive: options are driven by the textarea keydown handler, not by focus; mouse/touch selection uses onPointerDown below
                    // biome-ignore lint/a11y/noNoninteractiveElementToInteractiveRole: option semantics pair with the listbox above; activation is pointer-based with keyboard parity via the textarea
                    <li key={entry.member.id} role="option" aria-selected={index === mention.index} className={`mention-option${index === mention.index ? ' is-active' : ''}`} data-testid="mention-option" onPointerDown={(event) => { event.preventDefault(); insertMention(entry); }}>
                      <Avatar name={entry.member.name} src={entry.member.avatarUrl || null} className="comment-avatar" />
                      <span className="mention-option-name">{entry.member.name}</span>
                      <span className="mention-option-token">@{entry.token}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <button type="submit" data-testid="task-comment-submit" disabled={submitting || !draft.trim()}>{submitting ? 'Posting…' : 'Post comment'}</button>
        </form>
      </section>
      <section className="task-details-section">
        <h3>Activity</h3>
        <ul className="activity-list" data-testid="task-activity-list">
          {activity.length ? activity.map((entry) => (
            <li key={entry.id} className="activity-entry">
              <PersonButton id={entry.actorId} name={entry.actorName} avatarUrl={entry.actorAvatarUrl} avatarClass="activity-avatar" label={entry.actorName || 'Someone'} onViewProfile={onViewProfile} testId="activity-actor-button" />
              <span>{activitySentence(entry)}</span>
              {entry.detail ? <span className="activity-detail">{entry.detail}</span> : null}
              <span className="comment-meta">{formatTimestamp(entry.createdAt)}</span>
            </li>
          )) : <li className="task-details-empty">No activity yet.</li>}
        </ul>
      </section>
      {error && <p role="alert" className="task-details-error">{error}</p>}
      {lightboxCurrent && (
        <AttachmentLightbox
          items={lightboxItems}
          index={lightboxIndex}
          onIndexChange={setLightboxIndex}
          onClose={() => setLightboxIndex(null)}
          onDownload={downloadAttachment}
          onDelete={deleteAttachment}
          canDelete={lightboxCurrent.attachment.uploaderId === currentUserId || canManageWorkspace}
          meta={`${formatBytes(lightboxCurrent.attachment.sizeBytes)} · ${lightboxCurrent.attachment.uploaderName} · ${formatTimestamp(lightboxCurrent.attachment.createdAt)}`}
          error={error}
        />
      )}
    </div>
  );
};

export default TaskDetailsModal;