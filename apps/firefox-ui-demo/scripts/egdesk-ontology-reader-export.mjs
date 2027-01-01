// Standalone, read-only rendering of exactly one host-pinned wiki projection.
// This module cannot serve files, write the graph, or contact the bridge.
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  capabilityWorkspace, planCapabilityChange, planCapabilitySnapshot, projectWikiReaderGraph,
} from '../helper/egdesk-ontology-capabilities.mjs'
import { createWikiReader } from '../helper/egdesk-ontology-wiki-reader.mjs'
import { buildOntologyWorldLoopModel, ONTOLOGY_HUMAN_MAP_TEXT } from '../overlay/resources/EGDeskOntologyMapV2.sys.mjs'
import { createOntologyReaderView, mountOntologyReaderPanel } from '../overlay/resources/surface/EGDeskSurfaceOntologyReader.mjs'
import { mountConversationTrace, conversationMoments } from '../overlay/resources/surface/EGDeskSurfaceConversationTrace.mjs'

const T = ONTOLOGY_HUMAN_MAP_TEXT.reader
const invalid = () => { throw new Error('A visible, host-bound wiki projection is required') }
const pick = (object, keys) => Object.fromEntries(keys.split(' ').flatMap(key => {
  const value = object[key]
  return typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value) ? [[key, value]] : []
}))

// Re-key every visible place locally. Text and typed observations come only
// from the public reader. Do not embed the graph envelope or any provenance
// payload, source hashes, paths, IDs or user queries.
function freezeView(graph) {
  if (!graph || graph.schemaVersion !== 3 || !graph.readerOnly || !graph.mapV2) invalid()
  const build = subjectId => buildOntologyWorldLoopModel(graph, { subjectId })
  const keys = new Map()
  // A frame is its root item. Topics and concepts are separate identities.
  const key = (id, role = 'item') => {
    if (!id) return null
    const token = role + ':' + id
    if (!keys.has(token)) keys.set(token, 'r' + keys.size)
    return keys.get(token)
  }
  // A missing plan status stays missing. Rebuild each conflict from known
  // words and clocks, so no other field or text can travel with it.
  const instant = at => typeof at === 'string' && Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at
  const side = s => s && typeof s === 'object' && typeof s.source === 'string' && Object.hasOwn(T.proofSource, s.source) &&
    ['yes', 'no'].includes(s.state) && instant(s.observedAt)
    ? { source: s.source, state: s.state, observedAt: s.observedAt } : null
  const conflicts = rows => (Array.isArray(rows) ? rows : []).flatMap(row => {
    const left = side(row?.left), right = side(row?.right)
    return left && right && ['claim_vs_claim', 'claim_vs_observation', 'observation_vs_observation'].includes(row.kind)
      ? [{ kind: row.kind, left, right }] : []
  })
  const findings = p => {
    const pairs = conflicts(p.conflicts)
    return {
      ...(['matched', 'verified_absent', 'unobserved'].includes(p.planStatus) ? { planStatus: p.planStatus } : {}),
      ...(pairs.length ? { conflicts: pairs } : {}),
    }
  }
  const proof = p => !p ? null : ({
    ...(p.observationKey ? { observationKey: key(p.observationKey, 'observation') } : {}),
    ...findings(p),
    ...pick(p, 'at clock stale simulation source name concept category confirmed aspect engine declaration settings hookList version result note observedCount expectedCount role state verified wasPlan'),
    statements: p.statements.filter(s => typeof s === 'string'),
  })
  const part = (p, frame) => ({
    itemKey: key(p.itemKey), parentKey: key(p.parentKey), label: p.label, layer: p.layer,
    ...(p.placeOrdinal ? { placeOrdinal: p.placeOrdinal } : {}),
    concept: p.concept, conceptId: key(p.conceptId, 'concept'), relation: p.relation, proof: proof(p.proof),
    links: p.links.filter(l => frame.byKey.has(l.key)).map(l => ({ key: key(l.key), label: l.label, kind: l.kind })),
  })
  const pair = p => ({ kind: p.kind, before: key(p.before?.itemKey), after: key(p.after?.itemKey) })
  const frozen = build().topics.flatMap(t => {
    const topic = build(t.id).focusedTopic
    if (t.id !== topic?.id || !topic.reader) return []
    const frames = topic.reader.timeline.map(f => {
      if (!f.readerOnly || !f.root) invalid()
      return {
        ...pick(f, 'slice status planned cancelled example time at unverified date manifest composite readerOnly scope hasBasis partial preview comparable presentation'),
        ...(f.planComparison ? { planComparison: pick(f.planComparison, 'observedAt matched total relationsMatched relationsTotal') } : {}),
        ...(f.planPairs?.length ? { planPairs: f.planPairs.map(({planned, observed}) =>
          ({ planned: key(planned), observed: key(observed) })) } : {}),
        key: key(f.key), basis: key(f.basis), title: f.root.label,
        rows: [f.root, ...f.parts].map(p => part(p, f)), changes: f.changes.map(pair), continued: f.continued.map(pair),
        unlinked: f.unlinked.map(u => {
          const matches = p => p.conceptId && p.conceptId === u.conceptId
          const visible = f.parts.some(matches) || topic.reader.byKey.get(f.basis)?.parts.some(matches)
          return { ...pick(u, 'name before after'), conceptId: visible ? key(u.conceptId, 'concept') : null }
        }),
      }
    })
    if (!frames.length) return []
    const present = frames.find(f => f.slice === 'present' && !f.planned)
    return [{ id: key(t.id, 'topic'), label: topic.label, frames, priority: present?.rows.length || 0,
      columns: topic.reader.columns.map(c => ({ slice: c.slice, label: c.label, keys: c.frames.map(f => key(f.key)) })) }]
  })
  if (!frozen.length) invalid()
  return frozen.sort((a,b) => b.priority - a.priority || b.frames.at(-1).at - a.frames.at(-1).at)
}

