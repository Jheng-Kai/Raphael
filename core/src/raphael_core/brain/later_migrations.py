from .conversation_cleanup import keep_handed_work, migrate_kept_results
from .private_pages import migrate_private_pages

LATER_MIGRATIONS = {
    127: migrate_kept_results,
    128: keep_handed_work,
    133: migrate_private_pages,
}
