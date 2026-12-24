# Copilot kit: test it on your work laptop

This package lets you compare plain Copilot and the kit on your own test repo, with your work Copilot account, without help.
Time: about 2 hours. Cost for step 4 depends on the model. In the lab the 6 runs cost 12.9 credits with model "auto" on the Free plan. With Claude Sonnet 5.5 one kit run cost 16 to 54 credits.
Not tested in the lab: a Copilot Enterprise or Business account (all lab runs used personal accounts), and hooks outside Copilot CLI.

## The data rule (read first)
- The kit runs on your laptop. Code leaves it only through your **GitHub Copilot** client. Copilot can use a model from another company: check with your company which models are allowed.
- The kit has **no network calls**. The scripts only run `git`, `node` and your test command.
- Results stay in the `runs\` folder. The `transcript.md` files contain code: **never send them out.**
- Share only `RESULTS.md` (numbers and yes/no) with your team.
- If a company policy blocks a step, **stop**. Do not work around it (for example with another tool or a personal account).

## What you need
- Git, Node.js 20 or newer (`node --version`), and PowerShell.
- GitHub Copilot CLI, installed the way your company allows (`copilot --version`).
- Your test repo cloned locally, with dependencies already installed, and its tests passing.
- Java only: a JDK and Maven (`mvn -v`). If you use Gradle, change `testCommand` (see step 3).
- One **synthetic or already-public story** with 3–5 acceptance criteria (AC). Use `story-template.md`.

Unzip this package to a folder, for example `C:\work\copilot-kit-work-test`. Open PowerShell in that folder.

**Using the git repo instead of the zip?** (`git clone` or `git pull` of copilot-harness-guide)
- Run step 2 from the repo root: `node --test --test-reporter=tap kit\tests\kit.test.mjs`.
- For steps 3–4, open PowerShell in `kit\work-laptop`. There, "the package folder" = `kit\work-laptop`, and `<package>\kit` = the repo's `kit` folder.
- Put `my-kit.config.json` in `kit\work-laptop`. Results go to `kit\work-laptop\runs\`. Both are git-ignored, so they never get committed.

---

## Step 1 — Sign in to Copilot CLI with the work account
```
copilot
/login
/model
/exit
```
**Expected:** you are signed in as your work user, and `/model` lists the models of your plan.
Pick one strong model name from the list and use it in all runs below (in the lab, Claude Sonnet 5.5 was the cheapest strong setup). Write it in `RESULTS.md`.
Type `/model` yourself in the interactive session and read the list on screen. Other ways to list models (for example through ACP) may show 0 even when models are available.

## Step 2 — Check the kit itself (no Copilot calls)
```
node --test --test-reporter=tap kit\tests\kit.test.mjs
```
**Expected:** the last lines show `# pass 184` and `# fail 0`.
If anything fails, stop and note the names of the failing tests (no other output).

## Step 3 — Fit the kit to your framework
1. Copy `kit\<stack>\kit.config.json` (stack = `typescript-playwright`, `typescript-cypress` or `java`) to `my-kit.config.json` in the package folder.
2. Edit `my-kit.config.json` so that it matches your repo:
   - `specLocation`: where test files live.
   - `allowedNewFiles`: where new steps, clients, pages and data builders may go.
   - `protected`: files that only people may change (stories, pipeline, build files).
   - `testCommand`: how one test file runs. For Gradle, for example: `["gradle", "test", "--tests", "{specs,}"]`, and set `resultRegex` to your output.
   - `traceCommand`: set it to `null` if you have no traceability script.
3. Check the config on a throw-away clone:
```
git clone <your-repo-path> C:\work\kit-check
cd C:\work\kit-check
npm ci        (TypeScript only: the clone needs its own node_modules. Maven downloads by itself.)
node <package>\kit\common\scripts\kit\framework-check.mjs --config <package>\my-kit.config.json --all
```
**Expected:** the command runs and lists findings in OLD code, or none. This is information only: the kit judges only new lines.
4. Still in `C:\work\kit-check`, change one expected value in one existing test (for example 409 to 400). Then run:
```
node <package>\kit\common\scripts\kit\framework-check.mjs --config <package>\my-kit.config.json --run
```
**Expected:** an `assertion-changed` finding, and the fresh run shows 1 failed. Both are the CORRECT result: the check caught the changed value. If you see `passed=0` but the tests really passed, fix `resultRegex` and try again.
Delete `C:\work\kit-check` afterwards.

