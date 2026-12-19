import asyncio
import json
import re
import secrets
import unicodedata
from contextlib import suppress
from dataclasses import dataclass, replace
from functools import partial
from itertools import count, islice
from types import SimpleNamespace
from urllib.parse import urljoin, urlsplit

from . import safety, vault_fill
from .logins import origin
from .host_browser import VIEWPORT, BrowserError


PRIVATE_FORM = """() => {
    const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === "visible";
    if ([...document.querySelectorAll("iframe[title], iframe[src]")].some(el =>
        visible(el) && /captcha|turnstile|recaptcha/i.test(el.title + " " + el.getAttribute("src")))) return "captcha";
    if ([...document.querySelectorAll('input[autocomplete="one-time-code"]')].some(visible)) return "two_factor";
    if ([...document.querySelectorAll('input[type="password"]')].some(visible)) return "sign_in";
    return "";
}"""

ELEMENT_ACTION = r"""function(action, text, replace, identity, matchLabel, site) {
    if (!this.isConnected || !this.getClientRects().length) return "browser_ref_changed";
    const labelledBy = this.getAttribute("aria-labelledby")?.split(/\s+/).map(
        id => this.ownerDocument.getElementById(id)?.textContent).filter(Boolean).join(" ");
    // A select's accessible name never comes from its options: an unlabelled one is named "", not their text, and
    // a label around it names it by its own words alone.
    const around = this.labels?.[0]?.cloneNode(true);
    around?.querySelectorAll("select, textarea").forEach(control => control.remove());
    const label = labelledBy || this.getAttribute("aria-label") || around?.textContent ||
        (this.matches("select") ? "" : this.innerText) ||
        (this.matches('input[type="submit"], input[type="button"]') ? this.value : "") ||
        this.getAttribute("title") || this.getAttribute("placeholder") || "";
    if (label.trim().replace(/\s+/g, " ") !== identity) return "browser_ref_changed";
    if (this.closest('[disabled], [aria-disabled="true"], [inert]')) return "browser_element_disabled";
    if (action === "click") {
        if (this.matches('input[type="file"]') || this.control?.matches('input[type="file"]'))
            return "browser_field_refused";
        this.click();
    } else if (action === "select") {
        if (!this.matches("select") || this.multiple) return "browser_field_refused";
        const option = [...this.options].find(option => !option.closest('[disabled]') &&
            (matchLabel ? option.label === text : option.value === text));
        if (!option) return "browser_option_missing";
        this.selectedIndex = option.index;
        this.dispatchEvent(new Event("input", {bubbles: true}));
        this.dispatchEvent(new Event("change", {bubbles: true}));
    } else {
        const saved = action === "saved";
        const allowed = () => this.isConnected && this.ownerDocument === document &&
            window === window.top && location.origin === site && !this.readOnly && !this.disabled &&
            (this.matches("textarea") || ["text", "email", "tel", "url", "search", "number", "password"].includes(this.type)) &&
            !this.autocomplete?.toLowerCase().split(/\s+/).includes("one-time-code");
        if (!this.matches("input, textarea") || this.readOnly || (saved ? !allowed() :
            this.matches('input[type="password"], input[type="file"], input[autocomplete="one-time-code"]')))
            return "browser_field_refused";
        const start = replace ? 0 : this.selectionStart ?? this.value.length;
        const end = replace ? this.value.length : this.selectionEnd ?? this.value.length;
        if (!this.dispatchEvent(new InputEvent("beforeinput", {data: text, inputType: "insertText", bubbles: true, cancelable: true})))
            return "browser_field_refused";
        if (saved && !allowed()) return false;
        const setter = Object.getOwnPropertyDescriptor(this.matches("input") ?
            HTMLInputElement.prototype : HTMLTextAreaElement.prototype, "value").set;
        setter.call(this, this.value.slice(0, start) + text + this.value.slice(end));
        if (this.selectionStart !== null) this.setSelectionRange(start + text.length, start + text.length);
        this.dispatchEvent(new InputEvent("input", {data: text, inputType: "insertText", bubbles: true}));
        if (saved) return allowed() && this.value === text;
    }
    return "";
}"""

INPUT_TARGET = r"""(point, checkSubmit) => {
    let doc = document, node, x = point?.[0], y = point?.[1];
    for (;;) {
        node = point ? doc.elementFromPoint(x, y) : doc.activeElement;
        while (node?.shadowRoot) {
            const inner = point ? node.shadowRoot.elementFromPoint(x, y) : node.shadowRoot.activeElement;
            if (!inner || inner === node) break;
            node = inner;
        }
        if (!node?.matches("iframe, frame")) break;
        if (!node.contentDocument) return {opaque: true};
        const rect = node.getBoundingClientRect();
        x -= rect.left + node.clientLeft;
        y -= rect.top + node.clientTop;
        doc = node.contentDocument;
    }
    const selector = 'button, a[href], input, textarea, select, summary, label, [role], [contenteditable]';
    const control = node?.closest(selector) || node;
    const el = control?.control || control;
    if (!el || el.matches("body, html")) return {};
    const label = (element, fromContent = true) => {
        const refs = element.getAttribute("aria-labelledby")?.trim().split(/\s+/) || [];
        return refs.map(id => doc.getElementById(id)?.textContent).filter(Boolean).join(" ") ||
            element.getAttribute("aria-label") || element.labels?.[0]?.textContent ||
            element.getAttribute("placeholder") || element.getAttribute("title") ||
            element.getAttribute("alt") || (element.matches('input[type="submit"], input[type="button"]') ?
                element.value : fromContent ? element.textContent?.trim().slice(0, 400) : "") || "";
    };
    const autocomplete = el.autocomplete?.toLowerCase().split(/\s+/) || [];
    const reason = el.type === "password" ? "sign_in" : autocomplete.includes("one-time-code") ? "two_factor" :
        autocomplete.some(value => value.startsWith("cc-")) ? "payment" : "";
    const editable = !el.readOnly && (el.matches('textarea, input:not([type]), input[type="text"], input[type="search"],' +
        'input[type="email"], input[type="tel"], input[type="url"], input[type="number"]') || el.isContentEditable);
    const submit = checkSubmit && el.form && editable ?
        [...el.form.elements].find(item => item.type === "submit" && !item.disabled) : null;
    return {name: label(el, !editable), role: editable ? "Edit" : (el.getAttribute("role") || el.localName),
        button: el.type === "button" || el.type === "submit",
        search: el.type === "search" || el.getAttribute("role") === "searchbox",
        editable, reason, file: el.type === "file", submitName: submit ? label(submit) : "",
        submits: Boolean(el.form && (el.type === "submit" || (checkSubmit && editable && el.localName === "input"))),
        href: typeof el.href === "string" ? el.href : "", page: doc.URL};
}"""

