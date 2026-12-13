"""Small line-delimited MCP server; dispatch owns all application operations."""
import json
from . import __version__


def _unique(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("duplicate field")
    return result

VERSION = "2025-11-25"
MAX_LINE = 1024 * 1024


def _schema(properties, required):
    return {"type": "object", "properties": properties, "required": required,
            "additionalProperties": False}


_str = {"type": "string"}
_obj = {"type": "object"}
_mapping = {"type": "object", "additionalProperties": _str}
_plan = _schema({"out": _str, "use": {"type": "array"}, "again": _str,
                 "bind": _mapping, "edit": _mapping}, ["out"])
_plan_help = ("Preview new out. Choose use (text, [file], [file,title] or [file,start,end]) "
              "or again (plan apply receipt, optional bind {oldPath:newPath}, "
              "edit {1-based literal index:text}).")
_arr = {"type": "array"}
_tools = {
    "stitch": ("Preview new out. use contains fixed strings, [path], [path,title], [path,start,end] or {slot:name}. Supply values or auto {slot:jobPath} each time. Unresolved auto slots return review. Optional template with one marker (default @@). Repeat via again=prior output or receipt, optional bind paths or repair by 1-based part.",
               _schema(dict(out=_str, use=_arr, template=_str, marker=_str, again=_str,
                            bind=_mapping, values=_mapping, auto=_mapping, repair=_obj), ["out"])),
    "route": ("Select a verified local or team operation per job. Returns previews and zero-based review indices, never calls a model.", _schema({"jobs":{"type":"array","minItems":1,"maxItems":32,"items":_schema({"source":_str,"out":_str},["source","out"])}}, ["jobs"])),
    "teach": ("Publish one approved example to the configured team. Conflicting recipes block selection.", _schema({k:_str for k in ("source","accepted","source_sha","sha")}, ["source","accepted","source_sha","sha"])),
    "retire": ("Revoke a team recipe and invalidate its pending previews.", _schema({"operation":_str},["operation"])),
    "remember": ("Learn one text assembly from a verified input and accepted output. Both SHA-256 hashes required.", _schema({k: _str for k in ("source","accepted","source_sha","sha")}, ["source","accepted","source_sha","sha"])),
    "recall": ("Preview a new file from local operation memory. Source JSON: request, fields and optional limit, or request, base, changes and optional limits.", _schema({"source": _str, "out": _str}, ["source","out"])),
    "forget": ("Revoke one operation and invalidate its outstanding previews.", _schema({"operation": _str}, ["operation"])),
    "reanchor": ("Rebind a pinned Markdown section if title and selected bytes are unchanged.",
                 _schema({"ref": _str, "rev": {"type": "integer"}, "section": _str,
                          "project": _str}, ["ref", "section", "rev"])),
    "assist": ("Infer short Python declarations from a request with a list of names and candidate sources. Preview only.", _schema({"sources": _arr, "request": _str, "out": _str, "partial":{"type":"boolean"}, "answers":_mapping, "ticket":_str}, ["sources","request","out"])),
    "share": ("Issue a short-lived local token for named scalar CSV queries.", _schema({"refs": _mapping, "routes": _obj, "ttl": {"type": "integer"}}, ["refs","routes","ttl"])),
    "receive": ("Read named scalar results from an unexpired local share.", _schema({"token": _str, "routes": _arr}, ["token","routes"])),
    "discover": ("Infer short Python declarations from source and JSON request {seed,rows}. Preview a new .py file.", _schema({"source": _str, "request": _str, "out": _str}, ["source","request","out"])),
    "learn": ("Infer from 4+ [row, output] pairs and independent proof pair. With 1-2 parent IDs, 2+ examples.", _schema({"examples": _arr, "proof": _arr, "parents": _arr}, ["examples", "proof"])),
    "predict": ("Preview new out from JSON source {examples,proof,rows}, or model ID and rows inline or in source {rows}.", _schema({"source": _str, "model": _str, "rows": _arr, "parents": _arr, "out": _str}, ["out"])),
    "plan": (_plan_help + " Groups: {path,sections:[titles]} includes headings. "
             "{files:[paths],join:string,omit_prefix:string} filters lines.", _plan),
    "map": ("Select whole file or one selector: lines [first,last] from 1, bytes [start,end), find literal, section title (body only), heading title (includes heading).", _schema({"path": _str, "select": _obj}, ["path"])),
    "peek": ("Inspect a reference.", _schema({"ref": _str, "offset": {"type":"integer"}, "limit":{"type":"integer"}}, ["ref"])),
    "compose": ("v=2, refs maps names to map IDs. target {path,mode:create} or {ref:name,mode:replace|before|after}. parts: {copy:name},{move:name},{write:text},{slot:name},{csv:name,where:object,field:column}.", _schema({"v": {"type": "integer", "const": 2}, "refs": _obj, "target": _obj, "parts": {"type": "array"}, "fills": _obj}, ["v", "refs", "target", "parts"])),
    "fill": ("Fill placeholders in a draft.", _schema({"draft": _str, "fills": _obj}, ["draft", "fills"])),
    "preview": ("Preview a draft before applying it.", _schema({"draft": _str}, ["draft"])),
    "replay": ("Replay a draft against references and a target.", _schema({"draft": _str, "refs": _obj, "target": _obj, "fills": _obj}, ["draft", "refs", "target"])),
    "scan": ("Scan a path, optionally filtering and paginating results.", _schema({"path": _str, "query": _str, "cursor": _str}, ["path"])),
    "apply": ("Apply a preview using its authorization key.", _schema({"preview": _str, "key": _str}, ["preview", "key"])),
    "undo": ("Undo a receipt using its authorization key.", _schema({"receipt": _str, "key": _str}, ["receipt", "key"])),
}

_lite_descriptions = {
    "plan": _plan_help,
    "preview": "View excerpts and provenance for draft.",
    "apply": "Publish a preview using its authorization key.",
    "undo": "Undo an applied receipt using its authorization key.",
}

def serve(dispatch, reader, writer, *, allow_write=False, lite=False, curate=False):
    """Read JSON-RPC requests from text streams, one message per line."""
    names = [n for n in _tools if (not lite or n in ("plan", "preview", "apply", "undo"))
             and ((allow_write and curate) or n not in ("teach","retire"))
             and (allow_write or n not in ("apply", "undo", "remember", "forget"))]

    def send(payload):
        writer.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
        writer.flush()

    def error(request_id, code, message):
        send({"jsonrpc": "2.0", "id": request_id, "error": {"code": code, "message": message}})

    while True:
        line = reader.readline(MAX_LINE + 1)
        if not line:
            return
        if len(line) > MAX_LINE:
            while line and not line.endswith("\n"):
                line = reader.readline(MAX_LINE + 1)
            error(None, -32700, "Message too large")
            continue
        try:
            request = json.loads(line, object_pairs_hook=_unique)
        except (ValueError, RecursionError):
            error(None, -32700, "Parse error")
            continue
        if not isinstance(request, dict) or request.get("jsonrpc") != "2.0" or not isinstance(request.get("method"), str):
            error(None, -32600, "Invalid Request")
            continue
        request_id = request.get("id")
        if "id" in request and (isinstance(request_id, bool) or not isinstance(request_id, (str, int, float, type(None)))):
            error(None, -32600, "Invalid Request")
            continue
        if "id" not in request:
            continue
        method = request["method"]
        params = request.get("params", {})
        if not isinstance(params, dict):
            error(request_id, -32602, "Invalid params")
            continue
        if method == "initialize":
            result = {"protocolVersion": VERSION, "capabilities": {"tools": {}}, "serverInfo": {"name": "n1nd", "version": __version__}}
        elif method == "ping":
            result = {}
        elif method == "tools/list":
            result = {"tools": [{"name": "n1nd_" + n, "description": (_lite_descriptions[n] if lite else _tools[n][0]), "inputSchema": _tools[n][1]} for n in names]}
        elif method == "tools/call":
            name = params.get("name")
            args = params.get("arguments", {})
            if not isinstance(name, str) or not name.startswith("n1nd_") or name[5:] not in names or not isinstance(args, dict):
                error(request_id, -32602, "Invalid tool or arguments")
                continue
            try:
                value = dispatch(name[5:], args)
                if lite and name == "n1nd_plan":
                    value = {k: value[k] for k in ("draft", "preview", "path", "bytes", "sha", "missing", "changed") if k in value}
                output = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
                result = {"content": [{"type": "text", "text": output}], "isError": False}
            except ValueError as exc:
                result = {"content": [{"type": "text", "text": json.dumps({"error": str(exc)}, ensure_ascii=False)}], "isError": True}
            except Exception:
                result = {"content": [{"type": "text", "text": json.dumps({"error": "Internal error"})}], "isError": True}
        else:
            error(request_id, -32601, "Method not found")
            continue
        send({"jsonrpc": "2.0", "id": request_id, "result": result})
