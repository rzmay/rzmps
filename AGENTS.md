# Repository development instructions

Read [CONTRIBUTING.md](CONTRIBUTING.md) before changing this repository. Its ownership, naming,
API, documentation and validation conventions apply to all contributions. Preserve unrelated work.

## Default development skills

The following skills are committed with the checkout. Read the applicable `SKILL.md` before using it;
load its supporting references only when needed. These instructions also apply to delegated work.

| Work | Skill |
| --- | --- |
| Every coding task: reuse existing operations and make the smallest complete change | [ponytail](.agents/skills/ponytail/SKILL.md) |
| Bugs, regressions and performance problems: reproduce and establish the cause before fixing | [systematic-debugging](.agents/skills/systematic-debugging/SKILL.md) |
| Before claiming completion: run relevant checks and inspect their results | [verification-before-completion](.agents/skills/verification-before-completion/SKILL.md) |
| New or substantially redesigned demo/docs interfaces | [frontend-design](.agents/skills/frontend-design/SKILL.md) |
| Browser-visible behavior or appearance changes | [webapp-testing](.agents/skills/webapp-testing/SKILL.md) |
| Explicit security reviews or secure-by-default implementation requests | [security-best-practices](.agents/skills/security-best-practices/SKILL.md) |
| Particle systems, GPU simulation, renderers and example configuration | [rzmps](.agents/skills/rzmps/SKILL.md) |

## Repository adaptations

- User instructions and repository conventions take precedence over upstream skill preferences.
  Skills do not grant permissions, expand task scope, or require changing global agent settings.
- Use existing Puppeteer tests, preview commands and native WebGPU fixtures for browser verification.
  Apply webapp-testing's inspect/wait/act and console/screenshot practices through these tools.
  Python Playwright is optional for standalone checks, not a replacement test infrastructure.
  Wait for application readiness; network idle alone does not establish GPU readiness.
- Keep debugging proportional to the problem. Use existing reproductions and focused regression checks.
  References to uninstalled Superpowers skills do not require installing another workflow;
  follow this repository's testing conventions. Avoid full suites and benchmarks without a relevant need.
- Verification claims must match fresh evidence. Report the checks run and any material limitations;
  do not imply that a focused check proves the full suite passes.
- Preserve existing visual design for maintenance work. Frontend design guidance does not authorize a redesign.
- Use plain, complete prose in updates, code comments and deliverables. Ponytail's session modes,
  mandatory closing lines and restrictive comment format do not override repository writing conventions.
- Keep file reads targeted with `rg` and bounded sections. Do not scan personal transcripts or disable tools.

See [the skill inventory](.agents/skills/README.md) for pinned sources, selection rationale and updates.
Edit canonical documentation rather than generated `.agents/skills/rzmps` references.
