---
name: continue-story
description: Use when the human says "continue <STORY-ID>" or starts a new chat to resume story automation. Reads only the handover file and continues from the next open acceptance criterion.
---
# Continue a story in a new chat

1. Read ONLY `.work/STATE.md`. Do not re-read the whole story or repo. If the file is missing, over 30 lines, or a row has no expected value, say so and ask the human (do not guess).
2. Do not redo rows marked done. Quick trust check: run `node scripts/kit/framework-check.mjs` (no `--run`) to see that nothing changed since `Last check`.
3. Open only the files named in the `Next:` row (its test file and the reuse items it lists).
4. Continue with step 5 ("One AC at a time") of the `story-to-tests` skill for that AC, then the next open AC.
5. Same proof rule before done: `node scripts/kit/framework-check.mjs --run --repeat 3` clean, then the AC table and "Not checked".
