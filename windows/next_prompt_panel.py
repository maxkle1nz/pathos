"""Opt-in Next Prompt preview and generation UI for PATHOS PANNEL."""

import json
import os
import queue
import subprocess
import threading
import tkinter as tk
from tkinter import ttk


BG = "#111719"
PANEL = "#1A2326"
TEXT = "#F0F4F1"
MUTED = "#B4C3BF"
ACCENT = "#8CE4C5"

SAMPLE_USER = "Prepare o menor ensaio para avaliar o mapa fictício Bruma com bots. Não altere a configuração."
SAMPLE_ASSISTANT = "Há quatro bots locais disponíveis. Você quer que eu rode o teste em Bruma?"
SAMPLE_MEMORY = "Quatro bots locais estão prontos para ensaio. Preserve a configuração atual."


class NextPromptPanel:
    def __init__(self, parent, cli_path):
        self.cli_path = str(cli_path)
        self.window = tk.Toplevel(parent)
        self.window.title("PATHOS PANNEL · Next Prompt")
        self.window.configure(bg=BG, padx=20, pady=16)
        self.window.geometry("768x740")
        self.window.minsize(680, 620)
        self.window.columnconfigure(0, weight=1)
        self.window.rowconfigure(8, weight=2)
        self.window.rowconfigure(10, weight=1)
        self.jobs = queue.Queue()
        self.busy = False
        self.revision = 0
        self.preview_hash = None
        self.preview_request = None
        self.preview_revision = None

        self.label(self.window, "Next Prompt", 20, "bold", BG).grid(
            row=0, column=0, sticky="w")
        self.label(self.window,
                   "Fluxo opt-in com amostra sintética. Nenhum histórico de sessão é lido.",
                   10, bg=BG, fg=MUTED).grid(row=1, column=0, sticky="w", pady=(2, 12))

        self.user = self.input_box(2, "Mensagem sintética · usuário", SAMPLE_USER, height=2)
        self.assistant = self.input_box(3, "Mensagem sintética · assistente", SAMPLE_ASSISTANT, height=2)
        self.memory = self.input_box(4, "Nota sintética de memória", SAMPLE_MEMORY, height=2)
        self.style = self.input_box(5, "Estilo (opcional)", "Direto, preserve incertezas e proponha uma prova pequena.", height=2)

        self.preview_button = ttk.Button(self.window, text="Pré-visualizar payload", command=self.preview)
        self.preview_button.grid(row=6, column=0, sticky="w", pady=(10, 6))
        self.status = self.label(self.window, "Edite a amostra se quiser e confira o payload antes de gerar.",
                                 10, bg=BG, fg=MUTED)
        self.status.grid(row=7, column=0, sticky="w", pady=(0, 5))

        self.payload = self.output_box(8, "Payload exato enviado à geração")
        actions = tk.Frame(self.window, bg=BG)
        actions.grid(row=9, column=0, sticky="ew", pady=(8, 5))
        self.generate_button = ttk.Button(actions, text="Gerar Next Prompt", command=self.generate, state="disabled")
        self.generate_button.pack(side="left")
        self.copy_button = ttk.Button(actions, text="Copiar rascunho", command=self.copy, state="disabled")
        self.copy_button.pack(side="left", padx=(8, 0))
        self.result = self.output_box(10, "Rascunho editável")
        self.result.configure(height=4)
        self.window.after(100, self.poll)

    @staticmethod
    def label(parent, text, size=11, weight="normal", bg=PANEL, fg=TEXT):
        return tk.Label(parent, text=text, font=("Segoe UI", size, weight), bg=bg,
                        fg=fg, bd=0, anchor="w", justify="left", wraplength=625)

    def input_box(self, row, title, content, height):
        frame = tk.Frame(self.window, bg=BG)
        frame.grid(row=row, column=0, sticky="ew", pady=(0, 7))
        frame.columnconfigure(0, weight=1)
        self.label(frame, title, 10, "bold", BG, MUTED).grid(row=0, column=0, sticky="w", pady=(0, 3))
        widget = tk.Text(frame, height=height, wrap="word", bg=PANEL, fg=TEXT, insertbackground=TEXT,
                         relief="flat", padx=9, pady=7, font=("Segoe UI", 10), undo=True)
        widget.grid(row=1, column=0, sticky="ew")
        widget.insert("1.0", content)
        widget.edit_modified(False)
        widget.bind("<<Modified>>", self.input_changed)
        return widget

    def output_box(self, row, title):
        frame = tk.Frame(self.window, bg=BG)
        frame.grid(row=row, column=0, sticky="nsew", pady=(4, 0))
        frame.columnconfigure(0, weight=1)
        frame.rowconfigure(1, weight=1)
        self.label(frame, title, 10, "bold", BG, MUTED).grid(row=0, column=0, sticky="w", pady=(0, 4))
        widget = tk.Text(frame, height=9, wrap="word", bg=PANEL, fg=TEXT, insertbackground=TEXT,
                         relief="flat", padx=9, pady=7, font=("Consolas", 9), undo=True)
        widget.grid(row=1, column=0, sticky="nsew")
        scrollbar = ttk.Scrollbar(frame, orient="vertical", command=widget.yview)
        scrollbar.grid(row=1, column=1, sticky="ns")
        widget.configure(yscrollcommand=scrollbar.set)
        widget.configure(state="disabled")
        return widget

    def input_changed(self, event):
        widget = event.widget
        if not widget.edit_modified():
            return
        widget.edit_modified(False)
        self.revision += 1
        self.preview_hash = None
        self.preview_request = None
        self.preview_revision = None
        self._set_text(self.payload, "")
        self._set_text(self.result, "")
        self.generate_button.configure(state="disabled")
        self.copy_button.configure(state="disabled")
        self.status.configure(text="Entrada alterada. Faça uma nova prévia para habilitar Gerar.")

    def request_data(self):
        return {
            "messages": [
                {"role": "user", "content": self.user.get("1.0", "end-1c")},
                {"role": "assistant", "content": self.assistant.get("1.0", "end-1c")},
            ],
            "memory": ([{"id": "sample-note", "text": self.memory.get("1.0", "end-1c")}]
                       if self.memory.get("1.0", "end-1c").strip() else []),
            "style": self.style.get("1.0", "end-1c"),
        }

    def preview(self):
        self._start("preview", self.request_data(), None)

    def generate(self):
        if self.preview_hash is None or self.preview_revision != self.revision or self.busy:
            return
        reviewed_hash = self.preview_hash
        self.preview_hash = None
        self.generate_button.configure(state="disabled")
        self._start("generate", self.preview_request, reviewed_hash)

    def _start(self, mode, data, reviewed_hash):
        if self.busy:
            return
        self.busy = True
        self.preview_button.configure(state="disabled")
        self.generate_button.configure(state="disabled")
        self.copy_button.configure(state="disabled")
        self.status.configure(text="Preparando prévia…" if mode == "preview" else "Enviando o payload revisado à Cerebras…")
        revision = self.revision
        threading.Thread(target=self._run_cli, args=(mode, data, reviewed_hash, revision), daemon=True).start()

    def _run_cli(self, mode, data, reviewed_hash, revision):
        try:
            args = ["node", "--no-warnings", self.cli_path, "next-prompt", "--file", "-"]
            if reviewed_hash is not None:
                args.extend(["--send-reviewed", reviewed_hash])
            args.append("--json")
            kwargs = {"capture_output": True, "text": True, "encoding": "utf-8", "timeout": 15,
                      "input": json.dumps(data, ensure_ascii=False, separators=(",", ":"))}
            if os.name == "nt":
                kwargs["creationflags"] = subprocess.CREATE_NO_WINDOW
            completed = subprocess.run(args, check=True, **kwargs)
            response = json.loads(completed.stdout)
            self.jobs.put((mode, revision, response, None))
        except (OSError, subprocess.SubprocessError, ValueError) as exc:
            detail = getattr(exc, "stderr", None) or str(exc)
            self.jobs.put((mode, revision, None, detail.strip()))

    def poll(self):
        try:
            mode, revision, response, error = self.jobs.get_nowait()
        except queue.Empty:
            self.window.after(100, self.poll)
            return
        self.busy = False
        self.preview_button.configure(state="normal")
        if revision != self.revision:
            self.status.configure(text="Resultado descartado porque a entrada mudou. Faça nova prévia.")
        elif error:
            self.preview_hash = None
            self.generate_button.configure(state="disabled")
            self.copy_button.configure(state="disabled")
            self.status.configure(text=f"PATHOS não concluiu a operação: {error[:600]}")
        elif mode == "preview":
            digest = response.get("hash")
            if not isinstance(digest, str) or "payload" not in response:
                self.status.configure(text="Resposta de prévia inválida: hash ou payload ausente.")
                self.preview_hash = None
            else:
                self.preview_hash = digest
                self.preview_request = self.request_data()
                self.preview_revision = revision
                self._set_text(self.payload, json.dumps(response["payload"], ensure_ascii=False, indent=2))
                self.status.configure(text=f"Prévia pronta. Gerar envia este conteúdo à Cerebras. · Hash {digest}")
                self.generate_button.configure(state="normal")
        else:
            draft = response.get("draft")
            if draft is None:
                self._set_text(self.result, "")
                self.status.configure(text="Geração concluída sem rascunho (draft: null).")
            elif isinstance(draft, str):
                self._set_text(self.result, draft, editable=True)
                self.copy_button.configure(state="normal")
                usage = response.get("usage")
                latency = response.get("latencyMs")
                meta = []
                if usage is not None:
                    meta.append(f"{usage['inputTokens']} tokens de entrada e {usage['outputTokens']} de saída")
                if isinstance(latency, (int, float)):
                    meta.append(f"{latency:g} ms")
                self.status.configure(text="Rascunho gerado" + (" · " + " · ".join(meta) if meta else "") + ". Revise e copie quando quiser.")
            else:
                self.status.configure(text="Resposta de geração inválida: draft precisa ser texto ou null.")
        self.window.after(100, self.poll)

    @staticmethod
    def _set_text(widget, value, editable=False):
        widget.configure(state="normal")
        widget.delete("1.0", "end")
        widget.insert("1.0", value)
        widget.configure(state="normal" if editable else "disabled")

    def copy(self):
        value = self.result.get("1.0", "end-1c")
        if not value:
            return
        self.window.clipboard_clear()
        self.window.clipboard_append(value)
        self.status.configure(text="Rascunho copiado para a área de transferência.")
