import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "src" / "raphael_core"
STORE_METHODS = {"path", "owned_path", "resolve", "save", "save_async", "select", "share", "_write"}
ATTACHMENT_RECEIVERS = {"attachment_store", "_attachment_store", "attachments", "_attachments"}
STORE_RECEIVERS = {
    "computer/attachment_transfer.py", "computer/datasets.py", "services/artifacts.py",
    "services/attachment_store.py", "services/generation.py", "members/avatar_generation.py",
}
OWNER_PATHS = {
    ("services/attachment_store.py", name, method) for name, method in (
        ("_keep_reference", "path"), ("owned_path", "path"), ("resolve", "path"), ("info", "path"),
        ("get", "path"), ("copy_path", "path"), ("open_path", "path"),
    )
}
OWNER_PATHS |= {
    ("agent/service.py", "_ask", "resolve"),
    ("members/rooms.py", "_send", "resolve"),
    ("agent/service.py", "resume_on_computer", "resolve"),
}
WRITERS = {
    ("agent/service.py", "ask", "save_async"),
    ("agent/service.py", "_queue_ask", "save_async"),
    ("agent/service.py", "answer_for", "share"),
    ("background/tasks.py", "accept_handoff", "share"),
    ("computer/attachment_transfer.py", "attach_local", "save_async"),
    ("computer/vm_tools.py", "_call", "save_async"),
    ("members/rooms.py", "_send", "save_async"),
    ("members/rooms.py", "post", "share"),
    ("services/attachment_store.py", "save", "_write"),
    ("services/attachment_store.py", "save_async", "_write"),
    ("services/attachment_store.py", "save_async", "save"),
    ("services/generation.py", "make", "save"),
    ("services/generation.py", "_subscription", "save"),
    ("services/generation.py", "_backend", "save"),
    ("services/speech_output.py", "_cached_audio", "save_async"),
}

REQUIRED = {
    ("services/attachment_store.py", "save"): {"_write", "_record_saved"},
    ("services/attachment_store.py", "save_async"): {"_write", "_record_saved"},
    ("services/attachment_store.py", "_record_saved"): {"_register_owner"},
    ("services/attachment_store.py", "_keep_reference"): {"owned_path"},
    ("services/attachment_store.py", "upload"): {"_register_owner"},
    ("services/attachment_store.py", "owned_path"): {"check_ownership"},
    ("services/attachment_store.py", "select"): {"owned_path"},
    ("services/attachment_store.py", "resolve_owned"): {"owned_path"},
    ("agent/data_floor.py", "access"): {"check_ownership"},
    ("app.py", "__init__"): {"owned_path"},
    ("agent/service.py", "_queue_ask"): {"save_async"},
    ("agent/service.py", "_restore_queued_ask"): {"owned_path"},
    ("agent/service.py", "resume_on_computer"): {"owned_path"},
    ("agent/service.py", "_stored_path"): {"owned_path"},
    ("agent/service.py", "_narrated"): {"_stored_path"},
    ("agent/service.py", "execute"): {"owned_path", "_stored_path", "read_attachment"},
    ("agent/service.py", "_inputs"): {"_stored_path", "read_attachment"},
    ("agent/service.py", "team_tool"): {"files_to_pass"},
    ("agent/service.py", "answer_for"): {"share"},
    ("background/run.py", "_read_attachment"): {"owned_path", "read_attachment"},
    ("background/service.py", "_carry_out"): {"owned_path"},
    ("background/service.py", "_original_files"): {"owned_path"},
    ("background/service.py", "handoff"): {"files_to_pass", "accept_handoff"},
    ("background/service.py", "_execute_scoped"): {"earlier_entries", "resolve_owned"},
    ("background/tasks.py", "accept_handoff"): {"share"},
    ("members/rooms.py", "_send"): {"save_async"},
    ("members/rooms.py", "post"): {"files_to_pass", "share"},
    ("members/avatar_generation.py", "_generate"): {"owned_path"},
    ("native_journeys.py", "vm_smoke"): {"owned_path"},
    ("computer/attachment_transfer.py", "place_attachment"): {"select", "owned_path", "transfer_name", "place", "place_remote"},
    ("computer/attachment_transfer.py", "attach_local"): {"save_async"},
    ("computer/vm_tools.py", "_call"): {"save_async", "place_attachment"},
    ("computer/host_computer.py", "call"): {"attach_local", "place_attachment", "active_scope", "take_downloads"},
    ("computer/host_computer.py", "attach_downloads"): {"attach_local"},
    ("computer/datasets.py", "run_dataset"): {"owned_path"},
    ("messaging/links.py", "__call__"): {"owned_path"},
    ("services/artifacts.py", "artifact_payload"): {"owned_path"},
    ("services/artifacts.py", "turn_files"): {"owned_path"},
    ("services/generation.py", "make"): {"owned_path", "save"},
    ("services/generation.py", "_subscription"): {"save"},
    ("services/generation.py", "_backend"): {"save"},
    ("services/generation_tools.py", "call"): {"owned_path"},
    ("services/speech_output.py", "_cached_audio"): {"owned_path", "save_async"},
    ("services/video.py", "place"): {"place_copy"},
}


def identifier(node):
    return node.attr if isinstance(node, ast.Attribute) else node.id if isinstance(node, ast.Name) else None


class Inventory(ast.NodeVisitor):
    def __init__(self, module):
        self.module = module
        self.functions = ["<module>"]
        self.store_calls = set()
        self.calls = {}

    def visit_FunctionDef(self, node):
        self.functions.append(node.name)
        self.generic_visit(node)
        self.functions.pop()

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_Name(self, node):
        for name in self.functions:
            self.calls.setdefault((self.module, name), set()).add(node.id)

    def visit_Attribute(self, node):
        receiver = identifier(node.value)
        for name in self.functions:
            self.calls.setdefault((self.module, name), set()).add(node.attr)
        if node.attr in STORE_METHODS and (
            receiver in ATTACHMENT_RECEIVERS
            or self.module in STORE_RECEIVERS and receiver == "store"
            or self.module == "services/attachment_store.py" and receiver == "self"
        ):
            self.store_calls.add((self.module, self.functions[-1], node.attr))
        self.generic_visit(node)

    def violations(self):
        return {entry for entry in self.store_calls
                if entry[2] in {"path", "resolve"} and entry not in OWNER_PATHS
                or entry[2] in {"save", "save_async", "share", "_write"} and entry not in WRITERS}


def test_every_attachment_path_uses_the_ownership_boundary():
    calls = {}
    unguarded = set()
    for path in ROOT.rglob("*.py"):
        inventory = Inventory(path.relative_to(ROOT).as_posix())
        inventory.visit(ast.parse(path.read_bytes(), filename=str(path)))
        calls.update(inventory.calls)
        unguarded.update(inventory.violations())
    assert not unguarded
    assert {entry: required - calls.get(entry, set()) for entry, required in REQUIRED.items()
            if required - calls.get(entry, set())} == {}


def test_inventory_flags_a_new_reader_that_bypasses_the_ownership_boundary():
    inventory = Inventory("computer/new_transfer.py")
    inventory.visit(ast.parse("def new_transfer(self, key):\n    return self.attachments.path(key).read_bytes()"))
    assert inventory.violations() == {("computer/new_transfer.py", "new_transfer", "path")}


def test_inventory_flags_a_new_writer_that_bypasses_the_ownership_boundary():
    inventory = Inventory("computer/new_transfer.py")
    inventory.visit(ast.parse("def new_transfer(self, file):\n    return self.attachments._write(file)"))
    assert inventory.violations() == {("computer/new_transfer.py", "new_transfer", "_write")}
