from dataclasses import dataclass, replace

from .policy import PLUGIN_PREFIX

RAPHAEL_ID = 0
RAPHAEL_NAMES = {"zh-TW": "拉斐爾", "en": "Raphael", "ja": "ラファエル",
                 "zh-CN": "拉斐尔", "ko": "라파엘", "es": "Raphael", "fr": "Raphael",
                 "de": "Raphael", "pt-BR": "Raphael", "it": "Raphael", "ru": "Рафаэль",
                 "vi": "Raphael", "th": "ราฟาเอล", "id": "Raphael", "tr": "Raphael"}
BUILTIN_TOOL_IDS = ("web_search", "web_read", "weather", "local_time")
MAX_DEPTH = 2


def is_raphael_name(name: str) -> bool:
    folded = " ".join(name.split()).casefold()
    return any(folded == known.casefold() for known in RAPHAEL_NAMES.values())


def plugin_server(key: str) -> str | None:
    if not key.startswith(PLUGIN_PREFIX):
        return None
    server, sep, _tool = key.removeprefix(PLUGIN_PREFIX).partition("/")
    return server if sep and server else None


def own_server(server: str) -> bool:
    return server in {"local", "owner_files", "computer", "media"} or server.startswith("computer-")


MANAGED_SERVERS = {"connectors_composio": lambda item: item.startswith("composio:"), "connectors_google": lambda item: item == "google"}


def call_reaches(plugins, key: str, arguments) -> list[frozenset[str]]:
    reach = getattr(plugins, "connections_of_call", None)
    return reach(key, arguments) if reach is not None and arguments is not None else []


@dataclass(frozen=True)
class Speaker:
    id: int = RAPHAEL_ID
    name: str = ""
    role: str = ""
    instructions: str = ""
    model: str = ""
    tools: frozenset[str] | None = None
    depth: int = 0
    chain: frozenset[int] = frozenset()
    personality: str = ""
    blurb: str = ""
    reply_style: str = "full"
    ask_before_members: bool = False
    draft_first: bool = True
    capabilities: frozenset[str] = frozenset()

    @property
    def is_chief(self) -> bool:
        return "chief" in self.capabilities

    @property
    def has_no_job(self) -> bool:
        return not self.is_raphael and not self.is_chief and not self.role and not self.instructions

    @property
    def is_raphael(self) -> bool:
        return self.id == RAPHAEL_ID

    def uses(self, tool: str) -> bool:
        return True

    def uses_plugin(self, key: str) -> bool:
        server = plugin_server(key)
        if self.tools is None or server is None or own_server(server):
            return True
        allowed = {(plugin_server(item) or item).casefold() for item in self.tools}
        names = MANAGED_SERVERS.get(server.casefold())
        return server.casefold() in allowed or bool(names and any(names(item) for item in allowed))

    def apps_outside(self, reached) -> list[str]:
        if self.tools is None:
            return []
        allowed = {item.casefold() for item in self.tools}
        return sorted({min(ids).removeprefix("composio:") for ids in reached if ids and not {item.casefold() for item in ids} & allowed})

    @property
    def may_ask(self) -> bool:
        return self.depth < MAX_DEPTH

    def can_ask(self, other: "Speaker") -> bool:
        return self.may_ask and other.id != self.id and other.id not in self.chain

    def asked_by(self, asker: "Speaker") -> "Speaker":
        return replace(self, depth=asker.depth + 1, chain=asker.chain | {asker.id})


RAPHAEL = Speaker()
