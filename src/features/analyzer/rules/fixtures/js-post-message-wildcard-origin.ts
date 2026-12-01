// TypeScript arm of the postMessage origin corpus (AN-18 s3). Never imported by the app.
interface PostTarget {
  postMessage(message: unknown, targetOrigin?: string): void
}

export function broadcast(target: PostTarget, payload: unknown, origin: string): void {
  target.postMessage(payload, '*') // ruleid: bugpilot/javascript/post-message-wildcard-origin
  target.postMessage(payload, 'https://app.example') // ok: bugpilot/javascript/post-message-wildcard-origin
  target.postMessage({ payload, targetOrigin: '*' }) // ruleid: bugpilot/javascript/post-message-wildcard-origin
  target.postMessage({ payload, targetOrigin: origin }) // ok: bugpilot/javascript/post-message-wildcard-origin
}
