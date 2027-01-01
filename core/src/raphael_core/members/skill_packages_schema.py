migrate_deleted_skills = """
BEGIN;
ALTER TABLE skill_packages ADD COLUMN deleted_skills TEXT NOT NULL DEFAULT '[]';
PRAGMA user_version = 135;
COMMIT;
"""
