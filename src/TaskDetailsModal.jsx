import { useCallback, useEffect, useRef, useState } from 'react';
import { friendlyFetchError } from './requestError';

const issueTypeClass = (issueType) => String(issueType || 'task').toLowerCase().replace(/\s+/g, '-');
const priorityClass = (priority) => String(priority || 'medium').toLowerCase().replace(/\s+/g, '-');
const taskLabels = (task) => String(task.labels || '').split(',').map((label) => label.trim()).filter(Boolean);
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
const activitySentence = (entry) => {
  if (entry.action === 'created') return 'created this task';
  if (entry.action === 'commented') return 'added a comment';
  return 'updated this task';
};

const TaskDetailsModal = ({ task, workspaceId, apiRequest, apiBase, currentUserId, canManageWorkspace, onClose }) => {
  const [comments, setComments] = useState([]);
  const [activity, setActivity] = useState([]);
  const [subtasks, setSubtasks] = useState([]);
  const [attachments, setAttachments] = useState([]);
  const [draft, setDraft] = useState('');
  const [subtaskDraft, setSubtaskDraft] = useState('');
  const [submittingSubtask, setSubmittingSubtask] = useState(false);
  const [uploadingAttachment, setUploadingAttachment] = useState(false);
  const attachmentInput = useRef(null);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadDiscussion = useCallback(async () => {
    try {
      const [commentList, activityList, subtaskList, attachmentList] = await Promise.all([
        apiRequest(`/api/tasks/${task.id}/comments`, { workspaceId }),
        apiRequest(`/api/tasks/${task.id}/activity`, { workspaceId }),
        apiRequest(`/api/tasks/${task.id}/subtasks`, { workspaceId }),
        apiRequest(`/api/tasks/${task.id}/attachments`, { workspaceId }),
      ]);
      setComments(commentList);
      setActivity(activityList);
      setSubtasks(subtaskList);
      setAttachments(attachmentList);
    } catch (loadError) {
      setError(loadError.message);
    }
  }, [apiRequest, task.id, workspaceId]);

  useEffect(() => { loadDiscussion(); }, [loadDiscussion]);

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

  const submitAttachment = async (event) => {
    event.preventDefault();
    const input = attachmentInput.current;
    const file = input?.files?.[0];
    if (!file) {
      setError('Choose a file to attach.');
      return;
    }
    setUploadingAttachment(true);
    try {
      // No Content-Type header: fetch sets the multipart boundary itself.
      const formData = new FormData();
      formData.append('file', file);
      await apiRequest(`/api/tasks/${task.id}/attachments`, {
        method: 'POST',
        workspaceId,
        body: formData,
      });
      input.value = '';
      setError('');
      await loadDiscussion();
    } catch (uploadError) {
      setError(uploadError.message);
    } finally {
      setUploadingAttachment(false);
    }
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

  const labels = taskLabels(task);

  return (
    <div className="task-details-modal" data-testid="task-details-modal" role="dialog" aria-label={`Details for ${task.title || 'task'}`}>
      <div className="task-details-header">
        <div className="task-details-heading">
          <div className="task-details-badges">
            <span className={`issue-badge issue-${issueTypeClass(task.issueType)}`}>{task.issueType || 'Task'}</span>
            <span className={`priority-badge priority-${priorityClass(task.priority)}`}><span>{task.priority || 'Medium'}</span></span>
          </div>
          <h2 data-testid="task-details-title">{task.title || 'Untitled task'}</h2>
        </div>
        <button type="button" className="icon-button" aria-label="Close task details" data-testid="task-details-close" onClick={onClose}>×</button>
      </div>
      {task.description ? <p className="task-details-description" data-testid="task-details-description">{task.description}</p> : null}
      {labels.length > 0 && (
        <div className="task-labels" data-testid="task-details-labels">
          {labels.map((label) => <span key={label} className="task-label">{label}</span>)}
        </div>
      )}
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
      <section className="task-details-section">
        <h3>Attachments</h3>
        <ul className="attachment-list" data-testid="task-attachment-list">
          {attachments.length ? attachments.map((attachment) => (
            <li key={attachment.id} className="attachment-item" data-testid="task-attachment-item">
              <button type="button" className="attachment-name" data-testid={`task-attachment-download-${attachment.id}`} onClick={() => downloadAttachment(attachment)}>{attachment.originalFilename}</button>
              <span className="comment-meta">{formatBytes(attachment.sizeBytes)} · {attachment.uploaderName} · {formatTimestamp(attachment.createdAt)}</span>
              {attachment.uploaderId === currentUserId || canManageWorkspace ? (
                <button type="button" className="icon-button attachment-delete" aria-label={`Delete attachment ${attachment.originalFilename}`} data-testid={`task-attachment-delete-${attachment.id}`} onClick={() => deleteAttachment(attachment)}>×</button>
              ) : null}
            </li>
          )) : <li className="task-details-empty">No attachments yet.</li>}
        </ul>
        <form className="attachment-form" data-testid="task-attachment-form" onSubmit={submitAttachment}>
          <input ref={attachmentInput} type="file" data-testid="task-attachment-input" aria-label="Attachment file" />
          <button type="submit" data-testid="task-attachment-submit" disabled={uploadingAttachment}>{uploadingAttachment ? 'Uploading…' : 'Attach file'}</button>
        </form>
      </section>
      <section className="task-details-section">
        <h3>Comments</h3>
        <ul className="comment-list" data-testid="task-comment-list">
          {comments.length ? comments.map((comment) => (
            <li key={comment.id} data-testid="task-comment">
              <span className="comment-author">{comment.authorName}</span>
              <span className="comment-meta">{formatTimestamp(comment.createdAt)}</span>
              <p>{comment.body}</p>
            </li>
          )) : <li className="task-details-empty">No comments yet.</li>}
        </ul>
        <form className="comment-form" data-testid="task-comment-form" onSubmit={submitComment}>
          <textarea data-testid="task-comment-input" aria-label="Write a comment" placeholder="Write a comment…" maxLength={5000} value={draft} onChange={(event) => { setDraft(event.target.value); setError(''); }} />
          <button type="submit" data-testid="task-comment-submit" disabled={submitting || !draft.trim()}>{submitting ? 'Posting…' : 'Post comment'}</button>
        </form>
      </section>
      <section className="task-details-section">
        <h3>Activity</h3>
        <ul className="activity-list" data-testid="task-activity-list">
          {activity.length ? activity.map((entry) => (
            <li key={entry.id} className="activity-entry">
              <strong>{entry.actorName || 'Someone'}</strong>
              <span>{activitySentence(entry)}</span>
              {entry.detail ? <span className="activity-detail">{entry.detail}</span> : null}
              <span className="comment-meta">{formatTimestamp(entry.createdAt)}</span>
            </li>
          )) : <li className="task-details-empty">No activity yet.</li>}
        </ul>
      </section>
      {error && <p role="alert" className="task-details-error">{error}</p>}
    </div>
  );
};

export default TaskDetailsModal;