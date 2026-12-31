// Opens the installed app, walks setup as far as Claude, then installs Claude
// Code every way people do and checks that the app notices each one: npm, WinGet,
// the VS Code extension, the normal installer, and the copy the Claude app keeps.
// No account is used.
import { execFileSync, spawn } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const exe = [join(process.env.LOCALAPPDATA, 'Programs', 'VibeIQ', 'VibeIQ.exe'), join(process.env.LOCALAPPDATA, 'Programs', 'vibeiq', 'VibeIQ.exe')].find(existsSync)
if (!exe) throw new Error('VibeIQ was not installed')
console.log('✓ installed:', exe)
const claude = join(homedir(), '.local', 'bin', 'claude.exe')
if (existsSync(claude)) throw new Error('This machine already has Claude Code')

mkdirSync('screens', { recursive: true })
const log = openSync('screens/app.log', 'w')
const app = spawn(exe, [`--user-data-dir=${mkdtempSync(join(tmpdir(), 'vibeiq-'))}`, '--remote-debugging-port=9377'], {
  env: { ...process.env, VIBEIQ_PINNED_WINDOW: '1', VIBEIQ_SHOW_ON_START: '1' },
  stdio: ['ignore', log, log]
})
let exited
app.on('exit', (code) => (exited = code ?? 'killed'))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const waiting = new Map()
let ws
let id = 0
const cdp = (method, params = {}) =>
  new Promise((r) => {
    waiting.set(++id, r)
    ws.send(JSON.stringify({ id, method, params }))
  })
const js = async (expression) => (await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result?.result?.value
const text = () => js('document.body.innerText')
const shot = async (name) => {
  const r = await Promise.race([cdp('Page.captureScreenshot'), sleep(5000)])
  if (r?.result) writeFileSync(`screens/${name}.png`, Buffer.from(r.result.data, 'base64'))
}
async function until(what, check, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(500)) {
    if (exited !== undefined) throw new Error(`The app closed by itself (${exited}) before: ${what}`)
    if (await check()) return console.log('✓', what)
  }
  throw new Error(`Never happened: ${what}`)
}
const sees = (words, seconds = 20) => until(`shows "${words}"`, async () => (await text())?.includes(words), seconds)
const click = (selector, words = '') =>
  until(`pressed ${words || selector}`, () => js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(selector)})].find((b) => b.textContent.includes(${JSON.stringify(words)})); b?.click(); return Boolean(b) })()`), 15)

try {
  await until('opened a window', async () => {
    try {
      const page = (await (await fetch('http://127.0.0.1:9377/json')).json()).find((t) => t.type === 'page')
      if (!page) return false
      ws = new WebSocket(page.webSocketDebuggerUrl)
      await new Promise((r, no) => ((ws.onopen = r), (ws.onerror = no)))
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data)
        waiting.get(m.id)?.(m)
      }
      return true
    } catch {
      return false
    }
  }, 60)
  await sees('Get started')
  await shot('1-welcome')
  await click('button', 'Get started')
  await sees('What do you do?')
  await sleep(600) // the app ignores clicks right after a screen appears
  await click('.option')
  await sees('How comfortable')
  await sleep(600)
  await click('.option', 'A little')
  await sees('One quick step', 60)
  await shot('2-no-claude-code')

  await click('button', 'Fix a problem')
  await click('button', 'Run the checks')
  await sees('Claude Code not found', 30)
  await shot('2-fix-a-problem')
  await click('[aria-label="Back"]')
  await sees('One quick step')

  // Each on its own: installed, noticed, removed, gone again.
  const pwsh = (command) => execFileSync('pwsh', ['-NoProfile', '-Command', `${command}; exit $LASTEXITCODE`], { stdio: 'inherit' })
  const quiet = '--silent --disable-interactivity --accept-source-agreements'
  const ways = [
    ['npm', 'npm install -g @anthropic-ai/claude-code', 'npm uninstall -g @anthropic-ai/claude-code'],
    ['WinGet', `winget install Anthropic.ClaudeCode ${quiet} --accept-package-agreements`, `winget uninstall Anthropic.ClaudeCode ${quiet}`],
    [
      'VS Code extension',
      `winget install Microsoft.VisualStudioCode --scope user ${quiet} --accept-package-agreements; & "$env:LOCALAPPDATA\\Programs\\Microsoft VS Code\\bin\\code.cmd" --install-extension anthropic.claude-code`,
      'Remove-Item "$HOME\\.vscode\\extensions\\anthropic.claude-code-*" -Recurse -Force -ErrorAction Stop; $global:LASTEXITCODE = 0'
    ]
  ]
  for (const [name, install, remove] of ways) {
    console.log(`Installing Claude Code: ${name}…`)
    pwsh(install)
    await sees('Authorize with Claude', 120)
    await until(`removed it: ${name}`, async () => {
      try {
        pwsh(remove)
        return true
      } catch {
        return false // still running a check
      }
    }, 90)
    await sees('One quick step', 60) // so it really was that copy
  }

  console.log('Installing Claude Code…')
  execFileSync('pwsh', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'], { stdio: 'inherit' })
  await sees('Authorize with Claude', 120)
  await shot('3-claude-code-found')

  // Someone with only the Claude app: the same program, in the app's folder.
  const inApp = join(process.env.APPDATA, 'Claude', 'claude-code', '2.1.0')
  mkdirSync(inApp, { recursive: true })
  copyFileSync(claude, join(inApp, 'claude.exe'))
  await until('removed the normal install', async () => {
    try {
      rmSync(claude)
    } catch {
      return false // still running a check
    }
    return true
  }, 60)
  await sleep(20_000) // several more checks
  await sees('Authorize with Claude', 5)
  await shot('4-claude-app-only')
  rmSync(join(process.env.APPDATA, 'Claude'), { recursive: true, force: true, maxRetries: 20, retryDelay: 500 })
  await sees('One quick step', 60) // so it really was that copy
  console.log('✓ VibeIQ works on this Windows machine up to signing in')
} catch (err) {
  if (ws) {
    console.log('On screen:', await Promise.race([text(), sleep(3000)]))
    await shot('failed')
  }
  console.log('App log:', readFileSync('screens/app.log', 'utf8').slice(-3000))
  console.error('✗', err.message)
  process.exitCode = 1
} finally {
  app.kill()
  setTimeout(() => process.exit(), 1000)
}
