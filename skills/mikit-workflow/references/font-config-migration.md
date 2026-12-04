# Existing Font Configuration Migration

Use this workflow only when an existing project is first adopting the Mikit font workflow, or when the user explicitly asks to import, resynchronize, or merge earlier font configuration. Ordinary `mikit build`, `mikit font`, report review, and troubleshooting must not trigger migration. Discovering an older configuration does not itself enable font processing.

## Inspect the Two Sources

From the confirmed project root, inspect:

- `font-subset.config.json`, when it exists at the project root.
- `package.json > mikit.font`, preserving every existing Mikit value.
- `wwwroot` font declarations and usages needed to confirm exact CSS `font-family` names.

Read another legacy configuration path only when the user supplies it or the project explicitly references it. Do not search arbitrary parent directories or infer configuration from `dist`, generated fonts, TXT files, or reports. Treat `wwwroot` as source and do not build or modify `dist` merely to migrate configuration.

Parse and validate both JSON documents before proposing a write. Invalid JSON, invalid field types, or an invalid existing `mikit.font` block all writes. Unsupported legacy fields may be listed and skipped. An unresolved font-family mapping or conflicting explicit strategy blocks the write until the user resolves it or explicitly excludes that item; do not partially update `package.json` first.

## Show the Merge Plan Before Writing

Present a concise plan containing:

- The source and target files.
- Exact target fields and characters that would be added.
- Compatible scalar settings that would be copied or normalized.
- Conflicts requiring a user decision.
- Unsupported and path-related fields that will remain only in the legacy file.
- Items already represented in `mikit.font` that need no change.

If the user already authorized onboarding or synchronization and the plan has no material ambiguity, continue with the unambiguous merge after showing the plan. If the user requested analysis or a plan only, stop before writing. Ask before choosing between conflicting explicit settings or uncertain font families.

## Merge Compatible Values Conservatively

| Legacy field | Mikit target | Rule |
| --- | --- | --- |
| `globalExtraText` | `globalExtraText` | Merge by Unicode code point. Preserve existing Mikit character order, then append source-only characters in source order. |
| `familyExtraText.<family>` | `familyExtraText.<family>` | Require an exact confirmed CSS family name. Merge characters using the same stable union rule. Similar filenames or family names are not an automatic match. |
| `asciiBaseline` | `asciiBaseline` | `none`, `common`, and `full` are compatible. Legacy `used` currently has the same meaning as `none`, so propose an explicit normalization to `none`. Copy only when the Mikit target is absent or equivalent; differing explicit values are a conflict. |
| `dynamicTextPolicy` | `dynamicTextPolicy` | `warn` and `error` are compatible. Preserve an equal target, fill an absent target, and ask before replacing a different explicit target. |
| `familyOptions.<family>.asciiBaseline` | Same family option | Confirm the family and apply the same ASCII compatibility and conflict rules. Preserve unrelated Mikit family options. |

Legacy `familyExtraText` is user-maintained configuration. Import it into Mikit's `familyExtraText`, even when it was originally produced with AI assistance. Never place imported legacy text in `generatedFamilyExtraText`.

Preserve the complete existing `generatedFamilyExtraText` object value-for-value during migration. Migration does not recompute, claim, move, or remove Skill-maintained supplements. Later font analysis may update that field only under the rules in [Dynamic font analysis and proactive supplementation](dynamic-fonts.md).

If a legacy family is not defined or used under that exact CSS family name in `wwwroot`, list it as unresolved. Do not guess from a font filename, PostScript name, generated report, or similar family spelling. Existing Mikit keys remain untouched even when the current inspection cannot prove their use.

For example, if Mikit already has `familyExtraText: { "Demo": "甲乙" }` and `generatedFamilyExtraText: { "Demo": "012" }`, while the confirmed legacy family has `"Demo": "乙丙"`, the proposed user-maintained result is `"甲乙丙"` and the generated value remains exactly `"012"`. If Mikit explicitly uses `asciiBaseline: "common"` while the legacy file explicitly uses `"full"`, report a conflict and do not write until the user chooses or excludes that setting.

## Do Not Migrate Incompatible Operational Settings

Do not copy these legacy operational fields into `mikit.font`:

- `sourceRoot`, `styleDirectory`, `fontDirectory`, `outputDirectory`, and `reportFile`.
- `entryFiles`, `scriptFiles`, and `formats`.
- Global or per-family `fonttoolsProfile`; Mikit does not expose the same configuration field.
- Unknown fields or defaults that were not explicitly present in the legacy file.

List unsupported fields and their effect instead of silently discarding them or claiming full compatibility. Preserve Mikit-only runtime settings such as `pages`, `waitFor`, `wait`, `timeout`, and `browserExecutable`; a legacy static configuration does not supply values for them.

## Preserve Files and Make Synchronization Repeatable

- Keep `font-subset.config.json` unchanged. Do not delete, rename, or rewrite it.
- Edit only the necessary `package.json > mikit.font` values. Preserve scripts, other Mikit capabilities, unrelated JSON content, and existing fields not covered by the plan.
- Do not create missing operational defaults merely because the legacy tool would have applied them implicitly.
- Resolve all blocking conflicts before writing so a failed migration does not leave a partial merge.
- Repeating the same synchronization against unchanged inputs must produce no additional diff.

## Verify the Result

After writing:

1. Parse `package.json` again and inspect the focused diff.
2. Confirm all pre-existing `mikit.font` values remain unless the plan explicitly changed them.
3. Confirm imported character strings equal the stable Unicode union described above and exact-family mappings are preserved.
4. Confirm `generatedFamilyExtraText` and `font-subset.config.json` are unchanged.
5. Recompute the merge plan; it should contain no additional changes for the same inputs.
6. Report applied fields, skipped unsupported fields, unresolved families, and any conflicts left for the user.

Configuration migration alone does not authorize a build, font generation, publication, external Skill execution, or modification of generated output.
