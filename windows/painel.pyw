"""Local, read-only viewer for Codex and Claude Code usage on Windows."""

import queue
import subprocess
import threading
import tkinter as tk
from datetime import datetime

from tkinter import ttk

import session_reports as reports
import pathos_adapter
from next_prompt_panel import NextPromptPanel
from session_reports import zstandard


PERIODS = {
    "Hoje": ("daily", "daily"),
    "Esta semana": ("weekly", "weekly"),
    "Este mês": ("monthly", "monthly"),
}
SOURCES = {"codex": "Codex", "claude": "Claude Code"}
APP_NAME = "PATHOS PANNEL"
METRICS = {
    "totalTokens": "Tokens acumulados",
    "inputTokens": "Entrada nova",
    "cacheReadTokens": "Cache lido",
    "cacheCreationTokens": "Cache gravado",
    "outputTokens": "Saída",
    "reasoningOutputTokens": "Raciocínio dentro da saída",
}
BG = "#111719"
PANEL = "#1A2326"
TEXT = "#F0F4F1"
MUTED = "#B4C3BF"
ACCENT = "#8CE4C5"


def format_number(value, places=0):
    if value is None:
        return "—"
    return f"{value:,.{places}f}".translate(str.maketrans(",.", ".,"))


def read_report(source, period):
    command, rows_key = PERIODS[period]
    report, warnings = reports.run_report(source, command, "--last", "1")
    totals = report.get("totals") or {}
    models = set()
    for row in report.get(rows_key) or []:
        models.update((row.get("models") or {}).keys())
        models.update(row.get("modelsUsed") or [])
    return totals, sorted(models), warnings


