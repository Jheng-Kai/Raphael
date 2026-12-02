from ....brain.clis import CLIS
from . import claude, codex, copilot, cursor, gemini

BRAINS = {cli.id: globals()[cli.id].BRAIN for cli in CLIS}
