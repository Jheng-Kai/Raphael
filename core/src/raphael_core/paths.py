import os
import sys
from pathlib import Path

from .storage import owner_only_directory


def local_storage_root(path) -> Path:
    root = Path(path).absolute()
    resolved = root.resolve()
    def ordinary(value):
        text = str(value)
        if text.startswith("\\\\?\\UNC\\"):
            return Path("\\\\" + text[8:])
        return Path(text[4:]) if text.startswith("\\\\?\\") else value
    if (root.is_symlink() or root.is_junction()
            or ordinary(resolved) != ordinary(root)):
        raise ValueError("outside_workspace")
    return resolved


def data_dir() -> Path:
    override = os.environ.get("RAPHAEL_DATA_DIR")
    if override:
        path = Path(override)
    elif sys.platform == "win32":
        path = Path(os.environ["APPDATA"]) / "Raphael"
    elif sys.platform == "darwin":
        path = Path.home() / "Library" / "Application Support" / "Raphael"
    else:
        raise RuntimeError(f"No default data directory on {sys.platform}: set RAPHAEL_DATA_DIR")
    owner_only_directory(path)
    return path


def local_dir() -> Path:
    if sys.platform == "win32":
        return Path(os.environ["LOCALAPPDATA"]) / "Raphael"
    if sys.platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "Raphael"
    raise RuntimeError(f"No default local directory on {sys.platform}: set RAPHAEL_DATA_DIR")


def models_dir(base: Path | None = None) -> Path:
    override = os.environ.get("RAPHAEL_MODELS_DIR")
    if override:
        return Path(override)
    if base is not None:
        return base / "models"
    if os.environ.get("RAPHAEL_DATA_DIR"):
        return data_dir() / "models"
    return local_dir() / "models"


def db_path(base: Path | None = None) -> Path:
    return (data_dir() if base is None else base) / "raphael.db"


def memory_dir(base: Path | None = None) -> Path:
    if base is None:
        override = os.environ.get("RAPHAEL_DATA_DIR")
        if not override:
            return local_dir() / "memory"
        base = Path(override)
    return machine_dir(base) / "memory"


def machine_dir(base: Path) -> Path:
    roaming, local = os.environ.get("APPDATA"), os.environ.get("LOCALAPPDATA")
    if roaming and local and _same_folder(base.parent, Path(roaming)):
        return Path(local) / base.name
    return base


def _same_folder(a: Path, b: Path) -> bool:
    return os.path.normcase(os.path.normpath(a)) == os.path.normcase(os.path.normpath(b))