class UsagePanel:
    def __init__(self, root):
        self.root = root
        self.results = queue.Queue()
        self.refresh_timer = None
        self.cards = {}
        self.browsers = {}
        theme = ttk.Style(root)
        theme.theme_use("clam")
        theme.configure("Usage.Treeview", background=PANEL, fieldbackground=PANEL, foreground=TEXT,
                        borderwidth=0, rowheight=27, font=("Segoe UI", 10))
        theme.configure("Usage.Treeview.Heading", background="#2A393D", foreground=TEXT,
                        font=("Segoe UI", 10, "bold"))
        theme.map("Usage.Treeview", background=[("selected", "#3B554F")],
                  foreground=[("selected", TEXT)])

        root.title(APP_NAME)
        root.configure(bg=BG, padx=24, pady=20)
        root.geometry("820x460")
        root.minsize(670, 430)
        root.columnconfigure((0, 1), weight=1, uniform="source")

        heading = self.label(root, APP_NAME, 23, "bold", bg=BG)
        heading.grid(row=0, column=0, sticky="w")
        actions = tk.Frame(root, bg=BG)
        actions.grid(row=0, column=1, sticky="e")
        self.period = ttk.Combobox(actions, values=list(PERIODS), state="readonly", width=12)
        self.period.set("Hoje")
        self.period.pack(side="left", padx=(0, 8))
        self.period.bind("<<ComboboxSelected>>", self.refresh)
        self.button = ttk.Button(actions, text="Atualizar", command=self.refresh)
        self.button.pack(side="left")
        self.next_prompt_button = ttk.Button(
            actions, text="Next Prompt…", command=self.open_next_prompt
        )
        self.next_prompt_button.pack(side="left", padx=(8, 0))

        for index, (source, name) in enumerate(SOURCES.items()):
            self.build_card(source, name, index)

        self.status = self.label(root, "", 10, bg=BG, fg=MUTED)
        self.status.grid(row=2, column=0, columnspan=2, sticky="w", pady=(12, 0))
        root.after_idle(self.refresh)

    def open_next_prompt(self):
        panel = getattr(self, "next_prompt_panel", None)
        if panel is not None and panel.window.winfo_exists():
            panel.window.deiconify()
            panel.window.lift()
            return
        self.next_prompt_panel = NextPromptPanel(self.root, reports.PATHOS_CLI)

    @staticmethod
    def label(parent, text, size=11, weight="normal", bg=PANEL, fg=TEXT):
        return tk.Label(parent, text=text, font=("Segoe UI", size, weight),
                        bg=bg, fg=fg, bd=0, anchor="w", justify="left")

    def build_card(self, source, name, index):
        card = tk.Frame(self.root, bg=PANEL, padx=18, pady=14)
        card.grid(row=1, column=index, sticky="nsew", pady=(16, 0),
                  padx=(0, 7) if index == 0 else (7, 0))
        card.columnconfigure(0, weight=1)
        link = tk.Button(card, text=f"{name}  ›", command=lambda: self.open_sessions(source),
                         bg=PANEL, fg=TEXT, activebackground="#2A393D", activeforeground=TEXT,
                         relief="flat", padx=0, pady=0, anchor="w", cursor="hand2",
                         font=("Segoe UI", 12, "bold"))
        link.grid(row=0, column=0, columnspan=2, sticky="w")
        card.bind("<Button-1>", lambda _event: self.open_sessions(source))
        cost = self.label(card, "—", 25, "bold", fg=ACCENT)
        cost.grid(row=1, column=0, columnspan=2, sticky="w", pady=(3, 0))
        cost.configure(cursor="hand2")
        cost.bind("<Button-1>", lambda _event: self.open_sessions(source))
        self.label(card, "Custo estimado a preços de API", 10, fg=MUTED).grid(
            row=2, column=0, columnspan=2, sticky="w", pady=(0, 10))
        values = {}
        for row, (key, title) in enumerate(METRICS.items(), start=3):
            if key == "reasoningOutputTokens" and source == "claude":
                continue
            self.label(card, title, 10, fg=MUTED).grid(row=row, column=0, sticky="w")
            values[key] = self.label(card, "—", 11, "bold")
            values[key].grid(row=row, column=1, sticky="e")
        notes = self.label(card, "", 10, fg=MUTED)
        notes.configure(wraplength=270)
        notes.grid(row=9, column=0, columnspan=2, sticky="w", pady=(9, 0))
        card.bind("<Configure>", lambda event: notes.configure(wraplength=max(220, event.width - 36)))
        self.cards[source] = cost, values, notes

    def open_sessions(self, source):
        browser = self.browsers.get(source)
        if browser and browser.window.winfo_exists():
            browser.window.deiconify()
            browser.window.lift()
            return
        self.browsers[source] = SessionBrowser(self.root, source)

    def refresh(self, _event=None):
        if self.refresh_timer is not None:
            self.root.after_cancel(self.refresh_timer)
            self.refresh_timer = None
        period = self.period.get()
        self.period.configure(state="disabled")
        self.button.configure(state="disabled")
        self.status.configure(text=f"Lendo {period.lower()}…")
        threading.Thread(target=self.collect, args=(period,), daemon=True).start()
        self.root.after(100, self.poll)

    def collect(self, period):
        readings = {}
        for source in SOURCES:
            try:
                readings[source] = read_report(source, period)
            except (OSError, subprocess.SubprocessError, ValueError):
                readings[source] = None
        self.results.put(readings)

    def poll(self):
        try:
            readings = self.results.get_nowait()
        except queue.Empty:
            self.root.after(100, self.poll)
            return
        for source, reading in readings.items():
            self.render(source, reading)
        refreshed = datetime.now().strftime("%H:%M:%S")
        self.status.configure(text=f"Última consulta {refreshed}  ·  São Paulo  ·  atualização a cada minuto")
        self.period.configure(state="readonly")
        self.button.configure(state="normal")
        self.refresh_timer = self.root.after(60_000, self.refresh)

    def render(self, source, reading):
        cost_label, values, notes = self.cards[source]
        if reading is None:
            cost_label.configure(text="—")
            for label in values.values():
                label.configure(text="—")
            notes.configure(text="Falha na consulta. Use Atualizar para tentar novamente.")
            return
        totals, models, warnings = reading
        cost = totals.get("costUSD", totals.get("totalCost"))
        cost_label.configure(text="—" if cost is None else f"US$ {format_number(cost, 3)}")
        for key, label in values.items():
            label.configure(text=format_number(totals.get(key)))
        detail = " · ".join(models) if models else "Sem modelos registrados no período."
        if warnings:
            detail += "\nHá avisos sobre esta leitura."
        notes.configure(text=detail)



