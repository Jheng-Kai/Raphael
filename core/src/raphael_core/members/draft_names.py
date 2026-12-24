from ..agent.speaker import is_raphael_name
from ..protocol import INVALID_PARAMS, RpcError
from .store import MemberError, clean_group_name, clean_name


class NameTaken(RpcError):
    def __init__(self, name):
        super().__init__(INVALID_PARAMS, "That name is already in use", {"kind": "taken", "name": name})
        self.name = name


def taken_name(store, operations):
    members = {member.id: member.name.casefold() for member in store.members()}
    groups = {group.id: group.name.casefold() for group in store.groups()}
    for index, operation in enumerate(operations, 1):
        tool, args = operation["name"], operation["arguments"]
        if "name" not in args:
            continue
        group = tool in ("group_create", "group_rename")
        names = groups if group else members
        target = args.get("id") if tool in ("member_update", "group_rename") else -index
        if type(target) is not int or target == 0:
            continue
        try:
            name = (clean_group_name if group else clean_name)(args["name"])
        except MemberError:
            continue
        key = name.casefold()
        if (not group and is_raphael_name(name)) or any(other != target and value == key for other, value in names.items()):
            return name
        names[target] = key
    return None


async def apply_batch(team, member_id, planned):
    with team.store.transaction():
        if not team._conn.in_transaction:
            team._conn.execute("BEGIN IMMEDIATE")
        if taken := taken_name(team.store, planned):
            raise NameTaken(taken)
        results = []
        for operation in planned:
            tool, args = operation["name"], operation["arguments"]
            try:
                results.append(await team.admin_tool(member_id, "member_create" if tool == "create_member" else tool,
                                                     args, interactive=True))
            except RpcError as error:
                if (error.data or {}).get("kind") == "taken" and isinstance(args.get("name"), str):
                    raise NameTaken(clean_name(args["name"])) from error
                raise
        return results
