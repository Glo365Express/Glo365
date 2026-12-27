-- GLO 365: Separate Adjacent First publication
-- Applied manually to D1 before recording this migration.

INSERT OR IGNORE INTO schema_migrations(version)
VALUES ('0006_adjacent_first_publication');
