-- User profiles: bio text, profile-photo file references, and social links.
ALTER TABLE users ADD COLUMN bio TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN avatar_stored_name TEXT;
ALTER TABLE users ADD COLUMN avatar_content_type TEXT;

CREATE TABLE user_links (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  url TEXT NOT NULL,
  position INT NOT NULL DEFAULT 0
);

CREATE INDEX user_links_user_position_idx ON user_links (user_id, position);