FIELD_REASON = r"""function() {
    const autocomplete = this.autocomplete?.toLowerCase().split(/\s+/) || [];
    return this.type === "password" ? "sign_in" : autocomplete.includes("one-time-code") ? "two_factor" :
        autocomplete.some(value => value.startsWith("cc-")) ? "payment" : "";
}"""

DRAG_POINT = r"""function() {
    if (!this.isConnected) return "browser_ref_changed";
    let box;
    if (this.nodeType === 1) {
        if (!this.getClientRects().length) return "browser_ref_changed";
        box = this.getBoundingClientRect();
    } else {
        const range = this.ownerDocument.createRange();
        range.selectNodeContents(this);
        box = range.getBoundingClientRect();
    }
    const left = Math.max(box.left, 0), right = Math.min(box.right, innerWidth);
    const top = Math.max(box.top, 0), bottom = Math.min(box.bottom, innerHeight);
    return right > left && bottom > top ? [(left + right) / 2, (top + bottom) / 2] : null;
}"""

FRAME_POINT = r"""function(point) {
    for (let element = this; element; element = element.parentElement || element.getRootNode().host) {
        const style = getComputedStyle(element);
        const matrix = new DOMMatrixReadOnly(style.transform === "none" ? undefined : style.transform);
        if (!matrix.is2D || matrix.b || matrix.c || matrix.a <= 0 || matrix.d <= 0 ||
            style.rotate !== "none" || style.scale !== "none" || style.perspective !== "none") return null;
    }
    const rect = this.getBoundingClientRect();
    const style = getComputedStyle(this);
    const x = rect.left + (point[0] + this.clientLeft + parseFloat(style.paddingLeft)) * rect.width / this.offsetWidth;
    const y = rect.top + (point[1] + this.clientTop + parseFloat(style.paddingTop)) * rect.height / this.offsetHeight;
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot && hit !== this) {
        const inner = hit.shadowRoot.elementFromPoint(x, y);
        if (!inner || inner === hit) break;
        hit = inner;
    }
    return hit === this ? [x, y] : null;
}"""

TEXT_LIMIT = 12000
REF_LIMIT = 200
FRAME_LIMIT = 20
FRAME_READ_TIMEOUT = 2.0
FRAME_NOTE_LIMIT = 2000
FRAME_HOST_LABEL = r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"
FRAME_AUTHORITY = re.compile(rf"(?:\[[0-9a-f:.]+\]|{FRAME_HOST_LABEL}(?:\.{FRAME_HOST_LABEL})*\.?)(?::[0-9]{{1,5}})?",
                             re.ASCII | re.IGNORECASE)
URL_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
PAGE_TEXT = ("({url: location.href, title: document.title.slice(0, 300), "
             f"text: (document.body?.innerText || '').slice(0, {TEXT_LIMIT})}})")


@dataclass(frozen=True)
class PageFrame:
    id: str
    url: str
    session: str | None
    parent: "PageFrame | None" = None


@dataclass(frozen=True)
class FrameNode:
    backend: int
    frame: PageFrame

KEYS = {
    "backspace": ("Backspace", 8), "tab": ("Tab", 9), "enter": ("Enter", 13), "escape": ("Escape", 27),
    "space": ("Space", 32), "pageup": ("PageUp", 33), "pagedown": ("PageDown", 34),
    "end": ("End", 35), "home": ("Home", 36), "left": ("ArrowLeft", 37), "up": ("ArrowUp", 38),
    "right": ("ArrowRight", 39), "down": ("ArrowDown", 40), "insert": ("Insert", 45), "delete": ("Delete", 46),
    **{f"f{n}": (f"F{n}", 111 + n) for n in range(1, 13)},
}
CLICKABLE = {"button", "link", "tab", "checkbox", "radio", "menuitem", "option", "switch"}
DRAGGABLE = {"slider", "scrollbar", "separator", "listitem", "treeitem", "row", "cell", "gridcell", "group", "article",
             "region", "heading", "img", "image", "StaticText"}
MODIFIERS = {"alt": 1, "ctrl": 2, "control": 2, "shift": 8, "super": 4, "meta": 4, "cmd": 4, "option": 1}


async def evaluate(browser, tab, expression, *, await_promise=False):
    tree = await browser.command(tab, "Page.getFrameTree")
    frame = tree["frameTree"]["frame"]
    return await evaluate_frame(browser, tab, PageFrame(frame["id"], frame["url"], None), expression,
                                await_promise=await_promise)


async def frame_context(browser, command, frame):
    url = frame.url
    if frame.parent is not None:
        if url.split("#", 1)[0] in ("about:blank", "about:srcdoc") or url.startswith("data:"):
            url = "about:blank"
        elif url.startswith(("blob:https://", "blob:http://")):
            url = url.removeprefix("blob:")
    browser.checked_url(url)
    return (await command("Page.createIsolatedWorld", {"frameId": frame.id, "worldName": "Raphael"}))["executionContextId"]


