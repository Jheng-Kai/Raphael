import mmap
import re
from datetime import date
from pathlib import Path

PROGRAM_SUFFIXES = (".js", ".mjs", ".cjs")
MODEL_HEAD = re.compile(rb'\{id:"claude-[a-z0-9.-]+",family:"[a-z]+",display_name:"')
MODEL_START = re.compile(rb'(?=\{id:"claude-[a-z0-9.-]+",family:"[a-z]+",display_name:")')
MODEL = re.compile(rb'\{id:"(?P<id>claude-[a-z0-9.-]+)",family:"(?P<family>[a-z]+)",display_name:"(?P<name>[^"]{1,60})"')
FIRST_PARTY = re.compile(rb'provider_ids:\{first_party:(?:"(?P<model>[\w./-]{1,200})"|null)')
CAPABILITIES = re.compile(rb'capabilities:\[([^\]]{0,2000})\]')
DEFAULT_EFFORT = re.compile(rb'default_effort:"(\w{1,10})"')
RETIREMENT = re.compile(rb'\{family:"[^"]{1,60}",name:"[^"]{1,80}",ids:\[(?P<ids>[^\]]{1,600})\],'
                        rb'status:"(?P<status>retired|deprecated)",date:"(?P<date>\d{4}-\d{2}-\d{2})"')
_READ = {}


def claude_program(command):
    if not command:
        return None
    last = Path(command[-1])
    return last if last.suffix.lower() in PROGRAM_SUFFIXES and last.is_file() else Path(command[0])


def parse_models(data):
    at = 0
    while True:
        at = data.find(b'{id:"claude-', at)
        if at < 0:
            return []
        if MODEL_HEAD.match(data[at:at + 160]):
            break
        at += 1
    block = data[at:at + 300_000]
    end = block.find(b"}]")
    models = []
    for chunk in MODEL_START.split(block if end < 0 else block[:end]):
        head, party = MODEL.match(chunk), FIRST_PARTY.search(chunk)
        if not head or not party or not party["model"]:
            continue
        capabilities = CAPABILITIES.search(chunk)
        flags = set(re.findall(rb'"([a-z0-9_]+)"', capabilities[1])) if capabilities else set()
        depths = [] if b"effort" not in flags else ["low", "medium", "high"] + (["xhigh"] if b"xhigh_effort" in flags else []) + \
            (["max"] if b"max_effort" in flags else [])
        default = DEFAULT_EFFORT.search(chunk)
        models.append({"id": head["id"].decode(), "family": head["family"].decode(), "name": head["name"].decode(),
                       "model": party["model"].decode(), "efforts": depths,
                       "default_effort": default[1].decode() if default else None})
    return models


def parse_retirements(data):
    at = 0
    while (at := data.find(b'status:"retired"', at)) >= 0:
        start = data.rfind(b'[{family:"', max(0, at - 8000), at)
        if start >= 0:
            block = data[start:start + 20_000]
            end = block.find(b"}]")
            found = {}
            for entry in RETIREMENT.finditer(block if end < 0 else block[:end]):
                for identifier in re.findall(rb'"([^"]+)"', entry["ids"]):
                    found[identifier.decode()] = (entry["status"].decode(), date.fromisoformat(entry["date"].decode()))
            if found:
                return found
        at += 1
    return None


def running(models, retirements, today):
    if retirements is None:
        return []
    kept = []
    for model in models:
        marks = [retirements[name] for name in (model["id"], model["model"]) if name in retirements]
        if any(status == "retired" or when <= today for status, when in marks):
            continue
        kept.append({**model, "retires": min((when for _, when in marks), default=None)})
    return kept


def claude_registry(command, today=None):
    try:
        program = claude_program(command)
        stat = program.stat()
        key = (str(program), stat.st_size, stat.st_mtime_ns)
        if key not in _READ:
            with open(program, "rb") as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as data:
                found = (parse_models(data), parse_retirements(data))
            _READ.clear()
            _READ[key] = found
        return running(*_READ[key], today or date.today())
    except Exception:  # noqa: BLE001
        return []
