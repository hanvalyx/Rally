-- Visual theme of a live game (shared/theme.ts), chosen when the host starts it: the host screen, the
-- projector and every player's phone show the same look. Sessions created before this migration were
-- all played in the original look, hence DEFAULT 'classic'. SQLite keeps the CHECK on ADD COLUMN.
ALTER TABLE game_sessions ADD COLUMN theme TEXT NOT NULL DEFAULT 'classic' CHECK (theme IN ('classic', 'christmas'));
