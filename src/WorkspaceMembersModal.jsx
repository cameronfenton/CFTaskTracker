import { useCallback, useEffect, useMemo, useState } from 'react';
import Avatar from './Avatar';
import ModalBackdrop from './ModalBackdrop';

const getDescendantIds = (teamId, teams) => {
  const descendants = new Set();
  const visit = (parentId) => teams.filter((team) => team.parentTeamId === parentId).forEach((child) => {
    descendants.add(child.id);
    visit(child.id);
  });
  visit(teamId);
  return descendants;
};

function TeamNode({ team, teams, members, isAdmin, onAddMember, onRemoveMember, onUpdate, onDelete, onViewProfile }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(team.name);
  const [parentTeamId, setParentTeamId] = useState(team.parentTeamId || '');
  const [userId, setUserId] = useState('');
  const [memberRole, setMemberRole] = useState('member');
  const memberIds = new Set(team.members.map((member) => member.id));
  const availableMembers = members.filter((member) => !memberIds.has(member.id));
  const descendants = getDescendantIds(team.id, teams);
  const parentOptions = teams.filter((entry) => entry.id !== team.id && !descendants.has(entry.id));
  const children = teams.filter((entry) => entry.parentTeamId === team.id);

  const saveTeam = async (event) => {
    event.preventDefault();
    const saved = await onUpdate(team.id, { name, parentTeamId: parentTeamId ? Number(parentTeamId) : null });
    if (saved) setEditing(false);
  };

  const addMember = async (event) => {
    event.preventDefault();
    if (!userId) return;
    const added = await onAddMember(team.id, Number(userId), memberRole);
    if (added) setUserId('');
  };

  return (
    <article className="org-team-node">
      <div className="org-team-card">
        <div className="org-team-heading">
          <span className="org-team-symbol" aria-hidden="true">⌘</span>
          <div className="org-team-title"><strong>{team.name}</strong><small>{team.members.length} {team.members.length === 1 ? 'person' : 'people'} · {children.length} subteams</small></div>
          {isAdmin && <div className="org-team-actions">
            <button className="member-remove" type="button" onClick={() => { setName(team.name); setParentTeamId(team.parentTeamId || ''); setEditing((current) => !current); }}>{editing ? 'Cancel' : 'Edit'}</button>
            <button className="member-remove member-remove-danger" type="button" disabled={children.length > 0 || team.members.length > 0} title={children.length || team.members.length ? 'Move out its members and subteams first' : 'Delete team'} onClick={() => onDelete(team)}>Delete</button>
          </div>}
        </div>

        {editing && <form className="org-edit-form" onSubmit={saveTeam}>
          <label>Team name<input required minLength="2" maxLength="80" value={name} onChange={(event) => setName(event.target.value)} /></label>
          <label>Reports to<select value={parentTeamId} onChange={(event) => setParentTeamId(event.target.value)}><option value="">Organization root</option>{parentOptions.map((parent) => <option key={parent.id} value={parent.id}>{parent.name}</option>)}</select></label>
          <button className="button button-primary" type="submit">Save changes</button>
        </form>}

        {team.members.length > 0 && <div className="org-team-members">
          {team.members.map((member) => <div className="org-member-row" key={member.id}>
            {/* Org-chart members carry no avatarUrl (only /members does), so this
                renders the initials fallback. */}
            <button type="button" className="member-identity-button" data-testid={`org-member-profile-${member.id}`} onClick={() => onViewProfile?.(member)}>
              <Avatar name={member.name} className="member-avatar" />
              <span className="member-identity"><strong>{member.name}</strong><small>{member.email}</small></span>
            </button>
            {isAdmin ? <select aria-label={`${member.name} team role`} value={member.role} onChange={(event) => onAddMember(team.id, member.id, event.target.value)}><option value="member">Member</option><option value="lead">Team lead</option></select> : <span className="member-role">{member.role === 'lead' ? 'Team lead' : 'Member'}</span>}
            {isAdmin && <button className="member-remove" type="button" onClick={() => onRemoveMember(team.id, member)}>Remove</button>}
          </div>)}
        </div>}

        {isAdmin && <form className="org-assign-form" onSubmit={addMember}>
          <label className="sr-only" htmlFor={`team-person-${team.id}`}>Add a workspace member to {team.name}</label>
          <select id={`team-person-${team.id}`} value={userId} onChange={(event) => setUserId(event.target.value)} disabled={!availableMembers.length}>
            <option value="">{availableMembers.length ? 'Add a person…' : 'Everyone is assigned'}</option>
            {availableMembers.map((member) => <option key={member.id} value={member.id}>{member.name} · {member.email}</option>)}
          </select>
          <select aria-label="New team member role" value={memberRole} onChange={(event) => setMemberRole(event.target.value)}><option value="member">Member</option><option value="lead">Team lead</option></select>
          <button className="button button-quiet" type="submit" disabled={!userId}>Add</button>
        </form>}
      </div>
      {children.length > 0 && <div className="org-team-children">{children.map((child) => <TeamNode key={child.id} team={child} teams={teams} members={members} isAdmin={isAdmin} onAddMember={onAddMember} onRemoveMember={onRemoveMember} onUpdate={onUpdate} onDelete={onDelete} onViewProfile={onViewProfile} />)}</div>}
    </article>
  );
}