async def evaluate_frame(browser, tab, frame, expression, *, await_promise=False):
    command = partial(browser.frame_command, tab, frame.session)
    context = await frame_context(browser, command, frame)
    result = await command("Runtime.evaluate", {"expression": expression, "contextId": context, "returnByValue": True,
                                               **({"awaitPromise": True} if await_promise else {})})
    if "exceptionDetails" in result:
        raise BrowserError("browser_page_changed")
    return result["result"].get("value"), context


async def private_form(browser, tab):
    reason, _ = await evaluate(browser, tab, f"({PRIVATE_FORM})()")
    return reason


async def frame_private_form(browser, tab, frame):
    reason, _ = await evaluate_frame(browser, tab, frame, f"({PRIVATE_FORM})()")
    return reason


def tab_ids(tab):
    return {"target_id": tab.id, "tab_id": tab.id}


def page_of(tab):
    parts = urlsplit(tab.url)
    return f"{parts.scheme}://{parts.netloc}{parts.path}"


async def screenshot_image(browser, tab):
    shot = await browser.command(tab, "Page.captureScreenshot", {"format": "png", "fromSurface": True})
    return {"type": "image", "mimeType": "image/png", "data": shot["data"]}


async def screenshot(browser, tab):
    if protected(browser, tab):
        return {**tab_ids(tab), "status": "private_fields_hidden"}, []
    if reason := await private_form(browser, tab):
        return {**tab_ids(tab), "owner_needed": reason}, []
    image = await screenshot_image(browser, tab)
    if reason := await private_form(browser, tab):
        return {**tab_ids(tab), "owner_needed": reason}, []
    width, height = VIEWPORT
    return {**tab_ids(tab), "screenshot_width": width, "screenshot_height": height}, [image]


async def navigate(browser, tab, url):
    tab.refs.clear()
    try:
        async with asyncio.timeout(12):
            tab.requested = browser.checked_url(url)
            result = await browser.command(tab, "Page.navigate", {"url": tab.requested})
            if result.get("errorText", "").startswith("net::ERR_SSL_CLIENT_AUTH_"):
                raise BrowserError("browser_certificate_needed")
            if result.get("errorText") and not result.get("isDownload"):
                tab.requested = ""
                raise BrowserError("browser_navigation_failed")
            if result.get("isDownload"):
                tab.requested = ""
                return False
            while url != "about:blank":
                tree = await browser.command(tab, "Page.getFrameTree")
                frame = tree["frameTree"]["frame"]
                if frame.get("loaderId") == result.get("loaderId") or not result.get("loaderId"):
                    break
                await asyncio.sleep(0.08)
    except TimeoutError:
        raise BrowserError("browser_navigation_waiting") from None
    tab.requested = ""
    return True


def ax_value(node, key):
    return node.get(key, {}).get("value", "")


def tree_frames(tree, parent, attachments, known):
    for child in tree.get("childFrames", ()):
        info = child["frame"]
        frame_id = info["id"]
        if (frame := known.get(frame_id)) is None:
            attached = attachments.get(frame_id)
            frame = known[frame_id] = PageFrame(frame_id, info.get("url", ""),
                                                attached.session if attached else parent.session, parent)
            yield frame
        yield from tree_frames(child, frame, attachments, known)


def iframe_backends(nodes):
    for node in nodes:
        if ax_value(node, "role") in ("Iframe", "IframePresentational") and (backend := node.get("backendDOMNodeId")):
            yield backend


async def unlisted_frames(browser, tab, frame, nodes, known, probes):
    for backend in iframe_backends(nodes):
        if next(probes) >= FRAME_LIMIT:
            break
        with suppress(BrowserError, OSError, TimeoutError, ValueError):
            result = await browser.frame_command(tab, frame.session, "DOM.describeNode", {"backendNodeId": backend, "depth": 0})
            element = result.get("node", {})
            attrs = element.get("attributes", [])
            source = dict(zip(attrs[::2], attrs[1::2])).get("src", "")
            frame_id = element.get("frameId") or (f"iframe-{backend}" if source else None)
            if frame_id and frame_id not in known:
                url = ""
                if not URL_CONTROL.search(source) and not source.startswith(" "):
                    with suppress(ValueError):
                        if source.startswith("//"):
                            url = f"{urlsplit(frame.url).scheme}:{source}"
                        elif urlsplit(source).scheme:
                            url = source
                        else:
                            url = urljoin(frame.url, source or "about:blank")
                child = known[frame_id] = PageFrame(frame_id, url, frame.session, frame)
                yield child


def frame_origin(url):
    if URL_CONTROL.search(url) or url.startswith(" "):
        return "another site"
    try:
        parts = urlsplit(url)
        if (parts.scheme not in ("http", "https") or len(parts.netloc) > 260
                or not FRAME_AUTHORITY.fullmatch(parts.netloc)):
            return "another site"
        host, port = parts.hostname, parts.port
    except ValueError:
        return "another site"
    if len(host.rstrip(".")) > 253:
        return "another site"
    if ":" in host:
        host = f"[{host}]"
    if port is not None and port != (443 if parts.scheme == "https" else 80):
        host += f":{port}"
    return f"{parts.scheme}://{host}"


def bounded_text(sections):
    sections = [(heading, text) for heading, text in sections if heading or text]
    remaining = max(0, TEXT_LIMIT - sum(len(heading) + 1 for heading, _ in sections) + 1)
    sizes = sorted(len(text) for _, text in sections)
    share = remaining
    for count, size in enumerate(sizes):
        share = remaining // (len(sizes) - count)
        if size >= share:
            break
        remaining -= size
    return "\n".join(heading + text[:share] for heading, text in sections)[:TEXT_LIMIT]


