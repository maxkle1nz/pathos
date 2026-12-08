function repoCliPath(pluginRoot) {
  const clean = String(pluginRoot || '').replace(/[\\/]+$/, '');
  if (!clean) return '';
  const sep = clean.includes('\\') && !clean.includes('/') ? '\\' : '/';
  const parts = clean.split(/[\\/]/);
  if (parts.length < 4) return '';
  return [...parts.slice(0, -3), 'bin', 'pathos.mjs'].join(sep);
}


function parseJsonOutput(res, label) {
  if (!res || res.exitCode !== 0) {
    const detail = String(res?.stderr || res?.stdout || `exit ${res?.exitCode ?? 'unknown'}`).trim();
    throw new Error(`${label}: ${detail}`);
  }
  try {
    return JSON.parse(String(res.stdout || '').trim());
  } catch {
    throw new Error(`${label}: invalid JSON output`);
  }
}

async function resolveCliCommand($, configuredCli) {
  if (typeof configuredCli === 'string' && configuredCli.trim()) {
    return ['node', '--disable-warning=ExperimentalWarning', configuredCli.trim()];
  }
  const envCli = await $.env.get('PATHOS_CLI');
  if (typeof envCli === 'string' && envCli.trim()) {
    return ['node', '--disable-warning=ExperimentalWarning', envCli.trim()];
  }
  const bundledCli = repoCliPath($.plugin.root);
  if (bundledCli && await $.fs.exists(bundledCli)) {
    return ['node', '--disable-warning=ExperimentalWarning', bundledCli];
  }
  return ['pathos'];
}

export function register(on, options) {
  const configuredCli = typeof options?.pathosCli === 'string' ? options.pathosCli : '';

  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: 'proximo',
        description: 'Generate an editable next-prompt draft via PATHOS',
        argumentHint: '[mission]',
      });
    } catch {
      // Ignore duplicate or reserved command registration errors.
    }
    return next(e);
  });

  on('command.run', { command: 'proximo' }, async ($, e) => {
    try {
      const info = await $.session.info();
      if (Array.isArray(info?.dataRules) && info.dataRules.length > 0) {
        $.ui.toast('PATHOS /proximo bloqueado pelas regras de dados da sessão.');
        return {};
      }
      if (!info?.transcriptPath) {
        $.ui.toast('PATHOS /proximo: transcript da sessão indisponível.');
        return {};
      }

      const cwd = await $.session.cwd();
      const cliCmd = await resolveCliCommand($, configuredCli);
      const missionArg = String(e.args || '').trim();

      const prepArgs = [
        ...cliCmd, 'next-prompt', 'prepare',
        '--client', 'claude',
        '--transcript', info.transcriptPath,
        '--json',
      ];
      if (missionArg) prepArgs.push('--mission', missionArg);

      const prepRes = await $.process.run(prepArgs, { cwd, timeoutMs: 15000 });
      const prepared = parseJsonOutput(prepRes, 'prepare');
      const inputJson = JSON.stringify(prepared.input);
      const scopeArgs = prepared.mission && Array.isArray(prepared.memoryIds) && prepared.memoryIds.length
        ? ['--mission', prepared.mission, '--memory-ids', prepared.memoryIds.join(',')]
        : [];

      const previewRes = await $.process.run(
        [...cliCmd, 'next-prompt', '--file', '-', ...scopeArgs, '--json'],
        { cwd, stdin: inputJson, timeoutMs: 15000 },
      );
      const preview = parseJsonOutput(previewRes, 'preview');
      if (typeof preview?.hash !== 'string' || !preview.payload) {
        throw new Error('preview: missing hash or payload');
      }

      // Short, readable summary in the chat; the exact payload goes to a file the user can open.
      const prettyPayload = JSON.stringify(preview.payload, null, 2);
      let payloadFile = '';
      try {
        const tmp = (await $.env.get('TEMP')) || (await $.env.get('TMPDIR')) || cwd;
        payloadFile = `${tmp}${tmp.includes('\\') ? '\\' : '/'}pathos-proximo-${preview.hash.slice(0, 12)}.json`;
        await $.process.run(
          ['node', '-e', 'require("fs").writeFileSync(process.argv[1], require("fs").readFileSync(0))', payloadFile],
          { cwd, stdin: prettyPayload, timeoutMs: 5000 },
        );
      } catch {
        payloadFile = '';
      }
      const lines = [`PATHOS /proximo · o que sai para a Cerebras · sha256 ${preview.hash}`];
      for (const m of prepared.input?.messages || []) {
        const text = String(m.content || '').replace(/\s+/g, ' ').trim();
        lines.push(`  ${m.role === 'user' ? 'você' : 'agente'}: ${text.length > 90 ? text.slice(0, 90) + '…' : text}`);
      }
      if (Array.isArray(prepared.memoryIds) && prepared.memoryIds.length) {
        lines.push(`  memória: ${prepared.memoryIds.join(', ')}`);
      }
      lines.push(payloadFile ? `  pacote completo: ${payloadFile}` : '  pacote completo: indisponível');
      $.ui.log(lines.join('\n'));

      const memCount = Array.isArray(prepared.memoryIds) ? prepared.memoryIds.length : 0;
      const msgCount = Array.isArray(prepared.input?.messages) ? prepared.input.messages.length : 0;
      let answer;
      try {
        answer = await $.ui.ask(
          `Enviar ${msgCount} msg(s) e ${memCount} memória(s) (sha256: ${preview.hash}) para a Cerebras?`,
          { header: 'PATHOS', options: ['Enviar', 'Cancelar'] },
        );
      } catch {
        $.ui.toast('PATHOS: envio cancelado.');
        return {};
      }
      if (answer !== 'Enviar') {
        $.ui.toast('PATHOS: envio cancelado.');
        return {};
      }

      const sendRes = await $.process.run(
        [...cliCmd, 'next-prompt', '--file', '-', ...scopeArgs, '--send-reviewed', preview.hash, '--json'],
        { cwd, stdin: inputJson, timeoutMs: 25000 },
      );
      const generated = parseJsonOutput(sendRes, 'send-reviewed');

      if (typeof generated?.draft !== 'string' || !generated.draft.trim()) {
        $.ui.toast('PATHOS: sem sugestão de próximo prompt para este turno.');
        return {};
      }

      const box = await $.prompt.read();
      const existing = typeof box?.text === 'string' ? box.text : '';
      const mode = existing.length > 0 ? 'append' : 'replace';
      const prefix = existing.length > 0 && !/\s$/.test(existing) ? '\n' : '';
      const filled = await $.prompt.fill({ text: prefix + generated.draft, mode });
      if (!filled?.isFilled) {
        $.ui.toast('PATHOS: rascunho pronto, mas a caixa de digitação não aceitou preenchimento.');
      }
      return {};
    } catch (error) {
      const message = String(error?.message || error || 'erro desconhecido').slice(0, 180);
      $.ui.toast(`PATHOS /proximo falhou: ${message}`);
      return {};
    }
  });
}
