# Approved exceptions: ONLY A PERSON edits this file.
# The agent may not change it (stories/ is protected; the check reports any change as "protected").
# One id per line. Lines that start with # are comments.
#
# What you can list here:
#   - a known-defect id, for example DEF-123: a test marked known-defect with this id may fail
#     (without the id here the check reports "known-defect-unapproved");
#   - the id of an acceptance criterion from a story: that AC may wait in .work/STATE.md as
#     "later: <reason>" or "manual: <reason>" (without the id here the check reports "ac-coverage").
#     In CI (scripts/kit/ci-check.mjs) the listed AC may wait without that row: a pipeline checkout has no
#     .work/STATE.md. This is also how a person lets a vague AC wait instead of fixing the story now.
#
# After you add an id: commit this file, then run   node scripts/kit/quality-gate.mjs reset
# (the stop gate then re-runs the tests of the waiting work). For CI on a pull request, the same line must be
# on the target branch first: see "An approval commit is a protected change" in the kit README.
# Remove the id when the defect is fixed or the AC has a test.