def protected(browser, tab):
    return any(item.vault_private for item in browser.lineage(tab))


async def snapshot(browser, tab, arguments, *, retry=None, filling=False):
    tab.refs.clear()
    reason = await private_form(browser, tab)
    if reason and reason != "sign_in":
        return {**tab_ids(tab), "owner_needed": reason}, []
    sign_in = reason == "sign_in"
    revision = tab.document
    tree = (await browser.command(tab, "Page.getFrameTree"))["frameTree"]
    root = tree["frame"]
    main = PageFrame(root["id"], root.get("url", ""), None)
    if sign_in and not main.url.startswith("https://"):
        return {**tab_ids(tab), "owner_needed": "sign_in"}, []
    page, _ = await evaluate_frame(browser, tab, main, PAGE_TEXT)
    main_nodes = (await browser.command(tab, "Accessibility.getFullAXTree", {} if filling else {"depth": 16}))["nodes"]
    sections = [("", page["text"])]
    readable_frames = []
    prefix = secrets.token_hex(4)
    refs = []
    actions = {}
    query = arguments.get("query", "").casefold()
    matches = {}

    def add_refs(frame, nodes):
        is_main = frame is main
        frame_name = "main" if is_main else frame.id
        for node in nodes:
            role, label = ax_value(node, "role"), ax_value(node, "name")
            if node["ignored"] or role in ("none", "generic", "InlineTextBox"):
                continue
            backend = node.get("backendDOMNodeId")
            target = backend if is_main or not backend else FrameNode(backend, frame)
            if retry == (role, label) and backend:
                matches[frame_name, backend] = target
            if filling and is_main:
                if role not in ("textbox", "searchbox", "spinbutton"):
                    continue
            elif len(refs) >= REF_LIMIT or query and query not in f"{role} {label}".casefold():
                continue
            row = {"role": role, "name": str(label)[:400], "frame": frame_name, "actions": []}
            if backend:
                ref = f"p{prefix}:{len(refs)}"
                row["ref"] = ref
                row["actions"] = (["type", "click"] if role in ("textbox", "searchbox", "spinbutton")
                                  else ["select", "click"] if role == "combobox"
                                  else ["click"] if role in CLICKABLE else [])
                if role in CLICKABLE | DRAGGABLE:
                    row["actions"].append("drag")
                if row["actions"]:
                    actions[ref] = (target, row)
            refs.append(row)

    add_refs(main, main_nodes)
    attachments = dict(tab.frame_sessions)
    has_frames = tree.get("childFrames") or attachments or any(iframe_backends(main_nodes))
    expanded = not has_frames
    loop = asyncio.get_running_loop()
    deadline = loop.time() + FRAME_READ_TIMEOUT
    if has_frames and len(refs) < REF_LIMIT:
        known = {main.id: main}
        frames = list(islice(tree_frames(tree, main, attachments, known), FRAME_LIMIT + 1))
        session_roots = {tab.session: main}
        for frame_id, attached in attachments.items():
            if len(frames) > FRAME_LIMIT:
                break
            if (frame := known.get(frame_id)) is None:
                parent = session_roots.get(attached.parent, main)
                frame = known[frame_id] = PageFrame(frame_id, attached.url, attached.session, parent)
                frames.append(frame)
            session_roots[attached.session] = frame

        probes = count()
        note_room = FRAME_NOTE_LIMIT

        async def discover(frame, nodes):
            if len(frames) < FRAME_LIMIT:
                async for child in unlisted_frames(browser, tab, frame, nodes, known, probes):
                    frames.append(child)
                    if len(frames) >= FRAME_LIMIT:
                        break

        with suppress(TimeoutError):
            async with asyncio.timeout_at(deadline):
                await discover(main, main_nodes)
                for index, frame in enumerate(frames):
                    if index >= FRAME_LIMIT or len(refs) >= REF_LIMIT or loop.time() >= deadline:
                        break
                    frame = replace(frame, parent=known[frame.parent.id])
                    known[frame.id] = frame
                    heading = f"[Frame {frame.id[:80]}]"
                    try:
                        if frame.id in attachments:
                            with suppress(BrowserError, OSError, TimeoutError):
                                branch = (await browser.frame_command(tab, frame.session, "Page.getFrameTree"))["frameTree"]
                                info = branch["frame"]
                                parent = known.get(info.get("parentId"), frame.parent)
                                frame = known[frame.id] = replace(frame, url=info.get("url", frame.url), parent=parent)
                                frames.extend(islice(tree_frames(branch, frame, attachments, known),
                                                     max(0, FRAME_LIMIT + 1 - len(frames))))
                        if reason := await frame_private_form(browser, tab, frame):
                            return {**tab_ids(tab), "owner_needed": reason}, []
                        text, _ = await evaluate_frame(browser, tab, frame, PAGE_TEXT)
                        params = {"depth": 16, "frameId": frame.id}
                        nodes = (await browser.frame_command(tab, frame.session, "Accessibility.getFullAXTree", params))["nodes"]
                        if reason := await frame_private_form(browser, tab, frame):
                            return {**tab_ids(tab), "owner_needed": reason}, []
                    except (BrowserError, OSError, TimeoutError):
                        note = f"{heading} Cannot read content from {frame_origin(frame.url)}."
                        if (cost := len(note) + 1) <= note_room:
                            sections.append((note, ""))
                            note_room -= cost
                        continue
                    readable_frames.append(frame)
                    if text["text"]:
                        sections.append((heading + "\n", text["text"]))
                    add_refs(frame, nodes)
                    if len(refs) >= REF_LIMIT and any(iframe_backends(nodes)):
                        break
                    if len(refs) < REF_LIMIT:
                        await discover(frame, nodes)
                else:
                    expanded = len(frames) < FRAME_LIMIT and next(probes) <= FRAME_LIMIT

    blocks = []
    if arguments.get("include_screenshot") and not sign_in and not protected(browser, tab):
        blocks.append(await screenshot_image(browser, tab))
    reason = await private_form(browser, tab)
    if reason and not (sign_in and reason == "sign_in"):
        return {**tab_ids(tab), "owner_needed": reason}, []
    if blocks and readable_frames:
        try:
            async with asyncio.timeout(FRAME_READ_TIMEOUT):
                for frame in readable_frames:
                    if reason := await frame_private_form(browser, tab, frame):
                        return {**tab_ids(tab), "owner_needed": reason}, []
        except (BrowserError, OSError, TimeoutError):
            blocks.clear()
    if tab.document != revision:
        raise BrowserError("browser_page_changed")
    if not filling and (sign_in or protected(browser, tab)):
        refs = [row for row in refs if "type" in row["actions"]]
        tab.refs.update({row["ref"]: actions[row["ref"]] for row in refs})
        return {**tab_ids(tab), "refs": refs, "origin": frame_origin(page["url"]),
                "note": "Private fields are hidden. Use vault_entries and the matching fill tool, or request_takeover."}, []
    tab.refs.update(actions)
    if not filling and page.get("url") == tab.url and page.get("title"):
        browser._update_page(tab, title=page["title"])
    data = {**tab_ids(tab), "page": {**page, "text": bounded_text(sections)}, "refs": refs,
            "snapshot": {"complete": False, "continuation": None}}
    if len(matches) == 1:
        ((frame, _), target), = matches.items()
        if expanded or frame == "main":
            data["retry_backend"] = (frame, target)
    return data, blocks


