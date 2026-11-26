// AN-3: the six widened spellings in a second syntax (JavaScript), the other language P-02b
// measured. The Python half is `secret-token-words.py`; the AN-14 harness runs both files, so the
// vocabulary and the two label-shape suppressions are pinned in CI, not only in the census.
const token = "Zx9Qm2Lp7Rt4Vb8Nc3Kq9Rw2"  // ruleid: bugpilot/secret/credential-assignment
const TOKEN = "Zx9Qm2Lp7Rt4Vb8Nc3Kq9Tw7"  // ruleid: bugpilot/secret/credential-assignment
const Token = "Zx9Qm2Lp7Rt4Vb8Nc3Kq9Vb4"  // ruleid: bugpilot/secret/credential-assignment
const bearer = "Zx9Qm2Lp7Rt4Vb8Nc3Kq9Rw2"  // ruleid: bugpilot/secret/credential-assignment
const bearer_token = "Zx9Qm2Lp7Rt4Vb8Nc3Kq9Rw2"  // ruleid: bugpilot/secret/credential-assignment
const private_key = "Zx9Qm2Lp7Rt4Vb8Nc3Kq9Rw2"  // ruleid: bugpilot/secret/credential-assignment
const token_count = "Zx9Qm2Lp7Rt4Vb8Nc3Kq9Rw2"  // ok: bugpilot/secret/credential-assignment
const bearer_limit = "Zx9Qm2Lp7Rt4Vb8Nc3Kq9Rw2"  // ok: bugpilot/secret/credential-assignment
export { token, TOKEN, Token, bearer, bearer_token, private_key, token_count, bearer_limit }
