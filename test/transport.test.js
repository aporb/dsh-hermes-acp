import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSpawnSpec, TransportConfigError } from '../lib/transport.js'

const base = {
  command: 'hermes',
  acpArgs: ['acp', '--accept-hooks'],
  sshArgs: [],
  profile: '',
  host: '',
}

test('local spec runs hermes directly', () => {
  const spec = buildSpawnSpec(base)
  assert.equal(spec.command, 'hermes')
  assert.deepEqual(spec.args, ['acp', '--accept-hooks'])
})

test('local spec passes the profile before the subcommand', () => {
  const spec = buildSpawnSpec({ ...base, profile: 'work' })
  assert.deepEqual(spec.args, ['-p', 'work', 'acp', '--accept-hooks'])
})

test('ssh spec forwards stdio and the remote argv', () => {
  const spec = buildSpawnSpec({ ...base, host: 'hermes-box', profile: 'work' })
  assert.equal(spec.command, 'ssh')
  assert.equal(spec.args[0], '-T')
  assert.ok(spec.args.includes('BatchMode=yes'))
  const tail = spec.args.slice(spec.args.indexOf('hermes-box') + 1)
  assert.deepEqual(tail, ['hermes', '-p', 'work', 'acp', '--accept-hooks'])
})

test('custom acp args and ssh args are preserved', () => {
  const spec = buildSpawnSpec({
    ...base,
    host: 'box',
    acpArgs: ['acp'],
    sshArgs: ['-o', 'StrictHostKeyChecking=accept-new'],
  })
  assert.ok(spec.args.includes('StrictHostKeyChecking=accept-new'))
  assert.ok(!spec.args.includes('--accept-hooks'))
})

test('a host with shell syntax is rejected', () => {
  assert.throws(() => buildSpawnSpec({ ...base, host: 'box; rm -rf /' }), TransportConfigError)
  assert.throws(() => buildSpawnSpec({ ...base, host: 'box user@x' }), TransportConfigError)
})

test('a profile with a space or quote is rejected', () => {
  assert.throws(() => buildSpawnSpec({ ...base, profile: 'a b' }), TransportConfigError)
  assert.throws(() => buildSpawnSpec({ ...base, profile: "x'y" }), TransportConfigError)
  assert.throws(() => buildSpawnSpec({ ...base, profile: 'x;y' }), TransportConfigError)
})

test('a command that is a path is allowed, a command with a space is not', () => {
  assert.doesNotThrow(() => buildSpawnSpec({ ...base, command: '/usr/local/bin/hermes' }))
  assert.throws(() => buildSpawnSpec({ ...base, command: 'hermes --yolo' }), TransportConfigError)
})
