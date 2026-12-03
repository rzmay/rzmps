# Shared development skills

The checkout includes six reviewed upstream development skills plus the generated RZMPS consumer skill.
[Root AGENTS.md](../../AGENTS.md) defines default task routing and repository adaptations.
These are instructions for contributors, not runtime dependencies or npm installation hooks.
Codex discovers project skills here; other assistants should follow root AGENTS.md explicitly.
Discovery enables the workflow but cannot enforce compliance by every contributor or assistant.

## Installed sources

| Skill | Pinned upstream revision | Use |
| --- | --- | --- |
| frontend-design | [anthropics/skills e4bb5d9](https://github.com/anthropics/skills/tree/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/frontend-design) | Intentional UI design, scoped to requested interface work |
| webapp-testing | [anthropics/skills e4bb5d9](https://github.com/anthropics/skills/tree/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills/webapp-testing) | Browser inspection and verification, using existing repository runners first |
| security-best-practices | [openai/skills 49f948f](https://github.com/openai/skills/tree/49f948faa9258a0c61caceaf225e179651397431/skills/.curated/security-best-practices) | Explicit JavaScript/TypeScript security work |
| systematic-debugging | [obra/superpowers 22f0b46](https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/systematic-debugging) | Reproduction, root cause, focused fixes |
| verification-before-completion | [obra/superpowers 22f0b46](https://github.com/obra/superpowers/tree/22f0b463e7a5e579904dd6211a520321035526f7/skills/verification-before-completion) | Evidence supporting completion claims |
| ponytail | [DietrichGebert/ponytail ebd8654](https://github.com/DietrichGebert/ponytail/tree/ebd8654c2c627f721eb8f9c0d1bd4090a29f9e10/skills/ponytail) | Reuse existing operations and keep changes complete and maintainable |

Upstream files are preserved, including bundled license notices. The MIT notices for Superpowers and
Ponytail are copied from their repository roots into LICENSE.upstream. Repository adaptations live in
AGENTS.md rather than silently modifying upstream instructions. scripts/ and examples/ inside a skill
are upstream reference tools, not automatically executed project checks.

## Reviewed but not installed

| Skill | Requested revision | Reason |
| --- | --- | --- |
| anthropics/skills: pdf and docx | e4bb5d960d87126ff3b3a8af1a104b7db67560ba | No routine PDF/DOCX pipeline; project documentation is Markdown, VitePress and TypeDoc. Install on demand for a document task. |
| openai/skills: playwright-interactive | 49f948faa9258a0c61caceaf225e179651397431 | Requires a persistent js_repl tool and, at this pin, disabled sandboxing. The current environment lacks that tool; native Puppeteer/GPU runners already exist. |
| JuliusBrussee/caveman: caveman | 35c0b3066f039a5e49f07faec2585270da15e37f | Implements a session-wide response voice, rather than an internal-work discipline. Plain concise writing is covered by repository instructions. |
| Noisemaker111/reduce-tokens: reduce-tokens | 2e14f280509870a7099f2e4831526d78b4cadbcc | Audits Claude transcripts and edits tool/connector settings; it does not implement the proposed targeted-file-reading workflow. |

## Updates and verification

[sources.json](sources.json) records each installed directory, upstream path, exact revision and file SHA-256.
Review a proposed upstream revision before replacing files, preserve its licenses, and refresh the manifest.
Do not update skills implicitly during npm install or change a contributor's global assistant configuration.

Use the skill-installer helper with --repo, --ref, --path and --dest to reproduce an installation into a
fresh temporary directory. Compare it with the committed directory; LICENSE.upstream is an additional
repository-root license file. Check the manifest hashes after updates, and run
npm run check:agents --workspace @rzmps/docs to verify consumer-skill discovery and package isolation.
The generated rzmps directory remains owned by canonical docs generation and is not part of this manifest.
