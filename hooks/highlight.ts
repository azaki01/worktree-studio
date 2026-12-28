import type { TokenKind } from '../types'

/** A colored piece of one line; what lies between pieces is plain text. */
export type Piece = { from: number; to: number; kind: TokenKind }

const words = (text: string) => new Set(text.split(' '))
type Language = {
  name: string
  comment: string
  /** What a comment, then a string, looks like at a position. */
  comments: RegExp
  strings: RegExp
  keywords: Set<string>
  storage: Set<string>
  types: Set<string>
  isCaseless?: true
}

const SLASHES = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y
const HASH = /#[^\n]*/y
const LINE_STRINGS = /"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?/y
const TICKED = /`(?:\\[\s\S]|[^`\\])*`?|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?/y
const LITERALS = words('true false null undefined None True False nil NULL TRUE FALSE NaN Infinity')
const C_KEYWORDS = 'if else for while do switch case break continue return throw try catch finally new default goto'
const C_STORAGE = 'class interface enum extends implements static public private protected abstract final const readonly function'

const php: Language = {
  name: 'PHP', comment: '//', comments: /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|#(?!\[)[^\n]*/y,
  strings: /<<<[ \t]*(['"]?)(\w+)\1[\s\S]*?\n[ \t]*\2\b|"(?:\\[\s\S]|[^"\\])*"?|'(?:\\[\s\S]|[^'\\])*'?/y,
  keywords: words(`${C_KEYWORDS} foreach as match yield echo print include include_once require require_once namespace use instanceof insteadof endif endforeach endfor endwhile elseif exit die isset unset empty and or xor clone declare from`),
  storage: words(`${C_STORAGE} fn trait var global`),
  types: words('int string bool float array mixed void iterable callable object self static parent never'),
}
const script: Language = {
  name: 'TypeScript', comment: '//', comments: SLASHES, strings: TICKED,
  keywords: words(`${C_KEYWORDS} import export from as of in typeof instanceof await async yield delete void satisfies keyof is infer with debugger`),
  storage: words(`${C_STORAGE} let var type namespace declare override get set module`),
  types: words('string number boolean any unknown never object symbol bigint'),
}
const LANGUAGES: Record<string, Language> = {
  php, ts: script, js: { ...script, name: 'JavaScript' },
  css: { name: 'CSS', comment: '', comments: SLASHES, strings: LINE_STRINGS, keywords: words('important'), storage: words(''), types: words('') },
  json: { name: 'JSON', comment: '//', comments: SLASHES, strings: LINE_STRINGS, keywords: words(''), storage: words(''), types: words('') },
  py: {
    name: 'Python', comment: '#', comments: HASH, strings: /"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?/y,
    keywords: words('if elif else for while break continue return raise try except finally with as import from pass yield await in is not and or del assert global nonlocal match case'),
    storage: words('def class lambda async'), types: words('int str bool float list dict set tuple bytes object'),
  },
  sh: {
    name: 'Shell', comment: '#', comments: /(?<![\w$'"])#[^\n]*/y, strings: /"(?:\\[\s\S]|[^"\\])*"?|'[^']*'?/y,
    keywords: words('if then else elif fi for while until do done case esac in return exit break continue export local source set'), storage: words('function'), types: words(''),
  },
  yaml: { name: 'YAML', comment: '#', comments: /(?<!\S)#[^\n]*/y, strings: LINE_STRINGS, keywords: words(''), storage: words(''), types: words('') },
  sql: {
    name: 'SQL', comment: '--', comments: /--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/y, strings: /'(?:''|[^'])*'?|"[^"\n]*"?|`[^`\n]*`?/y, isCaseless: true,
    keywords: words('select from where join left right inner outer on group by order having limit offset insert into values update set delete create alter drop table index view as and or not in is null like between union all distinct case when then else end exists primary key foreign references default with'),
    storage: words(''), types: words('int bigint varchar text date datetime timestamp decimal boolean json char'),
  },
  html: { name: 'HTML', comment: '', comments: /<!--[\s\S]*?(?:-->|$)|\{\{--[\s\S]*?(?:--\}\}|$)/y, strings: LINE_STRINGS, keywords: words(''), storage: words(''), types: words('') },
  md: { name: 'Markdown', comment: '', comments: /<!--[\s\S]*?(?:-->|$)/y, strings: /```[\s\S]*?(?:```|$)|`[^`\n]*`/y, keywords: words(''), storage: words(''), types: words('') },
  code: {
    name: 'Code', comment: '//', comments: SLASHES, strings: LINE_STRINGS,
    keywords: words(`${C_KEYWORDS} import package use fn mut match impl trait pub mod guard defer range go select chan let in is as where async await`),
    storage: words(`${C_STORAGE} func var val struct type void fun data object override`), types: words('int string bool float double char byte long short String Int Bool'),
  },
  text: { name: 'Plain text', comment: '', comments: /(?!)/y, strings: /(?!)/y, keywords: words(''), storage: words(''), types: words('') },
}
const BY_EXTENSION: Record<string, string> = {
  php: 'php', ts: 'ts', tsx: 'ts', mts: 'ts', cts: 'ts', js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', css: 'css', scss: 'css', sass: 'css', less: 'css',
  json: 'json', jsonc: 'json', lock: 'json', py: 'py', sh: 'sh', bash: 'sh', zsh: 'sh', yml: 'yaml', yaml: 'yaml', toml: 'yaml', ini: 'yaml', conf: 'yaml',
  sql: 'sql', html: 'html', htm: 'html', xml: 'html', svg: 'html', vue: 'html', md: 'md', markdown: 'md',
  go: 'code', rs: 'code', java: 'code', kt: 'code', swift: 'code', dart: 'code', c: 'code', h: 'code', cpp: 'code', cs: 'code', rb: 'py',
}

export function languageOf(path: string) {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (name.endsWith('.blade.php')) return 'html'
  if (name.startsWith('.env') || name === 'dockerfile' || name === 'makefile' || name.startsWith('.git')) return 'yaml'

  return BY_EXTENSION[name.slice(name.lastIndexOf('.') + 1)] ?? 'text'
}
export const languageName = (path: string) => LANGUAGES[languageOf(path)]!.name
export const commentMark = (path: string) => LANGUAGES[languageOf(path)]!.comment

const SPACE = /\s+/y
const NUMBER = /0[xX][\da-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?/y
const WORD = /[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*/y
const VARIABLE = /\$[A-Za-z_]\w*|\$\{\w+\}/y
const OPERATOR = /\?->|->|=>|::|[+\-*/%=<>!&|^~?]+/y

/** The colored pieces of every line. It reads words and marks, not grammar, so it is quick and close, not exact. */
export function highlight(text: string, key: string): Piece[][] {
  const language = LANGUAGES[key] ?? LANGUAGES.text!
  const lines: Piece[][] = [[]]
  const starts = [0]
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) {
    starts.push(i + 1)
    lines.push([])
  }
  let line = 0
  const add = (from: number, to: number, kind: TokenKind) => {
    while (line + 1 < starts.length && starts[line + 1]! <= from) line++
    let [at, start] = [line, from]
    while (start < to) {
      const end = Math.min(to, at + 1 < starts.length ? starts[at + 1]! - 1 : text.length)
      if (end > start) lines[at]!.push({ from: start - starts[at]!, to: end - starts[at]!, kind })
      start = end + 1
      at++
    }
  }
  if (key === 'text') return lines

  let at = 0
  const take = (what: RegExp) => {
    what.lastIndex = at

    return what.exec(text)?.[0] ?? ''
  }
  const isLineStart = () => /^[ \t]*$/.test(text.slice(text.lastIndexOf('\n', at - 1) + 1, at))
  let before = ''
  let beforeWord = ''
  let isInTag = false
  while (at < text.length) {
    let found = take(SPACE)
    if (found) {
      at += found.length
      continue
    }
    if ((found = take(language.comments))) {
      add(at, at + found.length, 'comment')
      at += found.length
      continue
    }
    if (key === 'html') {
      if ((found = take(/<\/?[A-Za-z][\w:.-]*/y))) {
        const name = found.search(/[A-Za-z]/)
        add(at + name, at + found.length, 'tag')
        isInTag = true
      } else if (isInTag && (found = take(/\/?>/y))) isInTag = false
      else if (isInTag && (found = take(/[@:*#[(]?[A-Za-z_][\w:.\-\])]*/y))) add(at, at + found.length, 'attribute')
      else if (isInTag && (found = take(language.strings))) add(at, at + found.length, 'string')
      else if ((found = take(/@\w+/y))) add(at, at + found.length, 'keyword')
      else if ((found = take(VARIABLE))) add(at, at + found.length, 'variable')
      at += found.length || 1
      continue
    }
    if (key === 'md') {
      if (isLineStart() && (found = take(/#{1,6} [^\n]*/y))) add(at, at + found.length, 'heading')
      else if (isLineStart() && (found = take(/(?:[-*+]|\d+\.) /y))) add(at, at + found.length, 'keyword')
      else if ((found = take(language.strings))) add(at, at + found.length, 'string')
      else if ((found = take(/\[[^\]\n]*\]\([^)\n]*\)/y))) add(at, at + found.length, 'function')
      else if ((found = take(/\*\*[^*\n]+\*\*/y))) add(at, at + found.length, 'number')
      else found = take(/[\w\u0080-\uffff]+/y)
      at += found.length || 1
      continue
    }
    if (key === 'yaml' && isLineStart() && (found = take(/(?:- +)?[\w.$/-]+(?=\s*[:=])|\[[^\]\n]*\]/y))) {
      const name = found.startsWith('- ') ? found.search(/[^- ]/) : 0
      add(at + Math.max(0, name), at + found.length, 'key')
      at += found.length
      continue
    }
    if (key === 'css') {
      if ((found = take(/[@$][\w-]+/y))) add(at, at + found.length, 'keyword')
      else if ((found = take(/--?[\w-]+(?=\s*:)|[\w-]+(?=\s*:\s)/y))) add(at, at + found.length, 'style')
      else if ((found = take(/#[\da-fA-F]{3,8}\b(?=[^{\n]*[;,)])/y)) || (found = take(/-?(?:\d+\.)?\d+(?:[a-z]+|%)?/y))) add(at, at + found.length, 'number')
      else if ((found = take(/[.#&:]+[\w-]+/y))) add(at, at + found.length, 'attribute')
      else if ((found = take(/[\w-]+(?=\()/y))) add(at, at + found.length, 'function')
      if (found) {
        at += found.length
        continue
      }
    }
    if ((found = take(language.strings))) {
      const isKey = key === 'json' && /^\s*:/.test(text.slice(at + found.length, at + found.length + 20))
      add(at, at + found.length, isKey ? 'key' : 'string')
      before = beforeWord = '"'
    } else if ((key === 'php' || key === 'sh') && (found = take(VARIABLE))) {
      add(at, at + found.length, found === '$this' ? 'self' : 'variable')
      before = beforeWord = '$'
    } else if ((found = take(NUMBER))) {
      add(at, at + found.length, 'number')
      before = beforeWord = '0'
    } else if (key === 'php' && (found = take(/<\?(?:php|=)?|\?>/y))) {
      add(at, at + found.length, 'keyword')
    } else if ((found = take(WORD))) {
      const next = /^\s*(.)/.exec(text.slice(at + found.length, at + found.length + 40))?.[1] ?? ''
      const plain = language.isCaseless ? found.toLowerCase() : found
      const isMember = before === '->' || before === '?->' || (key !== 'php' && (before === '.' || before === '?.'))
      const kind: TokenKind | '' = isMember ? (next === '(' ? 'function' : 'property')
        : before === '::' && found !== 'class' ? (next === '(' ? 'function' : 'constant')
        : LITERALS.has(plain) ? 'literal'
        : key === 'ts' || key === 'js' ? (found === 'this' ? 'self' : wordKind(language, plain, beforeWord, next))
        : wordKind(language, plain, beforeWord, next)
      if (kind !== '') add(at, at + found.length, kind)
      before = ''
      beforeWord = plain
    } else if ((found = take(OPERATOR))) {
      if (found !== '->' && found !== '::' && found !== '?->') add(at, at + found.length, 'operator')
      before = beforeWord = found
    } else {
      found = text[at]!
      before = found === '.' && before === '?' ? '?.' : found
      beforeWord = found
    }
    at += found.length
  }

  return lines
}

function wordKind(language: Language, word: string, before: string, next: string): TokenKind | '' {
  if (before === 'function' || before === 'def' || before === 'func' || before === 'fun' || before === 'fn') return 'function'
  if (language.storage.has(word) && next !== ':' && next !== '(') return 'storage'
  if (language.keywords.has(word) && next !== ':') return 'keyword'
  if (language.storage.has(word)) return 'storage'
  if (language.types.has(word)) return 'type'
  if (/^[A-Z][A-Z\d_]+$/.test(word)) return 'constant'
  if (/^[A-Z]/.test(word)) return 'type'
  if (next === '(') return 'function'

  return language.name.endsWith('Script') ? 'variable' : ''
}
