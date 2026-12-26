/** The SDK preset bundle's declared profile patch and the packages its preset rows name. */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { parseEntryYaml } from '@deepseek-ai/cordis-plugin-include'

interface Row { id?: string; name?: string; disabled?: unknown; config?: unknown; insert?: Row[] }

const root = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>
  dsh?: { bundle?: { patch?: string[] } }
}
const [ownPatch, ...presetPatches] = manifest.dsh?.bundle?.patch ?? []

function read(file: string): Row[] {
  return parseEntryYaml(readFileSync(resolve(root, file), 'utf8')) as Row[]
}

interface PresetConfig {
  id: string
  order?: number
  description?: string
  plugins: { id: string; name: string; config?: { prefix?: string } }[]
}

function presetConfig(file: string): PresetConfig {
  return (read(file)[0]!.insert![0]!.config as PresetConfig)
}

/** Package names of every plugin a row list names, nested child lists included. */
function packages(rows: readonly Row[], into = new Set<string>()): Set<string> {
  for (const row of rows) {
    if (row.name?.startsWith('@')) into.add(row.name.split('/').slice(0, 2).join('/'))
    if (Array.isArray(row.insert)) packages(row.insert, into)
    if (Array.isArray(row.config)) packages(row.config as Row[], into)
    const plugins = (row.config as { plugins?: unknown } | undefined)?.plugins
    if (Array.isArray(plugins)) packages(plugins as Row[], into)
  }
  return into
}

describe('dsh-sdk-preset bundle', () => {
  it('names the profile, restores live reload, selects the standard preset, and otherwise switches host rows off', () => {
    expect(ownPatch).toBe('./cordis.patch.yml')
    const patches = read(ownPatch!)
    expect(patches.find(patch => patch.id === 'sdk-app-startup')).toEqual({ id: 'sdk-app-startup', config: { profile: 'sdk-preset' } })
    // The condition dsh-base gives the row, which dsh-sdk-app replaces with `true`.
    expect(patches.find(patch => patch.id === 'hmr')).toEqual({ id: 'hmr', disabled: { __jsExpr: "!ctx.get('profileContext')" } })
    expect(patches.find(patch => patch.id === 'agent-preset-registry')).toEqual({
      id: 'agent-preset-registry', disabled: false, config: { default: 'standard' },
    })
    expect(patches.flatMap(patch => patch.insert ?? [])).toEqual([
      { id: 'subagent-model-selection-settings', name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings' },
    ])
    const named = ['sdk-app-startup', 'hmr', 'agent-preset-registry']
    const others = patches.filter(patch => patch.id !== undefined && !named.includes(patch.id))
    expect(others.length).toBeGreaterThan(0)
    for (const patch of others) expect(patch).toEqual({ id: patch.id, disabled: true })
  })

  it('declares one preset per listed file and depends on exactly the packages its rows name', () => {
    const declarations = presetPatches.map(file => read(file).flatMap(patch => patch.insert ?? []))
    for (const rows of declarations) {
      expect(rows.map(row => row.name)).toEqual(['@deepseek-ai/dsh-agent-preset'])
    }
    expect(declarations.map(rows => (rows[0]!.config as { id: string }).id)).toContain('standard')
    expect(Object.keys(manifest.dependencies ?? {}).sort()).toEqual([...packages([...read(ownPatch!), ...declarations.flat()])].sort())
  })

  it('keeps every Agent Team preset at standard capabilities apart from identity and persona', () => {
    const standard = presetConfig('./presets/standard.patch.yml')
    const standardPlugins = standard.plugins.slice(1)
    for (const [name, order] of [
      ['agent-team-coordinator', 6],
      ['agent-team-developer', 7],
      ['agent-team-tester', 8],
    ] as const) {
      const config = presetConfig(`./presets/${name}.patch.yml`)
      expect(config.id).toBe(name)
      expect(config.order).toBe(order)
      expect(config.plugins[0]?.id).toBe('persona')
      expect(config.plugins.slice(1)).toEqual(standardPlugins)
    }
  })
})
