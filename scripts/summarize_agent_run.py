#!/usr/bin/env python3
"""Summarize Eve's local OTLP traces without exporting prompts or tool payloads.

Examples:
  python3 scripts/summarize_agent_run.py --since 2026-09-28T12:00:00Z
  python3 scripts/summarize_agent_run.py --session wrun_...

Only completed spans have been flushed to disk, so an active run is a partial
snapshot. Token usage is summed from agent.step only; model and root spans repeat
it. Elapsed time includes idle time between turns; active time merges recorded
span intervals. Tool errors include explicit error results as well as span errors.
"""

import argparse
import collections
import datetime
import json
from pathlib import Path
import re


def attributes(span):
    return {
        item["key"]: next(iter(item.get("value", {}).values()), None)
        for item in span.get("attributes", [])
        if isinstance(item, dict) and "key" in item
    }


def safe_error(value):
    """Only short prose diagnostics; never copy code, credentials, or payloads."""
    if not isinstance(value, str) or not value.strip():
        return None
    if re.search(
        r"(?i)(authorization|bearer\s|api[_ -]?key|secret|password|token[=:]|"
        r"data:|base64|-----BEGIN|\b(?:sk|pk)-|[A-Za-z0-9+/=_-]{48,}|"
        r"https?://[^\s]*[?@]|\b(?:import|def|class)\s|[{}]|```)", value
    ):
        return "[diagnostic omitted: potentially sensitive or structured content]"
    return " ".join(value.split())[:300]


def result_failure(span):
    """Recognize common error envelopes without printing arbitrary tool output."""
    value = span["attrs"].get("gen_ai.tool.call.result")
    if isinstance(value, str):
        try:
            value = json.loads(value)
        except (ValueError, TypeError):
            return False
    if not isinstance(value, dict):
        return False
    candidates = [value]
    for key in ("result", "blenderResult", "output"):
        if isinstance(value.get(key), dict):
            candidates.append(value[key])
    return any(
        item.get("isError") is True
        or item.get("success") is False
        or item.get("ok") is False
        or item.get("status") in ("error", "failed")
        or bool(item.get("error"))
        for item in candidates
    )


def load_spans(root):
    spans = {}
    skipped = 0
    for path in root.glob("*/segments/*.otlp.json"):
        try:
            if path.stat().st_size > 64 * 1024 * 1024:
                skipped += 1
                continue
            document = json.loads(path.read_text())
            for resource in document.get("resourceSpans", []):
                for scope in resource.get("scopeSpans", []):
                    for span in scope.get("spans", []):
                        span["attrs"] = attributes(span)
                        span["start"] = int(span["startTimeUnixNano"])
                        span["end"] = int(span["endTimeUnixNano"])
                        spans[(span["traceId"], span["spanId"])] = span
        except (OSError, ValueError, KeyError, TypeError):
            skipped += 1
    return list(spans.values()), skipped


def seconds(nanoseconds):
    return round(nanoseconds / 1_000_000_000, 3)


def timestamp(nanoseconds):
    return datetime.datetime.fromtimestamp(
        nanoseconds / 1_000_000_000, datetime.timezone.utc
    ).isoformat()


def merged_duration(spans):
    intervals = sorted((span["start"], span["end"]) for span in spans)
    total = 0
    start, end = intervals[0]
    for next_start, next_end in intervals[1:]:
        if next_start <= end:
            end = max(end, next_end)
        else:
            total += end - start
            start, end = next_start, next_end
    return seconds(total + end - start)


