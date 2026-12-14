# STATE <STORY-ID>  (max 30 lines; a new chat must continue from this file alone)
Story: <path or work item link>   Area: <slice / package>   Mode: pair | autonomous
Reuse: <fixtures, clients, builders, steps that exist and will be used>
New: <new helpers planned, with file>  (none if possible)

| AC | Example: given / when / then (exact expected) | Test title @ file | Status |
|----|----|----|----|
| AC-XXX-1-1 | room free 10-12 Jan; book it; then 201 and booking listed | "guest booking persists" @ x.api.spec.ts | done, green |
| AC-XXX-1-2 | same dates twice; second booking; then 409 | | open |

Next: AC-XXX-1-2
Assumptions: <none | text, and who must confirm>
Defects: <none | DEF-ID: one line>
Last check: <commit> framework-check: <clean | findings>
