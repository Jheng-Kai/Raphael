import json
import os
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path

STATUSES = {"INITIALIZING", "INITIATED", "ACTIVE", "FAILED", "EXPIRED", "INACTIVE", "REVOKED"}


def is_access(access) -> bool:
    members = access.get("members") if isinstance(access, dict) else None
    return (isinstance(access, dict) and set(access) == {"members", "enabled"} and type(access["enabled"]) is bool
            and (members == "all" or (isinstance(members, list) and all(type(m) is int and m >= 0 for m in members))))


@dataclass
class Connector:
    id: str
    kind: str
    status: str = "INACTIVE"
    enabled: bool = True
    name: str = ""
    description: str = ""
    logo: str = ""
    accounts: list[dict] = field(default_factory=list)
    disabled_tools: list[str] = field(default_factory=list)
    enabled_tools: list[str] = field(default_factory=list)
    draft_only: bool = False
    gmail: str = "write"
    calendar: str = "write"
    granted_scopes: list[str] = field(default_factory=list)
    auth_config_id: str = ""
    last_used_at: int = 0


class ConnectorStore:
    def __init__(self, directory: Path) -> None:
        self.path = directory / "connectors.json"
        self.user_id = "raphael_" + str(uuid.uuid4())
        self.session_id = ""
        self.config_version: int | None = None
        self.connectors: dict[str, Connector] = {}
        self.composio_access = {"members": "all", "enabled": True}
        try:
            raw = json.loads(self.path.read_text(encoding="utf-8"))
            if not isinstance(raw, dict) or raw.get("version") != 1:
                raise ValueError("Invalid connector store")
            self.user_id = raw["user_id"]
            if not isinstance(self.user_id, str) or not self.user_id.startswith("raphael_"):
                raise ValueError("Invalid connector identity")
            self.session_id = raw.get("session_id", "")
            self.config_version = raw.get("config_version")
            access = raw.get("composio_access", self.composio_access)
            if not is_access(access):
                raise ValueError("Invalid Composio access")
            self.composio_access = access
            for item in raw.get("connectors", []):
                connector = Connector(**item)
                if connector.kind not in ("composio", "google") or connector.status not in STATUSES:
                    raise ValueError("Invalid connector")
                self.connectors[connector.id] = connector
        except FileNotFoundError:
            self.save()
        except (ValueError, TypeError, KeyError):
            raise ValueError("Could not read connector configuration") from None

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        raw = {"version": 1, "user_id": self.user_id, "session_id": self.session_id,
               "config_version": self.config_version, "composio_access": self.composio_access,
               "connectors": [asdict(c) for c in self.connectors.values()]}
        temporary = self.path.with_suffix(".json.tmp")
        temporary.write_text(json.dumps(raw, indent=2), encoding="utf-8")
        os.replace(temporary, self.path)
