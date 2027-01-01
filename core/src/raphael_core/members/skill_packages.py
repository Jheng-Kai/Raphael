import asyncio
import json
import os
import shutil
import tempfile
import uuid
from contextlib import ExitStack
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from ..bots.homes import atomic, digest, redact_secrets
from .capabilities import MAX_SKILL_BYTES, parse_skill, skill_metadata
from .skill_errors import not_utf8, oversized_file
from .skill_names import family, normalize_skill_name, unique_skill_name, with_name
from .skill_library import MAX_SCAN_ENTRIES, SHARED, stage_files, walk
from .skill_plugins import folded_path, inside_folder
from .skill_sources import validate_files
from .skill_updates import checked, unchanged
from .skills import skill_plugin, stored_skill_name
from .store import MemberError


def refetchable(origin, source):
    if origin != "source":
        return False
    if source.startswith("local:"):
        return Path(source[6:]).exists()
    from . import skill_git
    from .skill_github import refetchable as github

    return skill_git.is_address(source) or github(source)


def refreshable(origin, source, skills):
    if origin == "group":
        return bool(skills) and all(refetchable("source", skill["_source"]) for skill in skills)
    return refetchable(origin, source)


def selects_skill(source, skill_source):
    if source.startswith("local:"):
        path = Path(source[6:])
        return path.name == "SKILL.md" or (path / "SKILL.md").is_file()
    from .skill_github import selected_skill

    return selected_skill(source, skill_source) is not None


def local_skill_folders(source, documents):
    from .skill_sources import local_path

    root = local_path(source)
    if not root.is_dir() or (root / "SKILL.md").is_file():
        return
    folders = []
    for folder, dirs, _ in walk(root, [MAX_SCAN_ENTRIES], hidden=True):
        if os.path.lexists(folder / "SKILL.md"):
            folders.append(folder)
            dirs.clear()
    if len(folders) != len(documents):
        raise MemberError("source", "the skill folders changed during import")
    for folder, (_, files) in zip(sorted(folders), documents):
        files.folder = folder.relative_to(root).as_posix() + "/"


def deleted_skills(row):
    entries = json.loads(row["deleted_skills"])
    return {entry["name"].casefold() for entry in entries}, {folded_path(entry["path"]) for entry in entries if entry["path"]}


def mirrored_revisions(homes):
    path = homes.safe(homes.state(SHARED) / "skills.json")
    if not path.exists():
        return {}
    return {item["id"]: item.get("revision") for item in json.loads(path.read_text(encoding="utf-8"))}


def installed_text(path):
    try:
        with path.open("rb") as stream:
            data = stream.read(MAX_SKILL_BYTES + 1)
    except FileNotFoundError:
        return None
    if len(data) > MAX_SKILL_BYTES:
        raise oversized_file("SKILL.md", len(data), MAX_SKILL_BYTES)
    return data


@dataclass
class InstalledSkill:
    path: Path
    info: dict
    revision: str | None
    edits: bytes | None


