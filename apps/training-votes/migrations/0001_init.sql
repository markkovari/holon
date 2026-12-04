CREATE TABLE IF NOT EXISTS topics (
    id BIGSERIAL PRIMARY KEY,
    topic TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Engineering',
    requested_by TEXT NOT NULL,
    base_votes INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS topic_votes (
    topic_id BIGINT NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
    voter TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (topic_id, voter)
);

-- Backfill existing topics persisted in `records` if `topics` is empty
INSERT INTO topics (topic, category, requested_by, base_votes)
SELECT
    coalesce(data->>'topic', 'Untitled'),
    coalesce(data->>'category', 'Engineering'),
    coalesce(data->>'requested_by', owner),
    coalesce((data->>'votes')::int, 1)
FROM records
WHERE (data->>'kind' IS NULL OR data->>'kind' = 'topic')
  AND NOT EXISTS (SELECT 1 FROM topics)
ORDER BY id ASC;
