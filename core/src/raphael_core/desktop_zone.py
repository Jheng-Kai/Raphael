import asyncio
import logging
from datetime import tzinfo
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

logger = logging.getLogger(__name__)


class DesktopZone:
    def __init__(self, tz: tzinfo | None = None) -> None:
        self.tz = tz
        self.name = getattr(tz, "key", None)
        self.changed = None
        self.sync_task = None

    def __call__(self) -> tzinfo | None:
        return ZoneInfo(self.name) if self.name else self.tz

    def note(self, name: str) -> None:
        try:
            zone = ZoneInfo(name)
        except (ValueError, ZoneInfoNotFoundError):
            return
        changed = self.name != zone.key
        self.name = zone.key
        if changed and self.changed:
            self.sync_task = asyncio.create_task(self._sync())

    async def _sync(self):
        try:
            await self.changed()
        except Exception as exc:
            logger.warning("Desktop time zone sync failed: %s", type(exc).__name__)
