# Adapted from milind-soni/OpenMausBot (Apache-2.0).

import base64
import inspect
import json
import re
import shlex
import secrets
from pathlib import PurePosixPath

from ..agent.plugins import PluginResult
from .vm import GUEST
from .vm_catalog import NOTICES

SCHEMA = {"type": "object", "properties": {
    "action": {"type": "string", "enum": ["import", "query", "chart", "list"]},
    "dataset": {"type": "string", "pattern": "^[A-Za-z][A-Za-z0-9_]{0,47}$"},
    "table": {"type": "string", "pattern": "^[A-Za-z][A-Za-z0-9_]{0,47}$"},
    "sources": {"type": "array", "minItems": 1, "maxItems": 20, "items": {"type": "string", "maxLength": 2000}, "description": "Workspace paths or attachment:<stored attachment ID>."},
    "sql": {"type": "string", "minLength": 1, "maxLength": 20000},
}, "required": ["action", "dataset"], "additionalProperties": False}
DEFINITION = {"description": "Keep a named dataset in your own computer between turns. Import workspace CSV, Excel (.xlsx) or Parquet files into a DuckDB table (multiple files union by column name), query SQL for a bounded table, list tables, or chart a two-column SELECT as an attachment. Use table to name an import. Dependencies install on first use in the workspace; no host access.", "parameters": SCHEMA}


def data_path(member_key):
    return f".raphael-data/members/{member_key}" if member_key is not None else ".raphael-data"


def is_member_chart(relative, member_key):
    return relative.parent == PurePosixPath(data_path(member_key)) and relative.match("chart-*.svg")


def command_for(arguments):
    from . import dataset_runtime
    source = base64.b64encode(inspect.getsource(dataset_runtime).encode()).decode()
    data = base64.b64encode(json.dumps(arguments).encode()).decode()
    runner = ("import base64;exec(compile(base64.b64decode(" + repr(source) + "),'<dataset>','exec'))")
    bootstrap = """import fcntl,os,pathlib,subprocess,sys
root=pathlib.Path('/home/cua/workspace').resolve()
folder=root/'.raphael-data'
folder.mkdir(exist_ok=True)
if folder.resolve().parent != root: raise SystemExit('dataset path refused')
env=folder/'venv'
if env.exists() and env.resolve().parent != folder.resolve(): raise SystemExit('environment path refused')
python=env/'bin/python'
lock=folder/'install.lock'
if lock.is_symlink(): raise SystemExit('environment lock refused')
with lock.open('a') as held:
 fcntl.flock(held,fcntl.LOCK_EX)
 if not python.exists(): subprocess.run([sys.executable,'-m','venv',str(env)],check=True)
 check=subprocess.run([str(python),'-c','import duckdb,openpyxl'],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
 if check.returncode: subprocess.run([str(python),'-m','pip','--disable-pip-version-check','install','duckdb==1.4.1','openpyxl==3.1.5'],check=True,stdout=sys.stderr)
os.execv(str(python),[str(python),'-c',RUNNER,DATA])
""".replace("RUNNER", repr(runner)).replace("DATA", repr(data))
    return "python3 -c " + shlex.quote(bootstrap)


def source_path(source, workspace, work):
    path = PurePosixPath(source)
    if (".." in path.parts or ":" in source or "\\" in source or "\0" in source
            or path.suffix.lower() not in (".csv", ".xlsx", ".parquet")):
        raise ValueError
    if path.is_relative_to(GUEST) and not path.is_relative_to(GUEST + "/members"):
        path = workspace / path.relative_to(GUEST)
    else:
        path = work / path
    if path.is_relative_to(workspace):
        return str(path.relative_to(GUEST))
    if path.is_relative_to(work):
        return str(path)
    raise ValueError


