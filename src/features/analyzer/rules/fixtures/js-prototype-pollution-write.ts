// TypeScript arm of the prototype-write corpus (AN-18 s3). Never imported by the app.
interface Bag {
  [key: string]: Bag
}

export function poison(target: Bag, marker: Bag): Bag {
  target['__proto__'].polluted = marker // ruleid: bugpilot/javascript/prototype-pollution-write
  target['constructor']['prototype'].polluted = marker // ruleid: bugpilot/javascript/prototype-pollution-write
  target.polluted = marker // ok: bugpilot/javascript/prototype-pollution-write
  if (target['__proto__'] === marker) return target // ok: bugpilot/javascript/prototype-pollution-write
  return target
}
