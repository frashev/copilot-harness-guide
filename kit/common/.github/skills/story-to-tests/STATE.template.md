# STATE <STORY-ID>  (max 30 lines; a new chat must continue from this file alone; Risk = H/M/L, test H first)
Story: <path or work item link>   Area: <slice / package>   Mode: pair | autonomous
Reuse: <fixtures, clients, builders, steps that exist and will be used>
New: <new helpers planned, with file>  (none if possible)

| AC | Risk | Example: given / when / then (exact expected) | Test title @ file | Status |
|----|----|----|----|----|
| AC-XXX-1-1 | H | room free 10-12 Jan; book it; then 201 and booking listed | "guest booking persists" @ x.api.spec.ts | done, green |
| AC-XXX-1-2 | H | same dates twice; second booking; then 409 | | open |
| AC-XXX-1-3 | M | VAGUE "quickly". Proposed: shown in the inbox within 5 s. Human must confirm | | question |
| AC-XXX-1-4 | L | audit row written (later counts only if a person listed this id in stories/approved-exceptions.md) | | later: needs audit DB access, low risk |
| NFR-A11Y | M | Proposed: no serious axe errors on the booking page | | question |

Next: AC-XXX-1-2
Assumptions: <none | text, and who must confirm>
Defects: <none | DEF-ID: one line>
Last check: <commit> framework-check: <clean | findings>
