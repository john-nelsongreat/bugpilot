// Fixture corpus for the dynamic-code rule (AN-18 s3). Never imported by the app.
export function runSource(source) {
  window.eval(source) // ruleid: bugpilot/javascript/dynamic-code-execution
  window.eval('1 + 1') // ok: bugpilot/javascript/dynamic-code-execution
  const build = new Function('return ' + source) // ruleid: bugpilot/javascript/dynamic-code-execution
  const fixed = new Function('return 1') // ok: bugpilot/javascript/dynamic-code-execution
  return { build, fixed, source }
}

export function compileFrom(config) {
  window.eval(config.body + ';') // ruleid: bugpilot/javascript/dynamic-code-execution
  new Function(config.body) // ruleid: bugpilot/javascript/dynamic-code-execution
  return config
}
