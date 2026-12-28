import re

PROJECT = "\n\n# Project\n\nThe project folder of this work is {}."


def latest_executable(root, pattern):
    choices = []
    for path in root.glob("*/" + pattern):
        try:
            if path.is_file():
                folder = path.relative_to(root).parts[0]
                version = tuple(map(int, re.findall(r"[0-9]+", folder)))
                choices.append((version, path.stat().st_mtime_ns, path))
        except OSError:
            continue
    return max(choices)[2] if choices else None


class Brain:
    id = ""
    executable = ""
    login = ()
    low_priority = True
    sandbox = None
    searches = False
    purge = None
    rewind_marker = None
    one_session_at_any_effort = False

    @property
    def login_command(self):
        return " ".join([self.executable, *self.login])

    def roots(self, brains):
        return []

    def find(self, brains):
        return brains._search(self.executable, self.roots(brains))

    def credential_files(self, brains):
        return ()

    def store(self, brains):
        return None

    def models(self, brains):
        return []

    def model(self, brains, reference, model):
        return model

    def workspace(self, member_root, conversation_id):
        return member_root / str(conversation_id) / self.id

    def meter(self, loop, usage, main, *, resumed):
        return [(main, self.spent(usage), {"grain": "turn"})] if usage and not loop._attempt_requests else []

    async def stop(self, driver):
        pass

    def forget(self, driver, launch):
        pass

    def result_failed(self, packet):
        return packet.get("is_error") or packet.get("subtype") != "success"