async def type_saved_fields(browser, tab, fields, check_page, *, skip_empty):
    remembered = dict(tab.refs)
    meanings = vault_fill.meanings(row for _, row in remembered.values())
    revision = tab.document

    def check_tab():
        if (not browser.live(tab) or tab.document != revision or tab.member in browser.held or browser.member_blocked(tab)
                or tab.dialog or tab.auth or tab.chooser):
            raise ValueError()

    async def read():
        check_tab()
        page, _ = await snapshot(browser, tab, {}, filling=True)
        check_tab()
        if page.get("tab_id") != tab.id or page.get("target_id") != tab.id:
            raise ValueError()
        return page["page"]["text"], page["page"]["url"], vault_fill.meanings(page["refs"])

    async def deliver(ref, meaning, text, url, check):
        backend, row = tab.refs[ref]
        if isinstance(backend, FrameNode) or not any(
                value == meaning and remembered[key][0] == backend for key, value in meanings.items()):
            raise ValueError()
        def authorize():
            check_tab()
            check()
            tab.vault_private = True

        delivered = await on_ref(browser, tab, backend, ELEMENT_ACTION,
                                 ("saved", text, True, row["name"], False, origin(url)), before_call=authorize)
        if delivered is not True:
            raise ValueError()

    try:
        await vault_fill.type_fields(meanings, fields, check_page, read, deliver, skip_empty=skip_empty)
    finally:
        tab.refs.clear()


async def on_ref(browser, tab, backend, function, arguments=(), *, gesture=False, before_call=None):
    command = partial(browser.command, tab)
    try:
        if isinstance(backend, FrameNode):
            command = partial(browser.frame_command, tab, backend.frame.session)
            context = await frame_context(browser, command, backend.frame)
            backend = backend.backend
        else:
            _, context = await evaluate(browser, tab, "true")
        element = await command("DOM.resolveNode", {"backendNodeId": backend, "executionContextId": context})
    except BrowserError as error:
        if str(error) != "chrome_command_failed":
            raise
        raise BrowserError("browser_ref_changed") from None
    if not (object_id := element["object"].get("objectId")):
        raise BrowserError("browser_ref_changed")
    try:
        if before_call:
            before_call()
        result = await command("Runtime.callFunctionOn", {
            "objectId": object_id, "functionDeclaration": function, "returnByValue": True, "userGesture": gesture,
            "arguments": [{"value": value} for value in arguments],
        })
    finally:
        with suppress(BrowserError):
            await command("Runtime.releaseObject", {"objectId": object_id})
    if "exceptionDetails" in result:
        raise BrowserError("browser_page_changed")
    return result["result"].get("value")


async def ref_action(browser, tab, action, arguments, approver, entry):
    backend, row = entry
    match_label = "label" in arguments
    text = arguments.get("label", arguments.get("value", "")) if action == "select" else arguments.get("text", "")
    step = {"action": "click" if action == "select" else action, "declared_final": False,
            "name": row["name"], "role": row["role"], "text": text}
    page = tab.document, tab.url
    if reason := await on_ref(browser, tab, backend, FIELD_REASON):
        return {"owner_needed": reason}
    verdict, cleared = await safety.settle(step, page_of(tab), safety.LOOK.get(), does=action)
    if verdict == safety.REFUSE:
        raise BrowserError("browser_action_refused")
    if verdict == safety.HANDOFF:
        return {"owner_needed": safety.handoff_reason(SimpleNamespace(name=row["name"]))}
    if verdict == safety.CONFIRM and approver != "user":
        raise BrowserError("browser_owner_approval_required")
    if reason := await private_form(browser, tab):
        return {"owner_needed": reason}
    if isinstance(backend, FrameNode) and (reason := await frame_private_form(browser, tab, backend.frame)):
        return {"owner_needed": reason}
    if cleared and (reason := await on_ref(browser, tab, backend, FIELD_REASON)):
        return {"owner_needed": reason}
    if cleared and (tab.document, tab.url) != page:
        raise BrowserError("browser_page_changed")
    error = await on_ref(browser, tab, backend, ELEMENT_ACTION,
                         (action, text, arguments.get("replace", False), row["name"], match_label), gesture=action == "click")
    if error:
        raise BrowserError(error)
    tab.refs.clear()
    return {"status": "delivered", **tab_ids(tab)}


