migrate_private_pages = """
BEGIN;
CREATE TABLE computer_private_pages (
    host TEXT NOT NULL,
    unit TEXT NOT NULL,
    seat TEXT NOT NULL,
    page TEXT NOT NULL,
    tab TEXT NOT NULL,
    origins TEXT NOT NULL,
    refs TEXT NOT NULL,
    window_id INTEGER,
    PRIMARY KEY (host, unit, seat, page, tab)
);
PRAGMA user_version = 133;
COMMIT;
"""
