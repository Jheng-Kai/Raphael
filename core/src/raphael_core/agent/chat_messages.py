import re
import unicodedata
from copy import deepcopy

from ..brain.reasoning import spoken
from ..worker.loop import ToolOutcome
from .answers import Reply, incomplete_reply, parse_reply
from .failure import AgentFailure
from .member_reactions import emoji_of

SEND = "send_message"
MESSAGE_LIMIT = 700
TURN_LIMIT = 1400
MAX_RETURNS = 3
QUESTION_LIMIT = 100
OPTION_LIMIT = 24

_PLAIN = {"type": "function", "function": {
    "name": SEND, "description": "Send one complete chat message. Markdown is fine.",
    "parameters": {
        "type": "object", "properties": {
            "message": {"type": "string"},
            "end_turn": {"type": "boolean", "description": "True when this is the last message of your reply."},
        },
        "required": ["message"], "additionalProperties": False,
    },
}}


def _with_options():
    tool = deepcopy(_PLAIN)
    function = tool["function"]
    function["description"] += (" With end_turn also give question, options and show_options: the one or two things "
                                "the owner could tell you to do next, as buttons under the message.")
    parameters = function["parameters"]
    parameters["properties"].update({
        "question": {"type": "string", "maxLength": QUESTION_LIMIT,
                     "description": "A short question above the buttons, not asked in the message too."},
        "options": {"type": "array", "minItems": 1, "maxItems": 2, "items": {"type": "string", "maxLength": OPTION_LIMIT},
                    "description": ("The owner's one or two likeliest next words to you, the recommended first, "
                                    f"at most {OPTION_LIMIT} characters each.")},
        "show_options": {"type": "boolean", "description": (
            "True when your message names something broken, undone or undecided. False after a plain answer or finished work.")},
    })
    parameters["required"] = list(parameters["properties"])
    return tool


_WITH_OPTIONS = _with_options()
_REQUIRED = frozenset(_WITH_OPTIONS["function"]["parameters"]["required"])
_FIELDS = (f"end_turn, a nonblank question of at most {QUESTION_LIMIT} characters, one or two nonblank "
           f"options of at most {OPTION_LIMIT} characters each and show_options (true to show them, false to hide them).")
_OPTIONS_NOTE = "Give message, " + _FIELDS
_LAST_NOTE = " With the message that ends the turn also give " + _FIELDS

DELIVERY = """
Talking to the owner
Only send_message reaches the owner. All other text, including your last, is private.
"""
OPENING = """Your first step in a turn is what you say. If you can answer now, or after one quick look, just answer. If it takes longer (several lookups, files to read, something to write or fix), first send one short sentence naming what you start with, before the first of those steps. Never open with what you don't know yet or with a promise.
"""
WORKING = """While working, send only what cannot wait: a decision, a blocker or a new plan. Finished parts, checks and retries wait for your last message.
"""
STYLE = """Talk as a person in your role does to someone they know. React to what they said and match its length and tone: a short question gets a short answer.
Your first sentence is the answer, the result or the decision. Then add only what changes what they do or think next, such as a limit, a risk or an exception they would trip over. One or two sentences usually suffice, two short paragraphs are long. Say fewer things, in whole simple sentences.
Leave out how you checked, figures and side facts they did not ask for, and codes, paths, commands and tool names unless they need them. Explain an abbreviation once.
Write prose. A list is for three or more like items or for steps, a heading only for a long piece. Bold at most one thing, and only in a longer reply. A text they asked for stands apart, ready to use.
Your last message answers everything asked without pointing back. Set end_turn on it. Say done only when verified, otherwise the state. Name what is undone, link finished work and end with steps only the owner can take. Nothing repeats or corrects it afterwards. Separate points can take two or three short messages. Never split one answer.
Decide small things yourself and say what you assumed. Ask before you act when they left open what to change in something of theirs, when a wrong guess would cost them something, or when only they know: one question, last, with ask_owner. Never repeat a card.
For shopping use - [Name](https://page), price, short note.
"""
EXAMPLES = """Two examples of the tone, not of facts.
"Does the small room fit 14?" You: "Yes, it seats 16."
"Compare the three venues and tell me which to book." You first: "I'll start with the prices on their own pages." Later, once: "Book the library. At 1,200 a day it costs half of the others and it holds 40 people. I could not find out about parking, so ask when you call."
"""
REMINDED = "A <progress_reminder> is from Raphael. Send only that update.\n"
SILENT = "When a silent finish is appropriate, return (pass) without sending.\n"
RULES = DELIVERY + OPENING + WORKING + STYLE + EXAMPLES + REMINDED
REPORT = DELIVERY + SILENT + STYLE
WOKEN = DELIVERY + SILENT + WORKING + STYLE + REMINDED
PIECE = "\nOnly send_message shows while you work on this piece.\n" + WORKING + "Your final text is your last message, the report to the member."
MIGRATION = "From now on only send_message delivers a chat message. Ordinary text is private."
UNDELIVERED = ("The text you just wrote did not reach the owner. Send the whole result now with send_message. "
               "Finish silently only if the owner already got it in a sent message. ")