async def act(browser, tab, name, arguments, approver):
    action = {"browser_click": "click", "browser_type": "type", "browser_select": "select"}[name]
    entry = tab.refs.get(arguments.get("ref"))
    if entry is None or action not in entry[1]["actions"]:
        raise BrowserError("browser_current_ref_required")
    if arguments.get("delivery_mode") == "foreground" or arguments.get("mode") == "keystrokes":
        raise BrowserError("browser_background_only")
    if arguments.get("input_route") == "trusted":
        raise BrowserError("browser_dom_input_required")
    document = tab.document
    try:
        return await ref_action(browser, tab, action, arguments, approver, entry), []
    except BrowserError as error:
        if action != "click" or str(error) != "browser_ref_changed":
            raise
    row = entry[1]
    fresh, blocks = await snapshot(browser, tab, {}, retry=(row["role"], row["name"]))
    match = fresh.pop("retry_backend", None)
    if match is not None and match[0] == row.get("frame", "main") and tab.document == document:
        try:
            return await ref_action(browser, tab, action, arguments, approver, (match[1], row)), []
        except BrowserError as error:
            if str(error) != "browser_ref_changed":
                raise
    return {**fresh, "status": "browser_ref_changed"}, blocks


def readable(text):
    return "".join(char for char in unicodedata.normalize("NFKC", text) if unicodedata.category(char) not in ("Cf", "Mn"))


def dialog_blocked(tab, *, opened_now):
    note = ("This dialog opened during the request, and the page waits for it." if opened_now else
            "The page shows this dialog, so the request was not performed.")
    return {**tab_ids(tab), "status": "dialog_open", "dialog": tab.dialog,
            "note": note + " Use browser_dialog with its dialog_id to accept or dismiss it."}


def auth_blocked(tab):
    return {**tab_ids(tab), "status": "sign_in_prompt", "sign_in_prompt": tab.auth,
            "note": "The site asks for a user name and password in Chrome's own sign-in prompt, which only the owner "
                    "answers: use request_takeover with reason sign_in. Unanswered, it is cancelled in 5 minutes."}


def dialog_refusal(message, text, approver):
    message = readable(message)
    verdicts = {safety.judge(action="click", declared_final=False, name=message, role="button")}
    if text:
        verdicts.add(safety.judge(action="type", declared_final=False, text=readable(text), focused_name=message,
                                  focused_role="Edit", focused_actions=("value",)))
    if safety.HANDOFF in verdicts or safety.handoff_by_name(message):
        return "browser_dialog_private"
    if safety.REFUSE in verdicts:
        return "browser_action_refused"
    if safety.CONFIRM in verdicts and approver != "user":
        return "browser_owner_approval_required"
    return None


async def dialog_action(browser, tab, arguments, approver):
    dialog, action = tab.dialog, arguments["action"]
    if dialog is None:
        return {**tab_ids(tab), "dialog": None, **({"status": "no_dialog"} if action != "inspect" else {})}
    if action == "inspect":
        return {**tab_ids(tab), "dialog": dialog}
    if arguments.get("dialog_id") != dialog["dialog_id"]:
        raise BrowserError("browser_dialog_changed")
    text = arguments.get("prompt_text")
    if text is not None and (action != "accept" or dialog["type"] != "prompt"):
        raise BrowserError("browser_dialog_text")
    if action == "accept":
        if tab.dialog_text is None:
            raise BrowserError("browser_dialog_private")
        refusal = dialog_refusal(tab.dialog_text, text, approver)
        if refusal:
            raise BrowserError(refusal)
    await browser.answer_dialog(tab, dialog, action == "accept", text)
    return {**tab_ids(tab), "status": "dialog_accepted" if action == "accept" else "dialog_dismissed"}


def key_event(arguments):
    key = arguments["key"]
    mods = arguments.get("modifiers", [])
    if not mods and len(key) == 1 and key.isascii() and key.isprintable():
        code = "Key" + key.upper() if key.isalpha() else "Digit" + key if key.isdigit() else ""
        return (key,), {"key": key, "code": code, "text": key, "windowsVirtualKeyCode": ord(key.upper())}
    try:
        chord = safety.parse_chord("+".join([*mods, key]))
    except safety.KeysRefused as refused:
        raise BrowserError("browser_key_is_text" if refused.why == "typing" else "browser_action_refused") from None
    *modifiers, key = chord
    code, virtual = KEYS.get(key, ("Key" + key.upper() if key.isalpha() else "Digit" + key, ord(key[0].upper())))
    args = {"key": " " if key == "space" else code if key in KEYS else key, "code": code,
            "windowsVirtualKeyCode": virtual, "modifiers": sum(MODIFIERS[mod] for mod in modifiers)}
    if not modifiers and key == "space":
        args["text"] = " "
    if not modifiers and key == "enter":
        args["text"] = "\r"
    return chord, args


HISTORY_STEPS = {("alt", "left"): -1, ("alt", "right"): 1}


async def history_step(browser, tab, step):
    history = await browser.command(tab, "Page.getNavigationHistory")
    index = history["currentIndex"] + step
    if not 0 <= index < len(history["entries"]):
        return {**tab_ids(tab), "status": "no_history",
                "note": f"This tab has no {'earlier' if step < 0 else 'later'} page to go to. Use browser_navigate to open a URL."}
    entry = history["entries"][index]
    browser.checked_url(entry["url"])
    tab.refs.clear()
    await browser.command(tab, "Page.navigateToHistoryEntry", {"entryId": entry["id"]})
    with suppress(TimeoutError):
        async with asyncio.timeout(5):
            while (await browser.command(tab, "Page.getNavigationHistory"))["currentIndex"] != index:
                await asyncio.sleep(0.05)
    return {**tab_ids(tab), "status": "delivered"}


