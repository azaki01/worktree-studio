import type { Theme, TokenKind, TokenStyle } from '../types'

/** VS Code's settings and themes are JSON with comments and trailing commas. */
export function parseLoose(text: string): unknown {
  let out = ''
  let i = 0
  while (i < text.length) {
    const two = text.slice(i, i + 2)
    if (text[i] === '"') {
      const from = i++
      while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1
      out += text.slice(from, ++i)
    } else if (two === '//') while (i < text.length && text[i] !== '\n') i++
    else if (two === '/*') {
      const end = text.indexOf('*/', i + 2)
      i = end < 0 ? text.length : end + 2
    } else if (text[i] === ',' && /^,(\s|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*[}\]]/.test(text.slice(i, i + 2000))) i++
    else out += text[i++]
  }

  return JSON.parse(out.replace(/^\uFEFF/, ''))
}

type Dict = Record<string, unknown>
export const asDict = (value: unknown): Dict => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Dict) : {})
const asText = (value: unknown) => (typeof value === 'string' ? value : '')

/** The theme VS Code draws with now: with "auto detect" on, the one for the computer's light or dark look. */
export function wantedTheme(settings: unknown, isDark: boolean) {
  const all = asDict(settings)
  const auto = all['window.autoDetectColorScheme'] === true
    ? asText(all[isDark ? 'workbench.preferredDarkColorTheme' : 'workbench.preferredLightColorTheme'])
    : ''

  return auto || asText(all['workbench.colorTheme']) || 'Dark Modern'
}

/** The theme's file as an extension's package.json names it, relative to the extension. */
export function themeFileIn(manifest: unknown, wanted: string) {
  const themes = asDict(asDict(manifest).contributes).themes
  const plain = (name: string) => name.replace(/^Default /, '')
  const own = (Array.isArray(themes) ? themes : []).map(asDict)
  const found = own.find(one => one.id === wanted || one.label === wanted)
    ?? own.find(one => plain(asText(one.id) || asText(one.label)) === plain(wanted))

  return asText(found?.path)
}

const SCOPES: Record<TokenKind, string> = {
  comment: 'comment.line', string: 'string.quoted', number: 'constant.numeric', keyword: 'keyword.control', storage: 'storage.type.function',
  function: 'entity.name.function', type: 'entity.name.type.class', variable: 'variable.other', self: 'variable.language.this',
  property: 'variable.other.property', constant: 'constant.other', literal: 'constant.language', operator: 'keyword.operator', tag: 'entity.name.tag',
  attribute: 'entity.other.attribute-name', key: 'support.type.property-name.json', style: 'support.type.property-name.css', heading: 'markup.heading',
}
/** What is drawn where a theme says nothing. */
const PLAIN: Record<string, string> = {
  'editor.background': '#1f1f1f', 'editor.foreground': '#cccccc', 'editorLineNumber.foreground': '#6e7681',
  'editorLineNumber.activeForeground': '#cccccc', 'editor.selectionBackground': '#264f78', 'editorCursor.foreground': '#aeafad',
  'editor.findMatchHighlightBackground': '#ea5c0055',
}
const COLOR = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i

/** The parts of a theme the editor draws with. `files` go from the theme itself to what it includes. */
export function readTheme(name: string, files: unknown[]): Theme {
  const colors: Dict = {}
  const rules: { scope: string; settings: Dict }[] = []
  for (const file of [...files].reverse()) {
    Object.assign(colors, asDict(asDict(file).colors))
    const tokens = asDict(file).tokenColors
    for (const rule of (Array.isArray(tokens) ? tokens : []).map(asDict)) {
      const scopes = Array.isArray(rule.scope) ? rule.scope : asText(rule.scope).split(',')
      for (const scope of scopes) rules.push({ scope: asText(scope).trim(), settings: asDict(rule.settings) })
    }
  }
  const color = (...keys: string[]) => {
    for (const key of keys) if (COLOR.test(asText(colors[key]))) return asText(colors[key])
    for (const key of keys) if (PLAIN[key]) return PLAIN[key]

    return ''
  }
  // As TextMate: the longest matching scope wins, then the later rule. Each setting is looked up by itself.
  const setting = (scope: string, key: string) => {
    let best = ''
    let length = -1
    for (const rule of rules) {
      const value = rule.settings[key]
      if (typeof value !== 'string' || rule.scope === '' || rule.scope.length < length) continue
      if (scope === rule.scope || scope.startsWith(`${rule.scope}.`)) [best, length] = [value, rule.scope.length]
    }

    return best
  }
  const tokens: Partial<Record<TokenKind, TokenStyle>> = {}
  for (const [kind, scope] of Object.entries(SCOPES) as [TokenKind, string][]) {
    const found = setting(scope, 'foreground')
    if (COLOR.test(found)) tokens[kind] = { color: found, isItalic: setting(scope, 'fontStyle').includes('italic') }
  }
  const background = color('editor.background')

  return {
    name, tokens, background,
    foreground: color('editor.foreground'),
    line: color('editor.lineHighlightBackground'),
    selection: color('editor.selectionBackground'),
    match: color('editor.findMatchHighlightBackground'),
    cursor: color('editorCursor.foreground'),
    number: color('editorLineNumber.foreground'),
    activeNumber: color('editorLineNumber.activeForeground'),
    bar: color('editorGroupHeader.tabsBackground', 'sideBar.background') || background,
    tab: color('tab.activeBackground') || background,
    tabText: color('tab.activeForeground', 'editor.foreground'),
    idleText: color('tab.inactiveForeground', 'statusBar.foreground', 'editorLineNumber.activeForeground'),
    border: color('editorGroup.border', 'panel.border', 'tab.border'),
  }
}
