import logging

logger = logging.getLogger(__name__)


def tell_asked(notify, session_id: str, member_id: int, conversation_id: int, result: dict) -> None:
    if notify is not None and result.get("status") == "confirm":
        notify("agent.asked", {**result, "session_id": session_id, "member_id": member_id, "conversation_id": conversation_id})


def tell_over(notify, card_id: str) -> None:
    if notify is not None:
        notify("agent.question_over", {"id": card_id})


def words_to_say(session_id: str, prefix: str, text: str) -> dict:
    return {"prefix": "", "text": ""} if session_id.startswith("page-") else {"prefix": prefix, "text": text}


def settle_setup(done, ask, notify) -> None:
    if done.cancelled():
        return
    if done.exception() is not None:
        logger.warning("A new member's set-up turn failed: %s", type(done.exception()).__name__)
        return
    tell_asked(notify, ask.session_id, ask.speaker.id, ask.conversation_id, done.result())


async def deliver_unheard(ask, result: dict, notify, report, platforms: frozenset[str]) -> None:
    if ask.source not in platforms:
        tell_asked(notify, ask.session_id, ask.speaker.id, ask.conversation_id, result)
    elif report and result.get("turn_id"):
        try:
            await report(ask.session_id, ask.language, result)
        except Exception as error:
            logger.warning("Platform reply delivery failed: %s", type(error).__name__)
