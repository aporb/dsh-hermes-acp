import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseRoster } from '../lib/profiles.js'
import { agentSessionName } from '../lib/sessions.js'

const SAMPLE = `# Agent roster

## The fourteen

| Profile | Voice | Job | Owns | Say no to |
|---|---|---|---|---|
| **default** (this one) | — | Operator / orchestrator | Research, briefs | Deep code review |
| **alpha** | the alpha | Senior staff engineer | PR review, merge bar | Writing the fix |
| **beta** | Beta | Repository researcher | Prior-art research | Writing code |
`

test('roster table parses into profile rows', () => {
  const rows = parseRoster(SAMPLE)
  assert.equal(rows.length, 3)
  assert.deepEqual(rows[0], {
    name: 'default',
    voice: '—',
    job: 'Operator / orchestrator',
    owns: 'Research, briefs',
    refuses: 'Deep code review',
  })
  assert.equal(rows[1].name, 'alpha')
  assert.equal(rows[2].name, 'beta')
})

test('roster parser ignores separators, headers, and short rows', () => {
  const rows = parseRoster('| Profile | Voice | Job |\n|---|---|---|\n| **x** | v | j |\nnot a row')
  assert.deepEqual(rows, [])
})

test('the canonical agent session name is stable per profile', () => {
  assert.equal(agentSessionName('alpha'), 'agent:alpha')
  assert.equal(agentSessionName('beta'), 'agent:beta')
  assert.equal(agentSessionName(''), 'agent:default')
  assert.equal(agentSessionName(' default '), 'agent:default')
})

test('the repository copy of ROSTER.md is absent by design', () => {
  assert.throws(() => readFileSync(join(import.meta.dirname, '..', 'ROSTER.md')))
})
