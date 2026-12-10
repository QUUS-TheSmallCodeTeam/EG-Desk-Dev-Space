import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'

import { createVisualBriefStore } from '../helper/egdesk-brief-store.mjs'
import { createVisualBriefHttpHandler } from '../helper/egdesk-brief-http.mjs'
import { buildSetupInstructions, parseCliArgs, runBriefCli } from './egdesk-brief-cli.mjs'

function makeCaptureStream() {
  let text = ''
  return {
    stream: { write(chunk) { text += String(chunk) } },
    text: () => text,
  }
}

async function startBriefServer() {
  const store = createVisualBriefStore()
  let port = 0
  let handler = () => false
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://127.0.0.1:${port}`)
    if (req.method === 'GET' && url.pathname === '/v1/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ capabilities: { visualBrief: true } }))
      return
    }
    if (await handler(req, res, url)) return
    res.writeHead(404)
    res.end()
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
  handler = createVisualBriefHttpHandler({
    store,
    port,
    clientCount: () => 1,
    getCanvasContext: () => ({
      board: { id: 'b1', title: 'Main Board' },
      cards: [{ cardId: 'c1', kind: 'ontology', title: '기억 지도' }],
      capturedAt: 1700000000000,
    }),
  })
  return { server, port, store, close: () => new Promise(resolve => server.close(resolve)) }
}