REMINDER = UNDELIVERED + "If the tool is unavailable, write only the answer as your final text."
AFTER_WORK = UNDELIVERED + "If the tool is unavailable, write only the result inside <reply>...</reply>."
EMPTY = 'Nothing was sent. Put the words in "message".'
RETURNED_FIRST = "This waits for the returned message. Send that one first, shorter, then repeat this call."
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
_RULE = re.compile(r"^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$")
_LINK = re.compile(r'(\])\((?:[^()\\\n]|\\.|[(][^()\n]*[)])*\)')


def pass_marker(text):
    return isinstance(text, str) and text.strip() == "(pass)"


def units(text):
    lines = text.splitlines()
    fence = ""
    table = False
    size = 0
    for i, line in enumerate(lines):
        if fence:
            if line.strip().startswith(fence) and not line.strip().strip(fence[0]):
                fence = ""
            continue
        if opening := _FENCE.match(line):
            fence = opening[1]
            continue
        table = "|" in line and (table or i + 1 < len(lines) and _RULE.fullmatch(lines[i + 1]))
        if table:
            continue
        size += sum(2 if unicodedata.east_asian_width(char) in ("W", "F") else 1 for char in _LINK.sub(r"\1", line))
    return size


def _offer(arguments):
    if arguments.get("show_options") is False:
        return None
    if not _REQUIRED.issubset(arguments):
        raise ValueError
    question, options = arguments["question"], arguments["options"]
    if (arguments["show_options"] is not True or not isinstance(question, str) or not question.strip() or len(question) > QUESTION_LIMIT
            or not isinstance(options, list) or not 1 <= len(options) <= 2
            or any(not isinstance(option, str) or not option.strip() or len(option) > OPTION_LIMIT for option in options)):
        raise ValueError
    return {"type": "next_step", "question": question.strip(), "options": [option.strip() for option in options]}


