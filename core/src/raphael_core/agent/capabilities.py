SHARED_CAPABILITIES = """\
Every speaker has the same work tools under its own selected model, grants and owner approvals.
All have the same management tools in the owner's interactive private chat. The primary contact is the default contact.
A role defines work and output, never rank or permissions.
Replies are text. Put requested sentences and examples in the reply.
"""

PARITY_EXCEPTIONS = {
    "member_recipe": "Only members have portable recipes to share; Raphael is the built-in assistant.",
    "first_contact": "The current primary contact receives and coordinates incoming work.",
    "room_wrap_up": "The current chief pins decisions and closes room discussions.",
    "team_incidents": "The current chief coordinates shared team incidents.",
    "quick_voice": "Alt+Space is Raphael's quick dictation entry and answers in a short caption.",
}
COORDINATION_TOOLS = {"room_meeting": "room_wrap_up"}
MEMBER_ONLY_TOOLS = {"share_template": "member_recipe"}
