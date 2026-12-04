CREATE TABLE IF NOT EXISTS kudos (
    id BIGSERIAL PRIMARY KEY,
    recipient TEXT NOT NULL,
    sender TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Shipping',
    message TEXT NOT NULL,
    base_claps INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS kudo_claps (
    kudo_id BIGINT NOT NULL REFERENCES kudos(id) ON DELETE CASCADE,
    voter TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (kudo_id, voter)
);

-- Backfill existing kudos persisted in `records` if `kudos` is empty
INSERT INTO kudos (recipient, sender, category, message, base_claps)
SELECT
    coalesce(data->>'recipient', 'team'),
    coalesce(data->>'sender', owner),
    coalesce(data->>'category', 'Shipping'),
    coalesce(data->>'message', ''),
    coalesce((data->>'base_claps')::int, 0)
FROM records
WHERE (data->>'kind' IS NULL OR data->>'kind' = 'kudo')
  AND NOT EXISTS (SELECT 1 FROM kudos)
ORDER BY id ASC;
