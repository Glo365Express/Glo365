
-- GLO 365
-- Migration 0006: Thai Lottery Full Prize Results

ALTER TABLE draw_results
ADD COLUMN draw_number TEXT NOT NULL DEFAULT '';

ALTER TABLE draw_results
ADD COLUMN near_first TEXT NOT NULL DEFAULT '[]';

ALTER TABLE draw_results
ADD COLUMN adjacent_first TEXT NOT NULL DEFAULT '[]';

ALTER TABLE draw_results
ADD COLUMN last_three TEXT NOT NULL DEFAULT '[]';

ALTER TABLE draw_results
ADD COLUMN up_three TEXT NOT NULL DEFAULT '[]';

ALTER TABLE draw_results
ADD COLUMN triple_prize TEXT NOT NULL DEFAULT '[]';

ALTER TABLE draw_results
ADD COLUMN special_prize TEXT NOT NULL DEFAULT '';

ALTER TABLE draw_results
ADD COLUMN second_prize TEXT NOT NULL DEFAULT '[]';

ALTER TABLE draw_results
ADD COLUMN third_prize TEXT NOT NULL DEFAULT '[]';

ALTER TABLE draw_results
ADD COLUMN fourth_prize TEXT NOT NULL DEFAULT '[]';

ALTER TABLE draw_results
ADD COLUMN fifth_prize TEXT NOT NULL DEFAULT '[]';

CREATE INDEX IF NOT EXISTS idx_draw_results_date
ON draw_results(draw_date DESC, id DESC);

INSERT OR IGNORE INTO schema_migrations(version)
VALUES ('0006_thai_lottery_full_prizes');
