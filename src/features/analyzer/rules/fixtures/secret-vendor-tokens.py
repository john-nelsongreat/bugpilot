ACCESS_KEY_ID = "AKIA7QK4ZR6TVBPJM2XN"  # ruleid: bugpilot/secret/aws-access-key
GITHUB_API_KEY = "ghp_9Kd7Zr2Tq4Xm8Vb3Nc6Ls1Jh5Fd0Wg2Pa4Rt"  # ruleid: bugpilot/secret/github-token, bugpilot/secret/credential-assignment
SLACK_BOT_REF = "xoxb-8Kd7Zr2Tq4Xm8Vb3Nc6Ls"  # ruleid: bugpilot/secret/slack-token
STRIPE_REF = "sk_live_8Kd7Zr2Tq4Xm8Vb3Nc6Ls1Jh5F"  # ruleid: bugpilot/secret/stripe-live-key
aws_id = os.environ["AWS_BROKER_REF"]  # ok: bugpilot/secret/aws-access-key
github_ref = lookup_github_ref()  # ok: bugpilot/secret/github-token
slack_ref = os.environ["SLACK_BOT_REF"]  # ok: bugpilot/secret/slack-token
stripe_ref = read_publishable_ref()  # ok: bugpilot/secret/stripe-live-key