class Delivery:
    def __init__(self, publish, *, piece=False, quiet=False, woken=False, offers=False, prefix="", language="en", waiting=lambda: False):
        self.publish = publish
        self.language = language
        self.accept_closing = False
        self.offers = offers
        self.definition = _WITH_OPTIONS if offers else _PLAIN
        self.offer = None
        self.options_returned = False
        self.prefix = prefix
        self.piece = piece
        self.quiet = quiet or woken
        self.woken = woken
        self.waiting = waiting
        self.sent = []
        self.previous = set()
        self.rejected = set()
        self.receipts = {}
        self.total = self.returns = self.start = 0
        self.total_returned = self.complete = False
        self.returned = self.passing = self.hears = False
        self.owed = True
        self.reminded = False
        self.backup = ""

    @property
    def rules(self):
        if self.offers:
            return RULES + "Offer other next steps with question, options and show_options beside message and end_turn, not in words.\n"
        return PIECE if self.piece else WOKEN if self.woken else REPORT if self.quiet else RULES

    def restore(self, messages):
        self.sent = list(messages)
        self.retry()

    def retry(self):
        self.previous.update(self.sent)

    def received(self):
        self.complete = False
        self.start = len(self.sent)
        self.owed = True
        self.backup = ""

    def answered(self, text, language, *, plain, incomplete):
        if not isinstance(text, str) or not text.strip() or self.ending(text) != REMINDER:
            return
        if text.strip() in self.rejected or text.strip() in self.previous:
            return
        try:
            read = incomplete_reply if incomplete else parse_reply
            reply = read(text, language, plain=plain, long=True, default_prefix=self.prefix)
        except AgentFailure:
            return
        if reply.text and self.publish(reply) is not False:
            self.sent.extend(reply.messages or [reply.text])
            self.offer = None
            self.total += units(reply.text)
            self.owed = False
            return True

    def read(self):
        self.hears = True
        self.passing = False

    def passes(self):
        if not self.passing:
            return None
        self.passing = self.hears
        return RETURNED_FIRST

    def worked(self):
        self.total = 0
        self.total_returned = self.complete = False
        self.returned = self.returned and self.passing
        self.owed = True

    @property
    def told(self):
        return len(self.sent) > self.start

    def noted(self, handed_over):
        if handed_over:
            self.owed = not self.told

    def send(self, identifier, arguments):
        if not isinstance(arguments, dict):
            arguments = {}
        message = arguments.get("message")
        if isinstance(message, str):
            message = spoken(message, self.language)[0]
        key = identifier, message
        if isinstance(message, str) and key in self.receipts:
            return self.receipts[key]
        if self.complete:
            return ToolOutcome(False, "reply_complete", "The reply is complete, so finish silently.")
        if isinstance(message, str) and message in self.previous:
            if self.sent and self.sent[-1] == message:
                self.owed = False
            return ToolOutcome(True, content="Already sent. Do not send it again.")
        if self.hears and (first := self.passes()):
            return ToolOutcome(False, "not_made", first)
        offer, note = None, ""
        if self.offers:
            try:
                offer = _offer(arguments)
            except ValueError:
                if not self.options_returned:
                    if arguments.get("end_turn") is True:
                        self.options_returned = True
                        return ToolOutcome(False, "bad_arguments", _OPTIONS_NOTE)
                    note = _LAST_NOTE
        if not isinstance(message, str) or not message.strip():
            return ToolOutcome(False, "bad_arguments", EMPTY)
        if self.quiet or pass_marker(message):
            from ..background.final import ends_silent
            if ends_silent(message):
                return ToolOutcome(False, "bad_arguments", "Nothing was sent. Finish with (pass) in your final text for silence.")
        size = units(message)
        over_total = self.total + size > TURN_LIMIT and not self.total_returned
        if (size > MESSAGE_LIMIT or over_total) and self.returns < MAX_RETURNS and not self.returned and message not in self.rejected:
            self.total_returned |= over_total
            self.returned = self.passing = True
            self.returns += 1
            self.rejected.add(message)
            length = f"This message is {size} units (limit {MESSAGE_LIMIT}). " if size > MESSAGE_LIMIT else ""
            note = ("Nothing was sent. " + length + "Send one complete message with the outcome, what remains open and "
                    "what the owner needs to do. Make fewer points in whole sentences. Do not split the answer. "
                    "For writing requested in full, send it again unchanged.")
            return ToolOutcome(False, "too_long", note)
        if self.publish(Reply("", message, None, messages=[message])) is False:
            return ToolOutcome(False, "stopped", "Nothing was sent. This turn has ended.")
        self.sent.append(message)
        self.offer = offer
        self.total += size
        self.complete = arguments.get("end_turn") is True and not self.passing
        self.returned = self.passing = self.owed = False
        self.backup = ""
        self.rejected.discard(message)
        result = ToolOutcome(True, content="Sent." + note)
        self.receipts[key] = result
        return result

    def ending(self, text):
        if self.piece:
            return None
        if self.accept_closing and not self.waiting():
            return "" if self.sent else None
        if self.waiting() or self.sent and not self.owed:
            return ""
        if pass_marker(text):
            return None
        if not self.sent:
            if emoji_of(text):
                return None
            if self.quiet and text.strip():
                from ..background.final import ends_silent
                if ends_silent(text):
                    return None
        return AFTER_WORK if self.told else REMINDER

    def answer(self, text, *, language="en", plain=True, cut=False, literal=False, reminder_failed=False):
        if not self.sent:
            if self.waiting():
                return Reply("", "", None)
            return "" if any(text.strip() == body.strip() for body in self.rejected | self.previous) else text
        extra = ""
        if self.owed and (not self.told or reminder_failed) and not self.waiting():
            if text.strip() and text.strip() not in self.rejected:
                try:
                    reply = (incomplete_reply(text, language, plain=plain, long=True) if cut else
                             parse_reply(text, language, plain=plain, long=True, literal=literal))
                    extra = reply.text
                except AgentFailure:
                    extra = ""
        elif self.owed and (body := re.fullmatch(r"\s*<reply>([\s\S]+)</reply>\s*", text)):
            extra = body[1].strip()
        lines = list(self.sent)
        if extra and not pass_marker(extra) and extra not in self.rejected and extra not in lines:
            lines.append(extra)
            self.offer = None
        return Reply(self.prefix, "\n\n".join(lines), None, messages=lines, delivered=len(self.sent))
