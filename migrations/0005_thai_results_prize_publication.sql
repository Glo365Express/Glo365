
-- GLO 365 Thai Results Expansion
-- Migration: 0005_thai_results_prize_publication

ALTER TABLE draw_results ADD COLUMN draw_number TEXT NOT NULL DEFAULT '';
ALTER TABLE draw_results ADD COLUMN near_first TEXT NOT NULL DEFAULT '[]';
ALTER TABLE draw_results ADD COLUMN adjacent_first TEXT NOT NULL DEFAULT '[]';
ALTER TABLE draw_results ADD COLUMN last_three TEXT NOT NULL DEFAULT '[]';
ALTER TABLE draw_results ADD COLUMN up_three TEXT NOT NULL DEFAULT '[]';
ALTER TABLE draw_results ADD COLUMN triple_prize TEXT NOT NULL DEFAULT '[]';
ALTER TABLE draw_results ADD COLUMN special_prize TEXT NOT NULL DEFAULT '';
ALTER TABLE draw_results ADD COLUMN second_prize TEXT NOT NULL DEFAULT '[]';
ALTER TABLE draw_results ADD COLUMN third_prize TEXT NOT NULL DEFAULT '[]';
ALTER TABLE draw_results ADD COLUMN fourth_prize TEXT NOT NULL DEFAULT '[]';
ALTER TABLE draw_results ADD COLUMN fifth_prize TEXT NOT NULL DEFAULT '[]';

ALTER TABLE draw_results ADD COLUMN first_prize_published INTEGER NOT NULL DEFAULT 0 CHECK(first_prize_published IN (0,1));
ALTER TABLE draw_results ADD COLUMN near_first_published INTEGER NOT NULL DEFAULT 0 CHECK(near_first_published IN (0,1));
ALTER TABLE draw_results ADD COLUMN first_three_published INTEGER NOT NULL DEFAULT 0 CHECK(first_three_published IN (0,1));
ALTER TABLE draw_results ADD COLUMN last_three_published INTEGER NOT NULL DEFAULT 0 CHECK(last_three_published IN (0,1));
ALTER TABLE draw_results ADD COLUMN last_two_published INTEGER NOT NULL DEFAULT 0 CHECK(last_two_published IN (0,1));
ALTER TABLE draw_results ADD COLUMN up_three_published INTEGER NOT NULL DEFAULT 0 CHECK(up_three_published IN (0,1));
ALTER TABLE draw_results ADD COLUMN triple_prize_published INTEGER NOT NULL DEFAULT 0 CHECK(triple_prize_published IN (0,1));
ALTER TABLE draw_results ADD COLUMN special_prize_published INTEGER NOT NULL DEFAULT 0 CHECK(special_prize_published IN (0,1));
ALTER TABLE draw_results ADD COLUMN second_prize_published INTEGER NOT NULL DEFAULT 0 CHECK(second_prize_published IN (0,1));
ALTER TABLE draw_results ADD COLUMN third_prize_published INTEGER NOT NULL DEFAULT 0 CHECK(third_prize_published IN (0,1));
ALTER TABLE draw_results ADD COLUMN fourth_prize_published INTEGER NOT NULL DEFAULT 0 CHECK(fourth_prize_published IN (0,1));
ALTER TABLE draw_results ADD COLUMN fifth_prize_published INTEGER NOT NULL DEFAULT 0 CHECK(fifth_prize_published IN (0,1));

-- Keep existing published results visible.
UPDATE draw_results SET
  first_prize_published =
    CASE WHEN length(trim(coalesce(first_prize,''))) > 0
      AND published_at IS NOT NULL THEN 1 ELSE 0 END,
  last_two_published =
    CASE WHEN length(trim(coalesce(last_two,''))) > 0
      AND published_at IS NOT NULL THEN 1 ELSE 0 END,
  first_three_published =
    CASE WHEN front_three IS NOT NULL
      AND front_three NOT IN ('','[]')
      AND published_at IS NOT NULL THEN 1 ELSE 0 END;

CREATE INDEX IF NOT EXISTS idx_draw_results_date
ON draw_results(draw_date DESC, id DESC);

INSERT OR IGNORE INTO schema_migrations(version)
VALUES ('0005_thai_results_prize_publication');
