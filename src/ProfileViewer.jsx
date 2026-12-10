import { useEffect, useState } from 'react';
import Avatar from './Avatar';

// Read-only profile card for ANY user, opened by clicking a member row, a
// comment author, or an activity actor. The self-editing flow lives in
// ProfileModal (header chip); this one only displays what
// GET /api/users/{id}/profile returns — the API already blanks the email for
// anyone who is not the owner.
const platformLabels = {
  website: 'Website',
  github: 'GitHub',
  linkedin: 'LinkedIn',
  x: 'X',
  mastodon: 'Mastodon',
  youtube: 'YouTube',
};

export default function ProfileViewer({ userId, name, avatarUrl, apiRequest, onClose }) {
  const [profile, setProfile] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    apiRequest(`/api/users/${userId}/profile`)
      .then((data) => { if (active) setProfile(data); })
      .catch((loadError) => {
        if (!active) return;
        setError(loadError.message || 'Could not load this profile.');
      });
    return () => { active = false; };
  }, [apiRequest, userId]);

  const displayName = profile?.name || name || 'Team member';
  const photo = profile?.avatarUrl || avatarUrl || null;
  const bio = profile?.bio || '';
  const links = profile?.links || [];

  return (
    <section className="profile-modal profile-viewer" role="dialog" aria-modal="true" aria-labelledby="profile-viewer-title" data-testid="profile-viewer">
      <header className="profile-modal-header">
        <div><p className="eyebrow">TEAM MEMBER</p><h2 id="profile-viewer-title">{displayName}</h2></div>
        <button type="button" className="icon-button" aria-label="Close profile" data-testid="profile-viewer-close" onClick={onClose}>×</button>
      </header>

      {error && <p className="profile-error" role="alert" data-testid="profile-viewer-error">{error}</p>}

      {!error && !profile && <p className="profile-loading">Loading profile…</p>}

      {profile && (
        <>
          <div className="profile-avatar-row">
            <Avatar name={displayName} src={photo} className="profile-avatar" title={displayName} />
          </div>
          <div className="profile-viewer-bio">
            <span className="profile-field-label">Bio</span>
            {bio
              ? <p data-testid="profile-viewer-bio">{bio}</p>
              : <p className="profile-viewer-empty" data-testid="profile-viewer-bio">No bio yet.</p>}
          </div>
          <div className="profile-viewer-links">
            <span className="profile-field-label">Links</span>
            {links.length ? (
              <ul data-testid="profile-viewer-links">
                {links.map((link) => (
                  <li key={link.id}>
                    <a href={link.url} target="_blank" rel="noopener noreferrer" data-testid={`profile-viewer-link-${link.id}`} title={link.url}>
                      <strong>{platformLabels[link.platform] || link.platform}</strong>
                      <span>{link.url}</span>
                    </a>
                  </li>
                ))}
              </ul>
            ) : <p className="profile-viewer-empty" data-testid="profile-viewer-links">No links yet.</p>}
          </div>
        </>
      )}
    </section>
  );
}