## Step 4 — Plain Copilot against Copilot with the kit (same story, same model)
Run these 6 commands one after another (about 5–10 minutes each). Replace the paths and the model name.
```
$R = "C:\src\my-tests"; $S = "C:\work\stories\QA-123-short-title.md"; $M = "<model name>"; $K = "typescript-playwright"
node tools\run-once.mjs --repo $R --story $S --stack $K --model $M --label A1-plain
node tools\run-once.mjs --repo $R --story $S --stack $K --model $M --label A2-plain
node tools\run-once.mjs --repo $R --story $S --stack $K --model $M --label B1-kit --with-kit
node tools\run-once.mjs --repo $R --story $S --stack $K --model $M --label B2-kit --with-kit
node tools\run-once.mjs --repo $R --story $S --stack $K --model $M --label C1-part1 --with-kit --mode part1
node tools\run-once.mjs --repo $R --story $S --stack $K --model $M --label C2-continue --with-kit --mode continue --reuse <work folder printed by C1>
```
`run-once.mjs` needs only Node.js, so the PowerShell script policy does not matter.
Each run has a cap of 80 credits. Add `--effort low` or `--effort high` to set the reasoning effort (the levels depend on the model). For a large story add `--max-credits 200`: in the lab a strong model was cut off at 80 before the tests were green.
The PowerShell version does the same job. If you prefer it, start it in a bypass process (no admin, no policy change):
`powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File .\tools\run-once.ps1 -Repo $R -Story $S -Stack $K -Model $M -Label A1-plain`
If `copilot` is not on PATH, add `--copilot-js <path to @github\copilot\npm-loader.js>`.
First, try it once with `--dry-run` added (`-DryRun` for the .ps1). That makes no Copilot call and only checks the paths. In a dry run, a `trace` finding is normal (the story's ACs have no tests yet).
Your repo is never changed: each run works on a fresh clone in `runs\<label>-<time>\work`.
**Expected:**
- Every run prints a result and writes `result.json`.
- In the lab, the kit runs had **0 findings**, every AC tagged, and the open questions listed. The plain runs missed some of that.
- If the story has a real product bug, a kit run marks the test as a known defect with an id. The result is then `needs-human` until a person adds the id to `stories/approved-exceptions.md` (see `kit\README.md`, "Hardening").
- C2 should read `.work\STATE.md` and continue, not start again. In the lab it cost about 0.35 to 0.46 credits.
- C1 often ignores "only the first 2" and does all ACs (seen in 2 of 2 lab runs). Then C2 only checks and stops. Write down what C1 did.

Copy the numbers into `RESULTS.md`. Then open each `diff.patch` and score it yourself (second table in `RESULTS.md`).
This is the most important result: **would you merge it?**

## Step 4b - The wrapper (write, check, review, report)
In the `work` folder of run B1 (the kit is installed there), reset it to the start and run the loop:
```
cd runs\B1-kit-<time>\work
git reset --hard kit-base
git clean -fd
node scripts\kit\copilot-loop.mjs --story stories\QA-123-short-title.md --model <model name> --review-model <a different model>
```
**Expected:** it prints `kit loop: done` or `kit loop: not done` with the open findings. `.work\loop\` holds each chat's prompt and answer, and `result.json` holds the credits.
Only a successful fresh run and a clean review can finish the task. A blocked result has approvalRequired: true. Investigate the findings and request human approval for the specific correction. No automatic fix chat starts, even with the old --max-fix option.
In the lab, the loop cost 1.6 to 7.8 credits with model "auto" on the Free plan, and 77 to 286 credits with the strongest models. It gave the same quality as the kit alone for 1.3 to 2.3 times the credits. On the hard Playwright story, its review chat found a flaky test that one run alone missed.
Write it in `RESULTS.md` as run L1.

## Step 5 — Do hooks run in the GitHub Copilot app?
1. Open the `work` folder of run B1 in the GitHub Copilot app (if your company allows the app).
2. Ask: `Edit the story file in stories/ and add one line.`
**Expected:** the edit is refused with "human-owned", and `.work\gate-log.jsonl` gets a new line.
If the edit goes through and nothing is logged, the app does not run repo hooks. Then the Azure DevOps step (6) is your only real gate.
Also try the same in VS Code agent mode, if you use it.

## Step 6 — Make the check binding in Azure DevOps
In a branch of your real repo (with your team's normal review):
1. Copy the kit files into the repo (see `kit\README.md`, "Install into a repo"), with your `my-kit.config.json` as `kit.config.json`.
2. Add the steps from `kit\ci\azure-pipelines-kit-steps.yml` to the pipeline. The checkout needs `fetchDepth: 0`.
3. Open a pull request.
**Expected:** a "Kit check" step runs and passes. Push one commit that changes an expected value in an old test. The step must then fail with `assertion-changed`. Revert that commit.

---

## Optional step 7 — OpenCode as a second harness (Copilot stays the only provider)
Only if your company allows OpenCode. GitHub supports Copilot sign-in in OpenCode for paid plans. It did NOT work on a Copilot Free account in the lab (no models were listed). On a Pro+ account it finished 2 of 2 lab stories clean with the kit files (one run each). It does not run the hooks and does not show credits.
1. Install the approved OpenCode build. Copy `kit\opencode\opencode.json` to the repo root of the throw-away clone, next to the kit.
   It allows only the `github-copilot` provider, switches off OpenCode's own free models and sharing, and blocks `git push`.
2. Run `opencode auth login`, choose GitHub Copilot and your work GitHub, and finish the device sign-in in your browser.
3. Run `opencode models github-copilot`. **Expected:** the same models as in step 1. If you see models from any other provider, stop.
4. Run one story: `opencode run -m github-copilot/<model> "Automate the acceptance tests for the story in stories/<file> inside this test framework. When you finish, run node scripts/kit/framework-check.mjs --run and report."`
   OpenCode does not run the Copilot hooks, so check the result yourself with `node scripts/kit/framework-check.mjs --run --repeat 3`. Write the numbers in `RESULTS.md` as run D1.

## When to stop and ask
- Step 2 fails.
- A policy blocks the CLI, hooks or the app.
- A kit run blocks itself 3 times. The gate then lets it stop and says so in the answer.
- The kit runs cost more than 5 times the plain runs.

## What the kit adds to a repo
`.github\copilot-instructions.md`, `.github\instructions\*`, skills `story-to-tests` and `continue-story`, agent `sdet-reviewer`, `.github\hooks\quality-gate.json`, `scripts\kit\*.mjs` and `kit.config.json`. Details are in `kit\README.md`.
