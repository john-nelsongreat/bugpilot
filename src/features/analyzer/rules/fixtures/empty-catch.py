def parse(raw):
    try:
        return int(raw)
    except ValueError: pass  # ruleid: bugpilot/generic/empty-catch
    try:
        return float(raw)
    except TypeError:
        log_failure(raw)  # ok: bugpilot/generic/empty-catch
    return None
