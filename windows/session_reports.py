"""Session totals and turn-level estimates from local PATHOS usage reports."""

import bisect
import contextlib
import io
import json
import math
import os
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4


INSTALL_DIR = Path(__file__).resolve().parent
PATHOS_CLI = INSTALL_DIR.parent / "bin" / "pathos.mjs"
if not PATHOS_CLI.is_file():
    PATHOS_CLI = INSTALL_DIR.parent / "skill" / "bin" / "pathos.mjs"
sys.path.append(str(INSTALL_DIR / "vendor"))
import zstandard

UUID_SUFFIX = re.compile(r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}$")


def _normalize_row(row):
    cost = row.get("costUsd") if row.get("costUsd") is not None else row.get("coveredUsd")
    return {
        **row,
        "modelsUsed": list((row.get("models") or {}).keys()),
        "totalCost": cost,
        "costUSD": cost,
    }


def run_report(source, command, *args, env=None):
    cli_args = []
    last_limit = None
    iterator = iter(args)
    for token in iterator:
        if token == "--last" and command in ("daily", "weekly", "monthly"):
            last_limit = int(next(iterator, "1"))
            continue
        cli_args.append(token)
    completed = subprocess.run(
        ["node", "--no-warnings", str(PATHOS_CLI), "usage", "report",
         f"--{command}", "--client", source, *cli_args, "--timezone",
         "America/Sao_Paulo", "--json"],
        check=True, capture_output=True, text=True, encoding="utf-8", env=env,
        creationflags=subprocess.CREATE_NO_WINDOW, timeout=60,
    )
    data = json.loads(completed.stdout)
    rows = [_normalize_row(row) for row in (data.get("rows") or [])]
    totals = _normalize_row(data.get("totals") or {})
    if last_limit is not None and command in ("daily", "weekly", "monthly"):
        rows = rows[-last_limit:] if last_limit > 0 else []
        if len(rows) == 1:
            totals = rows[0]
    warnings = "\n".join(data.get("warnings") or [])
    result = {"totals": totals, command: rows}
    if command == "session":
        if "--id" in args:
            return (rows[0] if rows else {}), warnings
        result["sessions"] = rows
    return result, warnings


def source_roots(source):
    env_key = "CODEX_HOME" if source == "codex" else "CLAUDE_CONFIG_DIR"
    if roots := os.environ.get(env_key):
        return [Path(value.strip()).expanduser() for value in roots.split(",") if value.strip()]
    home = Path.home()
    return [home / ".codex"] if source == "codex" else [home / ".config" / "claude", home / ".claude"]


def read_records(path):
    with path.open("rb") as raw:
        if path.suffix == ".zst":
            with zstandard.ZstdDecompressor().stream_reader(raw) as stream:
                yield from parse_lines(io.BufferedReader(stream))
        else:
            yield from parse_lines(raw)


def parse_lines(stream):
    for line in stream:
        try:
            record = json.loads(line)
            if isinstance(record, dict):
                yield record
        except (ValueError, UnicodeError):
            continue


def sessions(source):
    report, warnings = run_report(source, "session")
    rows = report.get("sessions") or []
    if source == "codex":
        titles = {}
        for root in source_roots(source):
            index = root / "session_index.jsonl"
            if index.is_file():
                titles.update(
                    (entry["id"], entry["thread_name"]) for entry in read_records(index)
                    if entry.get("id") and entry.get("thread_name")
                )
        for row in rows:
            suffix = UUID_SUFFIX.search(row["sessionId"])
            row["title"] = titles.get(suffix.group()) if suffix else None
    return sorted(rows, key=lambda row: timestamp(row.get("lastActivity")), reverse=True), warnings


def timestamp(value):
    if not value:
        return 0
    if isinstance(value, (int, float)):
        return value / 1000 if value > 10_000_000_000 else value
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return 0


def amount(row):
    return row.get("costUSD", row.get("totalCost"))


def resolve_log(source, row):
    if source == "claude":
        filename = f'{row["sessionId"]}.jsonl'
        for root in source_roots(source):
            candidate = next((root / "projects").glob(f"*/{filename}"), None)
            if candidate is not None:
                return candidate, root
        return None, None
    relative = Path(row["sessionId"])
    basename = Path(row.get("sessionFile") or relative.name).name
    for root in source_roots(source):
        directories = [root / "sessions", root / "archived_sessions"]
        if not any(directory.is_dir() for directory in directories):
            directories = [root]
        for directory in directories:
            for ending in (".jsonl", ".jsonl.zst"):
                direct = directory / f"{relative}{ending}"
                if direct.is_file():
                    return direct, root
                candidate = next(directory.rglob(f"{basename}{ending}"), None)
                if candidate is not None:
                    return candidate, root
    return None, None


