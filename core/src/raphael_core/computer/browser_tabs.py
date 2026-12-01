NEW_TAB = "new_tab: a new tab, when the shown one holds another page (the owner's, another task's, one to return to). "

BROWSER_TABS = {
    "description": "List your window's tabs and which one is shown (what the owner sees), or bring one to the front with "
                   "show. A tab_id is the target_id of the typed browser tools.",
    "parameters": {"type": "object", "properties": {
        "show": {"type": "string", "minLength": 1, "maxLength": 200, "description": "A tab_id from this list or from browser_open."}},
        "additionalProperties": False}}

BLANK = "about:blank"


def new_tab_of(tabs):
    blank = [tab for tab in tabs if tab.get("url") == BLANK]
    shown = [tab for tab in blank if tab.get("active") is True]
    found = shown if len(shown) == 1 else blank if len(blank) == 1 else []
    return found[0] if found else None


def rows(tabs, listing=None):
    found = []
    for tab in tabs:
        shown = tab.get("active") if isinstance(tab.get("active"), bool) else None
        key = (tab.get("url"), tab.get("title"))
        if shown is None and listing:
            same = [row for row in listing.get("tabs", []) if (row.get("url"), row.get("title")) == key]
            twins = [other for other in tabs if (other.get("url"), other.get("title")) == key]
            if len(same) == 1 and len(twins) == 1 and isinstance(same[0].get("shown"), bool):
                shown = same[0]["shown"]
        found.append({"tab_id": tab["tab_id"], "title": tab.get("title") or "", "url": tab.get("url") or "", "shown": shown})
    return found


def shown_tab(tabs, listing=None):
    shown = [tab for tab, row in zip(tabs, rows(tabs, listing)) if row["shown"] is True]
    return shown[0] if len(shown) == 1 else None
