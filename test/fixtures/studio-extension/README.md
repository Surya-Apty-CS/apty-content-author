# Stand-in for Apty Studio

This is **not** Apty Studio and contains none of its code. It is a small model written for the tests: it
shows the same `data-qa` markers and the same order of screens that this tool drives, and it plays a draft
back by the lookup rules Apty is known to follow. A passing test here does not prove that the real Studio
behaves the same.

Its picker is poor on purpose: it writes counters and hover classes into selectors, so that the repair path
is tested.
