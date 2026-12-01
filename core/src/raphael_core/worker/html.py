from html.parser import HTMLParser

_SKIPPED = frozenset(
    {"script", "style", "nav", "footer", "noscript", "template", "svg", "iframe", "object", "canvas",
     "select", "button", "rt", "rp"}
)  # fmt: skip
_BLOCKS = frozenset(
    {"p", "div", "section", "article", "main", "header", "aside", "ul", "ol", "li", "table", "tr",
     "blockquote", "pre", "dl", "dt", "dd", "figure", "figcaption", "form", "fieldset", "address",
     "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "details", "summary"}
)  # fmt: skip
_HEADINGS = {f"h{level}": level for level in range(1, 7)}
_VOID = frozenset(
    {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track",
     "wbr"}
)  # fmt: skip


class _Reader(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.title = ""
        self._in_title = False
        self._skipping: list[str] = []
        self._lines: list[str] = []
        self._line: list[str] = []
        self._prefix = ""

    def _end_line(self) -> None:
        words = " ".join("".join(self._line).split())
        if words:
            self._lines.append(self._prefix + words)
        self._line = []
        self._prefix = ""

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if self._skipping:
            if tag in _SKIPPED and tag not in _VOID:
                self._skipping.append(tag)
            return
        if tag in _SKIPPED:
            self._skipping.append(tag)
            return
        if tag == "title":
            self._in_title = True
            return
        if tag in ("td", "th"):
            self._line.append(" ")
        if tag in _BLOCKS:
            self._end_line()
            if tag in _HEADINGS:
                self._prefix = "#" * _HEADINGS[tag] + " "
            elif tag == "li":
                self._prefix = "- "

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if not self._skipping and tag in ("br", "hr"):
            self._end_line()

    def handle_endtag(self, tag: str) -> None:
        if self._skipping:
            if tag in self._skipping:
                while self._skipping.pop() != tag:
                    pass
            return
        if tag == "title":
            self._in_title = False
            return
        if tag in _BLOCKS:
            self._end_line()

    def handle_data(self, data: str) -> None:
        if self._skipping:
            return
        if self._in_title:
            self.title += data
            return
        self._line.append(data)

    def text(self) -> str:
        self._end_line()
        return "\n".join(self._lines)


def html_to_text(html: str) -> tuple[str, str]:
    reader = _Reader()
    reader.feed(html)
    reader.close()
    return " ".join(reader.title.split()), reader.text()
