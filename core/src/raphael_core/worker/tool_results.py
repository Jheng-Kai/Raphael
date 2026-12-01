from enum import StrEnum


class ResultClass(StrEnum):
    NOT_SENT = "not_sent"
    REFUSED = "refused"
    FAILED_BEFORE_EFFECT = "failed_before_effect"
    OUTCOME_UNKNOWN = "outcome_unknown"
    DONE = "done"
    DONE_READBACK_FAILED = "done_readback_failed"

    def next_step(self, tool):
        return {
            self.NOT_SENT: "Not sent. Correct the stated prerequisite before requesting this action.",
            self.REFUSED: "Refused. Respect the refusal and report it to the owner if needed.",
            self.FAILED_BEFORE_EFFECT: "Failed before effect. Nothing changed. Correct the failure before trying again.",
            self.OUTCOME_UNKNOWN: (
                f"Outcome unknown. Check the destination or activity history for the result of {tool}. "
                "Do not redo the action while its outcome is unknown."
            ),
            self.DONE: "Done. Use the existing result and continue.",
            self.DONE_READBACK_FAILED: (
                f"Done but read-back failed. Check the existing result of {tool} at its destination. "
                "Do not redo the action."
            ),
        }[self]


CHECK_EXISTING_EFFECT = frozenset({ResultClass.OUTCOME_UNKNOWN, ResultClass.DONE_READBACK_FAILED})