async def input_target(browser, tab, point, check_submit):
    target, _ = await evaluate(browser, tab, f"({INPUT_TARGET})({json.dumps(point)}, {json.dumps(check_submit)})")
    return target


async def action_kinds(browser, member, name, arguments):
    chord = None
    typing = name in ("browser_type", "type_text")
    if typing:
        if not safety.breaks_lines(arguments.get("text", "")[-1:]):
            return set()
    elif name == "press_key":
        chord, _ = key_event(arguments)
        if not safety.presses(chord) and not safety.confirm_by_keys(chord):
            return set()
    elif name == "browser_dialog" and arguments.get("action") != "accept":
        return set()
    if not (arguments.get("target_id") or arguments.get("tab_id")):
        await browser.wait_popups(member)
    tab = browser.tab(member, arguments.get("target_id"), arguments.get("tab_id"))
    async with browser.action_lock(tab):
        if member in browser.held or browser.member_blocked(tab) or tab.auth is not None:
            return set()
        if name == "browser_dialog":
            if not tab.dialog or tab.dialog["dialog_id"] != arguments.get("dialog_id") or not tab.dialog_text:
                return set()
            return safety.control_kinds({"role": "button", "name": readable(tab.dialog_text)})
        if tab.dialog is not None:
            return set()
        if name == "browser_type" or name == "browser_click" and "x" not in arguments and "y" not in arguments:
            entry = tab.refs.get(arguments.get("ref"))
            if not entry or name.removeprefix("browser_") not in entry[1]["actions"]:
                return set()
            target = entry[1]
        else:
            point = None if chord or typing else (arguments["x"], arguments["y"])
            target = await input_target(browser, tab, point, bool(chord and chord[-1] == "enter"))
        return safety.control_kinds(target, chord, typing=typing)


async def viewport_action(browser, tab, name, arguments, approver):
    point = None
    if name in {"click", "double_click", "scroll"}:
        width, height = VIEWPORT
        x, y = arguments.get("x"), arguments.get("y")
        if x is None or y is None or not (0 <= x < width and 0 <= y < height) or "ref" in arguments:
            raise BrowserError("browser_coordinates")
        point = (x, y)
    if arguments.get("delivery_mode") == "foreground":
        raise BrowserError("browser_background_only")
    if reason := await private_form(browser, tab):
        return {**tab_ids(tab), "owner_needed": reason}
    chord, keys = key_event(arguments) if name == "press_key" else (None, None)
    if chord in HISTORY_STEPS:
        return await history_step(browser, tab, HISTORY_STEPS[chord])
    if name != "scroll":
        check_submit = chord is not None and chord[-1] == "enter"
        target = await input_target(browser, tab, point, check_submit)
        if not isinstance(target, dict) or target.get("opaque") or target.get("file"):
            raise BrowserError("browser_action_refused")
        name_at_target = target.get("name", "")
        submit_name = target.get("submitName", "")
        if reason := target.get("reason"):
            return {**tab_ids(tab), "owner_needed": reason}
        action = "keys" if keys else "type" if name == "type_text" else "click"
        step = {"action": action, "declared_final": target.get("submits", False), "chord": chord,
                "text": arguments.get("text", ""), "focused_name": name_at_target,
                "name": name_at_target if action == "click" else "", "role": target.get("role", "") if action == "click" else "",
                "focused_role": target.get("role", ""),
                "focused_actions": ("value",) if target.get("editable") else ()}
        page = tab.document, tab.url
        verdict, cleared = await safety.settle(step, page_of(tab), safety.LOOK.get(), submit_name)
        if verdict == safety.HANDOFF:
            named = name_at_target if safety.handoff_by_name(name_at_target) else submit_name
            return {**tab_ids(tab), "owner_needed": safety.handoff_reason(SimpleNamespace(name=named))}
        if cleared:
            again = await input_target(browser, tab, point, check_submit)
            private = await private_form(browser, tab)
            if private or again != target or (tab.document, tab.url) != page:
                raise BrowserError("browser_page_changed")
        if verdict == safety.REFUSE or (action == "type" and not target.get("editable")):
            raise BrowserError("browser_action_refused")
        if verdict == safety.CONFIRM and approver != "user":
            raise BrowserError("browser_owner_approval_required")
    if name == "type_text":
        await browser.command(tab, "Input.insertText", {"text": arguments["text"]})
    elif keys is not None:
        await browser.command(tab, "Input.dispatchKeyEvent", {**keys, "type": "keyDown" if "text" in keys else "rawKeyDown"})
        await browser.command(tab, "Input.dispatchKeyEvent", {**keys, "type": "keyUp", "text": ""})
    elif name == "scroll":
        direction = arguments["direction"]
        horizontal = direction in ("left", "right")
        distance = (VIEWPORT[0 if horizontal else 1] if arguments.get("by") == "page" else 40) * arguments.get("amount", 3)
        if direction in ("left", "up"):
            distance = -distance
        await browser.command(tab, "Input.dispatchMouseEvent", {"type": "mouseWheel", "x": x, "y": y,
                              "deltaX": distance if horizontal else 0, "deltaY": 0 if horizontal else distance})
    else:
        button = arguments.get("button", "left")
        mods = {mod.casefold() for mod in arguments.get("modifier", [])}
        count = 2 if name == "double_click" else arguments.get("count", 1)
        if not mods <= MODIFIERS.keys() or not 1 <= count <= 3:
            raise BrowserError("browser_action_refused")
        params = {"x": x, "y": y, "button": button, "modifiers": sum({MODIFIERS[mod] for mod in mods})}
        buttons = {"left": 1, "right": 2, "middle": 4}[button]
        events = [{**params, "type": kind, "buttons": buttons if kind == "mousePressed" else 0, "clickCount": click_count}
                  for click_count in range(1, count + 1) for kind in ("mousePressed", "mouseReleased")]
        await asyncio.gather(*(browser.command(tab, "Input.dispatchMouseEvent", event) for event in events))
    tab.refs.clear()
    return {"status": "delivered", **tab_ids(tab)}


