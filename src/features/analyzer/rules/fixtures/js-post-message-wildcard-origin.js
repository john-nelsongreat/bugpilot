// Fixture corpus for the postMessage origin rule (AN-18 s3). Never imported by the app.
export function broadcast(target, payload, origin) {
  target.postMessage(payload, '*') // ruleid: bugpilot/javascript/post-message-wildcard-origin
  target.postMessage(payload, 'https://app.example') // ok: bugpilot/javascript/post-message-wildcard-origin
  target.postMessage(payload, origin) // ok: bugpilot/javascript/post-message-wildcard-origin
  return target
}

export function broadcastOptions(target, payload, origin) {
  target.postMessage({ payload, targetOrigin: '*' }) // ruleid: bugpilot/javascript/post-message-wildcard-origin
  target.postMessage({ payload, targetOrigin: 'https://app.example' }) // ok: bugpilot/javascript/post-message-wildcard-origin
  target.postMessage({ payload, targetOrigin: origin }) // ok: bugpilot/javascript/post-message-wildcard-origin
  return target
}