def format_cost(value, places=4):
    if value is None:
        return "—"
    if 0 < value < 10 ** -places:
        return f"< US$ {format_number(10 ** -places, places)}"
    return f"US$ {format_number(value, places)}"


def format_time(value):
    seconds = value if isinstance(value, (int, float)) else reports.timestamp(value)
    return datetime.fromtimestamp(seconds).strftime("%d/%m/%Y %H:%M:%S") if seconds else "—"


class SessionBrowser:
    def __init__(self, parent, source):
        self.source = source
        self.window = tk.Toplevel(parent)
        self.window.title(f"{APP_NAME} · {SOURCES[source]}")
        self.window.configure(bg=BG, padx=22, pady=16)
        self.window.geometry("1040x690")
        self.window.minsize(760, 530)
        self.window.columnconfigure(0, weight=1)
        self.window.rowconfigure((1, 4), weight=1)
        self.messages = queue.Queue()
        self.rows = {}
        self.loading_list = False
        self.selection_version = 0
        self.selected_key = None
        self.audit_rows = {}
        self.audit_enabled = tk.BooleanVar(master=self.window, value=source == "codex")

        UsagePanel.label(self.window, f"Sessões do {SOURCES[source]}", 19, "bold", bg=BG).grid(
            row=0, column=0, sticky="w", pady=(0, 10))
        self.refresh_button = ttk.Button(self.window, text="Atualizar", command=self.refresh)
        self.refresh_button.grid(row=0, column=1, sticky="e", pady=(0, 10))
        if source == "codex":
            ttk.Checkbutton(self.window, text="Conferir compactações", variable=self.audit_enabled,
                            command=lambda: self.select(force=True)).grid(row=0, column=0, padx=(0, 12), sticky="e")

        self.session_tree = self.make_table(1, (
            ("session", "Sessão", 330, "w", True),
            ("activity", "Última atividade", 170, "w", False),
            ("cost", "Custo estimado", 130, "e", False),
            ("tokens", "Tokens", 130, "e", False),
        ))
        self.session_tree.bind("<<TreeviewSelect>>", self.select)
        self.list_status = UsagePanel.label(self.window, "", 10, bg=BG, fg=MUTED)
        self.list_status.grid(row=2, column=0, columnspan=2, sticky="w", pady=(6, 12))

        self.detail_heading = UsagePanel.label(self.window, "Selecione uma sessão", 14, "bold", bg=BG)
        self.detail_heading.grid(row=3, column=0, columnspan=2, sticky="w", pady=(0, 8))
        self.turn_tree = self.make_table(4, (
            ("round", "Mandada", 150, "w", False),
            ("start", "Início", 170, "w", False),
            ("model", "Modelos", 270, "w", True),
            ("cost", "Custo estimado", 130, "e", False),
            ("tokens", "Tokens", 110, "e", False),
        ))
        self.turn_tree.bind("<<TreeviewSelect>>", self.describe_audit_round)
        self.audit_status = ""
        self.detail_status = UsagePanel.label(self.window, "Valores a preços de API.", 10, bg=BG, fg=MUTED)
        self.detail_status.grid(row=5, column=0, columnspan=2, sticky="w", pady=(7, 0))
        self.window.bind("<Configure>", self.resize_status, add="+")

        self.window.after(100, self.poll)
        self.window.after(60_000, self.scheduled_refresh)
        self.refresh()

    def resize_status(self, event):
        if event.widget == self.window:
            self.detail_status.configure(wraplength=max(500, event.width - 44))

    def make_table(self, row, columns):
        frame = tk.Frame(self.window, bg=BG)
        frame.grid(row=row, column=0, columnspan=2, sticky="nsew")
        frame.rowconfigure(0, weight=1)
        frame.columnconfigure(0, weight=1)
        tree = ttk.Treeview(frame, columns=[item[0] for item in columns], show="headings",
                            selectmode="browse", style="Usage.Treeview", height=7)
        for key, title, width, anchor, expand in columns:
            tree.heading(key, text=title, anchor=anchor)
            tree.column(key, width=width, anchor=anchor, stretch=expand, minwidth=80)
        scroll = ttk.Scrollbar(frame, orient="vertical", command=tree.yview)
        tree.configure(yscrollcommand=scroll.set)
        tree.grid(row=0, column=0, sticky="nsew")
        scroll.grid(row=0, column=1, sticky="ns")
        return tree

    def scheduled_refresh(self):
        self.refresh()
        self.window.after(60_000, self.scheduled_refresh)

    def refresh(self):
        if self.loading_list:
            return
        self.loading_list = True
        self.refresh_button.configure(state="disabled")
        self.list_status.configure(text="Lendo sessões…")
        self.run_job("list", 0, reports.sessions, self.source)

    def run_job(self, kind, version, function, *args):
        def read():
            try:
                result = function(*args)
            except (OSError, ValueError, subprocess.SubprocessError, zstandard.ZstdError):
                result = None
            self.messages.put((kind, version, result))
        threading.Thread(target=read, daemon=True).start()

    def poll(self):
        while True:
            try:
                kind, version, result = self.messages.get_nowait()
            except queue.Empty:
                break
            if kind == "list":
                self.render_sessions(result)
            elif version == self.selection_version:
                self.render_rounds(result)
        self.window.after(100, self.poll)

    def render_sessions(self, result):
        self.loading_list = False
        self.refresh_button.configure(state="normal")
        if result is None:
            self.list_status.configure(text="Falha ao ler sessões. Use Atualizar para tentar novamente.")
            return
        rows, warnings = result
        selected = self.session_tree.selection()
        saved = selected[0] if selected else None
        offset = self.session_tree.yview()[0]
        self.session_tree.delete(*self.session_tree.get_children())
        self.rows = {row["sessionId"]: row for row in rows}
        for row in rows:
            identifier = row["sessionId"]
            project = str(row.get("directory") or row.get("projectPath") or "").replace("\\", "/").rsplit("/", 1)[-1]
            if project.isdecimal():
                project = ""
            name = " ".join((row.get("title") or project or "Sessão").split())
            mark = " *" if reports.has_unknown_prices(row) else ""
            self.session_tree.insert("", "end", iid=identifier, values=(
                f"{name} · {identifier[-8:]}", format_time(row.get("lastActivity")),
                format_cost(reports.amount(row)) + mark, format_number(row.get("totalTokens")),
            ))
        note = f"{len(rows)} sessões locais · custo acumulado estimado a preços de API"
        if warnings or any(reports.has_unknown_prices(row) for row in rows):
            note += " · * preço parcial ou aviso de leitura"
        self.list_status.configure(text=note)
        self.session_tree.yview_moveto(offset)
        if saved in self.rows:
            self.session_tree.selection_set(saved)
        elif rows:
            self.session_tree.selection_set(rows[0]["sessionId"])
        else:
            self.selected_key = None
            self.selection_version += 1
            self.turn_tree.delete(*self.turn_tree.get_children())
            self.detail_heading.configure(text="Nenhuma sessão registrada")
            self.detail_status.configure(text="")
            return
        self.select(force=True)

    def select(self, _event=None, force=False):
        selected = self.session_tree.selection()
        if not selected or selected[0] not in self.rows:
            return
        key = selected[0]
        if key == self.selected_key and not force:
            return
        self.selected_key = key
        self.selection_version += 1
        self.audit_rows.clear()
        self.audit_status = ""
        self.turn_tree.delete(*self.turn_tree.get_children())
        self.detail_heading.configure(text=f"Mandadas da sessão · {key[-8:]}")
        self.detail_status.configure(text="Calculando os custos por rodada…")
        reader = pathos_adapter.read_session if self.audit_enabled.get() else reports.read_session
        self.run_job("detail", self.selection_version, reader, self.source, self.rows[key])

    def render_rounds(self, result):
        if result is None:
            self.detail_status.configure(text="Falha ao ler o histórico desta sessão.")
            return
        detail, rows, note = result[:3]
        audit = result[3] if len(result) > 3 else None
        comparisons = audit["rounds"] if audit else []
        started_rounds = [row for row in comparisons if row["startedAt"]]
        self.detail_heading.configure(text=f"Mandadas · {format_cost(reports.amount(detail))} na sessão")
        number = 0
        for row in rows:
            if row.get("unassigned"):
                label = "Sem mandada"
            else:
                number += 1
                label = f"#{number}"
            cost = format_cost(row["cost"]) + (" *" if row.get("unpriced") else "")
            key = self.turn_tree.insert("", "end", values=(
                label, format_time(row["time"]), ", ".join(sorted(row["models"])) or "—",
                cost, format_number(row["tokens"]) if row["cost"] is not None or row["tokens"] else "—",
            ))
            if not row.get("unassigned") and number <= len(started_rounds):
                match = started_rounds[number - 1]
                if reports.timestamp(match["startedAt"]) == row["time"]:
                    self.audit_rows[key] = match
        self.turn_tree.yview_moveto(1.0)
        display = note or "Estimativas dos registros locais. A última rodada pode seguir em andamento."
        if any(row.get("unpriced") for row in rows):
            display += " * Tarifa indisponível para parte da rodada."
        if audit and audit["legacyTotalTokens"] is not None and "total_tokens" in audit["nativeTotal"]:
            delta = audit["legacyTotalTokens"] - audit["nativeTotal"]["total_tokens"]
            compact = sum(row["compaction"]["total_tokens"] for row in comparisons)
            display = (f"PATHOS · diferença de {format_number(delta)} tokens · "
                       f"{format_number(compact)} em compactações vinculadas")
            unresolved = audit["unmatchedLegacyRounds"] + sum(
                row["residual"] != 0 or bool(row["modelResiduals"]) or
                bool(row["resets"] or row["missingCompactions"]) for row in comparisons
            )
            if unresolved:
                display += f" · {unresolved} com dados parciais ou divergência"
            if self.audit_rows:
                display += " · selecione uma rodada"
            elif note:
                display += f" · {note}"
        self.audit_status = display
        self.detail_status.configure(text=display)

    def describe_audit_round(self, _event):
        if not self.audit_enabled.get() or not self.audit_status:
            return
        selected = self.turn_tree.selection()
        row = self.audit_rows.get(selected[0]) if selected else None
        if row is None:
            self.detail_status.configure(text=self.audit_status)
            return
        parts = [f"Relatório {format_number(row['legacyTokens'])}", f"Nativo {format_number(row['native']['total_tokens'])}",
                 f"Compactação {format_number(row['compaction']['total_tokens'])}",
                 f"Saldo {format_number(row['residual'])}"]
        if row["modelResiduals"]:
            parts.append("divergência por modelo")
        if row["legacyPricing"] == "fallback":
            parts.append("estimativa com tarifa substituta")
        if row["resets"] or row["missingCompactions"]:
            parts.append("telemetria parcial")
        self.detail_status.configure(text=" · ".join(parts))


if __name__ == "__main__":
    window = tk.Tk()
    UsagePanel(window)
    window.mainloop()