def restore_file(backup, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    backup.rename(path)


def told_apart(held, new):
    for one, other in zip(held, new):
        if one and other and one != other:
            return one, other
    return next((one for one in held if one), ""), next((other for other in new if other), "")


def taken_by(conn, member, stored, incoming="", *, incoming_version="", incoming_source="", own_key=None):
    row = conn.execute(
        "SELECT s.enabled, s.package_key, p.enabled AS package_enabled, COALESCE(t.name,p.name) AS package, t.version AS version, "
        "COALESCE(t.source,p.source) AS source FROM member_skills s "
        "LEFT JOIN skill_packages p ON p.key=s.package_key LEFT JOIN skill_sets t ON t.id=s.set_id "
        "WHERE s.member_id=? AND s.name=? COLLATE NOCASE", (member, stored)).fetchone()
    text = f"a skill named {stored} already exists"
    package = row["package"] if row and row["package"] else ""
    off = bool(package and (not row["enabled"] or row["package_enabled"] == 0))
    if package and row["package_key"] != own_key and (package.casefold() == incoming.casefold() or conn.execute(
            "SELECT COUNT(*) FROM skill_packages WHERE name=? COLLATE NOCASE", (package,)).fetchone()[0] > 1):
        held_detail, new_detail = told_apart(*(tuple(part.removeprefix("local:") for part in parts)
                                               for parts in ((row["version"] or "", row["source"] or ""), (incoming_version, incoming_source))))
        held_detail, new_detail = (detail if detail.casefold() != package.casefold() else "" for detail in (held_detail, new_detail))
        package = f"{package} ({held_detail})" if held_detail else package
        incoming = f"{incoming} ({new_detail})" if incoming and new_detail else incoming
    if package:
        text += f' in the package "{package}"'
        if off:
            text += " (switched off)"
    if incoming:
        text += f', and the package "{incoming}" has one too'
    return MemberError("taken", text, reason="clash", skill=stored, held_by=package, off=off, incoming=incoming), package


class SkillPackages:
    def __init__(self, capabilities):
        self.cap = capabilities
        self.conn = capabilities.conn

    def validate_access(self, access):
        if access == "all":
            return
        if not isinstance(access, list) or any(type(i) is not int for i in access) or len(set(access)) != len(access):
            raise MemberError("access", "access must be all or distinct member ids")
        if set(access) - {0} - {m.id for m in self.cap.members.members()}:
            raise MemberError("access", "access contains an unknown member")

    def row(self, key):
        if not isinstance(key, str):
            raise MemberError("key", "give the package key")
        row = self.conn.execute("SELECT * FROM skill_packages WHERE key=?", (key,)).fetchone()
        if row is None:
            raise MemberError("not_found", "no such skill package")
        return row

    def _view_inputs(self, key):
        row = self.row(key)
        skills = [{"id": s["id"], "name": s["name"].rsplit(":", 1)[-1], "description": s["description"],
                   "enabled": bool(s["enabled"]), "_source": s["source"]} for s in self.conn.execute(
                       "SELECT * FROM member_skills WHERE package_key=? ORDER BY id", (key,))]
        plugin = self.conn.execute("SELECT * FROM skill_sets WHERE id=?", (key[4:],)).fetchone() if key.startswith("set:") else None
        return row, skills, plugin

    def view(self, key):
        return self._view(*self._view_inputs(key))

    async def view_async(self, key):
        return await asyncio.to_thread(self._view, *self._view_inputs(key))

    def _view(self, row, skills, plugin):
        key = row["key"]
        name, source = row["name"], "" if row["origin"] == "group" else row["source"]
        skipped_links, skipped_references = {}, {}
        plugin_manifest = False
        if plugin is None:
            home = self.cap.homes.home(SHARED)
            for skill in skills:
                path = home / "skills" / str(skill["id"]) / "SKILL.md"
                info = self.cap._package_info_at(path)
                if info.get("pending_text"):
                    skill.update(update_waiting=True, revision=digest(installed_text(self.cap.homes.safe(path))))
                if info.get("plugin_manifest") is True:
                    plugin_manifest |= len(skills) != 1 or not selects_skill(source, skill["_source"])
                if info.get("skipped_links"):
                    skipped_links[str(skill["id"])] = info["skipped_links"]
                if info.get("skipped_references"):
                    skipped_references[str(skill["id"])] = info["skipped_references"]
        version = description = ""
        updatable = refreshable(row["origin"], source, skills)
        skills = [{key: value for key, value in skill.items() if key != "_source"} for skill in skills]
        if plugin is not None:
            name, version, source, description = (plugin[k] for k in ("name", "version", "source", "description"))
            info = json.loads(plugin["metadata"])
            updatable = bool(info.get("marketplace")) or refetchable("source", source)
            kind = "plugin"
            if info.get("skipped_links"):
                skipped_links["plugin"] = info["skipped_links"]
        else:
            kind = "single" if len(skills) == 1 else "pack"
            if kind == "single":
                description = skills[0]["description"]
            if plugin_manifest:
                kind = "plugin"
        return {"key": key, "name": name, "kind": kind, "source": source, "description": description,
                "version": version, "enabled": bool(row["enabled"]), "access": json.loads(row["access"]),
                "updatable": updatable, "skills": skills,
                **({"skipped_links": skipped_links} if skipped_links else {}),
                **({"skipped_references": skipped_references} if skipped_references else {})}

    def list(self):
        return self._list_views(self._list_inputs())

    async def list_async(self):
        return await asyncio.to_thread(self._list_views, self._list_inputs())

    def _list_inputs(self):
        return [self._view_inputs(r[0]) for r in self.conn.execute("SELECT key FROM skill_packages")]

    def _list_views(self, inputs):
        packages = [self._view(*row) for row in inputs]
        return sorted(packages, key=lambda p: p["name"].casefold())

    async def latest(self, key):
        row, skills, plugin = self._view_inputs(key)
        if plugin is not None:
            return await checked(self.cap.plugin_latest(plugin))
        if not refreshable(row["origin"], row["source"], skills):
            return None
        home = self.cap.homes.home(SHARED) / "skills"
        recorded = {}
        for skill in skills:
            info = await asyncio.to_thread(self.cap._package_info_at, home / str(skill["id"]) / "SKILL.md")
            recorded.setdefault(skill["_source"] if row["origin"] == "group" else row["source"], []).append(info.get("revision"))
        found = await asyncio.gather(*(unchanged(source, values[0] if values.count(values[0]) == len(values) else None)
                                       for source, values in recorded.items()))
        return False if False in found else True if found and all(found) else None

    def for_member(self, member_id):
        rows = self.conn.execute(
            "SELECT p.key,COALESCE(t.name,p.name) AS name,COUNT(s.id) AS skills FROM skill_packages p "
            "LEFT JOIN skill_sets t ON p.key='set:'||t.id LEFT JOIN member_skills s ON s.package_key=p.key AND s.enabled "
            "WHERE p.enabled AND (p.access=? OR ? IN (SELECT value FROM json_each(p.access))) "
            "GROUP BY p.key ORDER BY name COLLATE NOCASE", ('"all"', member_id))
        return [dict(row) for row in rows]

    def apply_changes(self, key, *, access=None, enabled=None, skill=None):
        if access is not None:
            self.conn.execute("UPDATE skill_packages SET access=? WHERE key=?", (json.dumps(access), key))
        if enabled is not None:
            self.conn.execute("UPDATE skill_packages SET enabled=? WHERE key=?", (enabled, key))
        if skill:
            self.conn.execute("UPDATE member_skills SET enabled=? WHERE id=? AND package_key=?",
                              (skill["enabled"], skill["id"], key))

    def state(self, key):
        if not isinstance(key, str):
            return None
        plugin = key[4:] if key.startswith("set:") else None
        return [tuple(row) for query, value in (("SELECT * FROM skill_packages WHERE key=?", key),
                                                ("SELECT * FROM member_skills WHERE package_key=? ORDER BY id", key),
                                                ("SELECT * FROM member_skills WHERE set_id=? ORDER BY id", plugin),
                                                ("SELECT * FROM skill_sets WHERE id=?", plugin))
                for row in self.conn.execute(query, (value,))]

    async def install(self, member, documents, source, origin, label, *, expected=None, **options):
        if member == SHARED and origin == "source" and source.startswith("local:") and not options.get("local") and (
                len(documents) > 1 or options.get("key") is not None):
            await asyncio.to_thread(local_skill_folders, source, documents)
        async with self.cap.writes:
            if expected is not None and self.state(options.get("key")) != expected:
                raise MemberError("not_found", "the skill library changed during refresh")
            return await self._install(member, documents, source, origin, label, **options)

    def _source_info(self, row):
        path = self.cap.homes.home(SHARED) / "skills" / str(row["id"]) / "SKILL.md"
        info = self.cap._package_info_at(path)
        if not isinstance(info.get("upstream_name"), str) or not info["upstream_name"]:
            info["renamed"] = False
            try:
                with self.cap.homes.safe(path).open(encoding="utf-8-sig") as document:
                    info["upstream_name"] = skill_metadata(document.read(MAX_SKILL_BYTES))[0]
            except (ValueError, OSError):
                info["upstream_name"] = row["name"].rsplit(":", 1)[-1]
        return info

    def _installed_skills(self, rows):
        installed = {}
        aliases = {}
        journals = {}
        previous = None
        for row in rows:
            info = self._source_info(row)
            path = self.cap.homes.safe(self.cap.library_folder() / str(row["id"]) / "SKILL.md")
            data = installed_text(path)
            revision = digest(data)
            baseline = info.get("installed_hash")
            if baseline is None:
                _, written = self.cap._latest_skill_change(journals, SHARED, f"skills/{row['id']}/SKILL.md")
                if previous is None:
                    previous = mirrored_revisions(self.cap.homes)
                edited = written == revision or written is None and previous.get(row["id"]) != revision
            else:
                edited = baseline != revision
            installed[row["id"]] = InstalledSkill(path, info, revision, data if edited else None)
            plugin, _, slug = row["name"].rpartition(":")
            aliases.setdefault((plugin.casefold(), info["upstream_name"]), []).append((slug, info.get("renamed", True)))
        return installed, aliases

    def _legacy_aliases(self, installed, aliases, documents):
        legacy = {}
        for skill in installed.values():
            info = skill.info
            if "renamed" not in info and info.get("upstream_name"):
                name = info["upstream_name"]
                legacy.setdefault(normalize_skill_name(name).casefold(), set()).add(name)
        if not legacy:
            return
        incoming = {}
        for source, files in documents:
            text = files["SKILL.md"].decode("utf-8-sig")
            name = parse_skill(text).name
            plugin = skill_plugin(text, source).casefold()
            incoming.setdefault((plugin, normalize_skill_name(name).casefold()), set()).add(name)
        for (plugin, slug), names in incoming.items():
            candidates = [name for name in legacy.get(slug, ()) if (plugin, name) in aliases]
            if len(names) == len(candidates) == 1:
                exact = (plugin, next(iter(names)))
                if exact not in aliases:
                    aliases[exact] = aliases.pop((plugin, candidates[0]))
            elif candidates and not set(candidates) <= names:
                raise MemberError("taken", "the older skill name matches more than one source")

    def _documents_changed(self, installed):
        return any(digest(installed_text(self.cap.homes.safe(item.path))) != item.revision for item in installed.values())

    async def _install(self, member, documents, source, origin, label, *, access=None, name=None, key=None,
                       required_skill=None, local=None, enabled=None, skill=None, skill_switches=None, skipped=None,
                       plugin_manifest=None):
        self.cap.check(member)
        if access is not None:
            self.validate_access(access)
        old = {}
        installed = {}
        aliases = {}
        deleted_names, deleted_paths = set(), set()
        incoming = name or (label if len(documents) > 1 else "")
        if key is not None:
            package = self.row(key)
            incoming = package["name"]
            deleted_names, deleted_paths = deleted_skills(package)
            old = {r["name"].casefold(): r for r in self.conn.execute(
                "SELECT id,name FROM member_skills WHERE package_key=? ORDER BY id", (key,))}
            before = self.state(key)
            installed, aliases = await asyncio.to_thread(self._installed_skills, old.values())
            self._legacy_aliases(installed, aliases, documents)
            if self.state(key) != before:
                raise MemberError("not_found", "the skill library changed during refresh")
        elif local and local.get("previous"):
            previous = local["previous"]
            old[previous["name"].casefold()] = previous
        taken = {r[0].casefold() for r in self.conn.execute(
            "SELECT name FROM member_skills WHERE member_id=? AND (? IS NULL OR package_key IS NOT ?) AND id IS NOT ?",
            (member, key, key, local["previous"]["id"] if local and local.get("previous") else None))}

        prepared = []
        if plugin_manifest is None:
            plugin_manifest = any(getattr(files, "plugin_manifest", False) for _, files in documents)
        skipping = key is None and not local and len(documents) > 1
        refused = None
        for skill_source, files in documents:
            skipped_links = getattr(files, "skipped_links", [])
            skipped_references = getattr(files, "skipped_references", [])
            revision = getattr(files, "revision", None)
            folder = getattr(files, "folder", "")
            if folded_path(folder) in deleted_paths:
                continue
            shown = folder + "SKILL.md"
            files = validate_files(files)
            raw = files["SKILL.md"]
            if len(raw) > MAX_SKILL_BYTES:
                raise oversized_file(shown, len(raw), MAX_SKILL_BYTES)
            try:
                text = redact_secrets(raw.decode("utf-8-sig").replace("\r\n", "\n"))
            except UnicodeError:
                raise not_utf8(shown) from None
            if "\x00" in text:
                raise not_utf8(shown)
            fields = parse_skill(text, path=shown)
            upstream = fields.name
            plugin = skill_plugin(text, skill_source)
            if stored_skill_name(upstream, plugin).casefold() in deleted_names:
                continue
            matches = aliases.get((plugin.casefold(), upstream))
            previous_slug, renamed = matches.pop(0) if matches else (None, False)
            if renamed:
                text = with_name(text, previous_slug)
            if local and old:
                previous = local["previous"]["name"].rsplit(":", 1)[-1]
                if upstream == previous:
                    previous_slug = previous
            slug = previous_slug or normalize_skill_name(upstream)
            stored = stored_skill_name(slug, plugin)
            if stored.casefold() in taken or (key is not None and not previous_slug and stored.casefold() in old):
                if slug == upstream or previous_slug:
                    error, package = taken_by(self.conn, member, stored, incoming, incoming_source=source)
                    if not skipping:
                        raise error
                    refused = refused or error
                    if skipped is not None:
                        skipped.append({"name": stored, "held_by": package})
                    continue
                prefix = stored[:-len(slug)].casefold()
                reserved = taken | old.keys() if key is not None else taken
                slug = unique_skill_name(slug, {name[len(prefix):] for name in reserved if name.startswith(prefix)})
                stored = stored_skill_name(slug, plugin)
            taken.add(stored.casefold())
            metadata = {"source": source, "origin": origin, "files": [p for p in files if p != "SKILL.md"]}
            if member == SHARED:
                metadata.update(upstream_name=upstream, renamed=renamed, source_folder=folder, installed_hash=digest(text.encode()))
                existing = old.get(stored.casefold())
                current = installed.get(existing["id"]) if existing else None
                if current and current.edits is not None and current.revision != metadata["installed_hash"]:
                    baseline = current.info.get("installed_hash")
                    if metadata["installed_hash"] != baseline:
                        metadata["pending_text"] = text
                    metadata["installed_hash"] = baseline
                    text = current.edits.decode("utf-8")
                    fields = parse_skill(text)
            if plugin_manifest:
                metadata["plugin_manifest"] = True
            if local:
                metadata.update(local["metadata"])
            if skipped_links:
                metadata["skipped_links"] = skipped_links
            if skipped_references:
                metadata["skipped_references"] = skipped_references
            if revision:
                metadata["revision"] = revision
            if origin in ("template", "copy"):
                metadata = None
            prepared.append((stored, fields, skill_source, validate_files({**files, "SKILL.md": text.encode()}), metadata))
        if required_skill is not None and not any(
                old[name.casefold()]["id"] == required_skill for name, *_ in prepared if name.casefold() in old):
            raise MemberError("not_found", "the refreshed package no longer has that skill")
        if not prepared and refused:
            raise refused
        if not prepared:
            raise MemberError("not_found", "no SKILL.md found")
        join = self._group_for(member, key, local, documents, origin, prepared) if access is None else None
        watched = join[0] if join else key
        guard = (lambda: self.state(watched)) if member == SHARED else self.cap.skill_revision
        before = guard()
        root = self.cap.homes.home(member) / "skills"
        temp = await stage_files(self._write, root, prepared, local, discard=shutil.rmtree)
        try:
            while installed:
                revision = self.cap.skill_revision()
                if await asyncio.to_thread(self._documents_changed, installed):
                    raise MemberError("not_found", "the skill document changed during refresh")
                if revision == self.cap.skill_revision():
                    break
            self.cap.check(member)
            if guard() != before:
                raise MemberError("not_found", "the skill library changed during import")
            if access is not None:
                self.validate_access(access)
            key, ids = self._publish(member, source, origin, label, access, name, join[0] if join else key, old, prepared, root,
                                     temp, local, enabled, skill, skill_switches, len(documents) == 1,
                                     regroup=join[1] if join else None, installed=installed)
        finally:
            await asyncio.to_thread(shutil.rmtree, temp)
        stamp = datetime.now().isoformat()
        await self.cap._mirror_async(member, {i: {"updated_at": stamp} for i in ids}, journal_dates=not installed)
        return key, ids

    def _group_for(self, member, key, local, documents, origin, prepared):
        if member != SHARED or key is not None or local or len(documents) != 1 or len(prepared) != 1 or origin not in ("source", "paste", "upload"):
            return None
        wanted = family(prepared[0][0])
        if not wanted:
            return None
        held = {}
        for row in self.conn.execute(
                "SELECT s.name,p.key,p.origin FROM member_skills s JOIN skill_packages p ON p.key=s.package_key "
                "WHERE s.member_id=? AND s.set_id IS NULL AND p.key NOT LIKE 'set:%' AND p.deleted_skills='[]' ORDER BY p.name COLLATE NOCASE,s.id", (SHARED,)):
            held.setdefault((row["key"], row["origin"]), []).append(row["name"])
        for (package, kind), names in held.items():
            if (kind == "group" or len(names) == 1 and kind in ("source", "paste", "upload")) and any(family(n) == wanted for n in names):
                return package, None if kind == "group" else wanted
        return None

    def _write(self, root, prepared, local):
        temp = self._make_staging(root)
        try:
            for index, (_, _, _, files, metadata) in enumerate(prepared):
                folder = temp / str(index)
                if local:
                    for path, data in local["preserved"].items():
                        if path not in files:
                            atomic(self.cap.homes.safe(folder / path), data)
                for path, data in files.items():
                    atomic(self.cap.homes.safe(folder / path), data)
                if metadata is not None:
                    atomic(self.cap.homes.safe(folder / ".raphael-source.json"), json.dumps(metadata).encode())
            return temp
        except BaseException:
            shutil.rmtree(temp)
            raise

    def _publish(self, member, source, origin, label, access, name, key, old, prepared, root, temp, local,
                 enabled, skill, skill_switches, single=None, regroup=None, installed=None):
        single = len(prepared) == 1 if single is None else single
        ids = []
        with ExitStack() as rollback:
            with self.conn:
                if member == SHARED and key is None:
                    key = "pack:" + uuid.uuid4().hex
                    self.conn.execute("INSERT INTO skill_packages(key,name,source,origin,access) VALUES (?,?,?,?,?)",
                                      (key, name or (prepared[0][0].rsplit(":", 1)[-1] if single else label), source, origin,
                                       json.dumps("all" if access is None else access)))
                for index, (stored, fields, skill_source, _, _) in enumerate(prepared):
                    existing = old.pop(stored.casefold(), None)
                    if local and old:
                        existing = old.popitem()[1]
                    if existing:
                        identifier = existing["id"]
                        self.conn.execute("UPDATE member_skills SET name=?,description=?,source=?,disable_model_invocation=?,user_invocable=? WHERE id=?",
                                          (stored, fields.description, skill_source, fields.disable_model_invocation, fields.user_invocable, identifier))
                    else:
                        active = skill_switches[index] if skill_switches is not None else member == SHARED or enabled is not False
                        identifier = self.conn.execute(
                            "INSERT INTO member_skills(member_id,name,description,source,package_key,enabled,disable_model_invocation,user_invocable) VALUES (?,?,?,?,?,?,?,?)",
                            (member, stored, fields.description, skill_source, key, active, fields.disable_model_invocation, fields.user_invocable)).lastrowid
                    ids.append(identifier)
                    target = self.cap.homes.safe(root / str(identifier))
                    self._backup(target, temp, rollback)
                    staged = temp / str(index)
                    staged.rename(target)
                    rollback.callback(target.rename, staged)
                for row in old.values():
                    current = installed.get(row["id"]) if installed else None
                    if current and current.edits is not None:
                        info = current.info
                        info.pop("pending_text", None)
                        info["revision"] = prepared[0][-1].get("revision")
                        path = self.cap.homes.safe(current.path.with_name(".raphael-source.json"))
                        if path.exists():
                            rollback.callback(atomic, path, path.read_bytes())
                        else:
                            rollback.callback(path.unlink, missing_ok=True)
                        atomic(path, json.dumps(info).encode())
                        continue
                    self._backup(self.cap.homes.safe(root / str(row["id"])), temp, rollback)
                    self.conn.execute("DELETE FROM member_skills WHERE id=?", (row["id"],))
                if regroup:
                    self.conn.execute("UPDATE skill_packages SET name=?,origin='group' WHERE key=?", (regroup, key))
                if key is not None:
                    self.apply_changes(key, access=access, enabled=enabled, skill=skill)
            rollback.pop_all()
        return key, ids

    def _commit(self, member, rollback, overrides=None):
        mirror = self.cap.homes.safe(self.cap.homes.state(member) / "skills.json")
        if mirror.is_file():
            rollback.callback(atomic, mirror, mirror.read_bytes())
        else:
            rollback.callback(mirror.unlink, missing_ok=True)
        self.cap._mirror(member, overrides)
        self.conn.commit()

    @staticmethod
    def _backup(target, temp, rollback):
        if target.exists():
            backup = Path(temp) / ("old-" + target.name)
            target.rename(backup)
            rollback.callback(backup.rename, target)

    def delete(self, key):
        root, folders, identifier = self._delete_inputs(key)
        root = self.cap.homes.safe(root)
        root.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(dir=root) as temp, ExitStack() as rollback, self.conn:
            self._delete_folders(key, identifier, folders, temp, rollback)
            self._commit(SHARED, rollback)
            rollback.pop_all()

    async def delete_async(self, key):
        root, folders, identifier = self._delete_inputs(key)
        before = self.state(key)
        temp = await stage_files(self._make_staging, root, discard=shutil.rmtree)
        try:
            if self.state(key) != before:
                raise MemberError("not_found", "the skill library changed during removal")
            with ExitStack() as rollback:
                with self.conn:
                    self._delete_folders(key, identifier, folders, temp, rollback)
                rollback.pop_all()
        finally:
            await asyncio.to_thread(shutil.rmtree, temp)
        await self.cap._mirror_async(SHARED)

    def _skill_delete_inputs(self, key, skill_id):
        row, skills, plugin = self._view_inputs(key)
        if type(skill_id) is not int or skill_id not in {s["id"] for s in skills}:
            raise MemberError("not_found", "no such skill in this package")
        home = self.cap.homes.home(SHARED)
        if plugin is None:
            return home / "skills", home / "skills" / str(skill_id), len(skills), []
        part = self.conn.execute("SELECT set_kind,set_key FROM member_skills WHERE id=?", (skill_id,)).fetchone()
        base = home / plugin["folder"]
        if part["set_kind"] != "skill":
            return home / "skills", base / ".raphael-commands" / part["set_key"], len(skills), []
        nested = [base / r["set_key"] for r in self.conn.execute(
            "SELECT set_key FROM member_skills WHERE set_id=? AND set_kind='skill' AND id<>?", (plugin["id"], skill_id))
            if folded_path(r["set_key"]).startswith(folded_path(part["set_key"]) + "/")]
        return home / "skills", base / part["set_key"], len(skills), nested

    @staticmethod
    def _own_entries(folder, skip):
        found = []
        pending = [folder]
        while pending:
            with os.scandir(pending.pop()) as entries:
                for entry in sorted(entries, key=lambda e: e.name):
                    if any(inside_folder(entry.path, other) for other in skip):
                        continue
                    if entry.is_symlink() or entry.is_junction() or not entry.is_dir(follow_symlinks=False):
                        found.append(Path(entry.path))
                    else:
                        pending.append(entry.path)
        return sorted(found)

    def _remove_own_files(self, folder, nested, temp, rollback):
        folder = self.cap.homes.safe(folder)
        if not nested:
            self._backup(folder, temp, rollback)
            return
        if not folder.is_dir():
            return
        skip = [self.cap.homes.safe(path) for path in nested]
        moved = []
        for path in self._own_entries(folder, skip):
            backup = Path(temp) / f"old-file-{len(moved)}"
            path.rename(backup)
            rollback.callback(restore_file, backup, path)
            moved.append(path.parent)
        for parent in sorted({d for path in moved for d in (path, *path.parents) if d.is_relative_to(folder)},
                             key=lambda d: len(d.parts), reverse=True):
            try:
                parent.rmdir()
            except OSError:
                pass

    def rename_skill(self, key, skill_id, name):
        row, skills, plugin = self._view_inputs(key)
        if plugin is not None:
            raise MemberError("scope", "a plugin keeps the names of its skills: delete a skill to free its name", reason="plugin")
        current = next((s for s in skills if s["id"] == skill_id), None)
        if type(skill_id) is not int or current is None:
            raise MemberError("not_found", "no such skill in this package")
        if not isinstance(name, str) or not name.strip():
            raise MemberError("name", "give the skill a name")
        slug = normalize_skill_name(name)
        if slug.casefold() == current["name"].casefold():
            return self.view(key)
        held = self.conn.execute("SELECT id FROM member_skills WHERE member_id=? AND name=? COLLATE NOCASE AND id<>?",
                                 (SHARED, stored_skill_name(slug, ""), skill_id)).fetchone()
        if held:
            raise taken_by(self.conn, SHARED, slug, row["name"], own_key=key)[0]
        _, text = self.cap.document(SHARED, skill_id)
        self.cap.rewrite_skill(SHARED, skill_id, with_name(text, slug), rename=True)
        return self.view(key)

    def _remember_deletion(self, key, skill_id):
        row = self.conn.execute("SELECT id,name,set_key FROM member_skills WHERE id=? AND package_key=?", (skill_id, key)).fetchone()
        name, path = row["name"], row["set_key"]
        if path is None:
            if self.row(key)["origin"] == "group":
                return
            info = self._source_info(row)
            name = stored_skill_name(info["upstream_name"], name.rpartition(":")[0])
            path = info.get("source_folder", "")
        self.conn.execute("UPDATE skill_packages SET deleted_skills=json_insert(deleted_skills,'$[#]',json_object('name',?,'path',?)) "
                          "WHERE key=?", (name, path, key))

    async def delete_skill_async(self, key, skill_id):
        root, folder, count, nested = self._skill_delete_inputs(key, skill_id)
        if count == 1:
            await self.delete_async(key)
            return None
        before = self.state(key)
        temp = await stage_files(self._make_staging, root, discard=shutil.rmtree)
        try:
            if self.state(key) != before:
                raise MemberError("not_found", "the skill library changed during removal")
            with ExitStack() as rollback:
                with self.conn:
                    self._remember_deletion(key, skill_id)
                    self._remove_own_files(folder, nested, temp, rollback)
                    self.conn.execute("DELETE FROM member_skills WHERE id=? AND package_key=?", (skill_id, key))
                rollback.pop_all()
        finally:
            await asyncio.to_thread(shutil.rmtree, temp)
        await self.cap._mirror_async(SHARED)
        return await self.view_async(key)

    def _make_staging(self, root):
        root = self.cap.homes.safe(root)
        root.mkdir(parents=True, exist_ok=True)
        return Path(tempfile.mkdtemp(prefix="pack-", dir=root))

    def _delete_inputs(self, key):
        _, skills, plugin = self._view_inputs(key)
        home = self.cap.homes.home(SHARED)
        if plugin:
            return home / "skills", [home / plugin["folder"]], plugin["id"]
        root = home / "skills"
        return root, [root / str(skill["id"]) for skill in skills], None

    def _delete_folders(self, key, identifier, folders, temp, rollback):
        for folder in folders:
            self._backup(self.cap.homes.safe(folder), temp, rollback)
        self.conn.execute("DELETE FROM member_skills WHERE package_key=?", (key,))
        if identifier is not None:
            self.conn.execute("DELETE FROM skill_sets WHERE id=?", (identifier,))
        self.conn.execute("DELETE FROM skill_packages WHERE key=?", (key,))
