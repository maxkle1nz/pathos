import csv
import io
import re
from decimal import Decimal, InvalidOperation, localcontext, ROUND_HALF_UP, ROUND_HALF_EVEN, ROUND_DOWN

LIMIT = 4 * 1024 * 1024


def render(refs: dict[str, bytes], parts: list, fills: dict) -> tuple[bytes, list[str], list[str], list[dict]]:
    def bad():
        raise ValueError('invalid parts')

    def string(value):
        if not isinstance(value, str) or '\x00' in value or len(value) > LIMIT:
            bad()
        try:
            value.encode('utf-8')
        except UnicodeError:
            bad()
        return value

    def reference(name):
        string(name)
        value = refs.get(name)
        if not isinstance(value, bytes) or len(value) > LIMIT or b'\0' in value:
            bad()
        return value

    if not isinstance(refs, dict) or not isinstance(parts, list) or not isinstance(fills, dict):
        bad()
    if len(parts) > 10000 or len(refs) > 10000 or len(fills) > 10000:
        bad()
    out = bytearray()
    pending, moves, origins = [], [], []
    slots = set()
    for part in parts:
        if not isinstance(part, dict):
            bad()
        keys = set(part)
        kind = next((k for k in ('copy', 'move', 'write', 'slot', 'csv') if k in part), None)
        if kind is None:
            bad()
        allowed = set(part) if kind == 'csv' else {kind}
        if kind in ('write', 'slot') and 'depends' in keys:
            allowed.add('depends')
            deps = part['depends']
            if (not isinstance(deps, list) or not all(isinstance(v, str) and v in refs for v in deps)
                    or len(deps) != len(set(deps))):
                bad()
        if keys != allowed:
            bad()
        arg = string(part[kind])
        if kind in ('copy', 'move'):
            data = reference(arg)
            if kind == 'move' and arg not in moves:
                moves.append(arg)
        elif kind == 'write':
            data = arg.encode('utf-8')
        elif kind == 'slot':
            slots.add(arg)
            value = fills.get(arg, '')
            string(value)
            data = value.encode('utf-8')
            if not value and arg not in pending:
                pending.append(arg)
        else:
            try:
                where = part.get('where')
                op = part.get('op', 'legacy')
                delimiter = part.get('delimiter', ',')
                base = {'csv', 'where'}
                if op == 'legacy':
                    expected = base | ({'field'} if 'field' in part else {'columns'})
                    expected |= {'delimiter'} if 'delimiter' in part else set()
                elif op == 'table':
                    expected = base | {'op', 'delimiter', 'columns'}
                elif op == 'count':
                    expected = base | {'op', 'delimiter'}
                elif op in ('sum', 'difference', 'trend'):
                    expected = base | {'op', 'delimiter', 'field', 'unit_column', 'unit', 'scale', 'rounding'}
                    if op in ('difference', 'trend'):
                        expected.add('subtract_where')
                    if op == 'trend':
                        expected.update(('series_column', 'period_column', 'variants'))
                else:
                    bad()
                if keys != expected or not isinstance(delimiter, str) or len(delimiter) != 1 or delimiter in '\r\n"\x00':
                    bad()
                def check_where(value):
                    if not isinstance(value, dict) or (op == 'legacy' and not value):
                        bad()
                    for k, v in value.items():
                        string(k)
                        string(v)
                check_where(where)
                if op in ('difference', 'trend'):
                    other = part['subtract_where']
                    check_where(other)
                    if where.keys() != other.keys() or any(not v.strip() for v in (*where.values(), *other.values())):
                        bad()
                    changes = {k for k in where if where[k] != other[k]}
                    if len(changes) != 1 or changes & {part['unit_column'], part['field']}:
                        bad()
                    if op == 'trend':
                        period = string(part['period_column'])
                        series = string(part['series_column'])
                        variants = part['variants']
                        if (changes != {period} or series not in where or
                            len({series, period, part['unit_column'], part['field']}) != 4 or
                            not isinstance(variants, dict) or set(variants) != {'up', 'down', 'flat'} or
                            not all(string(v).strip() for v in variants.values())):
                            bad()
                source = reference(arg).decode('utf-8')
                # csv.reader(strict=True) accepts a quote inside an unquoted field;
                # reject it explicitly, while allowing escaped quotes and quoted newlines.
                state = 'start'
                i = 0
                while i < len(source):
                    c = source[i]
                    if state == 'quoted':
                        if c == '"':
                            if i + 1 < len(source) and source[i + 1] == '"':
                                i += 1
                            else:
                                state = 'closed'
                    elif c in '\r\n':
                        state = 'start'
                    elif c == delimiter:
                        state = 'start'
                    elif state == 'start':
                        state = 'quoted' if c == '"' else 'plain'
                    elif state == 'closed' or c == '"':
                        bad()
                    i += 1
                if state == 'quoted':
                    bad()
                reader = csv.DictReader(io.StringIO(source, newline=''), delimiter=delimiter, strict=True)
                headers = reader.fieldnames
                if not headers or any(not h.strip() or '\x00' in h for h in headers) or len(set(headers)) != len(headers):
                    bad()
                columns = [part['field']] if 'field' in part else part.get('columns', [])
                if not isinstance(columns, list) or len(columns) > 10000 or (op in ('legacy', 'table') and not columns):
                    bad()
                for column in columns:
                    string(column)
                required = set(columns) | set(where)
                if op in ('difference', 'trend'):
                    required |= set(part['subtract_where'])
                if op in ('sum', 'difference', 'trend'):
                    string(part['unit_column'])
                    string(part['unit'])
                    if not part['unit'].strip() or part['unit_column'] == part['field']:
                        bad()
                    required.add(part['unit_column'])
                if len(set(columns)) != len(columns) or not required.issubset(headers):
                    bad()
                rows = []
                for row in reader:
                    if None in row or any(v is None for v in row.values()):
                        bad()
                    rows.append(row)
                def select(criteria):
                    return [row for row in rows if all(row[k] == v for k, v in criteria.items())]
                matches = select(where)
                if op == 'legacy':
                    if len(matches) != 1:
                        bad()
                    if 'field' in part:
                        result = matches[0][columns[0]]
                if op == 'table' or (op == 'legacy' and 'columns' in part):
                    def cell(value):
                        return value.replace('\\', '\\\\').replace('|', '\\|').replace('\r\n', '<br>').replace('\n', '<br>').replace('\r', '<br>')
                    result = '| ' + ' | '.join(map(cell, columns)) + ' |\n| ' + ' | '.join('---' for _ in columns) + ' |'
                    for row in matches:
                        result += '\n| ' + ' | '.join(cell(row[c]) for c in columns) + ' |'
                elif op == 'count':
                    result = str(len(matches))
                elif op in ('sum', 'difference', 'trend'):
                    scale = part['scale']
                    rounding = {'half_up': ROUND_HALF_UP, 'half_even': ROUND_HALF_EVEN, 'down': ROUND_DOWN}.get(part['rounding'])
                    if type(scale) is not int or not 0 <= scale <= 18 or rounding is None:
                        bad()
                    def total(selected):
                        if not selected:
                            bad()
                        values = []
                        for row in selected:
                            value = row[part['field']]
                            if row[part['unit_column']] != part['unit'] or not re.fullmatch(r'[+-]?[0-9]+(?:\.[0-9]+)?', value):
                                bad()
                            values.append(Decimal(value))
                        return sum(values, Decimal(0))
                    # Bound context to the input size; never round intermediate sums.
                    with localcontext() as ctx:
                        ctx.prec = max(28, len(source) + 20)
                        number = total(matches)
                        if op in ('difference', 'trend'):
                            number -= total(select(part['subtract_where']))
                        if op == 'trend':
                            result = variants['up' if number > 0 else 'down' if number < 0 else 'flat']
                        else:
                            result = format(number.quantize(Decimal(1).scaleb(-scale), rounding=rounding), 'f')
                data = result.encode('utf-8')
            except (UnicodeError, csv.Error, TypeError, KeyError, InvalidOperation, OverflowError):
                bad()
        if len(data) > LIMIT - len(out):
            bad()
        start = len(out)
        out.extend(data)
        origins.append({'op': kind, 'name': arg if kind != 'write' else None, 'start': start, 'end': len(out)})
        if kind == 'csv':
            origins[-1]['transform'] = op
        elif 'depends' in part:
            origins[-1]['depends'] = part['depends']
    if set(fills) - slots:
        bad()
    return bytes(out), pending, moves, origins
