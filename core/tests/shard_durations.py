import json
import sys
from pathlib import Path

RECORD = Path(__file__).with_name("shard-durations.json")


def read_record(path: Path) -> dict[str, float]:
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            raise ValueError("it must be one object of file names")
        seconds = {}
        for file, value in data.items():
            if isinstance(value, bool) or not isinstance(value, (int, float)) or value < 0:
                raise ValueError(f"{file}: {value!r} is not a number of seconds")
            seconds[file] = float(value)
        return seconds
    except (OSError, ValueError) as error:
        raise ValueError(f"{path} is not a duration record: {error}") from error


def write_record(path: Path, seconds: dict[str, float]) -> None:
    body = {file: round(value, 2) for file, value in sorted(seconds.items())}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(body, indent=2) + "\n", encoding="utf-8")


def merge_into(path: Path, seconds: dict[str, float]) -> None:
    merged = read_record(path)
    merged.update(seconds)
    write_record(path, merged)


def weights(counts: dict[str, int], seconds: dict[str, float]) -> dict[str, float]:
    known = {file: seconds[file] for file in counts if seconds.get(file, 0) > 0}
    if not known:
        return {file: float(count) for file, count in counts.items()}
    rate = sum(known.values()) / sum(counts[file] for file in known)
    return {file: known.get(file, counts[file] * rate) for file in counts}


def deal(counts: dict[str, int], shares: int, seconds: dict[str, float] | None = None) -> dict[str, int]:
    weight = weights(counts, seconds or {})
    load = [0.0] * shares
    share: dict[str, int] = {}
    for file in sorted(counts, key=lambda name: (-weight[name], name)):
        lightest = load.index(min(load))
        share[file] = lightest + 1
        load[lightest] += weight[file]
    return share


def main(argv: list[str]) -> int:
    if len(argv) < 4 or argv[1] != "merge":
        print("usage: shard_durations.py merge <record.json> <recorded.json>...", file=sys.stderr)
        return 2
    target = Path(argv[2])
    for source in argv[3:]:
        merge_into(target, read_record(Path(source)))
    print(f"{target}: {len(read_record(target))} files")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
