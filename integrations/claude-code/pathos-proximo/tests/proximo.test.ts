import { expect, mock, test } from 'claude-code/testing'

const SAMPLE_TRANSCRIPT = [
  JSON.stringify({ type: 'user', message: { role: 'user', content: 'Run the focused parser check.' } }),
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'The focused check found one edge case. Want me to test it next?' }] } }),
].join('\n')

const PREPARED_FROM_TRANSCRIPT = {
  client: 'claude',
  transcript: '/synthetic/claude-session.jsonl',
  mission: 'feat/proximo',
  memoryIds: ['keep-editable'],
  input: {
    messages: [
      { role: 'user', content: 'Run the focused parser check.' },
      { role: 'assistant', content: 'The focused check found one edge case. Want me to test it next?' },
    ],
  },
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
}

function setupCommon($: unknown, on: Parameters<Parameters<typeof test>[1]>[1], opts?: {
  composerText?: string
  answer?: string | 'dismiss'
  draft?: string | null
  mutateBeforeSend?: boolean
}) {
  const logs: string[] = []
  const toasts: string[] = []
  const fills: Array<{ text: string; mode?: string }> = []
  const processCalls: string[][] = []
  const registered: string[] = []
  let previewHash = ''

  mock.env(on, { PATHOS_CLI: '/repo/bin/pathos.mjs' })
  on('session.start', () => ({ cwd: '/repo' }))
  on('command.register', ($, e) => {
    registered.push(e.name)
    return { value: undefined }
  })
  on('session.info', () => ({
    value: {
      transcriptPath: '/synthetic/claude-session.jsonl',
      dataRules: [],
    },
  }))
  on('session.cwd', () => ({ value: '/repo' }))
  on('fs.exists', () => ({ value: false }))
  on('ui.log', ($, e) => {
    logs.push(e.text)
    return { value: undefined }
  })
  on('ui.toast', ($, e) => {
    if (e.text) toasts.push(e.text)
    return { value: undefined }
  })
  on('prompt.read', () => ({
    value: { text: opts?.composerText ?? '', cursor: (opts?.composerText ?? '').length },
  }))
  on('prompt.fill', ($, e) => {
    fills.push({ text: e.text, mode: e.mode })
    return { isFilled: true }
  })
  on('tool.call', ($, e) => {
    if (e.tool === 'AskUserQuestion') {
      if (opts?.answer === 'dismiss') return { deny: 'dismissed' }
      const q = (e.questions as Array<{ question: string }>)[0].question
      return { result: { answers: { [q]: opts?.answer ?? 'Enviar' } } }
    }
    return { result: 'ok' }
  })
  on('process.run', async ($, e) => {
    processCalls.push([...e.argv])
    const argv = e.argv
    if (argv.includes('prepare')) {
      expect(argv).toContain('--transcript')
      expect(argv).toContain('/synthetic/claude-session.jsonl')
      return {
        value: {
          exitCode: 0,
          stdout: JSON.stringify({ ...PREPARED_FROM_TRANSCRIPT, transcriptRawPreview: SAMPLE_TRANSCRIPT.length }),
          stderr: '',
        },
      }
    }
    if (argv.includes('--send-reviewed')) {
      const idx = argv.indexOf('--send-reviewed')
      const reviewedHash = argv[idx + 1]
      const rawStdin = opts?.mutateBeforeSend
        ? JSON.stringify({ ...JSON.parse(e.init?.stdin ?? '{}'), style: 'changed-after-preview' })
        : (e.init?.stdin ?? '')
      const currentHash = await sha256Hex(rawStdin)
      if (reviewedHash !== currentHash) {
        return {
          value: {
            exitCode: 1,
            stdout: '',
            stderr: 'PATHOS error: The reviewed next-prompt context hash is missing or has changed.',
          },
        }
      }
      return {
        value: {
          exitCode: 0,
          stdout: JSON.stringify({ draft: opts?.draft === undefined ? 'Test the edge case next.' : opts.draft }),
          stderr: '',
        },
      }
    }
    if (argv.includes('next-prompt') && argv.includes('--file')) {
      previewHash = await sha256Hex(e.init?.stdin ?? '')
      return {
        value: {
          exitCode: 0,
          stdout: JSON.stringify({
            hash: previewHash,
            payload: {
              model: 'qwen-3.8-27b',
              messages: [{ role: 'user', content: e.init?.stdin ?? '' }],
            },
          }),
          stderr: '',
        },
      }
    }
    return { value: { exitCode: 1, stdout: '', stderr: 'unexpected command' } }
  })

  return { logs, toasts, fills, processCalls, registered, getPreviewHash: () => previewHash }
}

test('registers /proximo and fills empty composer with replace after confirmation', async ($, on) => {
  const state = setupCommon($, on, { composerText: '', answer: 'Enviar', draft: 'Test the edge case next.' })

  await $.session.start({ surface: 'terminal', isInteractive: true, cwd: '/repo' })
  expect(state.registered).toContain('proximo')

  await $.command.run({ command: 'proximo', args: 'feat/proximo' })

  expect(state.logs.some((line) => line.includes(state.getPreviewHash()))).toBe(true)
  expect(state.processCalls.some((argv) => argv.includes('--send-reviewed'))).toBe(true)
  expect(state.fills).toEqual([{ text: 'Test the edge case next.', mode: 'replace' }])
  expect(state.toasts).toEqual([])
})

test('uses append mode when composer already contains text', async ($, on) => {
  const state = setupCommon($, on, { composerText: 'Contexto:', answer: 'Enviar', draft: 'Test the edge case next.' })

  await $.command.run({ command: 'proximo', args: '' })

  expect(state.fills).toEqual([{ text: '\nTest the edge case next.', mode: 'append' }])
})

test('abstention shows discreet toast and never fills the prompt box', async ($, on) => {
  const state = setupCommon($, on, { composerText: '', answer: 'Enviar', draft: null })

  await $.command.run({ command: 'proximo', args: '' })

  expect(state.fills).toEqual([])
  expect(state.toasts.length).toBe(1)
  expect(state.toasts[0]).toContain('sem sugestão')
})

test('cancelling confirmation prevents calling --send-reviewed and fills nothing', async ($, on) => {
  const state = setupCommon($, on, { composerText: '', answer: 'Cancelar', draft: 'Should never arrive' })

  await $.command.run({ command: 'proximo', args: '' })

  expect(state.processCalls.some((argv) => argv.includes('--send-reviewed'))).toBe(false)
  expect(state.fills).toEqual([])
  expect(state.toasts).toContain('PATHOS: envio cancelado.')
})

test('changing the input invalidates the reviewed hash and prevents filling', async ($, on) => {
  const state = setupCommon($, on, { composerText: '', answer: 'Enviar', mutateBeforeSend: true })

  await $.command.run({ command: 'proximo', args: '' })

  expect(state.processCalls.some((argv) => argv.includes('--send-reviewed'))).toBe(true)
  expect(state.fills).toEqual([])
  expect(state.toasts.some((msg) => msg.includes('hash is missing or has changed'))).toBe(true)
})
