# AN-3 B-set: names that read as credentials but are labels, limits or locations.
# Every line here is annotated `ok`, so the harness treats any finding on it as a false positive.
# The literals are high-entropy on purpose: only the identifier gate can keep these quiet.
token_count = "Zx9Qm2Lp7Rt4Vb8Nc3"  # ok: bugpilot/secret/credential-assignment
token_limit = "Zx9Qm2Lp7Rt4Vb8Nc3"  # ok: bugpilot/secret/credential-assignment
count_tokens = "Zx9Qm2Lp7Rt4Vb8Nc3"  # ok: bugpilot/secret/credential-assignment
tokens_remaining = "Zx9Qm2Lp7Rt4Vb8Nc3"  # ok: bugpilot/secret/credential-assignment
bearer_token_count = "Zx9Qm2Lp7Rt4Vb8Nc3"  # ok: bugpilot/secret/credential-assignment
pagination_token_label = "Zx9Qm2Lp7Rt4Vb8Nc3"  # ok: bugpilot/secret/credential-assignment
token_field = "Zx9Qm2Lp7Rt4Vb8Nc3"  # ok: bugpilot/secret/credential-assignment
private_key_path = "/etc/ssl/keys/signing.pem"  # ok: bugpilot/secret/credential-assignment
api_token_example = "your-token-here"  # ok: bugpilot/secret/credential-assignment
note = "The bearer token is refreshed by the SDK before every call."  # ok: bugpilot/secret/credential-assignment
