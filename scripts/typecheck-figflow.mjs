import { spawnSync } from 'node:child_process'
import { globSync, mkdirSync, writeFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const reportDir = resolve(root, '.verification/figflow-ci')

// Nuxt's generated declarations reference application-wide auto-imports and
// Nitro routes. Keep them for real component and route inference, and gate
// diagnostics on the feature files explicitly selected below.
const projects = [
  {
    name: 'app',
    compiler: 'vue-tsc/bin/vue-tsc.js',
    generatedTypes: ['.nuxt/nuxt.d.ts'],
    declarations: ['app/**/*.d.ts', 'shared/**/*.d.ts', '*.d.ts'],
    sources: [
      'app/components/email/workspace/**/*.vue',
      'app/components/email/builder/EdmFigflowHandoff.client.vue',
      'app/composables/useEdmDesignRoundtrip.ts',
      'app/composables/useEdmNativeLibrary.ts',
      'app/utils/edmDesignEquality.ts',
      'app/utils/edmFigflowLibrary.ts',
      'app/utils/edmTemplateProvenance.ts'
    ]
  },
  {
    name: 'server',
    compiler: 'typescript/bin/tsc',
    generatedTypes: ['.nuxt/types/nitro-nuxt.d.ts', '.nuxt/types/nitro.d.ts'],
    declarations: ['shared/**/*.d.ts'],
    sources: [
      'server/api/email/design/**/*.ts',
      'server/utils/email-marketing/design*.ts',
      'server/utils/email-marketing/templatePublishGate.ts',
      'server/utils/email-marketing/templateUpdateHandler.ts',
      'server/utils/email-marketing/templateDeleteHandler.ts',
      'shared/emailRendering/**/*.ts',
      'workers/email-design/**/*.ts'
    ]
  }
]

mkdirSync(reportDir, { recursive: true })
for (const { name, compiler, generatedTypes, declarations, sources } of projects) {
  const checked = new Set(sources.flatMap((pattern) => {
    const matches = globSync(pattern, { cwd: root })
    if (!matches.length) throw new Error(`FigFlow typecheck entry matched no files: ${pattern}`)
    return matches
  }))
  const config = `.nuxt/tsconfig.figflow-${name}.json`
  const ambient = declarations.flatMap(pattern => globSync(pattern, { cwd: root }))
  writeFileSync(resolve(root, config), JSON.stringify({
    extends: `./tsconfig.${name}.json`,
    include: [],
    files: [...new Set([...checked, ...generatedTypes, ...ambient])].sort().map(file => `../${file}`)
  }, null, 2))

  const result = spawnSync(process.execPath, [
    resolve(root, 'node_modules', compiler), '-p', config, '--noEmit', '--pretty', 'false'
  ], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
  const { stdout = '', stderr = '', status, signal, error } = result
  writeFileSync(resolve(reportDir, `typecheck-${name}.log`), stdout + stderr)
  if (error || signal || stderr || ![0, 1, 2].includes(status)) {
    throw new Error(`FigFlow ${name} compiler failed (status ${status}, signal ${signal ?? 'none'}).\n${stderr || stdout}`, { cause: error })
  }

  const diagnostics = stdout.trimEnd().split(/\r?\n(?=\S)/).filter(Boolean)
  let external = 0
  for (const diagnostic of diagnostics) {
    const match = /^(.+)\(\d+,\d+\): error TS\d+: /.exec(diagnostic)
    const file = match ? relative(root, resolve(root, match[1])) : null
    // Unlocated compiler/configuration errors must always fail the gate.
    if (!file || file.endsWith('.json') || checked.has(file)) {
      console.error(diagnostic)
      process.exitCode = 1
    } else {
      external++
    }
  }
  if (status !== 0 && diagnostics.length === 0) {
    throw new Error(`FigFlow ${name} compiler failed without a diagnostic.`)
  }
  console.log(`FigFlow ${name}: checked ${checked.size} feature files. Full compiler log records ${external} diagnostics outside the feature.`)
}
