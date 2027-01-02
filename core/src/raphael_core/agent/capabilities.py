SHARED_CAPABILITIES = """\
Every speaker has the same work tools under its own selected model, grants and owner approvals.
The owner has one conversation with each speaker (its name in the sidebar), its side chats (/btw) and group rooms, and no other.
All have the same management tools in their own conversation.
A role defines work and output, never rank or permissions.
Replies are text. Put requested sentences and examples in the reply.
"""

PARITY_EXCEPTIONS = {
    "member_recipe": "Only members have portable recipes to share; Raphael is the built-in assistant.",
    "first_contact": "The current primary contact receives and coordinates incoming work.",
    "room_wrap_up": "The current chief pins decisions and closes room discussions.",
    "team_incidents": "The current chief coordinates shared team incidents.",
}
COORDINATION_TOOLS = {"room_meeting": "room_wrap_up"}
MEMBER_ONLY_TOOLS = {"share_template": "member_recipe"}
