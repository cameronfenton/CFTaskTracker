// Safe markdown-subset renderer for comment bodies. Everything is returned as
// React nodes — text is never injected as HTML (no dangerouslySetInnerHTML),
// so escaping is React's job. Supported inline syntax:
//   **bold**   `code`   [text](http|https://url)   @mention
// Mention tokens mirror the backend's mention_tokens() rule: letters/digits
// plus . _ - +, at least two characters, trailing punctuation trimmed.

const INLINE_PATTERN = /(\*\*[^*\n]+?\*\*)|(`[^`\n]+?`)|\[([^\]\n]*?)\]\((https?:\/\/[^\s)]+)\)|(@[A-Za-z0-9._+-]+)/g;

// The lowercase tokens a mention can use to reach this member: each word of
// the display name plus the email local-part — exactly what the backend
// matches against (routes.rs mention notification).
export function mentionVariants(member) {
  const variants = new Set();
  for (const word of String(member?.name || '').toLowerCase().split(/[^a-z0-9]+/)) {
    if (word.length >= 2) variants.add(word);
  }
  const localPart = String(member?.email || '').split('@')[0].toLowerCase();
  if (localPart.length >= 2) variants.add(localPart);
  return [...variants];
}

export function findMemberByMentionToken(token, members = []) {
  const needle = String(token || '').toLowerCase();
  if (needle.length < 2) return null;
  return members.find((member) => mentionVariants(member).includes(needle)) || null;
}

// Ranked candidates for the autocomplete dropdown: members whose name/email
// tokens start with (or contain) the typed query, best prefix matches first.
export function mentionCandidates(members, query, limit = 6) {
  const needle = String(query || '').toLowerCase();
  const ranked = [];
  for (const member of members) {
    const variants = mentionVariants(member);
    if (!variants.length) continue;
    const startsWith = variants.filter((variant) => variant.startsWith(needle));
    const contains = needle ? variants.filter((variant) => !variant.startsWith(needle) && variant.includes(needle)) : [];
    if (!startsWith.length && !contains.length) continue;
    const token = (startsWith[0] || contains[0]).toLowerCase();
    ranked.push({ member, token, rank: startsWith.length ? 0 : 1 });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.member.name.localeCompare(b.member.name));
  return ranked.slice(0, limit);
}

function renderInline(text, keyBase, options) {
  const { members, onViewProfile } = options;
  const nodes = [];
  let lastIndex = 0;
  let matchIndex = 0;
  INLINE_PATTERN.lastIndex = 0;
  let match = INLINE_PATTERN.exec(text);
  while (match) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const [raw, bold, code, linkText, url, mention] = match;
    if (bold) {
      nodes.push(<strong key={`${keyBase}-b${matchIndex}`}>{bold.slice(2, -2)}</strong>);
    } else if (code) {
      nodes.push(<code key={`${keyBase}-c${matchIndex}`}>{code.slice(1, -1)}</code>);
    } else if (url) {
      // The pattern only captures http/https URLs; rel keeps the new tab isolated.
      nodes.push(
        <a key={`${keyBase}-a${matchIndex}`} href={url} target="_blank" rel="noreferrer noopener">
          {linkText || url}
        </a>,
      );
    } else if (mention) {
      // Trim trailing punctuation the same way the backend token does.
      const token = mention.replace(/[._+-]+$/, '');
      if (token.length < 2) {
        nodes.push(raw);
      } else {
        const label = `@${token.slice(1)}`;
        const member = findMemberByMentionToken(token.slice(1), members);
        nodes.push(member && onViewProfile ? (
          <button
            key={`${keyBase}-m${matchIndex}`}
            type="button"
            className="mention-chip mention-chip-button"
            data-testid="comment-mention-button"
            title={`View ${member.name}'s profile`}
            onClick={() => onViewProfile({ id: member.id, name: member.name, avatarUrl: member.avatarUrl })}
          >
            {label}
          </button>
        ) : (
          <span key={`${keyBase}-m${matchIndex}`} className="mention-chip" data-testid="comment-mention">
            {label}
          </span>
        ));
      }
    }
    lastIndex = match.index + raw.length;
    matchIndex += 1;
    match = INLINE_PATTERN.exec(text);
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

// Renders a comment body (or draft preview) as React nodes. Newlines are
// preserved by CSS (white-space: pre-wrap on .comment-body / .comment-preview).
export default function renderCommentBody(text, { members = [], onViewProfile } = {}) {
  const options = { members, onViewProfile };
  const lines = String(text || '').split('\n');
  return lines.map((line, lineIndex) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: lines come from splitting a static string and are never reordered
    <span key={`line-${lineIndex}`}>
      {renderInline(line, `l${lineIndex}`, options)}
      {lineIndex < lines.length - 1 ? <br /> : null}
    </span>
  ));
}