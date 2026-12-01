import sys

MAC = sys.platform == "darwin"

_MAC_WORDS = (
    ("owner's own Windows computer", "owner's own Mac"),
    ("owner's Windows computer", "owner's Mac"),
    ("owner's Windows PC", "owner's Mac"),
    ("speaker's Windows computer", "speaker's Mac"),
    ("user's Windows computer", "user's Mac"),
    ("their Windows computer", "their Mac"),
    ("Windows settings page", "System Settings page"),
    ("File Explorer", "Finder"),
    ("the Settings app", "System Settings"),
    ("from the Start menu", "from the Applications folder"),
    ("(no Windows key, no alt+tab)", "(no alt chords, no app switching)"),
    ("Windows Credential Manager", "macOS Keychain"),
    ("Credential Manager", "Keychain"),
    ("This PC", "This Mac"),
    ("this PC", "this Mac"),
    ("Windows PC", "Mac"),
    ("Windows computer", "Mac"),
)


def mac_words(text: str) -> str:
    for windows, mac in _MAC_WORDS:
        text = text.replace(windows, mac)
    return text


def for_this_system(text: str) -> str:
    return mac_words(text) if MAC else text
