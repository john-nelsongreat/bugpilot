// @vitest-environment node
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { FileRange } from '../types'
import type { SourceLanguage } from '../archive/classify'
import { makeFinding } from '../analysis/finding'
import {
  FINGERPRINT_VERSION,
  fingerprintOf,
  identityPayload,
  normalizeSpanText,
  spanTextForRange,
} from './fingerprint'

/**
 * AN-1 v1 fixture corpus. Every `fingerprint` below was pre-registered by the scratch recipe
 * recorded in `handoff-audit/LOOP-A-P6-20261125/an1-evidence.md` — an implementation of §2's spec
 * written before this module existed — and then hardcoded here. The module is not allowed to
 * grade its own homework: these 64-hex strings are the pinned expectation, and the relational
 * tables under them are the part that says *why* each pair was chosen.
 */
interface CorpusFixture {
  readonly name: string
  readonly edge: string
  readonly ruleId: string
  readonly language: string
  readonly source: string
  readonly range: FileRange
  readonly fingerprint: string
}

const FIXTURES: readonly CorpusFixture[] = [
  { name: 'py-todo', edge: 'real-hit', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: '# TODO: retry the fetch\nraise\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'df8c4bc379a3da7af3128c1dc81bf2b8f2c8a9f8e79b55399dff50f24ffc13c8' },
  { name: 'js-empty-catch', edge: 'real-hit', ruleId: 'bugpilot/generic/empty-catch', language: 'javascript', source: 'function run(input) {\n  try {\n    parse(input)\n  } catch (e) {\n  }\n}\n', range: { startLine: 4, startColumn: 3, endColumn: 16, endLine: 4 }, fingerprint: 'e8a5220cd2d78ce4dc87f894cac3140fd50348c1ef87b154f97fbf89d807c99e' },
  { name: 'go-long-line', edge: 'real-hit', ruleId: 'bugpilot/generic/long-line', language: 'go', source: 'package main\n\nvar table = []string{"alpha", "bravo", "charlie", "delta", "echo", "foxtrot", "golf"}\n', range: { startLine: 3, startColumn: 1, endColumn: 79, endLine: 3 }, fingerprint: '9afc1f5936c0d1172e7739aa2b327e7ea3a06a21b5f13796d2054b9487e143db' },
  { name: 'rs-mixed-indent', edge: 'real-hit', ruleId: 'bugpilot/generic/mixed-indentation', language: 'rust', source: 'fn main() {\n    let a = 1;\n\tlet b = 2;\n}\n', range: { startLine: 2, startColumn: 1, endColumn: 12, endLine: 3 }, fingerprint: '98b3df4b11f6e58c44c333ced4d00802c104ad18b5426a6c1e1a87915c6cb428' },
  { name: 'java-http', edge: 'real-hit', ruleId: 'bugpilot/generic/insecure-http-url', language: 'java', source: 'class A {\n  String url = "http://example.internal/status";\n}\n', range: { startLine: 2, startColumn: 3, endColumn: 48, endLine: 2 }, fingerprint: '4abe52832c682b2b23faa13166274eadfb3af3529b38f091ae1b605524269475' },
  { name: 'php-conflict', edge: 'real-hit', ruleId: 'bugpilot/generic/merge-conflict-markers', language: 'php', source: '<?php\n<<<<<<< HEAD\n$a = 1;\n=======\n$a = 2;\n>>>>>>> feature\n', range: { startLine: 2, endLine: 2 }, fingerprint: '17950ba5d95b11c59d2c5d80fab3ee73f92241c49a12b32e17c26d221e432454' },
  { name: 'ruby-bidi', edge: 'real-hit', ruleId: 'bugpilot/generic/bidi-control-character', language: 'ruby', source: 'name = "\u202egnirts"\nputs name\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'b5415eb0def6ef73785b330a7e57d6d244b5ce0fb84aeb8aff93ab3cc1d3aa95' },
  { name: 'go-zerowidth', edge: 'real-hit', ruleId: 'bugpilot/generic/zero-width-character', language: 'go', source: 'var total = 10\u200b\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'cb1809e05da88ab1a936a3be0af487cf7ab881242046db62c90f2033316769cd' },
  { name: 'ts-aws', edge: 'real-hit', ruleId: 'bugpilot/secret/aws-access-key', language: 'typescript', source: 'const KEY = "AKIAIOSFODNN7EXAMPLE"\nexport { KEY }\n', range: { startLine: 1, startColumn: 13, endColumn: 34, endLine: 1 }, fingerprint: 'd1a990d4be6e3c646b4a1cf9676099bfd24eb91b4c5bff8b843619ed5a0c170d' },
  { name: 'json-syntax', edge: 'real-hit', ruleId: 'bugpilot/syntax/json', language: 'json', source: '{"a": 1,}\n', range: { startLine: 1, endLine: 1 }, fingerprint: '8092937f159e994d70f5125f56c010d266a5c4bedf8185569159cb1267162bdc' },
  { name: 'sh-todo', edge: 'real-hit', ruleId: 'bugpilot/generic/todo-marker', language: 'shell', source: '# TODO: drop the -f once the migration is done\nrm -f /tmp/x\n', range: { startLine: 1, endLine: 1 }, fingerprint: '0dca2dac27a8f8f8aa566fa865010bc828dccb20f9d9a0a7dbc82a4716bdf4b4' },
  { name: 'sql-todo', edge: 'real-hit', ruleId: 'bugpilot/generic/todo-marker', language: 'sql', source: '-- TODO: index created_at before the next partition\nSELECT 1;\n', range: { startLine: 1, endLine: 1 }, fingerprint: '7f59b0001c0800387c6c9d5185ea4ee755737e7da62c78f29f5b58c808d561db' },
  { name: 'norm-base', edge: 'normalization', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = 1  # TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: '8b03170b6d8a5526356952a6c23c6b8e3b1e7ed897a7d115285a923969ce77fb' },
  { name: 'norm-tabs', edge: 'normalization', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: '\t\tx = 1\t# TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: '8b03170b6d8a5526356952a6c23c6b8e3b1e7ed897a7d115285a923969ce77fb' },
  { name: 'norm-crlf', edge: 'normalization', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = 1  # TODO: split\r\n', range: { startLine: 1, endLine: 1 }, fingerprint: '8b03170b6d8a5526356952a6c23c6b8e3b1e7ed897a7d115285a923969ce77fb' },
  { name: 'norm-trailing', edge: 'normalization', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = 1  # TODO: split   \n', range: { startLine: 1, endLine: 1 }, fingerprint: '8b03170b6d8a5526356952a6c23c6b8e3b1e7ed897a7d115285a923969ce77fb' },
  { name: 'norm-blank-before', edge: 'normalization', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: '\n\nx = 1  # TODO: split\n', range: { startLine: 3, endLine: 3 }, fingerprint: '8b03170b6d8a5526356952a6c23c6b8e3b1e7ed897a7d115285a923969ce77fb' },
  { name: 'norm-inner-blank', edge: 'normalization', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = 1\n\n# TODO: split\n', range: { startLine: 1, endLine: 3 }, fingerprint: '8b03170b6d8a5526356952a6c23c6b8e3b1e7ed897a7d115285a923969ce77fb' },
  { name: 'norm-inner-blank2', edge: 'normalization', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = 1\n\n\n\n# TODO: split\n', range: { startLine: 1, endLine: 5 }, fingerprint: '8b03170b6d8a5526356952a6c23c6b8e3b1e7ed897a7d115285a923969ce77fb' },
  { name: 'norm-nbsp', edge: 'normalization', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = 1 \u00a0# TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: '8b03170b6d8a5526356952a6c23c6b8e3b1e7ed897a7d115285a923969ce77fb' },
  { name: 'comment-outside-span', edge: 'normalization', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: '# a comment nobody needs\nx = 1  # TODO: split\n', range: { startLine: 2, endLine: 2 }, fingerprint: '8b03170b6d8a5526356952a6c23c6b8e3b1e7ed897a7d115285a923969ce77fb' },
  { name: 'comment-inside-span', edge: 'non-survival', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = 1\n# note\n# TODO: split\n', range: { startLine: 1, endLine: 3 }, fingerprint: 'd08b59495b0f2d75629516b3f3a5c4f1f08639dd900abe8c26023d2bfd3ae6d3' },
  { name: 'nfd-form', edge: 'non-survival', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 're\u0301sume\u0301 = 1  # TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: '565ee0b76ae9ae84cff2ba290d5c12b0224504395a505b67a64532acac8d1b57' },
  { name: 'nfc-form', edge: 'non-survival', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'r\u00e9sum\u00e9 = 1  # TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'da60b8d09ac582a4c8f2ef56ba0a2be604eddb9c5defe8a35642910a73e16713' },
  { name: 'same-span-rule-a', edge: 'identity-fields', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = 1  # TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: '8b03170b6d8a5526356952a6c23c6b8e3b1e7ed897a7d115285a923969ce77fb' },
  { name: 'same-span-rule-b', edge: 'identity-fields', ruleId: 'bugpilot/generic/empty-catch', language: 'python', source: 'x = 1  # TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'a08dc1e963984aa90460e51a82417e2a48b7cb83bb45bd614f6aa75c3d1cf46c' },
  { name: 'same-span-rule-c', edge: 'identity-fields', ruleId: 'bugpilot/generic/insecure-http-url', language: 'python', source: 'x = 1  # TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: '332f5b6ad8c5b59e5573c4bc2402237af14c1ef8ac9c863e8019d773dc58ab3e' },
  { name: 'same-span-rule-d', edge: 'identity-fields', ruleId: 'bugpilot/secret/jwt', language: 'python', source: 'x = 1  # TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: '516dd14ea391bd6d8786a25d253935ee029a1fdc16baf41578971f240d7a3b3e' },
  { name: 'same-span-lang-js', edge: 'identity-fields', ruleId: 'bugpilot/generic/todo-marker', language: 'javascript', source: 'x = 1  # TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'f9abdacc7ae4c0c550cd667165e07e40719c5887548e2034f982a542a4e355b5' },
  { name: 'same-span-lang-unknown', edge: 'identity-fields', ruleId: 'bugpilot/generic/todo-marker', language: 'unknown', source: 'x = 1  # TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: '8ec574a89897db3d5be394fac01cbd5d10df9355ab4a9307b02fbb20b7243da5' },
  { name: 'same-span-lang-text', edge: 'identity-fields', ruleId: 'bugpilot/generic/todo-marker', language: 'text', source: 'x = 1  # TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'b0b84b3b300f03655ed7d901c7e1ade98fd1cdd45cf5d1c9f64049165866feab' },
  { name: 'shift-ab-c-d', edge: 'join-discipline', ruleId: 'ab', language: 'c', source: 'd\n', range: { startLine: 1, endLine: 1 }, fingerprint: '277189461a4bab3093f20128a9e66da8a36408528010f69a20bff30e8864f5ba' },
  { name: 'shift-a-bc-d', edge: 'join-discipline', ruleId: 'a', language: 'bc', source: 'd\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'c14dd9f38693322c620a1dbd1cfa33ccaac307d28b31cc0104c3b0b5eaab405b' },
  { name: 'shift-a-b-cd', edge: 'join-discipline', ruleId: 'a', language: 'b', source: 'cd\n', range: { startLine: 1, endLine: 1 }, fingerprint: '93d6958976ceb703a36ac2049037bff97a4bf60964987401d426f2dd653c4270' },
  { name: 'sep-domain-echo', edge: 'join-discipline', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = "bugpilot/fingerprint/v1|7:private"\n', range: { startLine: 1, endLine: 1 }, fingerprint: '92148633ed2ed86eb44ce9bc18f02f7758dc01df4ea9caf72269c182836ee465' },
  { name: 'sep-pipe-colon', edge: 'join-discipline', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'value = "a|1:b|2:cd"\n', range: { startLine: 1, endLine: 1 }, fingerprint: '855c5915225a7da10473d6e244e01e2eda01df86860e0df4c00ee0ada75dde21' },
  { name: 'sep-ruleid-pipe', edge: 'join-discipline', ruleId: 'a|6:python|1:b', language: 'python', source: 'cd\n', range: { startLine: 1, endLine: 1 }, fingerprint: '675e1ebff4998939cd042cbe572812ac189413ff1a5825a4de179c8e0017675f' },
  { name: 'sep-nul-span', edge: 'join-discipline', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = "a\u0000b"\n', range: { startLine: 1, endLine: 1 }, fingerprint: '5931f277ea21460630ecd1c0ae61727d3ea3455054a6dab06d50542be4caf823' },
  { name: 'sep-nul-ruleid', edge: 'join-discipline', ruleId: 'bugpilot/generic/todo-marker\u0000', language: 'python', source: 'x = "ab"\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'a11e1a0ded7677431842160c79f6489a11cdb9fadc54fe447735158bc1159a49' },
  { name: 'sep-empty-everything', edge: 'join-discipline', ruleId: '', language: '', source: '\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'b458fcde5ab8a7b54190bff4865ba93aaf88300de237670980df0344a19ed960' },
  { name: 'moved-from', edge: 'path-excluded', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: '# TODO: retry the fetch\nraise\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'df8c4bc379a3da7af3128c1dc81bf2b8f2c8a9f8e79b55399dff50f24ffc13c8' },
  { name: 'moved-to', edge: 'path-excluded', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: '# TODO: retry the fetch\nraise\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'df8c4bc379a3da7af3128c1dc81bf2b8f2c8a9f8e79b55399dff50f24ffc13c8' },
  { name: 'rename-outside-span-before', edge: 'span-scoped', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'apiKey = "k"\nx = 1  # TODO: split\n', range: { startLine: 2, endLine: 2 }, fingerprint: '8b03170b6d8a5526356952a6c23c6b8e3b1e7ed897a7d115285a923969ce77fb' },
  { name: 'rename-outside-span-after', edge: 'span-scoped', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'secretKey = "k"\nx = 1  # TODO: split\n', range: { startLine: 2, endLine: 2 }, fingerprint: '8b03170b6d8a5526356952a6c23c6b8e3b1e7ed897a7d115285a923969ce77fb' },
  { name: 'value-inside-span', edge: 'span-scoped', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = 2  # TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'b2fbe6aa49fc3dbc8076633d3a0c9527aff4a573ff5aacdecb816f44ebb76a7f' },
  { name: 'rename-inside-span', edge: 'span-scoped', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'y = 1  # TODO: split\n', range: { startLine: 1, endLine: 1 }, fingerprint: 'b9cc072e3e331dd0f80b9be51e7bad32f712fdcbbbc46fe73ec15b656f20cde0' },
  { name: 'span-empty', edge: 'degenerate', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = 1\n', range: { startLine: 1, startColumn: 2, endColumn: 2, endLine: 1 }, fingerprint: '5a0141431d0361a2a4649af018581f391d6cf9871a0e66a72332646a1fbecec5' },
  { name: 'span-whitespace-only', edge: 'degenerate', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: '   \t \n', range: { startLine: 1, endLine: 1 }, fingerprint: '5a0141431d0361a2a4649af018581f391d6cf9871a0e66a72332646a1fbecec5' },
  { name: 'span-surrogate', edge: 'degenerate', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = "\ud800"\n', range: { startLine: 1, endLine: 1 }, fingerprint: '943eef6db7938129d46ba557a370b1f56b0db6470cf1e90076b431345b8a00c7' },
  { name: 'span-emoji', edge: 'degenerate', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = "\ud83d\ude00"\n', range: { startLine: 1, endLine: 1 }, fingerprint: '20647391b22bc7536b01f4eccaa7404095014adbf9a2c518e48a17de11af9135' },
  { name: 'span-long-2000', edge: 'degenerate', ruleId: 'bugpilot/generic/long-line', language: 'python', source: 'data = "' + 'a'.repeat(2000) + '"\n', range: { startLine: 1, endLine: 1 }, fingerprint: '2549fd68b52431668720a6b43346f20fb63fd1a8dc58991b918010bf90cbc5fe' },
  { name: 'range-past-eof', edge: 'degenerate', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = 1\n', range: { startLine: 9, endLine: 9 }, fingerprint: '5a0141431d0361a2a4649af018581f391d6cf9871a0e66a72332646a1fbecec5' },
  { name: 'range-reversed', edge: 'degenerate', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'a = 1\nb = 2\n', range: { startLine: 2, endLine: 1 }, fingerprint: '3574d3d7989d3659715d570a798f3b7e1eb82a8c7965f2aff1967b11f668aa69' },
  { name: 'span-column-past-line', edge: 'degenerate', ruleId: 'bugpilot/generic/todo-marker', language: 'python', source: 'x = 1\n', range: { startLine: 1, startColumn: 40, endColumn: 90, endLine: 1 }, fingerprint: '5a0141431d0361a2a4649af018581f391d6cf9871a0e66a72332646a1fbecec5' },
]

/** Pairs that must share one fingerprint, each row naming the edge it guards. */
const SAME: readonly (readonly [string, string, string])[] = [
  ['norm-base', 'norm-tabs', 'tabs instead of spaces inside the span'],
  ['norm-base', 'norm-crlf', 'CRLF line ending inside the span'],
  ['norm-base', 'norm-trailing', 'trailing spaces after the span'],
  ['norm-base', 'norm-blank-before', 'blank lines above the span'],
  ['norm-base', 'norm-inner-blank', 'one blank line inside a multi-line span'],
  ['norm-base', 'norm-inner-blank2', 'three blank lines inside a multi-line span'],
  ['norm-base', 'norm-nbsp', 'a non-breaking space instead of two spaces'],
  ['norm-base', 'comment-outside-span', 'a comment line added outside the span'],
  ['norm-base', 'same-span-rule-a', 'the same triple reached by two fixture names'],
  ['py-todo', 'moved-from', 'the same hit under two fixture names'],
  ['moved-from', 'moved-to', 'identity survives a file move: the path is not hashed'],
  ['rename-outside-span-before', 'rename-outside-span-after', 'a variable renamed outside the span'],
  ['span-empty', 'span-whitespace-only', 'whitespace-only text normalizes to the empty span'],
  ['span-empty', 'span-column-past-line', 'a range past the line end extracts the empty span'],
  ['span-empty', 'range-past-eof', 'a range past the last line clamps to the empty span'],
]

/** Pairs that must differ, including the documented non-survival of v1. */
const DIFFERENT: readonly (readonly [string, string, string])[] = [
  ['norm-base', 'value-inside-span', 'a value changed inside the span'],
  ['norm-base', 'rename-inside-span', 'an identifier renamed inside the span'],
  ['norm-base', 'comment-inside-span', 'a comment added inside the span is text, not whitespace'],
  ['nfd-form', 'nfc-form', 'v1 does not apply Unicode normalisation'],
  ['same-span-rule-a', 'same-span-rule-b', 'identical text under a different ruleId'],
  ['same-span-rule-a', 'same-span-rule-c', 'identical text under a third ruleId'],
  ['same-span-rule-a', 'same-span-lang-js', 'identical text under a different language'],
  ['same-span-rule-a', 'same-span-lang-unknown', 'identical text as the unknown fallback'],
  ['same-span-rule-a', 'same-span-lang-text', 'identical text as plain text'],
  ['shift-ab-c-d', 'shift-a-bc-d', 'a field boundary moved one character left'],
  ['shift-a-bc-d', 'shift-a-b-cd', 'the same bare concatenation, boundary moved again'],
  ['sep-domain-echo', 'norm-base', 'a span that quotes the domain marker itself'],
  ['sep-nul-span', 'sep-nul-ruleid', 'a NUL in the span is not a NUL in the rule id'],
  ['py-todo', 'sh-todo', 'the same rule text under two languages'],
  ['py-todo', 'sql-todo', 'a different rule and language for the same edge class'],
  ['range-past-eof', 'range-reversed', 'two different clamp outcomes, not one missing span'],
]

function fixtureOf(name: string): CorpusFixture {
  const found = FIXTURES.find((item) => item.name === name)
  expect(found, `fixture ${name} is missing from the corpus`).toBeDefined()
  return found as CorpusFixture
}

function fingerprintOfFixture(item: CorpusFixture): string {
  return fingerprintOf({
    ruleId: item.ruleId,
    language: item.language,
    spanText: spanTextForRange(item.source, item.range),
  })
}

const MANDATED_EDGES = [
  'real-hit',
  'normalization',
  'non-survival',
  'identity-fields',
  'join-discipline',
  'path-excluded',
  'span-scoped',
  'degenerate',
] as const

describe('the AN-1 fingerprint v1 corpus', () => {
  const edgeCensus = new Map<string, number>()
  for (const item of FIXTURES) edgeCensus.set(item.edge, (edgeCensus.get(item.edge) ?? 0) + 1)
  const edgeLine = [...edgeCensus.entries()].map(([edge, count]) => `${edge}=${count}`).join(' ')

  console.log(`fingerprint corpus: ${FIXTURES.length} fixtures over ${edgeCensus.size} edge classes — ${edgeLine}`)

  for (const item of FIXTURES) {
    it(`pins the pre-registered fingerprint of ${item.name}`, () => {
      expect(fingerprintOfFixture(item), `${item.name} (${item.edge})`).toBe(item.fingerprint)
    })
  }

  it('carries a fixture for every mandated edge class and meets the corpus floor', () => {
    const missing = MANDATED_EDGES.filter((edge) => !edgeCensus.has(edge))
    expect(missing, `edge classes with no fixture: ${missing.join(', ') || 'none'}`).toEqual([])
    expect(FIXTURES.length, 'AN-1 acceptance requires at least 40 committed fixtures').toBeGreaterThanOrEqual(40)
  })

  it('recomputes identically on three passes over the whole corpus', () => {
    const first = FIXTURES.map(fingerprintOfFixture)
    const second = FIXTURES.map(fingerprintOfFixture)
    const third = FIXTURES.map(fingerprintOfFixture)
    expect(second, 'pass 2 disagreed with pass 1').toEqual(first)
    expect(third, 'pass 3 disagreed with pass 1').toEqual(first)
    expect(new Set(first).size, 'distinct fingerprints in the corpus').toBeGreaterThan(1)
  })

  for (const [left, right, why] of SAME) {
    it(`holds ${left} and ${right} to be the same finding: ${why}`, () => {
      expect(fingerprintOfFixture(fixtureOf(left)), `${left} vs ${right} (${why})`).toBe(
        fingerprintOfFixture(fixtureOf(right)),
      )
    })
  }

  for (const [left, right, why] of DIFFERENT) {
    it(`separates ${left} from ${right}: ${why}`, () => {
      expect(fingerprintOfFixture(fixtureOf(left)), `${left} vs ${right} (${why})`).not.toBe(
        fingerprintOfFixture(fixtureOf(right)),
      )
    })
  }

  it('is injective over the corpus: distinct identity triples never share a fingerprint', () => {
    const triples = new Map<string, Set<string>>()
    for (const item of FIXTURES) {
      const span = normalizeSpanText(spanTextForRange(item.source, item.range))
      const triple = identityPayload({ ruleId: item.ruleId, language: item.language, spanText: span })
      const key = fingerprintOf({ ruleId: item.ruleId, language: item.language, spanText: span })
      const seen = triples.get(key) ?? new Set<string>()
      seen.add(triple)
      triples.set(key, seen)
    }
    const collided = [...triples.entries()].filter(([, values]) => values.size > 1)
    const distinctTriples = new Set(FIXTURES.map((item) =>
      identityPayload({
        ruleId: item.ruleId,
        language: item.language,
        spanText: normalizeSpanText(spanTextForRange(item.source, item.range)),
      }),
    )).size
    console.log(
      `fingerprint corpus: fixtures=${FIXTURES.length} distinct-triples=${distinctTriples} ` +
        `distinct-fingerprints=${triples.size} collisions=${collided.length}`,
    )
    expect(collided, `fingerprints shared by more than one triple: ${collided.length}`).toEqual([])
    expect(triples.size, 'one fingerprint per distinct triple').toBe(distinctTriples)
  })

  const NBSP = String.fromCharCode(0x00a0)
  const NUL = String.fromCharCode(0x0000)

  it('agrees with node:crypto over the payload it documents', () => {
    // Calibrate the oracle first: these are the published FIPS 180-4 digests, so the agreement
    // below cannot be two copies of the same mistake.
    expect(createHash('sha256').update('', 'utf8').digest('hex')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    )
    expect(createHash('sha256').update('abc', 'utf8').digest('hex')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    for (const item of FIXTURES) {
      const payload = identityPayload({
        ruleId: item.ruleId,
        language: item.language,
        spanText: spanTextForRange(item.source, item.range),
      })
      expect(createHash('sha256').update(payload, 'utf8').digest('hex'), `${item.name} payload`).toBe(item.fingerprint)
    }
  })

  it('names the version and every field width inside the hashed payload', () => {
    expect(FINGERPRINT_VERSION).toBe(1)
    expect(identityPayload({ ruleId: 'r', language: 'python', spanText: 'a  b' })).toBe(
      'bugpilot/fingerprint/v1|1:r|6:python|3:a b',
    )
    expect(identityPayload({ ruleId: 'r', language: 'python', spanText: '1:x|2:yy' })).toBe(
      'bugpilot/fingerprint/v1|1:r|6:python|8:1:x|2:yy',
    )
    expect(identityPayload({ ruleId: 'a', language: 'b', spanText: 'cd' })).not.toBe(
      identityPayload({ ruleId: 'ab', language: 'c', spanText: 'd' }),
    )
  })

  it('normalizes whitespace runs and nothing else', () => {
    expect(normalizeSpanText('\t\tx = 1\r\n  # note  \n')).toBe('x = 1 # note')
    expect(normalizeSpanText(`x = 1${NBSP}# note`)).toBe('x = 1 # note')
    expect(normalizeSpanText('A a')).toBe('A a')
    expect(normalizeSpanText(`a${NUL}b`), 'a NUL byte is not whitespace and must survive').toBe(`a${NUL}b`)
    expect(normalizeSpanText('')).toBe('')
    expect(normalizeSpanText('   ')).toBe('')
  })

  it('extracts a span the range cannot escape from', () => {
    expect(spanTextForRange('a = 1\nb = 2\n', { startLine: 2, endLine: 2 })).toBe('b = 2')
    expect(spanTextForRange('a = 1\nb = 2\n', { startLine: 2, startColumn: 1, endLine: 1, endColumn: 1 }), 'a reversed range clamps to its first line, and an exclusive end column of 1 then covers nothing').toBe('')
    expect(spanTextForRange('a = 1\nb = 2\n', { startLine: 2, startColumn: 1, endLine: 1 })).toBe('b = 2')
    expect(spanTextForRange('a = 1\n', { startLine: 9, endLine: 9 })).toBe('')
    expect(spanTextForRange('a = 1\n', { startLine: 1, startColumn: 40, endLine: 1, endColumn: 90 })).toBe('')
    expect(spanTextForRange('one\ntwo\nthree\n', { startLine: 1, startColumn: 2, endLine: 3, endColumn: 4 })).toBe(
      'ne\ntwo\nthr',
    )
    expect(spanTextForRange('', { startLine: 1, endLine: 1 })).toBe('')
  })

  it('imports no Node builtin, because the analyzer layer ships to the browser bundle', () => {
    const matcher = /from ['"]node:/
    const source = readFileSync(new URL('./fingerprint.ts', import.meta.url), 'utf8')
    const control = readFileSync(new URL('../cli/nodeAssets.ts', import.meta.url), 'utf8')
    expect(matcher.test(control), 'the matcher cannot see a node: import at all, so a 0 below proves nothing').toBe(true)
    expect(matcher.test(source), 'a node: import in the emit path breaks `npm run build` for the browser bundle').toBe(false)
  })
})

/**
 * The wiring: the emit path has to carry the digest, and it must not carry the file. `id` is kept
 * as it was so a report that references findings by id does not churn with this change.
 */
describe('the analyzer emits the fingerprint with the finding', () => {
  const WIRING_SOURCE = 'x = 1  # TODO: split\ny = 2\n'
  const wiringInput = {
    ruleId: 'bugpilot/generic/todo-marker',
    analyzer: 'bugpilot-rules' as const,
    tier: 'pattern' as const,
    severity: 'Medium' as const,
    confidence: { level: 'high' as const, reason: 'The fixture text leaves the marker no ambiguity about.' },
    file: 'src/a.py',
    range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 22 },
    evidence: [],
    message: 'A TODO marker is left in the source.',
    explanation: 'TODO markers that ship are unfinished work with no owner.',
    fix: null,
    verificationSteps: [],
    limitations: [],
    language: 'python' as const,
    sourceText: WIRING_SOURCE,
  }

  it('emits the fingerprint of the reported span with the finding', () => {
    const finding = makeFinding(wiringInput)
    expect(finding.fingerprint).toBe(
      fingerprintOf({
        ruleId: wiringInput.ruleId,
        language: wiringInput.language,
        spanText: spanTextForRange(wiringInput.sourceText, wiringInput.range),
      }),
    )
  })

  it('keeps the fingerprint across a rename and a line shift, where the id moves both times', () => {
    const before = makeFinding(wiringInput)
    const renamed = makeFinding({ ...wiringInput, file: 'src/moved/deeper/a.py' })
    const shifted = makeFinding({
      ...wiringInput,
      sourceText: 'x = 1  # TODO: split\ny = 2\nx = 1  # TODO: split\n',
      range: { startLine: 3, startColumn: 1, endLine: 3, endColumn: 22 },
    })
    expect(renamed.fingerprint, 'the path is not in the identity, so a move keeps it').toBe(before.fingerprint)
    expect(shifted.fingerprint, 'the line number is not in the identity, so the same span text elsewhere keeps it').toBe(before.fingerprint)
    expect(renamed.id, 'the id is path dependent, which is the whole reason v1 exists').not.toBe(before.id)
    expect(shifted.id, 'the id is line dependent, which is the whole reason v1 exists').not.toBe(before.id)
  })

  it('does not store the analysed source text on the finding', () => {
    const finding = makeFinding(wiringInput) as unknown as Record<string, unknown>
    expect(Object.keys(finding), 'sourceText is an input, never a stored field').not.toContain('sourceText')
    expect(Object.keys(finding)).not.toContain('language')
    expect(JSON.stringify(finding), 'a report must not start carrying file bodies').not.toContain('y = 2')
    expect(finding.fingerprint, 'a 64-hex digest is not the text it was hashed from').not.toBe(WIRING_SOURCE)
  })

  it('recomputes the pinned corpus digest through the emit path', () => {
    for (const item of FIXTURES) {
      const finding = makeFinding({
        ...wiringInput,
        ruleId: item.ruleId,
        file: `${item.name}.txt`,
        range: item.range,
        // The corpus probes field shapes the typed emit path cannot produce (an empty rule id, an
        // empty language), so the fixture's string is asserted back into the union here.
        language: item.language as SourceLanguage,
        sourceText: item.source,
      })
      expect(finding.fingerprint, `${item.name} through makeFinding`).toBe(item.fingerprint)
    }
  })

  it('is stable for the same input and differs when the span text differs', () => {
    expect(makeFinding(wiringInput).fingerprint).toBe(makeFinding(wiringInput).fingerprint)
    const edited = makeFinding({ ...wiringInput, sourceText: 'x = 9  # TODO: split\ny = 2\n' })
    expect(edited.fingerprint).not.toBe(makeFinding(wiringInput).fingerprint)
  })
})
