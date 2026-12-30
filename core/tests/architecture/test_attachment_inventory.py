import ast
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2] / "src" / "raphael_core"
STORE_METHODS = {"path", "owned_path", "resolve", "save", "save_async", "select", "share", "_write",
                 "save_tool_result", "read_tool_result"}
ATTACHMENT_RECEIVERS = {"attachment_store", "_attachment_store", "attachments", "_attachments"}
STORE_RECEIVERS = {
    "agent/attachment_inputs.py", "computer/attachment_transfer.py", "computer/datasets.py", "services/artifacts.py",
    "services/attachment_store.py", "services/generation.py", "members/avatar_generation.py",
}
OWNER_PATHS = {
    ("services/attachment_store.py", name, method) for name, method in (
        ("stage_input", "path"), ("owned_path", "path"), ("resolve", "path"),
    )
}
OWNER_PATHS |= {
    ("agent/attachment_inputs.py", "composer_files", "resolve"),
    ("members/rooms.py", "_send", "resolve"),
}
WRITERS = {
    ("agent/service.py", "_record", "share"),
    ("background/delegate_results.py", "finish", "share"),
    ("background/tasks.py", "accept_handoff", "share"),
    ("computer/attachment_transfer.py", "attach_local", "save_async"),
    ("computer/vm_tools.py", "_call", "save_async"),
    ("members/rooms.py", "post", "share"),
    ("services/attachment_store.py", "save", "_write"),
    ("services/attachment_store.py", "persist", "_write"),
    ("services/attachment_store.py", "save_async", "save"),
    ("services/attachment_store.py", "stage_input", "save_async"),
    ("services/attachment_store.py", "save_tool_result", "save"),
    ("services/attachment_store.py", "keep_tool_result", "save_tool_result"),
    ("services/generation.py", "make", "save"),
    ("services/generation.py", "_subscription", "save"),
    ("services/generation.py", "_backend", "save"),
    ("services/speech_output.py", "_cached_audio", "save_async"),
}

REQUIRED = {
    ("services/attachment_store.py", "save"): {"_write", "_record_saved"},
    ("services/attachment_store.py", "save_async"): {"persist"},
    ("services/attachment_store.py", "persist"): {"_write", "_record_saved"},
    ("services/attachment_store.py", "_record_saved"): {"_register_owner"},
    ("services/attachment_store.py", "save_tool_result"): {"result_store", "owned_path", "save"},
    ("services/attachment_store.py", "read_tool_result"): {"owned_path"},
    ("agent/tools.py", "read_result_attachment"): {"read_tool_result"},
    ("services/attachment_store.py", "_keep_reference"): {"owned_path"},
    ("services/attachment_store.py", "stage_input"): {"owned_path", "save_async"},
    ("services/attachment_store.py", "claim_inputs"): {"check_ownership"},
    ("services/attachment_store.py", "upload"): {"_register_owner"},
    ("services/attachment_store.py", "owned_path"): {"check_ownership"},
    ("services/attachment_store.py", "select"): {"owned_path"},
    ("services/attachment_store.py", "resolve_owned"): {"owned_path"},
    ("services/attachment_store.py", "info"): {"owned_path"},
    ("services/attachment_store.py", "get"): {"owned_path"},
    ("services/attachment_store.py", "copy_path"): {"owned_path"},
    ("services/attachment_store.py", "read"): {"owned_path"},
    ("services/attachment_store.py", "open_path"): {"owned_path"},
    ("services/attachment_store.py", "original_place"): {"owned_path"},
    ("app.py", "__init__"): {"owned_path"},
    ("agent/service.py", "_queue_ask"): {"_stage_inputs", "_admitted"},
    ("agent/service.py", "_admitted"): {"_claim_inputs"},
    ("agent/service.py", "_stage_inputs"): {"stage_input"},
    ("agent/service.py", "_claim_inputs"): {"claim_inputs"},
    ("agent/service.py", "_restore_queued_ask"): {"owned_path"},
    ("agent/service.py", "_stored_path"): {"owned_path"},
    ("agent/service.py", "_narrated"): {"_stored_path"},
    ("agent/service.py", "_ask"): {"composer_files"},
    ("agent/side_chat.py", "_take"): {"composer_files", "ask"},
    ("agent/service.py", "execute"): {"read_input", "read_result_attachment"},
    ("agent/attachment_inputs.py", "read_input"): {"owned_path", "read_bytes", "read_attachment"},
    ("agent/attachment_inputs.py", "previous_inputs"): {"earlier_entries", "earlier_files"},
    ("agent/service.py", "team_tool"): {"files_to_pass"},
    ("agent/service.py", "answer_for"): {"_record"},
    ("agent/service.py", "_record"): {"share"},
    ("background/run.py", "_read_attachment"): {"owned_path", "read_attachment"},
    ("background/service.py", "_carry_out"): {"owned_path"},
    ("background/service.py", "_original_files"): {"owned_path"},
    ("background/service.py", "handoff"): {"files_to_pass", "accept_handoff"},
    ("background/delegate_results.py", "finish"): {"share"},
    ("background/service.py", "_execute_scoped"): {"earlier_entries", "resolve_owned"},
    ("background/tasks.py", "accept_handoff"): {"share"},
    ("members/rooms.py", "_send"): {"stage_input", "claim_inputs"},
    ("members/rooms.py", "post"): {"files_to_pass", "share"},
    ("members/avatar_generation.py", "_generate"): {"owned_path"},
    ("phone_members.py", "edit_member"): {"claim_inputs", "owned_path"},
    ("phone_files.py", "private_file"): {"owned_path"},
    ("phone_files.py", "room_file"): {"owned_path"},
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
    ("services/generation_tools.py", "call"): {"select"},
    ("services/speech_output.py", "_cached_audio"): {"owned_path", "save_async"},
    ("services/video.py", "place"): {"place_copy"},
}


