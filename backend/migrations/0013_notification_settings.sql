-- Phase 9: per-kind notification settings. Each user controls whether
-- assignment / comment / mention notifications are stored at all. Stored as
-- JSONB with all three kinds defaulting to true; missing keys read as enabled.

ALTER TABLE users
    ADD COLUMN notification_settings JSONB NOT NULL
    DEFAULT '{"assignment": true, "comment": true, "mention": true}';