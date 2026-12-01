// Fixture corpus for the weak-random rule (AN-18 s3). Never imported by the app.
export function makeToken() {
  const token = Math.random().toString(36) // ruleid: bugpilot/javascript/weak-random-for-secret
  return token
}

export function makeRecordId() {
  const id = Math.random().toString(36) // ok: bugpilot/javascript/weak-random-for-secret
  return id
}

export function stamp(holder) {
  holder.nonce = Math.random() // ruleid: bugpilot/javascript/weak-random-for-secret
  holder.apiKey = Math.random() // ruleid: bugpilot/javascript/weak-random-for-secret
  holder.reset_code = Math.random() // ruleid: bugpilot/javascript/weak-random-for-secret
  holder.label = Math.random() // ok: bugpilot/javascript/weak-random-for-secret
  return holder
}