def identifier(node):
    return node.attr if isinstance(node, ast.Attribute) else node.id if isinstance(node, ast.Name) else None


class Inventory(ast.NodeVisitor):
    def __init__(self, module):
        self.module = module
        self.functions = ["<module>"]
        self.aliases = [set()]
        self.store_calls = set()
        self.calls = {}

    def visit_FunctionDef(self, node):
        self.functions.append(node.name)
        self.aliases.append(set())
        self.generic_visit(node)
        self.aliases.pop()
        self.functions.pop()

    visit_AsyncFunctionDef = visit_FunctionDef

    def is_store(self, node):
        name = identifier(node)
        return (name in ATTACHMENT_RECEIVERS
                or any(name in aliases for aliases in self.aliases)
                or self.module in STORE_RECEIVERS and name == "store"
                or self.module == "services/attachment_store.py" and name == "self")

    def visit_Assign(self, node):
        if self.is_store(node.value):
            self.aliases[-1].update(name for target in node.targets if (name := identifier(target)))
        self.generic_visit(node)

    def visit_Call(self, node):
        method = identifier(node.func)
        dispatched = [identifier(node.args[0])] if method == "to_thread" and node.args else []
        for name in self.functions:
            self.calls.setdefault((self.module, name), set()).update([method, *dispatched])
        if method in STORE_METHODS and isinstance(node.func, ast.Attribute) and self.is_store(node.func.value):
            self.store_calls.add((self.module, self.functions[-1], method))
        self.generic_visit(node)

    def violations(self):
        return {entry for entry in self.store_calls
                if entry[2] in {"path", "resolve"} and entry not in OWNER_PATHS
                or entry[2] in {"save", "save_async", "share", "_write", "save_tool_result"} and entry not in WRITERS}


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


def test_inventory_flags_an_unchecked_reader_with_a_renamed_store_receiver():
    inventory = Inventory("computer/new_transfer.py")
    inventory.visit(ast.parse(
        "def new_transfer(self, key):\n    files = self.attachments\n    return files.path(key).read_bytes()"))
    assert inventory.violations() == {("computer/new_transfer.py", "new_transfer", "path")}


def test_inventory_requires_the_guard_to_be_called():
    module = "services/attachment_store.py"
    inventory = Inventory(module)
    inventory.visit(ast.parse(
        "def owned_path(self, key):\n    guard = check_ownership\n    return self.path(key)"))
    assert REQUIRED[module, "owned_path"] - inventory.calls[module, "owned_path"] == {"check_ownership"}