def has_unknown_prices(row):
    return bool(row.get("unpricedModels"))


def compare_totals(rows, session):
    total = amount(session)
    costs = [row["cost"] for row in rows if row["cost"] is not None]
    return (
        total is not None
        and math.isclose(math.fsum(costs), total, rel_tol=1e-8, abs_tol=1e-7)
        and sum(row["tokens"] for row in rows) == session.get("totalTokens")
    )


def claude_rounds(path):
    starts = []
    for entry in read_records(path):
        if entry.get("type") != "user" or entry.get("isMeta") or entry.get("isSidechain"):
            continue
        content = (entry.get("message") or {}).get("content")
        if isinstance(content, list):
            content = " ".join(block.get("text") or "" for block in content if isinstance(block, dict) and block.get("type") == "text")
        if not isinstance(content, str) or not content.strip():
            continue
        if content.startswith(("<local-command-", "<command-", "<system-reminder>")):
            continue
        when = timestamp(entry.get("timestamp"))
        if when:
            starts.append(when)
    starts = sorted(set(starts))
    if not starts:
        return [], ""
    rows = [{"time": when, "tokens": 0, "cost": None, "models": set()} for when in starts]
    before_first = {"time": 0, "tokens": 0, "cost": None, "models": set(), "unassigned": True}
    requested_files = [path, *path.with_suffix("").glob("subagents/**/*.jsonl")]
    roots = INSTALL_DIR / "rounds-tmp"
    roots.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=roots, prefix="pricing-claude-") as temp:
        logs = Path(temp) / "projects" / "turns"
        logs.mkdir(parents=True)
        ids = [str(uuid4()) for _ in range(len(rows) + 1)]
        with contextlib.ExitStack() as cleanup:
            handles = {}
            for log in requested_files:
                for entry in read_records(log):
                    message = entry.get("message") or {}
                    if entry.get("type") != "assistant" or not message.get("usage"):
                        continue
                    when = timestamp(entry.get("timestamp"))
                    if not when:
                        continue
                    index = bisect.bisect_right(starts, when) - 1
                    if index < 0 and not before_first["time"]:
                        before_first["time"] = when
                    identifier = ids[index]
                    if identifier not in handles:
                        handles[identifier] = cleanup.enter_context(
                            (logs / f"{identifier}.jsonl").open("w", encoding="utf-8")
                        )
                    fields = ("type", "timestamp", "requestId", "requestRef", "costUSD",
                              "isSidechain", "advisorModel", "requestedModel", "apiBlockIndex")
                    record = {key: entry[key] for key in fields if key in entry}
                    record["message"] = {key: message[key] for key in ("id", "model", "usage") if key in message}
                    record["sessionId"] = identifier
                    handles[identifier].write(json.dumps(record, separators=(",", ":")) + "\n")
        if not handles:
            return [], ""
        pricing_env = {**os.environ, "CLAUDE_CONFIG_DIR": temp}
        priced, warnings = run_report("claude", "session", env=pricing_env)
    by_id = dict(zip(ids, [*rows, before_first]))
    for item in priced.get("sessions") or []:
        target = by_id.get(item["sessionId"])
        if target is not None:
            target["tokens"] = item["totalTokens"]
            target["cost"] = amount(item)
            target["models"] = set(item.get("modelsUsed") or [])
            target["unpriced"] = has_unknown_prices(item)
    if before_first["tokens"]:
        rows.insert(0, before_first)
    return rows, warnings


def event(stamp, kind, **payload):
    return {"timestamp": stamp, "type": "event_msg", "payload": {"type": kind, **payload}}


