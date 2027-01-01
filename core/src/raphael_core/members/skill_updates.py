import asyncio
import hashlib

import httpx

from . import skill_git, skill_sources
from .store import MemberError

CHECK_SECONDS = 60


def content_revision(documents):
    digest = hashlib.sha256()
    for files in documents:
        for path in sorted(files):
            data = files[path]
            if path.rsplit("/", 1)[-1] == "SKILL.md":
                data = data.replace(b"\r\n", b"\n")
            digest.update(path.encode() + b"\0" + hashlib.sha256(data).digest())
        digest.update(b"\1")
    return "sha256:" + digest.hexdigest()


def marked(documents, revision):
    kept = []
    for files in documents:
        if type(files) is dict:
            files, plain = skill_sources.SkillFiles(), files
            files.update(plain)
        files.revision = revision
        kept.append(files)
    return kept


async def checked(check):
    try:
        async with asyncio.timeout(CHECK_SECONDS):
            return await check
    except (MemberError, OSError, httpx.HTTPError, TimeoutError, ValueError, KeyError, TypeError):
        return None


async def _unchanged(source, recorded):
    if source.startswith("local:"):
        files, _ = await asyncio.to_thread(skill_sources.local, source)
        return content_revision(files) == recorded
    where = skill_git.address(source)
    if where is not None:
        return await asyncio.to_thread(skill_git.remote_head, where) == recorded
    from .skill_github import unchanged

    return await unchanged(source, recorded)


async def unchanged(source, recorded):
    return await checked(_unchanged(source, recorded)) if recorded else None
