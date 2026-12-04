CREATE TABLE IF NOT EXISTS public.datalake_schema_migrations (
    version INT PRIMARY KEY,
    name TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.datalake_records (
    id SERIAL PRIMARY KEY,
    app TEXT NOT NULL,
    owner TEXT NOT NULL,
    data JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_datalake_records_app ON public.datalake_records (app);

CREATE TABLE IF NOT EXISTS public.datalake_views (
    name TEXT PRIMARY KEY,
    sql_query TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    proposed_by TEXT NOT NULL,
    allowed_roles TEXT[] NOT NULL DEFAULT ARRAY['admin', 'tag:eng'],
    approved BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.datalake_views
    ADD COLUMN IF NOT EXISTS allowed_roles TEXT[] NOT NULL DEFAULT ARRAY['admin', 'tag:eng'];

CREATE TABLE IF NOT EXISTS public.audit_log (
    id SERIAL PRIMARY KEY,
    actor TEXT NOT NULL,
    action TEXT NOT NULL,
    target TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audit_log_created_at ON public.audit_log (created_at);

CREATE TABLE IF NOT EXISTS public.datalake_app_registry (
    slug TEXT PRIMARY KEY,
    engine TEXT NOT NULL DEFAULT 'postgres',
    schema_name TEXT NOT NULL,
    archived BOOLEAN NOT NULL DEFAULT false,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.datalake_staging_clones (
    stage_schema TEXT PRIMARY KEY,
    source_schema TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
