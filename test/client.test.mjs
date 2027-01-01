import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

function loadClientMessages() {
  const source = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  let registered
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(spec) { registered = spec },
      },
    },
  }
  vm.runInNewContext(source, sandbox, { filename: 'client.js' })
  assert.ok(registered, 'client plugin did not register')
  const plugin = registered.factory(() => ({ createElement() {} }))
  let messages
  const ctx = {
    locale: {
      bind: () => key => key,
      register: (_namespace, dictionaries) => {
        messages = dictionaries
        return () => {}
      },
      subscribe: () => () => {},
    },
    effect: (callback) => { callback(); return () => {} },
    slots: {
      inject: (_name, callback) => callback(),
      register: () => () => {},
    },
  }
  plugin.apply(ctx)
  assert.ok(messages, 'client did not register locale messages')
  return { source, messages }
}

test('client locale dictionaries cover every literal translation key', () => {
  const { source, messages } = loadClientMessages()
  assert.deepEqual(Object.keys(messages.zh).sort(), Object.keys(messages.en).sort())
  const referenced = new Set([...source.matchAll(/\bt\('([^']+)'/g)].map(match => match[1]))
  for (const key of referenced) {
    assert.equal(typeof messages.zh[key], 'string', `missing zh key ${key}`)
    assert.equal(typeof messages.en[key], 'string', `missing en key ${key}`)
  }
  assert.ok(Object.values(messages.zh).every(value => typeof value === 'string' && value.length > 0))
  assert.ok(Object.values(messages.en).every(value => typeof value === 'string' && value.length > 0))
})

test('locale manifest descriptions parse and mention cua_run_code observation', () => {
  for (const locale of ['zh', 'en']) {
    const file = new URL(`../locale/${locale}.json`, import.meta.url)
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(typeof parsed.meta.title, 'string')
    assert.match(parsed.meta.description, /cua_run_code/)
  }
  assert.ok(fs.existsSync(new URL('../assets/icon.svg', import.meta.url)))
})