async def drag_end(browser, tab, arguments, ref, x, y):
    if ref in arguments:
        if x in arguments or y in arguments:
            raise BrowserError("browser_drag_points")
        entry = tab.refs.get(arguments[ref])
        if entry is None or "drag" not in entry[1]["actions"]:
            raise BrowserError("browser_current_ref_required")
        backend = entry[0]
        if isinstance(backend, FrameNode) and (reason := await frame_private_form(browser, tab, backend.frame)):
            return None, {"reason": reason}
        point = await on_ref(browser, tab, backend, DRAG_POINT)
        if isinstance(point, str):
            raise BrowserError(point)
        if point is None:
            raise BrowserError("browser_drag_offscreen")
        if isinstance(backend, FrameNode):
            return await frame_drag_end(browser, tab, backend.frame, point)
        return tuple(point), None
    if x not in arguments or y not in arguments:
        raise BrowserError("browser_drag_points")
    width, height = VIEWPORT
    if not (0 <= arguments[x] < width and 0 <= arguments[y] < height):
        raise BrowserError("browser_coordinates")
    return (arguments[x], arguments[y]), None


async def frame_drag_end(browser, tab, frame, point):
    target, _ = await evaluate_frame(browser, tab, frame, f"({INPUT_TARGET})({json.dumps(point)}, false)")
    if not isinstance(target, dict):
        raise BrowserError("browser_action_refused")
    while (parent := frame.parent) is not None:
        owner = await browser.frame_command(tab, parent.session, "DOM.getFrameOwner", {"frameId": frame.id})
        point = await on_ref(browser, tab, FrameNode(owner["backendNodeId"], parent), FRAME_POINT, (point,))
        if point is None:
            raise BrowserError("browser_drag_offscreen")
        frame = parent
    return tuple(point), target


async def drag_checked(browser, tab, point, approver, target=None):
    if target is None:
        target, _ = await evaluate(browser, tab, f"({INPUT_TARGET})({json.dumps(list(point))}, false)")
    if not isinstance(target, dict) or target.get("opaque") or target.get("file"):
        raise BrowserError("browser_action_refused")
    name = target.get("name", "")
    if reason := target.get("reason"):
        return {**tab_ids(tab), "owner_needed": reason}
    step = {"action": "click", "declared_final": target.get("submits", False), "focused_name": name, "name": name,
            "role": target.get("role", ""), "focused_role": target.get("role", ""), "focused_actions": ("value",) if target.get("editable") else ()}
    verdict, _ = await safety.settle(step, page_of(tab), None)
    if verdict == safety.HANDOFF:
        return {**tab_ids(tab), "owner_needed": safety.handoff_reason(SimpleNamespace(name=name))}
    if verdict == safety.REFUSE:
        raise BrowserError("browser_action_refused")
    if verdict == safety.CONFIRM and approver != "user":
        raise BrowserError("browser_owner_approval_required")
    return None


async def drag(browser, tab, arguments, approver):
    if arguments.get("delivery_mode") == "foreground":
        raise BrowserError("browser_background_only")
    mods = {mod.casefold() for mod in arguments.get("modifier", [])}
    if not mods <= MODIFIERS.keys():
        raise BrowserError("browser_action_refused")
    if reason := await private_form(browser, tab):
        return {**tab_ids(tab), "owner_needed": reason}
    start, source = await drag_end(browser, tab, arguments, "ref", "from_x", "from_y")
    end, destination = await drag_end(browser, tab, arguments, "destination_ref", "to_x", "to_y")
    for point, target in ((start, source), (end, destination)):
        if blocked := await drag_checked(browser, tab, point, approver, target):
            return blocked
    steps = arguments.get("steps", 20)
    pause = arguments.get("duration_ms", 500) / 1000 / steps
    modifiers = sum({MODIFIERS[mod] for mod in mods})

    def at(step):
        return start[0] + (end[0] - start[0]) * step / steps, start[1] + (end[1] - start[1]) * step / steps

    async def mouse(kind, point, **extra):
        await browser.command(tab, "Input.dispatchMouseEvent", {"type": kind, "x": point[0], "y": point[1], "button": "left",
                                                                 "modifiers": modifiers, **extra})

    async def dropped(kind, point):
        await browser.command(tab, "Input.dispatchDragEvent", {"type": kind, "x": point[0], "y": point[1],
                                                                "modifiers": modifiers, "data": tab.drag})

    tab.drag, pressed, html5 = None, False, False
    await browser.command(tab, "Input.setInterceptDrags", {"enabled": True})
    try:
        await mouse("mouseMoved", start, button="none", buttons=0)
        await mouse("mousePressed", start, buttons=1, clickCount=1)
        pressed = True
        for step in range(1, steps + 1):
            await asyncio.sleep(pause)
            await mouse("mouseMoved", at(step), buttons=1)
            if tab.drag is not None:
                html5 = True
                await dropped("dragEnter", at(step))
                for later in range(step, steps + 1):
                    await dropped("dragOver", at(later))
                    await asyncio.sleep(pause)
                await dropped("drop", end)
                break
        await mouse("mouseReleased", end, buttons=0, clickCount=1)
        pressed = False
    finally:
        with suppress(BrowserError, TimeoutError):
            async with asyncio.timeout(3):
                if pressed:
                    await mouse("mouseReleased", end, buttons=0, clickCount=1)
                await browser.command(tab, "Input.setInterceptDrags", {"enabled": False})
        tab.drag = None
    tab.refs.clear()
    return {"status": "delivered", **tab_ids(tab), "drag": "html5" if html5 else "pointer"}