// The browser recreates only display references that are in the snapshot.
function mountSnapshot(document, topics, T, makeReader, mount, exercise, practice, needsRecheck, conversation, showConversation) {
  // A saved "present" describes the capture, even when reopened much later.
  T = { ...T, now: T.atCapture, slices: { ...T.slices, present: T.atCapture } }
  const theme = document.defaultView?.matchMedia?.('(prefers-color-scheme: dark)')
  if (theme && document.documentElement) {
    const apply = () => { document.documentElement.dataset.egdTheme = theme.matches ? 'dark' : 'light' }
    apply()
    theme.addEventListener?.('change', apply)
  }
  const draw = svg => (tag, props = {}, ...children) => {
    const node = svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag)
    for (const [key, value] of Object.entries(props)) {
      if (value == null || value === false) continue
      if (key === 'data') Object.assign(node.dataset, value)
      else if (key === 'style') Object.assign(node.style, value)
      else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value)
      else node.setAttribute(key, value === true ? '' : String(value))
    }
    for (const c of children.flat()) if (c != null && c !== false) node.append(c)
    return node
  }
  const el = draw(false)
  const reader = makeReader({ el, svgEl: draw(true) })
  const locations = new Map()
  const placeLabel = row => row.placeOrdinal ? T.numberAt(row.label, row.placeOrdinal) : row.label
  for (const topic of topics) {
    const byKey = new Map()
    for (const f of topic.frames) {
      f.byKey = new Map()
      byKey.set(f.key, f)
      f.root = f.rows[0]
      f.parts = f.rows.slice(1)
      const addresses = new Map()
      f.entry = { title: f.title, parts: f.parts }
      for (const row of f.rows) {
        f.byKey.set(row.itemKey, row)
        row.children = []
        const parent = f.byKey.get(row.parentKey)
        if (parent) parent.children.push(row)
        const address = { label: placeLabel(row), parent: addresses.get(row.parentKey) || null }
        addresses.set(row.itemKey, address)
        if (!parent || !row.conceptId) continue
        const list = locations.get(row.conceptId) || []
        list.push({ key: row.itemKey, label: placeLabel(row), layer: row.layer, subjectId: topic.id, frameKey: f.key,
          slice: f.slice, time: f.time, planned: f.planned, cancelled: f.cancelled, engine: row.proof?.engine || '',
          declared: row.proof?.confirmed === T.declared, parent: address.parent })
        locations.set(row.conceptId, list)
      }
    }
    for (const f of topic.frames) {
      for (const link of [...f.changes, ...f.continued]) {
        link.before = f.basis && byKey.get(f.basis)?.byKey.get(link.before)
        link.after = f.byKey.get(link.after)
      }
    }
    topic.reader = {
      timeline: topic.frames, byKey, locations,
      columns: topic.columns.map(c => ({ slice: c.slice, label: c.slice === 'present' ? T.atCapture : c.label, frames: c.keys.map(k => byKey.get(k)) })),
    }
  }
  const main = document.querySelector('main')
  const host = conversation ? el('div', { class:'egd-reader-personal-workspace' }) : main
  const resolve = id => topics.find(t => t.id === id)
  let state
  const start = (location = exercise?.start) => {
    const fresh = state = location ? { active:location.subjectId, reader:location,
      ...(!exercise ? { pendingHumanFocus:{focus:'position'} } : {}) } : {}
    mount({ host, topics, resolve, state, el, renderSubjectReader: reader, isCurrent: () => state === fresh, T, standalone: true,
      activity: exercise?.activity, coverage: exercise?.coverage, decisionRoute: exercise?.decisionRoute,
      preToolEntry: exercise?.preToolEntry, needsRecheck })
  }
  if (practice) T = practice({ document, el, host, start, T,
    inPlan: () => state?.active === exercise.planTopic })
  if (conversation) showConversation({ el, svgEl: draw(true), main, host, topics, conversation, start })
  else start()
  document.body.appendChild(el('small', {}, T.offline, ' · ', T.readonly))
}

