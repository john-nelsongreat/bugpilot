# BugPilot rule fixture: bugpilot/generic/python-bare-except
# Positive: a bare `except:` whose only body is a comment.
# Negative: a typed handler, and a bare handler whose body has a statement.

def persist(raw):
    try:
        store(raw)
    except:  # ruleid: bugpilot/generic/python-bare-except
        # The retry loop further up owns recovery; nothing to do here.
        # This comment is the whole body.

def typed(raw):
    try:
        store(raw)
    except ValueError:  # ok: bugpilot/generic/python-bare-except
        # A typed handler carrying only a reason is the documented fix.
        return raw

def delivered(raw):
    try:
        store(raw)
    except:  # ok: bugpilot/generic/python-bare-except
        # The queue redelivers; nothing to log here.
        retry(raw)
