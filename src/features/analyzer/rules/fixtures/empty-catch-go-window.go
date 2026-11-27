package main

// F-241-2 fixture: the Go empty-error literal walks two gaps of at most 96 characters each
// (condition-to-err, err-to-inequality) after a separator of at most eight characters. The
// first check spends exactly 96 characters in the first gap and must fire; the second needs 97
// and the third moves four surplus separator spaces into that gap, so both must stay quiet.
func report(x error) {
    if xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx err != nil { } // ruleid: bugpilot/generic/empty-catch
    if xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx err != nil { } // ok: bugpilot/generic/empty-catch
    if             xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx err != nil { } // ok: bugpilot/generic/empty-catch
}
