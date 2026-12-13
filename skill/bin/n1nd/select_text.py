"""Seleção determinística por offsets de bytes UTF-8."""

import re


def _text(data):
    if not isinstance(data, bytes):
        raise ValueError("data deve ser bytes")
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError("UTF-8 inválido") from exc
    if "\x00" in text:
        raise ValueError("NUL não permitido")
    return text


def _lines(text):
    # Somente LF e CRLF são terminadores; CR isolado é malformado.
    if re.search(r"\r(?!\n)", text):
        raise ValueError("CR isolado")
    parts = text.split("\n")
    return [part + "\n" for part in parts[:-1]] + ([parts[-1]] if parts[-1] else [])


def _heading_records(text):
    lines = _lines(text)
    records = []
    fence = None
    offset = 0
    for number, line in enumerate(lines, 1):
        raw = line.rstrip("\r\n")
        marker = re.match(r"^ {0,3}(`{3,}|~{3,})(.*)$", raw)
        if fence is not None:
            if marker and marker.group(1)[0] == fence[0] and len(marker.group(1)) >= fence[1] and not marker.group(2).strip():
                fence = None
        elif marker and not (marker.group(1)[0] == "`" and "`" in marker.group(2)):
            fence = (marker.group(1)[0], len(marker.group(1)))
        else:
            match = re.match(r"^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$", raw)
            if match:
                title = (match.group(2) or "").strip(" \t")
                title = re.sub(r"[ \t]+#+[ \t]*$", "", title).strip(" \t")
                records.append((number, len(match.group(1)), title, offset, offset + len(line.encode("utf-8"))))
        offset += len(line.encode("utf-8"))
    return records


def headings(data: bytes) -> list[tuple[int, int, str]]:
    return [(n, level, title) for n, level, title, _, _ in _heading_records(_text(data))]


def pick(data: bytes, spec: dict) -> tuple[int, int]:
    text = _text(data)
    lines = _lines(text)
    if not isinstance(spec, dict):
        raise ValueError("spec deve ser dict")
    if not spec:
        return (0, len(data))
    if len(spec) != 1:
        raise ValueError("seletores exclusivos")
    key, value = next(iter(spec.items()))
    if key in ("lines", "bytes"):
        if not isinstance(value, list) or len(value) != 2 or any(type(v) is not int for v in value):
            raise ValueError("intervalo inválido")
        start, end = value
        if key == "lines":
            if start < 1 or end < start or end > len(lines):
                raise ValueError("linhas fora do intervalo")
            return (len("".join(lines[:start - 1]).encode("utf-8")), len("".join(lines[:end]).encode("utf-8")))
        if start < 0 or end < start or end > len(data):
            raise ValueError("bytes fora do intervalo")
        for pos in (start, end):
            if 0 < pos < len(data) and ((data[pos] & 0xC0) == 0x80 or data[pos - 1:pos + 1] == b"\r\n"):
                raise ValueError("offset corta caractere ou CRLF")
        return (start, end)
    if key in ("section", "heading", "find"):
        if not isinstance(value, str) or not value or "\x00" in value:
            raise ValueError("texto inválido")
        try:
            needle = value.encode("utf-8")
        except UnicodeEncodeError as exc:
            raise ValueError("texto inválido") from exc
        if key == "find":
            start = data.find(needle)
            if start < 0 or data.find(needle, start + 1) >= 0:
                raise ValueError("texto ausente ou ambíguo")
            end = start + len(needle)
            if (0 < start < len(data) and data[start - 1:start + 1] == b"\r\n") or (0 < end < len(data) and data[end - 1:end + 1] == b"\r\n"):
                raise ValueError("seleção corta CRLF")
            return (start, end)
        records = _heading_records(text)
        matches = [i for i, record in enumerate(records) if record[2] == value]
        if len(matches) != 1:
            raise ValueError("seção ausente ou ambígua")
        index = matches[0]
        level, start = records[index][1], records[index][3 if key == "heading" else 4]
        end = next((r[3] for r in records[index + 1:] if r[1] <= level), len(data))
        return (start, end)
    raise ValueError("seletor desconhecido")
