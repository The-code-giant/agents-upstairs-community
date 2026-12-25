-- Fresh dedicated Agents Upstairs database only. Run as the bootstrap administrator.
BEGIN;
CREATE EXTENSION IF NOT EXISTS vector;
CREATE SCHEMA IF NOT EXISTS companyos;
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='companyos_memory') THEN
  CREATE ROLE companyos_memory NOLOGIN NOSUPERUSER NOBYPASSRLS;
 END IF;
END $$;
CREATE TABLE IF NOT EXISTS companyos.notes (
 office text NOT NULL,
 source text NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 content text NOT NULL CHECK(length(content) BETWEEN 1 AND 2500),
 observed_at timestamptz NOT NULL,
 kind text NOT NULL CHECK(kind IN ('decision','result')),
 search tsvector GENERATED ALWAYS AS (to_tsvector('english',content)) STORED,
 embedding vector(384),
 encoder text,
 CHECK ((embedding IS NULL)=(encoder IS NULL)),
 PRIMARY KEY(office,source,revision)
);
CREATE INDEX IF NOT EXISTS notes_search ON companyos.notes USING gin(search);
ALTER TABLE companyos.notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE companyos.notes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS office_scope ON companyos.notes;
CREATE POLICY office_scope ON companyos.notes
 USING (office = current_setting('companyos.office',true))
 WITH CHECK (office = current_setting('companyos.office',true));
GRANT USAGE ON SCHEMA companyos TO companyos_memory;
GRANT SELECT,INSERT ON companyos.notes TO companyos_memory;
GRANT UPDATE(encoder,embedding) ON companyos.notes TO companyos_memory;

-- Disposable search projection. Accepted decisions remain in the append-only notes table.
CREATE TABLE IF NOT EXISTS companyos.reference_index (
 office text NOT NULL,
 id text NOT NULL,
 digest text NOT NULL,
 scope text NOT NULL CHECK(scope IN ('company','department','project','person')),
 target text NOT NULL,
 source text NOT NULL,
 recorded bigint,
 expires bigint,
 content text NOT NULL CHECK(length(content) BETWEEN 1 AND 1250),
 search tsvector GENERATED ALWAYS AS (to_tsvector('english',content)) STORED,
 embedding vector(384),
 encoder text,
 CHECK ((embedding IS NULL)=(encoder IS NULL)),
 PRIMARY KEY(office,id)
);
CREATE INDEX IF NOT EXISTS reference_search ON companyos.reference_index USING gin(search);
ALTER TABLE companyos.reference_index ENABLE ROW LEVEL SECURITY;
ALTER TABLE companyos.reference_index FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS current_office ON companyos.reference_index;
CREATE POLICY current_office ON companyos.reference_index
 USING (office=nullif(current_setting('companyos.office',true),''))
 WITH CHECK (office=nullif(current_setting('companyos.office',true),''));
GRANT SELECT,INSERT,DELETE,UPDATE ON companyos.reference_index TO companyos_memory;
COMMIT;
