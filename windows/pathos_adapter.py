"""Versioned, read-only comparison of Codex session and round telemetry."""

import argparse
from collections import Counter
from datetime import datetime, timezone
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import session_reports as reports


FIELDS = ("input_tokens", "cached_input_tokens", "cache_write_input_tokens",
          "output_tokens", "reasoning_output_tokens", "total_tokens")
ROUND_EVENTS = {"task_started", "user_message", "thread_settings_applied", "token_count"}
RECORD_FIELDS = ("turn_id", "root_turn_id", "thread_id", "response_id", "usage",
                 "model", "model_slug", "thread_token_usage", "service_tier")


def project_event(item):
    """Keep numeric telemetry and attribution metadata, omitting chat and tools."""
    kind = item.get("type")
    payload = item.get("payload") or {}
    if kind == "event_msg":
        subtype = payload.get("type")
        if subtype not in ROUND_EVENTS:
            return None
        keys = ("type", "turn_id", "root_turn_id", "info")
    elif kind == "turn_context":
        keys = ("turn_id", "root_turn_id", "model", "service_tier")
    elif kind == "token_usage_record":
        keys = RECORD_FIELDS
    elif kind == "compacted":
        keys = ("compaction_response_id",)
    elif kind == "session_meta":
        keys = ("id", "timestamp", "source", "forked_from_id")
    else:
        return None
    data = {key: payload[key] for key in keys if key in payload}
    if kind == "event_msg" and payload.get("type") == "thread_settings_applied":
        data["thread_settings"] = {key: value for key, value in (payload.get("thread_settings") or {}).items()
                                   if key in ("model", "service_tier")}
    if kind == "compacted" and payload.get("latest_token_usage_record"):
        record = payload["latest_token_usage_record"]
        data["latest_token_usage_record"] = {key: record[key] for key in RECORD_FIELDS if key in record}
    return {"type": kind, "timestamp": item.get("timestamp"), "payload": data}


def frozen_records(path):
    if path.suffix == ".zst":
        yield from reports.read_records(path)
        return
    with path.open("rb") as stream:
        remaining = os.fstat(stream.fileno()).st_size
        while remaining:
            line = stream.readline(remaining)
            if not line:
                break
            remaining -= len(line)
            if line.endswith(b"\n"):
                yield from reports.parse_lines((line,))


def snapshot(path, destination, through_native=None):
    with destination.open("w", encoding="utf-8") as output:
        for item in frozen_records(path):
            event = project_event(item)
            if event is None:
                continue
            output.write(json.dumps(event, separators=(",", ":")) + "\n")
            total = ((event["payload"].get("info") or {}).get("total_token_usage") or {})
            if through_native is not None and total.get("total_tokens") == through_native:
                return
    if through_native is not None:
        raise ValueError("O acumulado solicitado não aparece no log local.")


def usage_fields(data):
    return {key: data[key] for key in FIELDS if type(data.get(key)) is int and data[key] >= 0}


def native_rounds(records):
    rows, by_turn, responses, markers = [], {}, {}, []
    previous, model, selected_model, tier, current = {}, None, None, None, None
    before_first = new_round("before-first-round", None)
    native_at = None
    has_task_starts = False
    for event in records:
        data, kind, stamp = event["payload"], event["type"], event["timestamp"]
        subtype = data.get("type")
        if kind == "event_msg" and (subtype == "task_started" or (subtype == "user_message" and not has_task_starts)):
            has_task_starts |= subtype == "task_started"
            model = selected_model or model
            identifier = data.get("turn_id") or f"{stamp}/{len(rows) + 1}"
            current = new_round(identifier, stamp)
            rows.append(current)
            if data.get("turn_id"):
                by_turn[data["turn_id"]] = current
        elif kind == "turn_context":
            model = data.get("model") or model
            tier = data.get("service_tier") or tier
        elif subtype == "thread_settings_applied":
            settings = data.get("thread_settings") or {}
            selected_model = settings.get("model") or selected_model
            if current is None:
                model = selected_model or model
            tier = settings.get("service_tier") or tier
        elif kind == "token_usage_record" and data.get("response_id"):
            responses.setdefault(data["response_id"], (data, current or before_first, model, tier, stamp))
        elif kind == "compacted" and data.get("compaction_response_id"):
            markers.append((data["compaction_response_id"], data.get("latest_token_usage_record"),
                            current or before_first, model, tier, stamp))
        elif subtype == "token_count":
            info = data.get("info") or {}
            total = usage_fields(info.get("total_token_usage") or {})
            if "total_tokens" not in total:
                continue
            target = current or before_first
            if any(total[key] < previous.get(key, 0) for key in total):
                target["resets"] += 1
            else:
                delta = {key: amount - previous.get(key, 0) for key, amount in total.items()}
                target["native"].update(delta)
                if delta["total_tokens"]:
                    target["nativeModels"][model or "indisponível"] += delta["total_tokens"]
                    target["nativeAt"] = stamp
            previous = total
            native_at = stamp

    seen = set()
    for identifier, embedded, fallback, model, tier, stamp in markers:
        if identifier in seen:
            continue
        seen.add(identifier)
        data, target, model, tier, stamp = responses.get(identifier, (embedded, fallback, model, tier, stamp))
        if not data or data.get("response_id") != identifier:
            fallback["missingCompactions"] += 1
            continue
        target = by_turn.get(data.get("turn_id")) or target
        usage = usage_fields(data.get("usage") or {})
        if "total_tokens" not in usage:
            target["missingCompactions"] += 1
            continue
        model = data.get("model") or data.get("model_slug") or model or "indisponível"
        target["compactionEvents"].append({
            "responseId": identifier, "at": stamp, "model": model, "tier": data.get("service_tier") or tier,
            "usage": usage,
        })
        target["compaction"].update(usage)
        target["compactionModels"][model] += usage["total_tokens"]
    return rows, before_first, previous, native_at