export default function WorkspaceMembersModal({ workspace, apiRequest, onViewProfile, onClose }) {
  const [members, setMembers] = useState([]);
  const [teams, setTeams] = useState([]);
  const [invitations, setInvitations] = useState([]);
  const [tab, setTab] = useState('people');
  const [role, setRole] = useState('member');
  const [email, setEmail] = useState('');
  const [inviteTeamId, setInviteTeamId] = useState('');
  const [inviteUrl, setInviteUrl] = useState('');
  const [invitedEmail, setInvitedEmail] = useState('');
  const [newTeamName, setNewTeamName] = useState('');
  const [newTeamParentId, setNewTeamParentId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const isAdmin = ['owner', 'admin'].includes(workspace.role);

  const loadData = useCallback(async () => {
    const requests = [
      apiRequest(`/api/workspaces/${workspace.id}/members`),
      apiRequest(`/api/workspaces/${workspace.id}/org-chart`),
      isAdmin ? apiRequest(`/api/workspaces/${workspace.id}/invitations`) : Promise.resolve({ invitations: [] }),
    ];
    const [peopleResult, orgResult, inviteResult] = await Promise.all(requests);
    setMembers(peopleResult.members || []);
    setTeams(orgResult.teams || []);
    setInvitations(inviteResult.invitations || []);
    setInviteTeamId((current) => orgResult.teams?.some((team) => String(team.id) === current)
      ? current
      : String(orgResult.teams?.[0]?.id || ''));
  }, [apiRequest, isAdmin, workspace.id]);

  useEffect(() => {
    loadData().catch((requestError) => setError(requestError.message));
  }, [loadData]);

  const rootTeams = useMemo(() => teams.filter((team) => !team.parentTeamId), [teams]);

  const runAction = async (action) => {
    setBusy(true);
    setError('');
    try {
      await action();
      await loadData();
      return true;
    } catch (requestError) {
      setError(requestError.message || 'Could not update workspace management.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const sendInvite = async (event) => {
    event.preventDefault();
    const success = await runAction(async () => {
      const result = await apiRequest(`/api/workspaces/${workspace.id}/invitations`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, role, teamId: inviteTeamId || null }),
      });
      setInviteUrl(result.inviteUrl);
      setInvitedEmail(email);
      setEmail('');
    });
    if (success) setTab('people');
  };

  const changeMemberRole = (member, nextRole) => runAction(() => apiRequest(`/api/workspaces/${workspace.id}/members/${member.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ role: nextRole }),
  }));

  const removeMember = (member) => runAction(() => apiRequest(`/api/workspaces/${workspace.id}/members/${member.id}`, { method: 'DELETE' }));

  const createTeam = (event) => {
    event.preventDefault();
    return runAction(async () => {
      await apiRequest(`/api/workspaces/${workspace.id}/teams`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newTeamName, parentTeamId: newTeamParentId || null }),
      });
      setNewTeamName('');
      setTab('organization');
    });
  };

  const updateTeam = (teamId, body) => runAction(() => apiRequest(`/api/workspaces/${workspace.id}/teams/${teamId}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }));

  const deleteTeam = (team) => runAction(() => apiRequest(`/api/workspaces/${workspace.id}/teams/${team.id}`, { method: 'DELETE' }));

  const addTeamMember = (teamId, userId, nextRole) => runAction(() => apiRequest(`/api/workspaces/${workspace.id}/teams/${teamId}/members`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId, role: nextRole }),
  }));

  const removeTeamMember = (teamId, member) => runAction(() => apiRequest(`/api/workspaces/${workspace.id}/teams/${teamId}/members/${member.id}`, { method: 'DELETE' }));

  const revokeInvitation = (invitation) => runAction(() => apiRequest(`/api/workspaces/${workspace.id}/invitations/${invitation.id}`, { method: 'DELETE' }));

  return (
    <ModalBackdrop onClose={onClose}>
      <section className="workspace-modal" role="dialog" aria-modal="true" aria-labelledby="workspace-modal-title">
        <header className="workspace-modal-header"><div><p className="eyebrow">TEAM & ORGANIZATION</p><h2 id="workspace-modal-title">{workspace.name}</h2></div><button type="button" className="icon-button" aria-label="Close team settings" onClick={onClose}>×</button></header>
        <nav className="workspace-modal-tabs" aria-label="Workspace management">
          <button type="button" className={tab === 'people' ? 'is-active' : ''} aria-pressed={tab === 'people'} onClick={() => setTab('people')}>People <span>{members.length}</span></button>
          <button type="button" className={tab === 'organization' ? 'is-active' : ''} aria-pressed={tab === 'organization'} onClick={() => setTab('organization')}>Organization <span>{teams.length}</span></button>
        </nav>

        {tab === 'people' && <>
          <div className="workspace-tab-intro"><div><h3 className="workspace-section-title">Workspace members</h3><p>Manage access, roles, and pending team invitations.</p></div>{isAdmin && <button className="button button-primary" type="button" onClick={() => document.getElementById('invite-email')?.focus()}>Invite person</button>}</div>
          <div className="member-list">
            {members.map((member) => <div className="member-row" key={member.id}>
              <button type="button" className="member-identity-button" data-testid={`member-profile-${member.id}`} onClick={() => onViewProfile?.(member)}>
                <Avatar name={member.name} src={member.avatarUrl || null} className="member-avatar" />
                <span className="member-identity"><strong>{member.name}</strong><small>{member.email}</small></span>
              </button>
              {isAdmin && member.role !== 'owner' ? <select aria-label={`${member.name} workspace role`} value={member.role} onChange={(event) => changeMemberRole(member, event.target.value)} disabled={busy || (workspace.role === 'admin' && member.role === 'admin')}><option value="member">Member</option><option value="admin">Admin</option></select> : <span className="member-role">{member.role}</span>}
              {isAdmin && member.role !== 'owner' && <button className="member-remove member-remove-danger" type="button" disabled={busy || (workspace.role === 'admin' && member.role === 'admin')} onClick={() => removeMember(member)}>Remove</button>}
            </div>)}
            {members.length === 0 && !error && <p className="member-empty">Loading people…</p>}
          </div>

          {isAdmin && <>
            <h3 className="workspace-section-title invite-title">Invite a teammate</h3>
            <form className="invite-form" onSubmit={sendInvite}>
              <label>Email address<input id="invite-email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="teammate@example.com" /></label>
              <label>Workspace access<select value={role} onChange={(event) => setRole(event.target.value)}><option value="member">Member</option><option value="admin">Admin</option></select></label>
              <label>Join team<select value={inviteTeamId} onChange={(event) => setInviteTeamId(event.target.value)} required><option value="">Choose a team</option>{teams.map((team) => <option key={team.id} value={team.id}>{team.parentTeamId ? '↳ ' : ''}{team.name}</option>)}</select></label>
              <button className="button button-primary" type="submit" disabled={busy || !teams.length}>{busy ? 'Creating…' : 'Create invite'}</button>
            </form>
            {inviteUrl && <div className="invite-link"><p>Share this one-time link with {invitedEmail}:</p><div className="invite-link-controls"><input readOnly value={inviteUrl} aria-label="Invitation link" /><button className="button button-quiet" type="button" onClick={() => navigator.clipboard?.writeText(inviteUrl)}>Copy link</button></div></div>}

            {invitations.length > 0 && <section className="pending-invites"><h3 className="workspace-section-title">Pending invitations <span>{invitations.length}</span></h3>{invitations.map((invitation) => <div className="pending-invite-row" key={invitation.id}><span className="member-identity"><strong>{invitation.email}</strong><small>{invitation.teamName || 'Workspace'} · {invitation.role}</small></span><button className="member-remove member-remove-danger" type="button" disabled={busy} onClick={() => revokeInvitation(invitation)}>Revoke</button></div>)}</section>}
          </>}
        </>}

        {tab === 'organization' && <>
          <div className="workspace-tab-intro"><div><h3 className="workspace-section-title">Organization structure</h3><p>Group members into teams, assign team leads, and shape reporting lines.</p></div></div>
          {isAdmin && <form className="org-create-form" onSubmit={createTeam}>
            <label>New team<input required minLength="2" maxLength="80" value={newTeamName} onChange={(event) => setNewTeamName(event.target.value)} placeholder="Product design" /></label>
            <label>Reports to<select value={newTeamParentId} onChange={(event) => setNewTeamParentId(event.target.value)}><option value="">Organization root</option>{teams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}</select></label>
            <button className="button button-primary" type="submit" disabled={busy}>{busy ? 'Adding…' : 'Add team'}</button>
          </form>}
          <div className="org-chart">
            {rootTeams.map((team) => <TeamNode key={team.id} team={team} teams={teams} members={members} isAdmin={isAdmin} onAddMember={addTeamMember} onRemoveMember={removeTeamMember} onUpdate={updateTeam} onDelete={deleteTeam} onViewProfile={onViewProfile} />)}
            {!teams.length && <p className="member-empty">No teams yet. Create your first team to start building the organization chart.</p>}
          </div>
        </>}

        {error && <p className="auth-error" role="alert">{error}</p>}
        <p className="workspace-modal-footnote">Invitation links expire after 7 days. Email delivery can be connected when you choose a mail provider.</p>
        <footer className="workspace-modal-footer"><button type="button" className="button button-quiet" onClick={onClose}>Done</button></footer>
      </section>
    </ModalBackdrop>
  );
}
