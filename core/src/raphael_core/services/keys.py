import logging
from collections.abc import Callable

from ..brain.secrets import CredentialKeyStore, KeyStore, MemoryKeyStore

logger = logging.getLogger(__name__)

KEYED_SERVICES = (
    "brave", "tavily", "exa", "firecrawl", "jina", "parallel", "keenable",
    "perplexity", "openai", "openrouter-media", "xai", "elevenlabs", "mistral", "gemini",
    "deepinfra", "groq", "fal", "krea", "meta-ai", "firecrawl-selfhosted", "browserbase", "browserbase-project",
    "fish_audio", "browser-use", "modal-token-id", "modal-token-secret", "daytona", "vercel",
)
CREDENTIAL_PREFIX = "Raphael service"


class KeyRefused(ValueError):
    def __init__(self, kind: str) -> None:
        super().__init__(kind)
        self.kind = kind


def checked_key(key: str) -> str:
    text = key.strip()
    if not text:
        raise KeyRefused("blank")
    if any(char.isspace() or not char.isprintable() for char in text):
        raise KeyRefused("characters")
    return text


class ServiceKeys:
    def __init__(self, store_for: Callable[[str], KeyStore]) -> None:
        self._store_for = store_for
        self._stores: dict[str, KeyStore] = {}

    def _store(self, service: str) -> KeyStore:
        if service not in KEYED_SERVICES:
            raise KeyRefused("service")
        if service not in self._stores:
            self._stores[service] = self._store_for(service)
        return self._stores[service]

    def get(self, service: str) -> str | None:
        store = self._store(service)
        try:
            key = store.get()
        except Exception as exc:
            logger.warning("The key store of a service failed: %s", type(exc).__name__)
            return None
        return key if key and key.strip() else None

    def has(self, service: str) -> bool:
        store = self._store(service)
        try:
            return store.filled()
        except Exception as exc:
            logger.warning("The key store of a service failed: %s", type(exc).__name__)
            return False

    def set(self, service: str, key: str) -> None:
        store = self._store(service)
        store.set(checked_key(key))

    def clear(self, service: str) -> None:
        self._store(service).clear()


def credential_keys() -> ServiceKeys:
    return ServiceKeys(
        lambda service: CredentialKeyStore(service=f"{CREDENTIAL_PREFIX} {service}", username="key")
    )


def memory_keys() -> ServiceKeys:
    return ServiceKeys(lambda service: MemoryKeyStore())
