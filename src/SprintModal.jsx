import { useState } from 'react';
import BurndownChart from './BurndownChart';

const STATUS_OPTIONS = ['planning', 'active', 'completed'];

const statusLabel = (status) => (status === 'active' ? 'Active' : status === 'completed' ? 'Completed' : 'Planning');

const dateRange = (sprint) => {
  const parts = [sprint.startsOn, sprint.endsOn].filter(Boolean);
  return parts.length === 2 ? `${parts[0]} → ${parts[1]}` : parts.length === 1 ? `From ${parts[0]}` : 'No dates set';
};

const SprintModal = ({ sprints, workspaceId, apiRequest, onSprintsChanged, onClose }) => {
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [startsOn, setStartsOn] = useState('');
  const [endsOn, setEndsOn] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [selectedId, setSelectedId] = useState(() => {
    const active = sprints.find((sprint) => sprint.status === 'active');
    return String((active || sprints[0])?.id || '');
  });

  const selectedSprint = sprints.find((sprint) => String(sprint.id) === selectedId) || null;

  const createSprint = async (event) => {
    event.preventDefault();
    if (!name.trim()) { setError('Sprint name is required.'); return; }
    setSubmitting(true);
    setError('');
    try {
      const created = await apiRequest('/api/sprints', {
        workspaceId,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          goal: goal.trim(),
          startsOn: startsOn || null,
          endsOn: endsOn || null,
        }),
      });
      await onSprintsChanged();
      setSelectedId(String(created.id));
      setName('');
      setGoal('');
      setStartsOn('');
      setEndsOn('');
    } catch (err) {
      setError(err.message || 'Could not create the sprint.');
    } finally {
      setSubmitting(false);
    }
  };

  const changeStatus = async (sprint, status) => {
    setError('');
    try {
      await apiRequest(`/api/sprints/${sprint.id}`, {
        workspaceId,
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      await onSprintsChanged();
    } catch (err) {
      setError(err.message || 'Could not update the sprint.');
    }
  };

  const deleteSprint = async (sprint) => {
    if (!window.confirm(`Delete ${sprint.name}? Its tasks stay in the workspace without a sprint.`)) return;
    setError('');
    try {
      await apiRequest(`/api/sprints/${sprint.id}`, { workspaceId, method: 'DELETE' });
      if (String(sprint.id) === selectedId) setSelectedId('');
      await onSprintsChanged();
    } catch (err) {
      setError(err.message || 'Could not delete the sprint.');
    }
  };

  return (
    <section className="task-form-modal sprint-modal" data-testid="sprint-modal" role="dialog" aria-label="Sprints">
      <h2>Sprints</h2>
      <form className="sprint-create-form" data-testid="sprint-create-form" onSubmit={createSprint}>
        <label>
          <span className="sr-only">Sprint name</span>
          <input data-testid="sprint-name-input" type="text" maxLength="80" placeholder="Sprint name" aria-label="Sprint name" value={name} onChange={(event) => setName(event.target.value)} />
        </label>
        <label>
          <span className="sr-only">Sprint goal</span>
          <input data-testid="sprint-goal-input" type="text" maxLength="2000" placeholder="Sprint goal (optional)" aria-label="Sprint goal" value={goal} onChange={(event) => setGoal(event.target.value)} />
        </label>
        <div className="sprint-date-row">
          <label>
            <span className="sr-only">Start date</span>
            <input data-testid="sprint-start-input" type="date" aria-label="Start date" value={startsOn} onChange={(event) => setStartsOn(event.target.value)} />
          </label>
          <label>
            <span className="sr-only">End date</span>
            <input data-testid="sprint-end-input" type="date" aria-label="End date" value={endsOn} onChange={(event) => setEndsOn(event.target.value)} />
          </label>
        </div>
        <button type="submit" data-testid="sprint-submit-button" disabled={submitting}>Create sprint</button>
      </form>
      {error && <p role="alert" data-testid="sprint-error">{error}</p>}
      <ul className="sprint-list" data-testid="sprint-list">
        {sprints.length === 0 && <li className="sprint-empty">No sprints yet. Create one above to plan your next push.</li>}
        {sprints.map((sprint) => (
          <li key={sprint.id} className={`sprint-item ${String(sprint.id) === selectedId ? 'is-selected' : ''}`} data-testid="sprint-item">
            <button type="button" className="sprint-item-main" data-testid={`sprint-select-${sprint.id}`} onClick={() => setSelectedId(String(sprint.id))}>
              <span className="sprint-item-title">
                <strong>{sprint.name}</strong>
                <span className={`sprint-status-badge sprint-status-${sprint.status}`}>{statusLabel(sprint.status)}</span>
              </span>
              <span className="sprint-item-meta">
                {sprint.taskCount} {sprint.taskCount === 1 ? 'task' : 'tasks'} · {sprint.doneCount} done · {dateRange(sprint)}
              </span>
            </button>
            <select
              className="sprint-status-select"
              aria-label={`Status for ${sprint.name}`}
              value={sprint.status}
              onChange={(event) => changeStatus(sprint, event.target.value)}
            >
              {STATUS_OPTIONS.map((status) => <option key={status} value={status}>{statusLabel(status)}</option>)}
            </select>
            <button type="button" className="icon-button sprint-delete-button" aria-label={`Delete ${sprint.name}`} data-testid={`sprint-delete-${sprint.id}`} onClick={() => deleteSprint(sprint)}>×</button>
          </li>
        ))}
      </ul>
      {selectedSprint && (
        <div className="burndown-section">
          <h3 className="sprint-burndown-heading">{selectedSprint.name} burndown</h3>
          {selectedSprint.goal && <p className="sprint-goal-text">{selectedSprint.goal}</p>}
          <BurndownChart sprint={selectedSprint} workspaceId={workspaceId} apiRequest={apiRequest} />
        </div>
      )}
      <button type="button" onClick={onClose}>Close</button>
    </section>
  );
};

export default SprintModal;