test('CLI parseCliArgs, setup instructions, templates, and dry-run work offline', async () => {
  const parsed = parseCliArgs(['present', '--template', 'before-after-diff', '--pin', '--port=41234'])
  assert.equal(parsed.command, 'present')
  assert.equal(parsed.flags.template, 'before-after-diff')
  assert.equal(parsed.flags.pin, true)
  assert.equal(parsed.flags.port, '41234')

  const setup = buildSetupInstructions({ agent: 'all', port: 41234, includeSkill: true })
  assert.ok(setup.includes('claude mcp add egdesk-brief'))
  assert.ok(setup.includes('egdesk-brief-mcp-stdio.mjs'))
  assert.ok(setup.includes('41234'))
  assert.ok(setup.includes('name: egdesk-visual-brief'))
  assert.ok(setup.includes('The 15 Composable Visual Design Blocks'))

  // Verify standalone agent setup outputs contain valid parseable JSON blocks
  const agySetup = buildSetupInstructions({ agent: 'antigravity', port: 41234 })
  const agyJsonStart = agySetup.indexOf('{')
  const agyParsed = JSON.parse(agySetup.slice(agyJsonStart))
  assert.equal(agyParsed.mcpServers['egdesk-brief'].env.EGDESK_BRIEF_AGENT, 'antigravity')
  assert.equal(agyParsed.mcpServers['egdesk-brief'].env.EGDESK_BRIDGE_PORT, '41234')

  const claudeSetup = buildSetupInstructions({ agent: 'claude-code', port: 41234 })
  const claudeJsonStart = claudeSetup.indexOf('{')
  const claudeParsed = JSON.parse(claudeSetup.slice(claudeJsonStart))
  assert.equal(claudeParsed.mcpServers['egdesk-brief'].env.EGDESK_BRIEF_AGENT, 'claude-code')

  // Markdown stdin dry-run
  const mdIn = new PassThrough()
  mdIn.end('# Quick Visual Brief\n\nIntro lead.\n\n## Flow\nClaude -> Bridge -> Canvas\n')
  const outMd = makeCaptureStream()
  const codeMd = await runBriefCli(
    ['present', '--md-stdin', '--pin', '--dry-run'],
    { stdin: mdIn, stdout: outMd.stream, stderr: makeCaptureStream().stream }
  )
  assert.equal(codeMd, 0)
  const mdJson = JSON.parse(outMd.text())
  assert.equal(mdJson.brief.title, 'Quick Visual Brief')
  assert.equal(mdJson.brief.displayMode, 'side-dock')
  assert.ok(mdJson.brief.blocks.some(b => b.type === 'flow'))

  const out1 = makeCaptureStream()
  const err1 = makeCaptureStream()
  const code1 = await runBriefCli(['templates', '--json'], { stdout: out1.stream, stderr: err1.stream })
  assert.equal(code1, 0)
  const cliTemplates = JSON.parse(out1.text())
  assert.equal(cliTemplates.length, 9)
  assert.ok(cliTemplates.some(t => t.name === 'prezi-spatial-walkthrough'))

  const out2 = makeCaptureStream()
  const err2 = makeCaptureStream()
  const code2 = await runBriefCli(
    ['present', '--template', 'decision-matrix', '--pin', '--source', 'claude-code', '--dry-run'],
    { stdout: out2.stream, stderr: err2.stream }
  )
  assert.equal(code2, 0)
  const dry = JSON.parse(out2.text())
  assert.equal(dry.dryRun, true)
  assert.equal(dry.brief.displayMode, 'side-dock')
  assert.equal(dry.brief.source.agent, 'claude-code')

  // setup --install safety: dry-run by default; --apply without --out rejected; --apply --out merges cleanly
  const outDryInstall = makeCaptureStream()
  assert.equal(
    await runBriefCli(['setup', '--install', '--agent', 'antigravity', '--json'], { stdout: outDryInstall.stream, stderr: makeCaptureStream().stream }),
    0
  )
  assert.equal(JSON.parse(outDryInstall.text()).dryRun, true)

  const errNoOut = makeCaptureStream()
  assert.equal(
    await runBriefCli(['setup', '--install', '--apply'], { stdout: makeCaptureStream().stream, stderr: errNoOut.stream }),
    1
  )
  assert.ok(errNoOut.text().includes('--out'))

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'egdesk-brief-setup-'))
  try {
    const targetJson = path.join(tmpDir, 'mcp_config.json')
    writeFileSync(targetJson, JSON.stringify({ mcpServers: { existing: { command: 'echo' } } }), 'utf8')
    const outApply = makeCaptureStream()
    assert.equal(
      await runBriefCli(
        ['setup', '--install', '--agent', 'claude-code', '--apply', '--out', targetJson, '--json'],
        { stdout: outApply.stream, stderr: makeCaptureStream().stream }
      ),
      0
    )
    const written = JSON.parse(readFileSync(targetJson, 'utf8'))
    assert.ok(written.mcpServers.existing)
    assert.equal(written.mcpServers['egdesk-brief'].env.EGDESK_BRIEF_AGENT, 'claude-code')
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('CLI present/health/list/latest/dismiss work against live loopback server and fail gracefully when unreachable', async () => {
  const srv = await startBriefServer()
  try {
    // health
    const outH = makeCaptureStream()
    const codeH = await runBriefCli(['health', '--port', String(srv.port)], { stdout: outH.stream, stderr: makeCaptureStream().stream })
    assert.equal(codeH, 0)
    assert.equal(JSON.parse(outH.text()).visualBrief, true)

    // present via stdin
    const stdin = new PassThrough()
    stdin.end(JSON.stringify({
      id: 'cli-brief-1',
      title: 'From CLI Stdin',
      blocks: [{ type: 'hero', headline: 'Streamed via CLI' }],
    }))
    const outP = makeCaptureStream()
    const errP = makeCaptureStream()
    const codeP = await runBriefCli(
      ['present', '--stdin', '--port', String(srv.port), '--json'],
      { stdin, stdout: outP.stream, stderr: errP.stream }
    )
    assert.equal(codeP, 0, errP.text())
    assert.equal(JSON.parse(outP.text()).brief.id, 'cli-brief-1')

    // list + latest + dismiss
    const outL = makeCaptureStream()
    assert.equal(await runBriefCli(['list', '--port', String(srv.port), '--json'], { stdout: outL.stream, stderr: makeCaptureStream().stream }), 0)
    assert.equal(JSON.parse(outL.text()).briefs.length, 1)

    const outLat = makeCaptureStream()
    assert.equal(await runBriefCli(['latest', '--port', String(srv.port)], { stdout: outLat.stream, stderr: makeCaptureStream().stream }), 0)
    assert.equal(JSON.parse(outLat.text()).brief.id, 'cli-brief-1')

    // context command
    const outCtx = makeCaptureStream()
    assert.equal(await runBriefCli(['context', '--port', String(srv.port), '--json'], { stdout: outCtx.stream, stderr: makeCaptureStream().stream }), 0)
    const ctxObj = JSON.parse(outCtx.text())
    assert.equal(ctxObj.board.title, 'Main Board')
    assert.equal(ctxObj.cards[0].cardId, 'c1')

    // update live brief in-place via CLI
    const outUpd = makeCaptureStream()
    assert.equal(
      await runBriefCli(
        ['update', 'cli-brief-1', '--title', 'Updated From CLI', '--pin', '--port', String(srv.port), '--json'],
        { stdout: outUpd.stream, stderr: makeCaptureStream().stream }
      ),
      0
    )
    const updObj = JSON.parse(outUpd.text())
    assert.equal(updObj.brief.title, 'Updated From CLI')
    assert.equal(updObj.brief.displayMode, 'side-dock')
    assert.ok(updObj.brief.updatedAt > updObj.brief.createdAt)

    const outD = makeCaptureStream()
    assert.equal(await runBriefCli(['dismiss', 'cli-brief-1', '--port', String(srv.port)], { stdout: outD.stream, stderr: makeCaptureStream().stream }), 0)
    assert.equal(JSON.parse(outD.text()).deleted, true)

    // Phase 21: CLI get & list display 2-way checklist decisionSummary cleanly
    const chkStdin = new PassThrough()
    chkStdin.end(JSON.stringify({
      id: 'cli-decision-1',
      title: 'CLI Decision Brief',
      blocks: [
        {
          id: 'chk-cli',
          type: 'checklist',
          title: 'Sign-Off',
          items: [
            { id: 'c1', label: 'Approve SSE', status: 'done' },
            { id: 'c2', label: 'Run Final QA', status: 'todo' },
          ],
        },
      ],
    }))
    assert.equal(
      await runBriefCli(['present', '--stdin', '--port', String(srv.port), '--json'], { stdin: chkStdin, stdout: makeCaptureStream().stream, stderr: makeCaptureStream().stream }),
      0
    )

    const outGetText = makeCaptureStream()
    assert.equal(await runBriefCli(['get', 'cli-decision-1', '--port', String(srv.port)], { stdout: outGetText.stream, stderr: makeCaptureStream().stream }), 0)
    assert.ok(outGetText.text().includes('선택됨: 1/2'))
    assert.ok(outGetText.text().includes('[x] Approve SSE'))
    assert.ok(outGetText.text().includes('[ ] Run Final QA'))

    const outGetJson = makeCaptureStream()
    assert.equal(await runBriefCli(['get', 'cli-decision-1', '--port', String(srv.port), '--json'], { stdout: outGetJson.stream, stderr: makeCaptureStream().stream }), 0)
    assert.equal(JSON.parse(outGetJson.text()).decisionSummary.checkedCount, 1)

    const outListText = makeCaptureStream()
    assert.equal(await runBriefCli(['list', '--port', String(srv.port)], { stdout: outListText.stream, stderr: makeCaptureStream().stream }), 0)
    assert.ok(outListText.text().includes('[선택됨: 1/2]'))
    assert.ok(outListText.text().includes('Approve SSE'))
  } finally {
    await srv.close()
  }

  // Unreachable bridge returns exit code 2 with helpful message
  const errDown = makeCaptureStream()
  const codeDown = await runBriefCli(
    ['present', '--title', 'Bridge Down', '--port', '39992'],
    {
      stdout: makeCaptureStream().stream,
      stderr: errDown.stream,
      fetchImpl: async () => { throw new Error('ECONNREFUSED') },
    }
  )
  assert.equal(codeDown, 2)
  assert.ok(errDown.text().includes('Could not reach EG-Desk bridge'))
})