// Included only in a practice document. The guide follows the reader's own
// state and can focus the next control without operating it for the visitor.
function mountPractice({ document, el, host, start, T, inPlan }) {
  const sample = fn => (...values) => '예시 ' + fn(...values)
  const item = name => host.querySelector?.('[data-testid="ontology-reader-' + name + '"]')
  const tried = new Set()
  let focusHere
  const hint = el('button', { type: 'button', class: 'practice-guide', 'aria-live': 'polite',
    title: '직접 해 볼 곳으로 이동', data: { testid: 'ontology-reader-practice-guide' },
    // Keep a lifted comparison in the scene until the click can return focus.
    onmousedown(e) { if (e.button === 0) e.preventDefault() },
    onclick() {
      if (!focusHere) return
      focusHere.dataset.practiceTarget = 'true'
      focusHere?.focus?.({ preventScroll: true })
      focusHere?.scrollIntoView?.({ block: inPlan() ? 'nearest' : 'center', inline: 'nearest' })
    } })
  const show = (control, words) => {
    if (focusHere !== control && focusHere) {
      delete focusHere.dataset.practiceTarget
      delete focusHere.dataset.practiceNext
    }
    focusHere = control
    hint.hidden = !control
    if (control && hint.textContent !== words) hint.textContent = words
    if (control && inPlan()) control.dataset.practiceNext = 'true'
  }
  let lastHandle
  const compared = new Set()
  const planGuide = table => {
    const handle = item('plan-handle')
    if (!handle || handle.hidden) return show(host.querySelector('[data-reader-key="time:future"]'),
      '계획을 열어 나중에 측정한 기록과 견줘 보세요.')
    if (handle !== lastHandle) {
      lastHandle = handle
      compared.clear()
    }
    if (table.planOverlay === 'drag') return
    if (table.planOverlay !== 'on') {
      const both = compared.has('yes') && compared.has('unknown')
      if (compared.size) compared.clear()
      if (both) handle.dataset.finished = 'true'
      return show(handle, handle.dataset.finished
        ? '비교를 마치고 처음으로 돌아왔어요.'
        : '파란 계획을 오른쪽 실측에 포개 보세요.')
    }
    delete handle.dataset.finished
    const pieces = Array.from(host.querySelectorAll('[data-testid="ontology-reader-part"]'))
      .filter(p => p.dataset.layer === 'virtual' && p.dataset.planMatch)
    const pick = pieces.find(p => p.dataset.planPicked === 'true')
    if (pick) compared.add(pick.dataset.planMatch)
    const known = pieces.find(p => p.dataset.planMatch === 'yes')
    const unknown = pieces.find(p => p.dataset.planMatch === 'unknown')
    const inspect = node => {
      const name = node.querySelector('.egd-reader-inscription')?.textContent
      return show(node, name ? '‘' + name + '’ 선택하기' : '층 선택하기')
    }
    if (known && !compared.has('yes')) return inspect(known)
    if (unknown && !compared.has('unknown')) return inspect(unknown)
    show(handle, '손잡이나 Esc로 떼어 보세요.')
  }
  const guide = () => {
    const scene = item('table')
    const table = scene?.dataset
    host.dataset.practicePlan = String(inPlan())
    // Keep a single live control. The reader replaces its whole scene on a
    // frame change, so put it back only when its anchor actually changed.
    if (inPlan() && scene) {
      const summary = item('plan-summary')
      const anchor = summary || scene
      if (anchor.nextElementSibling !== hint) anchor.after?.(hint)
      const notes = host.querySelector('details.egd-reader-notes')
      if (summary && notes) {
        let facts = item('practice-facts')
        if (!facts) {
          facts = el('p', { class: 'practice-facts', data: { testid: 'ontology-reader-practice-facts' } })
          notes.appendChild(facts)
        }
        const words = summary.dataset.state === 'on' ? Array.from(summary.children)
          .filter(child => child.getAttribute('role') !== 'status')
          .map(child => child.textContent.trim()).join(' ') : ''
        if (facts.textContent !== words) facts.textContent = words
        facts.hidden = !words
      }
    } else if (hint.parentNode !== notice) notice.appendChild(hint)
    if (!table) return show(item('appearance'), '장면으로 바꾸면 다시 물체를 옮길 수 있어요.')
    if (inPlan()) return planGuide(table)
    const pick = name => host.querySelector('[data-role="' + name + '"]')
    const dial = item('dial')
    const source = [pick('host'), pick('codex')].find(node => node?.dataset?.trace === 'source')
    if (source) return show(source, source.dataset.role === 'host'
      ? '기기를 시간선의 점에 놓으세요. 키보드로는 화살표로 고른 뒤 Space를 누르세요.'
      : 'Codex를 Antigravity에 놓으세요. 키보드로는 Space를 한 번 더 누르세요.')
    if (item('trace-open')) return show(item('trace-open'), '놓은 자리의 기록을 누르면 자세히, 밖으로 떼면 되돌아가요.')
    if (item('pin-notice')?.dataset.action === 'pair' && item('pin-undo'))
      return show(item('pin-undo'), '두 기록을 견줘 보세요. 되돌리기를 누르면 두 장이 함께 돌아가요.')
    if (table.presentation === 'turn') {
      if (table.joined === 'true') {
        tried.add('notes')
        return show(item('history-back') || item('subject'), '수신과 인용은 12초 차이예요. 따랐는지는 별도로 확인해요.')
      }
      return show(item('match'), '두 쪽지를 맞대 수신과 인용의 시차를 보세요.')
    }
    if (item('history-restore')) {
      tried.add('snapshot')
      return show(item('history-restore'), '쪽지 직전 기록은 승인 4개, 활성 3개예요. 보던 기록으로 돌아가세요.')
    }
    if (item('history-open')) {
      if (!tried.has('notes')) return show(item('history-open'), '쪽지를 열어 수신과 인용을 견줘 보세요.')
      if (!tried.has('snapshot') && item('history-snapshot'))
        return show(item('history-snapshot'), '이 쪽지 직전의 구성을 펼쳐 보세요.')
      return show(item('history-clear'), '두 쪽지와 구성을 살펴봤어요. 비교를 접어 보세요.')
    }
    if (item('entry-strip')?.dataset.open === 'true')
      return show(item('entry-pull'), '종이 띠의 다른 칸을 짚어 보세요.')
    if (item('routes')?.dataset.purpose) return show(item('entry-pull'), '봉투와 따로 센 요청이에요. 아래 띠를 당겨 보세요.')
    if (item('bundle')?.dataset.open === 'true') {
      if (item('bundle').dataset.joined === 'true') return show(item('route-pocket'), '이번엔 봉투를 열어 자료를 어떻게 골랐는지 보세요.')
      if (item('bundle-join')) return show(item('bundle-join'), '두 장을 포개 준비 횟수를 견줘 보세요.')
      const next = host.querySelector('[data-testid="ontology-reader-leaf"][aria-pressed="false"]')
      return show(next || item('bundle-handle'), '종이 묶음에서 두 장을 골라 꺼내 보세요.')
    }
    if (table.joined === 'true') return show(item('match'), '설정을 떼고 이번엔 활성과 승인을 포개 보세요.')
    if (table.layered === 'true' && table.slice === 'past') {
      tried.add('past')
      return show(dial, '승인 4개, 활성 3개예요. 구슬을 오른쪽 끝으로 밀어 견줘 보세요.')
    }
    if (table.layered === 'true') return show(item('bundle-handle'), '지금은 두 수가 같아요. 종이 묶음을 열어 보세요.')
    if (dial?.dataset.tracking === 'true') return show(dial, '원하는 점까지 밀고 놓으세요.')
    if (table.slice === 'past') return show(pick('activation'), '활성을 승인 위에 포개 차이를 확인해 보세요.')
    if (tried.has('notes') && tried.has('snapshot')) return show(item('bundle-handle'), '아래에서 종이 묶음, 봉투, 띠를 당겨 보세요. 셋은 따로 센 기록이에요.')
    if (tried.has('past')) return show(item('history-receipt'), '마지막 기록은 승인 6개, 활성 6개예요. 수신이나 인용 쪽지를 골라 보세요.')
    if (dial && !tried.has('invite')) {
      tried.add('invite')
      dial.dataset.invite = 'true'
    }
    show(dial, '시간 구슬을 왼쪽으로 밀거나, 기기의 손잡이를 다른 시점으로 끌어 보세요.')
  }
  const reset = () => {
    tried.clear()
    start()
    host.scrollTop = 0
    document.defaultView?.scrollTo?.(0, 0)
    guide()
  }
  const notice = el('header', { class: 'practice', data: { testid: 'ontology-reader-practice' } },
    el('strong', {}, '연습용 예시'),
    el('button', { type: 'button', onclick: reset, data: { testid: 'ontology-reader-practice-reset' } }, '처음 자리로'), hint)
  if (host.before) host.before(notice)
  else document.body.appendChild(notice)
  // Keep keyboard and pointer returns clear of the guide, including when
  // its hint wraps on a small screen or the visitor changes the font size.
  const Resize = document.defaultView?.ResizeObserver
  if (Resize) {
    const fitGuide = () => {
      document.documentElement.style.scrollPaddingTop = Math.ceil(notice.getBoundingClientRect().height + 8) + 'px'
    }
    fitGuide()
    new Resize(fitGuide).observe(notice)
  }
  const Watch = document.defaultView?.MutationObserver
  if (Watch) new Watch(guide).observe(host, { childList: true, subtree: true, attributes: true,
    attributeFilter: ['data-open', 'data-joined', 'data-layered', 'data-purpose', 'data-tracking', 'data-slice',
      'data-trace', 'data-plan-overlay', 'data-plan-picked'] })
  return { ...T, offline: '조작 연습 · 모든 시각과 수치는 예시예요', now: '연습 시점', atCapture: '연습 시점',
    entryValue: sample(T.entryValue), routeValue: sample(T.routeValue), activityCount: sample(T.activityCount) }
}

