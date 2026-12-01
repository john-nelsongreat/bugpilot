// TypeScript arm of the weak-random corpus (AN-18 s3). Never imported by the app.
interface Holder {
  nonce: number
  label: number
}

export function makeToken(): string {
  const token = Math.random().toString(36) // ruleid: bugpilot/javascript/weak-random-for-secret
  return token
}

export function makeRecordId(): string {
  const id = Math.random().toString(36) // ok: bugpilot/javascript/weak-random-for-secret
  return id
}

export function stamp(holder: Holder): Holder {
  holder.nonce = Math.random() // ruleid: bugpilot/javascript/weak-random-for-secret
  holder.label = Math.random() // ok: bugpilot/javascript/weak-random-for-secret
  return holder
}
