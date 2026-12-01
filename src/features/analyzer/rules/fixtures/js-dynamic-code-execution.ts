// TypeScript arm of the dynamic-code corpus (AN-18 s3). Never imported by the app.
export function runSource(source: string): unknown {
  window.eval(source) // ruleid: bugpilot/javascript/dynamic-code-execution
  window.eval('1 + 1') // ok: bugpilot/javascript/dynamic-code-execution
  const build = new Function('return ' + source) // ruleid: bugpilot/javascript/dynamic-code-execution
  const fixed = new Function('return 1') // ok: bugpilot/javascript/dynamic-code-execution
  return { build, fixed, source }
}
