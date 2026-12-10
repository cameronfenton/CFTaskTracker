import { useState } from 'react';

// Shared avatar chip: shows the user's photo when a URL exists and falls back
// to the display-name initial (no avatar, or the image failed to load). The
// caller passes its own sizing class (.user-avatar, .member-avatar,
// .task-assignee, .comment-avatar, .activity-avatar, .profile-avatar); the
// img inside fills that circle via CSS. pointer-events/user-drag are disabled
// in CSS so card avatars never hijack the board's pointer-drag machinery.
export default function Avatar({ name, src, className = '', title, testId }) {
  const [failed, setFailed] = useState(false);
  const label = String(name || '').trim() || '?';
  const initial = label.slice(0, 1).toUpperCase();

  return (
    <span className={className} data-testid={testId} title={title || label}>
      {src && !failed
        ? <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} />
        : initial}
    </span>
  );
}