// Functions come only from the fixed local renderer and its copy constants.
// The observation payload is serialized separately as inert JSON text.
const jsValue = value => JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e')
  .replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029')
const copySource = (copy) => '{' + Object.entries(copy).map(([k,v]) =>
  jsValue(k) + ':' + (typeof v === 'function' ? v.toString() : jsValue(v))).join(',') + '}'

function snapshotCss() {
  const source = readFileSync(new URL('../overlay/CSS/eg-desk-surface.uc.css', import.meta.url), 'utf8')
  const css = source.match(/\/\* EGD-DESIGN-V9-ONTOLOGY-READER-BEGIN \*\/([\s\S]*?)\/\* EGD-DESIGN-V9-ONTOLOGY-READER-END \*\//)?.[1]
  if (!css || /@import|url\s*\(|<\/style/i.test(css)) invalid()
  return [
    ':root{color-scheme:light dark;--egd-font:var(--font-sans,system-ui,sans-serif);--egdv-onto-surface:var(--background,Canvas);',
    '--egdv-onto-surface-elevated:var(--card,Canvas);--egdv-onto-on-surface:var(--foreground,CanvasText);',
    '--egdv-onto-on-surface-variant:var(--muted-foreground,color-mix(in srgb,CanvasText 70%,Canvas));--egdv-onto-well:var(--secondary,Canvas);',
    '--egdv-onto-outline-variant:var(--border,GrayText);--egd-focus-outline:2px solid var(--ring,Highlight);',
    '--egd-note:light-dark(#F5F0DF,#49443A);--egd-wood-line:light-dark(#958879,#A39987);',
    '--egd-success:#2F6F45;--egd-warning:#806735;--egd-avatar-ink:#252A26;--egd-avatar-paper:#FFFEFA;--egd-avatar-note:#F5F0DF;',
    '--egd-reader-yellow:#ffcf66;--egd-reader-plan-pigment:light-dark(#254992,#2e4a86);',
    '--egd-note-soft:color-mix(in srgb,var(--egd-note) 45%,var(--egdv-onto-surface-elevated));',
    '--egd-line-strong:color-mix(in srgb,var(--egd-wood-line) 45%,var(--egdv-onto-surface-elevated));',
    '--egd-primary:light-dark(#254992,#b9ceff);--egdv-onto-primary:var(--egd-primary);--egdv-onto-primary-strong:var(--egd-primary);',
    '--egdv-onto-hover:var(--egdv-onto-well);--egdv-onto-danger-ink:light-dark(#95351e,#ffba9a);',
    '--egd-opacity-disabled:.65;--egdv-radius-control:8px;--egdv-onto-shadow:0 3px 12px #0002;',
    '--egd-focus-outline-offset:2px;color:var(--foreground,CanvasText);font-family:var(--egd-font);}',
    'body{margin:0}*{box-sizing:border-box}main{container:egd-reader/inline-size;min-width:0;position:relative}',
    'button{font:inherit;border:none;cursor:pointer;color:inherit;background:transparent}button:disabled{cursor:default}',
    ':focus-visible{outline:var(--egd-focus-outline);outline-offset:2px}button:hover{text-decoration:underline}',
    'button[aria-pressed="true"]{font-weight:700} .egd-reader-subjects{display:flex;align-items:center;gap:5px;overflow:auto;padding:4px 2px 8px}',
    '.egd-reader-subjects button{font-size:13px;white-space:nowrap;padding:7px 11px;border-radius:var(--radius,8px)}',
    '.egd-reader-subjects button[aria-pressed="true"]{background:var(--secondary,ButtonFace);color:var(--secondary-foreground,ButtonText)}',
    '.egd-reader-topic-head{display:flex;align-items:center;gap:5px;min-height:26px;overflow:hidden;white-space:nowrap}',
    '.egd-reader-topic-title{font-size:15px;font-weight:680;text-overflow:ellipsis;overflow:hidden}.egd-reader-topic-head .egd-reader-trail{display:none}',
    'aside{position:absolute;inset:65px 4% auto;padding:16px;border-radius:var(--radius,12px);z-index:10;background:var(--popover,Canvas);color:var(--popover-foreground,CanvasText);border:1px solid var(--border,GrayText);line-height:1.7;font-size:14px}',
    'small{display:block;font-size:11px;color:var(--egdv-onto-on-surface-variant);margin-block:12px 2px}',
    '[hidden]{display:none !important}', css,
    ':root.egd-design-virtual .egd-ontology-reader .egd-reader-intro{margin:0;align-items:center}',
    ':root.egd-design-virtual .egd-ontology-reader .egd-reader-summary{font-size:12px;line-height:1.4}',
    // The app docks the closed bundle in its own scroll pane. An HTML export
    // scrolls with the document, so the bundle must not cover the timeline.
    ':root.egd-design-virtual .egd-ontology-reader.egd-reader-visual > .egd-reader-bundle[data-open="false"]{position:relative;bottom:auto}',
    '@container egd-reader (max-width: 520px){.egd-reader-subjects button{padding:6px;font-size:12px}.egd-reader-subjects{gap:3px}}',
  ].join('\n')
}

export function renderWikiReaderSnapshot({ env, dataDir }) {
  const read = createWikiReader(env, dataDir)
  // A portable snapshot has no live workspace binding for the hook counters.
  const graph = read?.({ includeActivity: false })
  return renderPage(freezeView(graph), null, graph.readerNeedsRecheck === true)
}

// This explicit path samples the local system in memory. A regular export
// never runs a system command or mixes a new reading with an older profile.
export async function renderLocalMacSnapshot(options) {
  const { projectLocalMac } = await import('./egdesk-ontology-host-probe.mjs')
  const topics = freezeView(projectLocalMac(options))
  if (topics.length !== 1 || topics[0].frames.length !== 1) invalid()
  const [topic] = topics
  const [frame] = topic.frames
  topic.label = frame.title = frame.rows[0].label = '이 Mac의 모델과 운영체제'
  frame.capture = true
  return renderPage(topics, null, false, null, {
    ...T, offline: '층을 아래로 끌어 탁자에 놓아 보세요', readerTitle: topic.label,
  })
}

// Separate entry point. Neither the default export nor the bridge looks up
// any session, even if the host environment happens to include one.
export function renderWikiConversationSnapshot({env,dataDir,trace}) {
  const conversation = conversationMoments(trace)
  if (!conversation) invalid()
  const graph = createWikiReader(env,dataDir)?.({includeActivity:false})
  return renderPage(freezeView(graph), null, graph.readerNeedsRecheck === true, conversation)
}

// Only the workspace binding comes from the checkout. Both captures are
// synthetic and the planners' additions stay in this fresh graph.
function readerPlanExampleGraph() {
  const workspace = capabilityWorkspace()
  const graph = { schemaVersion: 1, wikiWorkspaces: [workspace],
    nodes: [], edges: [], snapshots: [], occurrences: [], referenceEdges: [] }
  const add = step => {
    if (step.unchanged || step.changes.length) invalid()
    for (const { collection, record } of step.added) graph[collection].push(record)
    return step.id
  }
  for (const [timeSlice, clock] of [['future', '11:30'], ['present', '12:00']]) {
    const planned = timeSlice === 'future'
    const at = new Date('2024-05-16T' + clock + ':00+09:00').toISOString()
    const proof = (feature, target, layer) => add(planCapabilityChange(graph, {
      provider: 'apple', feature, target, layer, environment: 'device', aspect: 'presence',
      version: feature === 'computer' ? 'unversioned' : '0.0',
      state: 'yes', timeSlice, kind: planned ? 'plan' : 'observation',
      source: planned ? 'roadmap' : 'device', at, sourceHash: (planned ? 'a' : 'b').repeat(64),
    }, workspace))
    const host = proof('computer', 'mac0-0', 'physical')
    const os = proof('operating-system', 'macos', 'virtual')
    const parts = [{ key: 'host', evidenceId: host }, { key: 'os', parentKey: 'host', evidenceId: os }]
    const relations = [{ sourceRole: 'os', relation: 'runs_on', targetRole: 'host' }]
    if (planned) {
      // The second position shares the OS proof but has no observed counterpart.
      parts.push({ key: 'guest', parentKey: 'host', evidenceId: os })
      relations.push({ sourceRole: 'guest', relation: 'implemented_by', targetRole: 'host' })
    }
    add(planCapabilitySnapshot(graph, {
      subject: 'local-workspace', concept: 'development-workspace', layer: 'virtual', timeSlice, parts, relations,
    }))
  }
  return projectWikiReaderGraph(graph)
}

// These records belong to a self-contained exercise. Nothing is fetched from
// the host, and none of the sample observations can enter the wiki writer.
export function renderWikiReaderDemo(lesson) {
  const stamp = clock => new Date('2024-05-16T' + clock + '+09:00').toISOString()
  function scene(key, presentation, slice, clock) {
    const title = presentation === 'workspace' ? T.workspaceHooks : T.turnTitle
    const time = '2024.05.16 ' + clock.slice(0, 5)
    const rows = [{ itemKey: key, parentKey: null, label: title, layer: 'virtual', concept: '작업 공간',
      conceptId: 'desk', relation: '포함', links: [], proof: null }]
    function add(role, parent, label, proof, when = clock) {
      const physical = role === 'host', os = role === 'os'
      const engine = physical || os ? '' : role === 'antigravity' ? 'Antigravity' : 'Codex'
      const concept = physical ? '기기' : os ? '운영체제' : '위키 훅'
      rows.push({ itemKey: key + '-' + role, parentKey: parent ? key + '-' + parent : key,
        label, layer: physical ? 'physical' : 'virtual', relation: '포함', concept, conceptId: concept, links: [],
        proof: { role, engine, at: stamp(when), clock: '2024.05.16 ' + when, source: '조작 연습용 예시', name: label,
          state: 'yes', verified: true, stale: false, simulation: false, wasPlan: false, statements: [],
          concept, aspect: '존재', confirmed: '예시 기록', result: '예시 기록', ...proof } })
    }
    if (presentation === 'workspace') {
      add('host', null, '연습용 노트북', { confirmed: '기기 모델 확인' })
      add('os', 'host', 'macOS', { confirmed: '버전 확인', version: '15' })
      for (const engine of ['Codex', 'Antigravity']) {
        add(engine.toLowerCase(), 'os', engine + '의 작업 폴더 훅 설정',
          { confirmed: T.declared, aspect: '훅 등록 선언', settings: true, result: '등록 선언' })
      }
      const count = { expectedCount: 6, observedCount: 6 }
      const old = slice === 'past'
      add('list', 'os', 'Codex 훅 목록', { ...count, hookList: true, result: '목록에 6개' })
      add('approval', 'list', 'Codex 위키 훅 신뢰', { ...count, aspect: '신뢰', observedCount: old ? 4 : 6,
        state: old ? 'unknown' : 'yes', result: old ? '4개 승인' : '모두 승인' })
      add('activation', 'list', 'Codex 위키 훅 활성화', { ...count, aspect: '활성화',
        state: old ? 'unknown' : 'yes', observedCount: old ? 3 : 6, result: old ? '3개 활성' : '모두 활성' })
    } else {
      add('receipt', null, 'Codex에서 위키 근거 수신', { result: '근거 수신', aspect: '수신' })
      add('citation', null, 'Codex 답변의 위키 제목 인용', { result: '제목 인용', aspect: '인용' }, '10:12:12')
    }
    return { key, title, rows, presentation, slice, time, at: Date.parse(stamp(clock)), date: time,
      status: '연습용 예시', scope: presentation === 'turn' ? '같은 응답에서 12초 간격' : slice === 'past'
        ? '승인 4개 · 활성 3개' : '승인 6개 · 활성 6개', readerOnly: true, composite: true,
      changes: [], continued: [], unlinked: [], basis: null }
  }
  const past = scene('earlier', 'workspace', 'past', '09:20:00')
  const now = scene('later', 'workspace', 'present', '11:15:00')
  const turn = scene('answer', 'turn', 'past', '10:12:00')
  now.hasBasis = now.comparable = true
  now.basis = past.key
  for (const row of now.rows.slice(1)) {
    const role = row.proof.role
    const changed = role === 'approval' || role === 'activation'
    const links = changed ? now.changes : now.continued
    links.push({ kind: changed ? 'reconfigured_as' : 'continues_as', before: past.key + '-' + role, after: row.itemKey })
  }
  const topic = (id, frames) => ({ id, frames, label: frames[0].title,
    columns: ['past', 'present', 'future'].map(slice => ({ slice, label: T.slices[slice],
      keys: frames.filter(f => f.slice === slice).map(f => f.key) })) })
  const sample = (stage, counts) => ({ stage, counts, firstDay: '2024-05-03', lastDay: '2024-05-16', readAt: stamp('11:15:00') })
  const [plan] = freezeView(readerPlanExampleGraph())
  plan.label = '계획과 실측'
  plan.priority = -1
  return renderPage([topic('work', [past, now]), topic('response', [turn]), plan], {
    planTopic: plan.id,
    ...(lesson === 'plan' ? { start: { subjectId: plan.id, slice: 'future' } } : {}),
    activity: sample('local_preparation', { guidancePrepared: 11, directiveReplaced: 2, delegationChecked: 7, delegationConflict: 3 }),
    coverage: sample('prompt_preparation', {
      hookEvidence: { prepared: 7, repeated: 0, missing: 1 }, composition: { prepared: 4, repeated: 1, missing: 0 },
      design: { prepared: 3, repeated: 1, missing: 1 },
    }),
    decisionRoute: sample('decision_route', { prompt: { switchOff: 8, local: 8 }, assignment: { switchOff: 5, local: 5 } }),
    preToolEntry: sample('pre_tool_entry', { command: 5, read: 3, t3Delegate: 2 }),
  })
}

function renderPage(topics, exercise = null, needsRecheck = false, conversation = null, copy = T) {
  const bundle = '(' + mountSnapshot.toString() + ')(document,' + jsValue(topics) + ',' + copySource(copy) + ',' +
    createOntologyReaderView.toString() + ',' + mountOntologyReaderPanel.toString() +
    (conversation ? ',null,null,' + needsRecheck + ',' + jsValue(conversation) + ',' + mountConversationTrace.toString()
      : exercise ? ',' + jsValue(exercise) + ',' + mountPractice.toString() : needsRecheck ? ',null,null,true' : '') + ');'
  if (/<\/script/i.test(bundle)) invalid()
  return [
    '<!doctype html><html lang="ko" class="egd-design-virtual"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">',
    '<title>', conversation ? '이 대화 · 개인용 사본 · ' : exercise ? '연습용 예시 · ' : '', copy.readerTitle, '</title><style>', snapshotCss(),
    conversation ? [
      ':root{--egd-reader-desk:light-dark(#efe9df,#23211e);',
      '--egd-reader-paper:light-dark(#fffefa,#3a362f);--egd-reader-ink:light-dark(#1f1d1a,#f3eee4);',
      '--egd-reader-thread:light-dark(#2f4a3f,#a9c7b8);--egd-reader-well:light-dark(#ddd4c6,#171513);',
      '--egd-reader-rim:light-dark(#8a8072,#9a9184)}main{padding-inline:0}',
      'body:has(.egd-reader-conversation:not([hidden])){background:var(--egd-reader-desk)}',
      'body:has(.egd-reader-conversation:not([hidden]))>small{display:none}',
    ].join('') : '',
    exercise ? [
      '.practice{display:flex;align-items:center;gap:6px 12px;flex-wrap:wrap;position:sticky;top:0;z-index:30;',
      'padding:8px 12px;background:Canvas;color:CanvasText;font-size:13px;border-bottom:1px solid color-mix(in srgb,currentColor 20%,transparent)}',
      '.practice strong{color:light-dark(#834209,#ffca91)}.practice span{flex:1;min-width:11em;text-wrap:pretty}',
      '.practice button{margin-left:auto;font:inherit;color:inherit;background:transparent;border:1px solid currentColor;',
      'border-radius:18px;cursor:pointer;padding:7px 12px}',
      '.practice .practice-guide{flex:1 0 100%;margin:0;border:0;padding:5px 0;text-align:left;font-size:14px;font-weight:600}',
      'html{scroll-padding-top:126px}',
      'main:not([data-practice-plan="true"]) [data-practice-target]:focus{outline:3px solid var(--egd-primary)!important;outline-offset:3px}',
      'main[data-practice-plan="true"] :is(.egd-reader-gesture,.egd-reader-topic-title,.egd-reader-topic-head:not(:has(.egd-reader-trail))),main[data-practice-plan="true"]~small{display:none}',
      'main[data-practice-plan="true"]:has(.egd-reader-table[data-plan-desk="true"]) .egd-reader-summary,',
      'main[data-practice-plan="true"] .egd-ontology-reader:has(> .egd-reader-trail) .egd-reader-summary{display:none}',
      // Opening a part adds the way back to the line above the scene, so neither
      // the scene nor the guide below it moves.
      '@container egd-reader (min-width:360px){',
      ':root.egd-design-virtual main[data-practice-plan="true"] .egd-reader-visual:has(> .egd-reader-trail){grid-template-columns:minmax(0,1fr) auto;',
      '&>*{grid-column:1/-1}&>.egd-reader-intro{grid-area:1/2}',
      '&>.egd-reader-trail{grid-area:1/1;margin-block:-4px -8px;flex-wrap:nowrap;column-gap:2px;',
      '&>:not(.egd-reader-home){translate:0 -2px}',
      '&>:is(.egd-reader-crumb,.egd-reader-drill){display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}}}}',
      ':root.egd-design-virtual main[data-practice-plan="true"] .egd-ontology-reader .egd-reader-intro{justify-content:flex-end;margin-block:0}',
      ':root.egd-design-virtual main[data-practice-plan="true"] .egd-reader-table[data-plan-desk="true"] + .egd-reader-plan-summary[data-state="on"]{',
      'position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden;white-space:nowrap}',
      'main .practice-facts{font-size:13px;line-height:1.55;word-break:keep-all}',
      'main .practice-guide{display:block;align-self:stretch;font:inherit;font-size:14px;line-height:1.55;',
      'color:inherit;text-align:left;word-break:keep-all;text-wrap:pretty;font-weight:600;cursor:pointer;',
      'padding:6px 8px;margin:0;border:none;background:none;min-height:44px;flex:1 1 100%}',
      'main[data-practice-plan="true"] .egd-reader-spread > .egd-reader-table ~ .practice-guide{min-height:44px;padding-inline:16px}',
      'main .practice-guide:hover{text-decoration:underline;text-underline-offset:3px}',
      'main .practice-guide:focus-visible{outline:2px solid var(--egd-primary);outline-offset:1px}',
      'main .practice-guide[hidden]{display:none}',
      '@media(prefers-reduced-motion:no-preference){main [data-practice-next]:not(:focus-visible){animation:inviteHint .65s ease-out}}',
      '@keyframes inviteHint{0%,100%{translate:0 0}45%{translate:0 -4px}}',
      '@media(prefers-reduced-motion:no-preference){[data-invite] .egd-reader-sun{animation:invite 1s ease-out}}',
      '@keyframes invite{0%,100%{scale:1}45%{scale:1.16}}',
      '@media(max-width:430px){.practice{gap:4px 8px}.practice span{order:1;flex-basis:100%;font-size:12px}}',
    ].join('') : '', '</style></head>',
    '<body><main class="egd-ontology-human-list-panel"></main><script>', bundle, '</script></body></html>',
  ].join('')
}

// A link or parent step can put the copy in another folder. macOS itself links
// these root-owned folders into /private; no other link is followed. This is
// the same rule the wiki plugin applies to its private copies.
const DARWIN_SYSTEM_LINKS = new Set(['/tmp', '/var', '/etc'])
function assertPlainFolder(file) {
  if (resolve(file) !== file) invalid()
  const folder = dirname(file), { root } = parse(folder)
  let current = root
  for (const part of folder.slice(root.length).split(sep).filter(Boolean)) {
    current = join(current, part)
    const info = lstatSync(current)
    const systemLink = process.platform === 'darwin' && info.uid === 0 && DARWIN_SYSTEM_LINKS.has(current)
    if (info.isSymbolicLink() ? !systemLink : !info.isDirectory()) invalid()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const plan = process.argv[2] === '--demo-plan'
    const demo = plan || process.argv[2] === '--demo'
    const local = process.argv[2] === '--this-mac'
    const file = process.argv[demo || local ? 3 : 2]
    if (process.argv.length !== (demo || local ? 4 : 3) || !isAbsolute(file) || !file.endsWith('.html')) invalid()
    assertPlainFolder(file)
    const html = demo ? renderWikiReaderDemo(plan ? 'plan' : undefined)
      : local ? await renderLocalMacSnapshot()
        : renderWikiReaderSnapshot({ env: process.env, dataDir: process.env.EGDESK_DATA_DIR })
    // Drawing takes time, and the folder may have changed since.
    assertPlainFolder(file)
    writeFileSync(file, html, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
  } catch {
    console.error('Could not export a public read-only wiki snapshot to a new HTML file.')
    process.exitCode = 1
  }
}