def new_round(identifier, stamp):
    return {"roundId": identifier, "startedAt": stamp, "native": Counter(), "nativeAt": None,
            "nativeModels": Counter(), "compaction": Counter(), "compactionModels": Counter(),
            "compactionEvents": [], "missingCompactions": 0, "resets": 0}


def reconcile(row, legacy):
    legacy_tokens = legacy["tokens"] if legacy else None
    reconstructed = row["native"]["total_tokens"] + row["compaction"]["total_tokens"]
    row["legacyTokens"] = legacy_tokens
    row["legacyModels"] = legacy.get("model_totals", {}) if legacy else {}
    row["legacyCostUsd"] = legacy["cost"] if legacy else None
    row["legacyPricing"] = (
        "unavailable" if not legacy or legacy["cost"] is None else
        "partial" if legacy.get("unpriced") else "fallback" if legacy.get("fallback") else "estimated"
    )
    row["residual"] = legacy_tokens - reconstructed if legacy_tokens is not None else None
    model_totals = row["nativeModels"] + row["compactionModels"]
    row["modelResiduals"] = {
        model: row["legacyModels"].get(model, 0) - model_totals.get(model, 0)
        for model in sorted(model_totals.keys() | row["legacyModels"].keys())
        if row["legacyModels"].get(model, 0) != model_totals.get(model, 0)
    } if legacy else {}
    return row


def legacy_display_rows(rows, detail, warnings):
    if not rows:
        return [], "O histórico disponível não contém o início das rodadas."
    if not reports.compare_totals(rows, detail):
        return [], "Os eventos por rodada não conciliaram com o total. Atualize para tentar novamente."
    return rows, "Há avisos sobre os valores estimados." if warnings else ""


def read_session(source, summary, through_native=None):
    """Return the existing panel view plus an optional audit of the same frozen input."""
    path, original_root = reports.resolve_log(source, summary)
    if source != "codex" or path is None:
        return (*reports.read_session(source, summary), None)
    temp_root = reports.INSTALL_DIR / "rounds-tmp"
    temp_root.mkdir(exist_ok=True)
    with TemporaryDirectory(dir=temp_root, prefix="pathos-read-") as temp:
        root = Path(temp)
        logs = root / "sessions"
        logs.mkdir()
        copy = logs / path.name.removesuffix(".zst")
        snapshot(path, copy, through_native)
        reports.copy_codex_tier(original_root, root)
        env = {**os.environ, "CODEX_HOME": temp}
        session, warnings = reports.run_report(source, "session", env=env)
        detail = next(iter(session.get("sessions") or []), {})
        legacy, round_warnings = reports.codex_rounds(copy, root)
        native, unassigned, total, native_at = native_rounds(reports.read_records(copy))
    by_time = {}
    for row in legacy:
        by_time.setdefault(row["time"], []).append(row)
    rows = []
    for row in native:
        available = by_time.get(reports.timestamp(row["startedAt"]), [])
        rows.append(reconcile(row, available.pop(0) if available else None))
    if unassigned["native"] or unassigned["compactionEvents"] or unassigned["missingCompactions"]:
        rows.insert(0, reconcile(unassigned, None))
    audit = {
        "schemaVersion": 1, "client": source, "sessionId": summary["sessionId"],
        "readAt": datetime.now(timezone.utc).isoformat(),
        "sources": {"native": "event_msg.token_count.info.total_token_usage",
                    "compaction": "compacted.compaction_response_id → token_usage_record.usage",
                    "legacy": "relatório histórico local por sessão e rodada"},
        "nativeAt": native_at, "nativeTotal": total, "legacyTotalTokens": detail.get("totalTokens"),
        "rounds": rows, "unmatchedLegacyRounds": sum(map(len, by_time.values())),
    }
    display, note = legacy_display_rows(legacy, detail, warnings or round_warnings)
    return detail, display, note, audit


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("session", help="ID da sessão Codex")
    parser.add_argument("--through-native", type=int, help="Fecha o recorte neste total nativo")
    args = parser.parse_args()
    matches = [row for row in reports.sessions("codex")[0] if row["sessionId"].endswith(args.session)]
    if len(matches) != 1:
        parser.error("Informe um ID de sessão local que identifique um único log.")
    _, _, _, audit = read_session("codex", matches[0], args.through_native)
    print(json.dumps(audit, ensure_ascii=True, indent=2))
