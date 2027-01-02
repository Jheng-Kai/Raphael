from ..members.skill_packages_schema import migrate_deleted_skills
from .conversation_cleanup import keep_handed_work, migrate_kept_results
from .private_pages import migrate_private_pages
from .room_marks import migrate_room_marks

LATER_MIGRATIONS = {
    127: migrate_kept_results,
    128: keep_handed_work,
    133: migrate_private_pages,
    134: migrate_room_marks,
    135: migrate_deleted_skills,
    136: """
BEGIN;
CREATE INDEX turn_tool_events_skills ON turn_tool_events(tool) WHERE tool='skill_read';
CREATE INDEX spend_created ON spend(created_at_ms, cost_usd);
PRAGMA user_version = 136;
COMMIT;
""",
}