def summarize(session_id, spans):
    steps = [span for span in spans if span["name"] == "agent.step"]
    step_models = {
        (span["traceId"], span["attrs"].get("agent.turn.id"),
         span["attrs"].get("agent.step.index"), span["attrs"].get("agent.step.attempt")):
        span["attrs"].get("agent.model.id", "unknown")
        for span in steps
    }
    # Native action spans include built-ins and failed calls. execute_tool spans
    # are their children and must not count the same tool a second time.
    actions = {}
    for span in sorted(spans, key=lambda s: s["name"] != "agent.action"):
        attrs = span["attrs"]
        name = attrs.get("agent.action.name") or attrs.get("gen_ai.tool.name")
        call_id = attrs.get("agent.action.call_id") or attrs.get("gen_ai.tool.call.id")
        if name and call_id:
            key = (span["traceId"], call_id)
            if key in actions:
                # Errors may be carried only by the lower-level execute span.
                actions[key]["child_failed"] |= (
                    span.get("status", {}).get("code") == 2 or result_failure(span)
                )
            else:
                actions[key] = {"span": span, "name": name, "child_failed": False}

    models = {}
    for model in sorted({s["attrs"].get("agent.model.id", "unknown") for s in steps}):
        model_steps = [s for s in steps if s["attrs"].get("agent.model.id", "unknown") == model]
        models[model] = {
            "steps": len(model_steps),
            "step_seconds": round(sum((s["end"] - s["start"]) / 1e9 for s in model_steps), 3),
            "model_seconds": round(sum(
                (s["end"] - s["start"]) / 1e9 for s in spans
                if s["attrs"].get("gen_ai.operation.name") == "chat"
                and s["attrs"].get("gen_ai.request.model") == model), 3),
            **{key: sum(int(s["attrs"].get(attr, 0)) for s in model_steps)
               for key, attr in (("input_tokens", "agent.usage.input_tokens"),
                                 ("output_tokens", "agent.usage.output_tokens"),
                                 ("cache_read_tokens", "agent.usage.cache_read_tokens"),
                                 ("cache_write_tokens", "agent.usage.cache_write_tokens"))},
            "tool_calls": 0, "tool_errors": 0,
        }

    tools = {}
    failures = []
    for action in sorted(actions.values(), key=lambda a: a["span"]["start"]):
        span, name = action["span"], action["name"]
        attrs = span["attrs"]
        model = step_models.get((span["traceId"], attrs.get("agent.turn.id"),
                                attrs.get("agent.step.index"), attrs.get("agent.step.attempt")))
        if model is None:
            previous = [s for s in steps if s["traceId"] == span["traceId"] and s["start"] <= span["start"]]
            model = max(previous, key=lambda s: s["start"])["attrs"].get("agent.model.id") if previous else None
        failed = (span.get("status", {}).get("code") == 2
                  or attrs.get("agent.action.outcome") in ("failed", "cancelled")
                  or action["child_failed"] or result_failure(span))
        item = tools.setdefault(name, {"calls": 0, "errors": 0, "seconds": 0})
        item["calls"] += 1
        item["errors"] += int(failed)
        item["seconds"] += (span["end"] - span["start"]) / 1e9
        if model in models:
            models[model]["tool_calls"] += 1
            models[model]["tool_errors"] += int(failed)
        if failed:
            failures.append({"tool": name, "model": model,
                             "trace_id": span["traceId"],
                             "at": timestamp(span["start"]),
                             "message": safe_error(span.get("status", {}).get("message"))
                             or "Tool reported failure; inspect local trace for details."})
    for value in tools.values():
        value["seconds"] = round(value["seconds"], 3)
    for span in spans:
        attrs = span["attrs"]
        if attrs.get("agent.turn.outcome") == "failed":
            failures.append({"kind": "turn", "turn_id": attrs.get("agent.turn.id"),
                             "trace_id": span["traceId"], "at": timestamp(span["end"]),
                             "message": safe_error(span.get("status", {}).get("message"))
                             or "Agent turn failed; inspect local trace for details."})
    starts = min(s["start"] for s in spans)
    ends = max(s["end"] for s in spans)
    return {"session_id": session_id, "started_at": timestamp(starts),
            "last_recorded_at": timestamp(ends), "elapsed_seconds": seconds(ends - starts),
            "recorded_active_seconds": merged_duration(spans),
            "trace_ids": sorted({s["traceId"] for s in spans}),
            "turn_outcomes": dict(collections.Counter(
                s["attrs"]["agent.turn.outcome"] for s in spans if "agent.turn.outcome" in s["attrs"])),
            "models": models, "tools": dict(sorted(tools.items())), "failures": failures}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--session", help="Only this Eve conversation/session ID")
    parser.add_argument("--since", help="Only spans started since this ISO-8601 UTC timestamp")
    parser.add_argument("--trace-root", type=Path, default=Path(__file__).resolve().parents[1] / ".eve/traces/v1")
    args = parser.parse_args()
    since = 0
    if args.since:
        try:
            parsed = datetime.datetime.fromisoformat(args.since.replace("Z", "+00:00"))
            since = int(parsed.replace(tzinfo=parsed.tzinfo or datetime.timezone.utc).timestamp() * 1e9)
        except ValueError:
            parser.error("--since must be an ISO-8601 timestamp")
    if not args.trace_root.is_dir():
        parser.error(f"Trace directory does not exist: {args.trace_root}")
    spans, skipped = load_spans(args.trace_root)
    sessions = collections.defaultdict(list)
    for span in spans:
        session = span["attrs"].get("gen_ai.conversation.id") or span["attrs"].get("agent.run.id")
        if session and span["start"] >= since and (not args.session or session == args.session):
            sessions[session].append(span)
    summaries = [summarize(session, spans) for session, spans in sessions.items()]
    print(json.dumps({"sessions": sorted(summaries, key=lambda s: s["started_at"]),
                      "skipped_segments": skipped,
                      "note": "Completed spans only; active runs are partial. No prompts or tool payloads exported."}, indent=2))


if __name__ == "__main__":
    main()