def codex_segments(path):
    segments = []
    previous, model, tier = None, None, None
    current = None
    task_starts_seen = False
    for item in read_records(path):
        stamp = item.get("timestamp")
        kind = item.get("type")
        payload = item.get("payload") or {}
        subtype = payload.get("type")
        if kind == "event_msg" and (subtype == "task_started" or (subtype == "user_message" and not task_starts_seen)):
            task_starts_seen |= subtype == "task_started"
            current = {"time": timestamp(stamp), "events": []}
            segments.append(current)
            if model:
                current["events"].append({"timestamp": stamp, "type": "turn_context", "payload": {"model": model}})
            if tier:
                current["events"].append(event(stamp, "thread_settings_applied", thread_settings={"service_tier": tier}))
            if previous:
                # Teach PATHOS the opening cumulative counters without billing the earlier rounds.
                zero = dict.fromkeys(previous, 0)
                current["events"].append(event(stamp, "token_count", info={
                    "last_token_usage": zero, "total_token_usage": previous,
                }))
            continue
        record = None
        if kind == "turn_context" and payload.get("model"):
            model = payload["model"]
            record = {"timestamp": stamp, "type": kind, "payload": {"model": model}}
        elif kind == "event_msg" and subtype == "thread_settings_applied":
            settings = payload.get("thread_settings") or {}
            tier = settings.get("service_tier", tier)
            record = event(stamp, subtype, thread_settings={
                key: settings[key] for key in ("service_tier", "model") if key in settings
            })
        elif kind == "event_msg" and subtype == "token_count" and payload.get("info"):
            info = payload["info"]
            previous = info.get("total_token_usage") or previous
            record = event(stamp, subtype, info=info)
        elif kind in ("token_usage_record", "compacted"):
            keep = ("response_id", "usage", "thread_token_usage", "model", "model_slug",
                    "compaction_response_id", "service_tier")
            filtered = {key: payload[key] for key in keep if key in payload}
            record = {"timestamp": stamp, "type": kind, "payload": filtered}
        if record is not None and current is not None:
            current["events"].append(record)
    return segments


def codex_rounds(path, original_root):
    segments = codex_segments(path)
    if not segments:
        return [], ""
    roots = INSTALL_DIR / "rounds-tmp"
    roots.mkdir(exist_ok=True)
    by_id = {}
    by_uuid = {}
    with TemporaryDirectory(dir=roots, prefix="pricing-") as temp:
        root = Path(temp)
        logs = root / "sessions"
        logs.mkdir()
        copy_codex_tier(original_root, root)
        for segment in segments:
            identifier = str(uuid4())
            name = f"rollout-2000-01-01T00-00-00-{identifier}"
            row = {"time": segment["time"], "tokens": 0, "cost": None, "models": set()}
            by_id[name] = row
            by_uuid[identifier] = row
            with (logs / f"{name}.jsonl").open("w", encoding="utf-8") as destination:
                meta = {"type": "session_meta", "timestamp": "2000-01-01T00:00:00Z",
                        "payload": {"id": identifier, "timestamp": "2000-01-01T00:00:00Z", "source": "cli"}}
                for record in (meta, *segment["events"]):
                    destination.write(json.dumps(record, separators=(",", ":")) + "\n")
        pricing_env = {**os.environ, "CODEX_HOME": temp}
        priced, warnings = run_report("codex", "session", env=pricing_env)
    for item in priced.get("sessions") or []:
        row = by_id.get(Path(item["sessionId"]).name) or by_uuid.get(item["sessionId"])
        if row is not None:
            row["tokens"] = item["totalTokens"]
            row["cost"] = amount(item)
            row["models"] = set((item.get("models") or {}).keys())
            row["model_totals"] = {
                model: usage.get("totalTokens") for model, usage in (item.get("models") or {}).items()
            }
            row["fallback"] = any(usage.get("isFallback") for usage in (item.get("models") or {}).values())
            row["unpriced"] = has_unknown_prices(item)
    return list(by_id.values()), warnings


def copy_codex_tier(original_root, root):
    config = original_root / "config.toml"
    if config.is_file():
        before_tables = config.read_text(encoding="utf-8-sig").split("\n[", 1)[0]
        tier = re.search(r'(?m)^service_tier\s*=\s*"([^"]+)"', before_tables)
        if tier:
            (root / "config.toml").write_text(f"service_tier = {json.dumps(tier[1])}\n", encoding="utf-8")


def read_session(source, summary):
    detail, warnings = run_report(source, "session", "--id", summary["sessionId"])
    path, root = resolve_log(source, summary)
    if not path:
        return detail, [], "O arquivo local dessa sessão não foi encontrado."
    if source == "claude":
        rows, pricing_warnings = claude_rounds(path)
        warnings = warnings or pricing_warnings
    else:
        rows, pricing_warnings = codex_rounds(path, root)
        warnings = warnings or pricing_warnings
    if not rows:
        return detail, [], "O histórico disponível não contém o início das rodadas."
    if not compare_totals(rows, detail):
        return detail, [], "Os eventos por rodada não conciliaram com o total. Atualize para tentar novamente."
    note = "Há avisos sobre os valores estimados." if warnings else ""
    return detail, rows, note
