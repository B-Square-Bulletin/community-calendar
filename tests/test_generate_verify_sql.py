#!/usr/bin/env python3
"""The fork verification checklist describes the final schema (#341).

Migrations are append-only, so the initial schema still contains the
CREATE statements for objects a later migration dropped. The generator must
subtract those drops, or a fork operator is told to recreate objects the
migration set removes.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
sys.path.insert(0, str(Path(__file__).parent.parent / "scripts"))

import generate_verify_sql as gvs


def test_dropped_index_is_not_required(monkeypatch, tmp_path):
    ddl = tmp_path / "ddl"
    migrations = tmp_path / "migrations"
    ddl.mkdir()
    migrations.mkdir()
    (ddl / "01.sql").write_text(
        "CREATE TABLE t (id int, uid text);\n"
        "CREATE UNIQUE INDEX t_uid_idx ON t (uid);\n"
        "CREATE INDEX t_keep_idx ON t (id);\n"
    )
    (migrations / "0001.sql").write_text("DROP INDEX CONCURRENTLY IF EXISTS public.t_uid_idx;\n")
    monkeypatch.setattr(gvs, "DDL_DIR", ddl)
    monkeypatch.setattr(gvs, "MIGRATIONS_DIR", migrations)

    _, _, _, indexes, _, _, _ = gvs.parse_ddl_files()

    assert "t_uid_idx" not in indexes
    assert "t_keep_idx" in indexes
