import { useCallback, useEffect, useRef, useState } from 'react';
import Avatar from './Avatar';

// Mirrors the backend validation in backend/src/profiles.rs so most mistakes
// surface before a round trip: name 2–80 chars, bio ≤500, ≤8 links with
// unique platforms from the allowlist, http/https URLs ≤300 chars.
const platformOptions = [
  { value: 'website', label: 'Website' },
  { value: 'github', label: 'GitHub' },
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'x', label: 'X' },
  { value: 'mastodon', label: 'Mastodon' },
  { value: 'youtube', label: 'YouTube' },
];
const NAME_MIN = 2;
const NAME_MAX = 80;
const BIO_MAX = 500;
const LINKS_MAX = 8;
const URL_MAX = 300;
const isHttpUrl = (value) => /^https?:\/\/\S+$/i.test(String(value || '').trim());

export default function ProfileModal({ user, apiRequest, onProfileSaved, onClose }) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [name, setName] = useState(user.name || '');
  const [bio, setBio] = useState('');
  const [links, setLinks] = useState([]);
  const [avatarUrl, setAvatarUrl] = useState(null);
  // The avatar URL never changes when the photo does (the server caches it for
  // an hour), so every change bumps this nonce and rides along as ?v= to bust it.
  const [avatarVersion, setAvatarVersion] = useState(0);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [error, setError] = useState('');
  const fileInput = useRef(null);
  const linkSeq = useRef(0);

  // Stable helpers (ref-backed counter + pure mapping) so the load effect
  // below does not re-run on every render.
  const nextLinkId = useCallback(() => { linkSeq.current += 1; return `new-${linkSeq.current}`; }, []);
  const toLinkRows = useCallback((profileLinks) => (profileLinks || []).map((link) => ({
    key: String(link.id ?? nextLinkId()),
    platform: link.platform,
    url: link.url,
  })), [nextLinkId]);

  useEffect(() => {
    let active = true;
    apiRequest(`/api/users/${user.id}/profile`)
      .then((profile) => {
        if (!active) return;
        setName(profile.name || '');
        setBio(profile.bio || '');
        setLinks(toLinkRows(profile.links));
        setAvatarUrl(profile.avatarUrl || null);
        setLoading(false);
      })
      .catch((profileError) => {
        if (!active) return;
        setLoadError(profileError.message || 'Could not load your profile.');
        setLoading(false);
      });
    return () => { active = false; };
  }, [apiRequest, user.id, toLinkRows]);

  // Every endpoint that mutates the profile returns the full UserProfileView,
  // so uploads/deletes/saves all flow through here to refresh the draft and
  // push name/avatar back into the App-level user (header chip).
  const applyProfile = (profile) => {
    setName(profile.name || '');
    setBio(profile.bio || '');
    setLinks(toLinkRows(profile.links));
    setAvatarUrl(profile.avatarUrl || null);
    setAvatarVersion((current) => current + 1);
    onProfileSaved?.(profile);
  };

  const validate = () => {
    const trimmedName = name.trim();
    if (trimmedName.length < NAME_MIN || trimmedName.length > NAME_MAX) return `Name must be ${NAME_MIN}–${NAME_MAX} characters.`;
    if (bio.trim().length > BIO_MAX) return `Bio must be ${BIO_MAX} characters or fewer.`;
    if (links.length > LINKS_MAX) return `You can have at most ${LINKS_MAX} social links.`;
    const seen = new Set();
    for (const link of links) {
      if (seen.has(link.platform)) return 'Each platform can only be used once.';
      seen.add(link.platform);
      if (!isHttpUrl(link.url)) return 'Link URLs must start with http:// or https://.';
      if (link.url.trim().length > URL_MAX) return `Link URL must be ${URL_MAX} characters or fewer.`;
    }
    return '';
  };

  const saveProfile = async (event) => {
    event.preventDefault();
    if (saving) return;
    const message = validate();
    if (message) { setError(message); return; }
    setSaving(true);
    setError('');
    try {
      const profile = await apiRequest('/api/me/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          bio: bio.trim(),
          links: links.map((link) => ({ platform: link.platform, url: link.url.trim() })),
        }),
      });
      applyProfile(profile);
      setSavedFlash(true);
      window.setTimeout(() => setSavedFlash(false), 2200);
    } catch (saveError) {
      setError(saveError.message || 'Could not save your profile.');
    } finally {
      setSaving(false);
    }
  };

  const uploadAvatar = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setAvatarBusy(true);
    setError('');
    try {
      // No Content-Type header: fetch sets the multipart boundary itself.
      const formData = new FormData();
      formData.append('file', file);
      const profile = await apiRequest('/api/me/avatar', { method: 'POST', body: formData });
      applyProfile(profile);
    } catch (uploadError) {
      setError(uploadError.message || 'Could not upload the photo.');
    } finally {
      setAvatarBusy(false);
    }
  };

  const removeAvatar = async () => {
    setAvatarBusy(true);
    setError('');
    try {
      const profile = await apiRequest('/api/me/avatar', { method: 'DELETE' });
      applyProfile(profile);
    } catch (deleteError) {
      setError(deleteError.message || 'Could not remove the photo.');
    } finally {
      setAvatarBusy(false);
    }
  };

  const usedPlatforms = new Set(links.map((link) => link.platform));
  const addLink = () => {
    if (links.length >= LINKS_MAX) return;
    const platform = platformOptions.find((option) => !usedPlatforms.has(option.value))?.value;
    if (!platform) return;
    setLinks((current) => [...current, { key: nextLinkId(), platform, url: '' }]);
  };
  const updateLink = (key, patch) => setLinks((current) => current.map((link) => (link.key === key ? { ...link, ...patch } : link)));
  const removeLink = (key) => setLinks((current) => current.filter((link) => link.key !== key));

  return (
    <section className="profile-modal" role="dialog" aria-modal="true" aria-labelledby="profile-modal-title" data-testid="profile-modal">
      <header className="profile-modal-header">
        <div><p className="eyebrow">YOUR PROFILE</p><h2 id="profile-modal-title">Profile &amp; photo</h2></div>
        <button type="button" className="icon-button" aria-label="Close profile" data-testid="profile-close" onClick={onClose}>×</button>
      </header>

      {loading && <p className="profile-loading">Loading your profile…</p>}
      {loadError && <p className="profile-error" role="alert" data-testid="profile-load-error">{loadError}</p>}

      {!loading && !loadError && (
        <>
          <div className="profile-avatar-row">
            <Avatar name={name} src={avatarUrl ? `${avatarUrl}?v=${avatarVersion}` : null} className="profile-avatar" title={avatarUrl ? `${name || user.name} (profile photo)` : `${name || user.name} (no photo yet)`} />
            <div className="profile-avatar-actions">
              <div className="profile-avatar-buttons">
                <button type="button" className="button button-quiet" data-testid="profile-avatar-upload" disabled={avatarBusy} onClick={() => fileInput.current?.click()}>{avatarBusy ? 'Working…' : avatarUrl ? 'Replace photo' : 'Upload photo'}</button>
                {avatarUrl && <button type="button" className="button button-quiet profile-avatar-remove" data-testid="profile-avatar-remove" disabled={avatarBusy} onClick={removeAvatar}>Remove</button>}
              </div>
              <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/gif,image/webp" className="sr-only" aria-label="Profile photo file" data-testid="profile-avatar-input" onChange={uploadAvatar} />
              <span className="profile-hint">PNG, JPEG, GIF, or WebP up to 2 MB.</span>
            </div>
          </div>

          <form className="profile-form" onSubmit={saveProfile}>
            <label className="profile-field">Display name
              <input data-testid="profile-name-input" required minLength={NAME_MIN} maxLength={NAME_MAX} value={name} onChange={(event) => { setName(event.target.value); setError(''); }} />
            </label>
            <label className="profile-field">Bio
              <textarea data-testid="profile-bio-input" maxLength={BIO_MAX} value={bio} placeholder="Tell your team what you work on…" onChange={(event) => { setBio(event.target.value); setError(''); }} />
              <span className="profile-bio-count" data-testid="profile-bio-count">{bio.length}/{BIO_MAX}</span>
            </label>

            <div className="profile-field">
              <span className="profile-field-label">Social links <span className="profile-hint">({links.length}/{LINKS_MAX})</span></span>
              <div className="profile-links" data-testid="profile-links">
                {links.length ? links.map((link, index) => (
                  <div className="profile-link-row" key={link.key}>
                    <select aria-label={`Platform for link ${index + 1}`} data-testid={`profile-link-platform-${index}`} value={link.platform} onChange={(event) => updateLink(link.key, { platform: event.target.value })}>
                      {platformOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
                    <input aria-label={`URL for link ${index + 1}`} data-testid={`profile-link-url-${index}`} type="url" placeholder="https://…" maxLength={URL_MAX} value={link.url} onChange={(event) => updateLink(link.key, { url: event.target.value })} />
                    <button type="button" className="profile-link-remove" aria-label={`Remove link ${index + 1}`} data-testid={`profile-link-remove-${index}`} onClick={() => removeLink(link.key)}>×</button>
                  </div>
                )) : <p className="profile-links-empty">No social links yet.</p>}
                <button type="button" className="button button-quiet profile-link-add" data-testid="profile-link-add" disabled={links.length >= LINKS_MAX || platformOptions.every((option) => usedPlatforms.has(option.value))} onClick={addLink}>Add link</button>
              </div>
            </div>

            {error && <p className="profile-error" role="alert" data-testid="profile-error">{error}</p>}

            <footer className="profile-modal-footer">
              {savedFlash && <span className="profile-saved" role="status" data-testid="profile-saved">✓ Saved</span>}
              <button type="button" className="button button-quiet" onClick={onClose}>Done</button>
              <button type="submit" className="button button-primary" data-testid="profile-save" disabled={saving}>{saving ? 'Saving…' : 'Save profile'}</button>
            </footer>
          </form>
        </>
      )}
    </section>
  );
}