async def run_dataset(arguments, call, store=None, *, member_key=None, work_folder=None):
    from jsonschema import Draft202012Validator
    if not Draft202012Validator(SCHEMA).is_valid(arguments):
        return PluginResult(False, "bad_arguments")
    arguments = {**arguments, "sources": list(arguments.get("sources", []))}
    workspace = PurePosixPath(GUEST)
    if member_key is not None:
        if not isinstance(member_key, str) or not re.fullmatch(r'[0-9a-f]{16}', member_key):
            return PluginResult(False, 'bad_arguments')
        arguments['member_key'] = member_key
        if work_folder == GUEST:
            arguments["shared_root"] = True
        else:
            workspace = workspace / "members" / member_key
    work = PurePosixPath(work_folder) if work_folder else workspace
    folder = data_path(member_key)
    uploads = []
    for index, source in enumerate(arguments["sources"]):
        if source.startswith('attachment:'):
            try:
                path = store.owned_path(source.removeprefix('attachment:'))
                if path.suffix.lower() not in ('.csv', '.xlsx', '.parquet'):
                    raise ValueError
                destination = f'{folder}/imports/{secrets.token_hex(16)}{path.suffix.lower()}'
                uploads.append((destination, path.read_bytes()))
                arguments['sources'][index] = destination
            except Exception:
                return PluginResult(False, 'bad_arguments')
        else:
            try:
                arguments["sources"][index] = source_path(source, workspace, work)
            except ValueError:
                return PluginResult(False, "bad_arguments")
    command = command_for(arguments)
    if len(command) > 16000:
        return PluginResult(False, 'bad_arguments', 'Use a shorter query or fewer sources per import.')
    for destination, data in uploads:
        for offset in range(0, max(len(data), 1), 6000):
            encoded = base64.b64encode(data[offset:offset + 6000]).decode()
            script = ("import base64,os,pathlib;root=pathlib.Path('/home/cua/workspace').resolve();"
                      + (f"members=root/'.raphael-data/members';member=members/{member_key!r};"
                         "assert not members.is_symlink() and not member.is_symlink();"
                         "assert members.resolve().parent==root/'.raphael-data' and member.resolve().parent==members.resolve();"
                         if member_key is not None else "") +
                      f"path=root/{destination!r};"
                      + ("assert not path.parent.is_symlink() and not path.is_symlink();"
                         "assert path.resolve().is_relative_to(member.resolve());" if member_key is not None else "") +
                      "assert path.resolve().is_relative_to(root);path.parent.mkdir(parents=True,exist_ok=True);"
                      "assert path.resolve().is_relative_to(root);"
                      "partial=path.with_suffix('.part');assert not partial.is_symlink()\n"
                      f"with partial.open({'xb' if offset == 0 else 'r+b'!r}) as stream:\n"
                      f" assert stream.seek(0,os.SEEK_END)=={offset}\n"
                      f" stream.write(base64.b64decode({encoded!r}))\n"
                      + ("try:\n os.link(partial,path)\nfinally:\n partial.unlink()"
                         if offset + 6000 >= len(data) else ""))
            uploaded = await call('vm_exec', {'command':'python3 -c ' + shlex.quote(script), 'timeout_seconds':60})
            if not uploaded.ok or getattr(uploaded, "kind", None) in NOTICES:
                return uploaded
            try:
                if json.loads(uploaded.text).get('exit_code', 0) != 0:
                    return PluginResult(False, 'tool_error', 'The attachment could not be copied into the member workspace.')
            except ValueError:
                return PluginResult(False, 'protocol')
    result = await call("vm_exec", {"command": command, "timeout_seconds": 1800})
    if not result.ok or getattr(result, "kind", None) in NOTICES:
        return result
    try:
        process = json.loads(result.text)
        if process.get("exit_code", process.get("code", 0)) != 0:
            return PluginResult(False, "tool_error", "Dataset work failed in the member computer. Check the import, SQL or first-use dependency installation; no host operation was used.")
        data = json.loads(process.get("output", process.get("stdout", "{}")).splitlines()[0])
        if data.get("error"):
            return PluginResult(False, "tool_error", json.dumps(data))
        if path := data.pop("chart_path", None):
            attachment = await call("attach_file", {"path": path})
            return attachment
        return PluginResult(True, text=json.dumps(data, ensure_ascii=False))
    except (ValueError, TypeError, IndexError, AttributeError):
        return PluginResult(False, "protocol")
