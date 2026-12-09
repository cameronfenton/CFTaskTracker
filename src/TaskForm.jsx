import { useState } from 'react';

const priorityOptions = ['Lowest', 'Low', 'Medium', 'High', 'Highest', 'Urgent'];
const issueTypeOptions = ['Task', 'Bug', 'Story', 'Epic'];

const TaskForm = ({ onCreate, onClose, members = [], sprints = [] }) => {
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState('Medium');
  const [issueType, setIssueType] = useState('Task');
  const [assigneeId, setAssigneeId] = useState('');
  const [sprintId, setSprintId] = useState('');
  const [labelsText, setLabelsText] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [validationError, setValidationError] = useState('');

  const isValidDueDate = (value) => {
    if (!value) return true;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) return false;
    const date = new Date(value);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };

  const parseLabels = () => {
    const seen = new Set();
    const labels = [];
    for (const raw of labelsText.split(',')) {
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

  const submitTask = () => {
    if (!title.trim()) {
      setValidationError('Title is required.');
      return;
    }
    if (!priorityOptions.includes(priority)) {
      setValidationError('Please select a valid priority.');
      return;
    }
    if (!issueTypeOptions.includes(issueType)) {
      setValidationError('Please select a valid issue type.');
      return;
    }
    if (!isValidDueDate(dueDate)) {
      setValidationError('Due date must be in YYYY-MM-DD format.');
      return;
    }
    const labels = parseLabels();
    if (!labels) {
      setValidationError('Labels must be unique, 32 characters or fewer, and at most 10 per task.');
      return;
    }

    const newTask = {
      title: title.trim(),
      description: description.trim(),
      priority,
      dueDate: dueDate || null,
      status: 'Backlog',
      issueType,
      assigneeId: assigneeId ? Number(assigneeId) : null,
      sprintId: sprintId ? Number(sprintId) : null,
      labels,
    };

    if (onCreate) onCreate(newTask);
    if (onClose) onClose();
  };

  return (
    <div className="task-form-modal" data-testid="task-form-modal" role="dialog" aria-label="Create task">
      <h2>Create Task</h2>
      <input type="text" placeholder="Task title" aria-label="Task title" onChange={(e) => { setTitle(e.target.value); setValidationError(''); }} />
      <input type="text" placeholder="Description" aria-label="Description" onChange={(e) => { setDescription(e.target.value); setValidationError(''); }} />
      <div className="task-form-row">
        <select data-testid="task-form-issue-type" aria-label="Issue type" value={issueType} onChange={(e) => { setIssueType(e.target.value); setValidationError(''); }}>
          {issueTypeOptions.map((option) => (
            <option key={option} value={option}>{option}</option>
          ))}
        </select>
        <select aria-label="Priority" value={priority} onChange={(e) => { setPriority(e.target.value); setValidationError(''); }}>
          {priorityOptions.map((option) => (
            <option key={option} value={option}>{option}</option>
          ))}
        </select>
      </div>
      <select data-testid="task-form-assignee" aria-label="Assignee" value={assigneeId} onChange={(e) => { setAssigneeId(e.target.value); setValidationError(''); }}>
        <option value="">Unassigned</option>
        {members.map((member) => (
          <option key={member.id} value={member.id}>{member.name}</option>
        ))}
      </select>
      <select data-testid="task-form-sprint" aria-label="Sprint" value={sprintId} onChange={(e) => { setSprintId(e.target.value); setValidationError(''); }}>
        <option value="">No sprint</option>
        {sprints.map((sprint) => (
          <option key={sprint.id} value={sprint.id}>{sprint.name}</option>
        ))}
      </select>
      <input data-testid="task-form-labels" type="text" placeholder="Labels (comma separated)" aria-label="Labels" value={labelsText} onChange={(e) => { setLabelsText(e.target.value); setValidationError(''); }} />
      <input type="date" placeholder="Due date (YYYY-MM-DD)" aria-label="Due date" onChange={(e) => { setDueDate(e.target.value); setValidationError(''); }} />
      {validationError && <p role="alert">{validationError}</p>}
      <button type="button" onClick={submitTask}>Create Task</button>
      <button type="button" onClick={() => { if (onClose) onClose(); }}>Cancel</button>
    </div>
  );
};

export default TaskForm;