// Fixture corpus for the prototype-write rule (AN-18 s3). Never imported by the app.
export function mergeInto(target, marker) {
  target['__proto__'].polluted = marker // ruleid: bugpilot/javascript/prototype-pollution-write
  target['constructor']['prototype'].polluted = marker // ruleid: bugpilot/javascript/prototype-pollution-write
  target.polluted = marker // ok: bugpilot/javascript/prototype-pollution-write
  if (target['__proto__'] === marker) return target // ok: bugpilot/javascript/prototype-pollution-write
  return target
}

export function mergeDotted(host, marker) {
  host.__proto__.polluted = marker // ruleid: bugpilot/javascript/prototype-pollution-write
  host.constructor.prototype.polluted = marker // ruleid: bugpilot/javascript/prototype-pollution-write
  host.prototype = marker // ok: bugpilot/javascript/prototype-pollution-write
  return host
}
