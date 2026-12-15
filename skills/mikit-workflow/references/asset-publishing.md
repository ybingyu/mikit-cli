# Asset Publishing and CDN Refresh

Use this reference when configuring, executing, verifying, or troubleshooting `mikit publish`. The command performs external writes: it uploads an overwrite archive and, only after the upload result is fully verified, submits CDN directory refresh. It is not a preview or local build command.

## Keep Configuration and Execution Authorization Separate

A request to initialize Mikit, add publishing configuration, inspect outputs, build, subset fonts, or prepare a release does not authorize `mikit publish`. Run it only when the user explicitly asks to publish or otherwise clearly authorizes the external upload and refresh submission.

Before configuration, inspect existing `mikit.publish` and the saved `config/mikit-publish.record.json > cdnSelection`. Keep valid project choices. Use the department API default `http://172.24.143.126:8051` when `apiUrl` is absent or blank; ask about a different service only when the user requests one or the default is unavailable. Do not make users provide technical field names.

Ask only for missing business information. For example: “已选择 dist/font。请提供活动的 FTP 上传目录，例如 /my/2026/11/novice；发布服务使用部门默认地址，CDN 会尝试自动识别，字体建议放在活动目录下的 font/。” The complete FTP path is sufficient: do not ask for a separate base directory, activity name, or date. Never infer the FTP path from a CDN URL or copy an example as a real destination. Offer detected resources as mappings such as `dist/font → font/` and `dist/img → img/`, `dist/pic → pic/` in one images group; let the user confirm the proposal. Group names are extensible, e.g. media can be invoked with `mikit publish media`. When configuring publishing in an existing project, merge `"publish:assets": "mikit publish"` into `package.json` under `scripts` if that key is missing. Preserve existing scripts, including any custom `publish:assets` command. Use this single entry for all groups without creating standalone script files.

## Resolve CDN Without Uploading

An explicit nonempty `cdnRoot` is the complete activity access root and takes precedence. Otherwise reuse a saved CDN selection only when its API origin and normalized FTP directory match this activity. Do not treat `lastAttempt` alone as confirmed selection. A saved mapping or public fallback stays fixed even if the service changes or becomes temporarily unavailable.

Without a saved selection, read `GET <effective-api-origin>/app/v1/cdn/project-profiles` using a normal HTTP client (PowerShell `Invoke-RestMethod` is sufficient); never run `mikit publish` just to resolve configuration. This is a read-only request with no Authorization header. Expect envelope `code: 1000`, `data.schemaVersion: 1`, and a nonempty `data.profiles` array. Each row has `projectId`, `name`, `ftpBasePrefixes`, `resourceHosts`, and `cdnBaseUrl`. Validate the entire group: IDs are unique, FTP prefixes cannot overlap across projects, resource hosts cannot have conflicting owners, and CDN bases are canonical HTTPS URLs ending in `/`. Do not use a partial mapping or a local hardcoded project/domain table.

Match the full FTP directory against `ftpBasePrefixes` on path segment boundaries. Inspect current `wwwroot` top-level HTML/SHTML and safe local SSI includes for project evidence: project names in title/h1 and an official resource host's `/script/public.js` are strong evidence; ordinary resource hosts and SEO names only support an identity. Ignore comments, links/junctions, and includes outside `wwwroot`. Multiple strong identities or disagreement between FTP and source identity stops selection. Do not choose a domain just from a directory name, image host, or guessed product name.

Append the encoded complete FTP directory to the selected `cdnBaseUrl`, then each encoded `dest` to obtain the access/refresh directories. If the whole mapping is valid but no project matches, use the public base `https://wjdown.99.com/games/` and explicitly tell the user “未匹配到项目映射，使用公共 CDN，请核对该活动是否适用公共域名。” Mapping request failure, malformed mappings, or identity conflict must not silently fall back. Ask in plain language: “无法自动确定活动的 CDN 地址；活动通过哪个网址访问？也可以贴一个现有字体或图片的完整网址。” Explain a known service/allowlist failure when applicable. A resource URL alone does not prove the FTP path or full activity root; verify the proposed root and directory mapping with the user.

For configuration-only work, show the resolved addresses and mappings, keep an existing explicit root, and normally leave a new `cdnRoot` blank so the CLI resolves and pins it after verified upload. A user's explicitly selected complete CDN activity root may be written to `cdnRoot`. Do not write a publish record or execute uploads/refreshes as part of configuration. If the user explicitly requests resynchronization, explain that an existing saved CDN selection is reused; writing a confirmed explicit `cdnRoot` overrides it without deleting historical evidence.

When the project has `mikit.publish` or the user requests `mikit publish`, use this workflow. Do not also invoke `webfont-publish` or another publisher for the same assets. A separate legacy publisher requires its own explicit request and must not be chained into the same batch.

## Inspect and Present the Publish Plan

Read [the configuration reference](configuration.md#asset-publishing-and-cdn-refresh), then inspect the selected groups without changing generated output. Confirm:

- `package.json > mikit.publish` parses; the complete FTP activity directory and selected mappings are present. API/CDN can be omitted or blank when defaults and automatic selection are used.
- Every selected group exists; no group argument means all configured groups.
- Every `source` is the intended current generated directory inside the project and contains files. Do not build, regenerate, or edit `dist` merely to make a publish possible.
- No source or ancestor is a symbolic link or Windows junction, and no source is absolute, drive-relative, the project root, outside the project, or a protected project path. Every descendant is checked too: any `.git`, `.svn`, or `node_modules` component (case-insensitive) rejects the entire selected batch before network requests; never silently skip it.
- Remote file trees do not collide across the complete selected batch.
- File, byte, entry, request-size, and refresh-directory limits are satisfied.

Before the authorized command, show:

- The exact command and selected groups.
- Each local source and remote destination.
- Total file count and byte size.
- The effective upload directory and deduplicated CDN refresh directories.
- That upload uses overwrite mode and CDN availability still requires later verification.

The CLI has no dry-run option. Do not execute it to obtain a plan. Do not add a dry-run or call internal implementation modules unless the user explicitly asks to develop Mikit itself.

## Execute Once and Preserve Evidence

With the standard entry, use `npm run publish:assets -- font` or `npm run publish:assets -- images media`. If the entry is customized, check what it runs before using it. Direct CLI equivalents follow.

```text
mikit publish
mikit publish font
mikit publish images media
```

The command preflights the selected batch and builds the archive before its first network request. It then uploads with `overwrite=true`, waits for the upload task, verifies the remote directory, archive digest, file count, per-file size and SHA-256, and only then submits deduplicated directory refresh URLs.

The project `config/mikit-publish.record.json` stores `lastAttempt` and the latest confirmed `lastSuccess`, including phase, groups, file count, total size, upload task ID, refresh task ID, and errors. After upload verification it also stores `cdnSelection` (API origin, FTP directory, CDN activity root, source, and project identity), even if refresh submission later fails. It stores a compact publish summary rather than a per-file list. Preserve it for reuse, diagnosis and audit. The CLI never rewrites `package.json`. A temporary system lock prevents concurrent publication for the same real project path; do not delete a reported lock until confirming no publish process is running and the previous attempt is no longer active.

Network POSTs are not automatically retried. Do not manually retry after a timeout, dropped connection, malformed response, unknown result, or failed record write until the original upload and refresh tasks have been checked. Reusing the command creates a new release and can repeat an external write.

## Classify the Result Precisely

Use the CLI error prefix and record evidence. Preserve task IDs and the record path printed by the command.

### Upload Not Confirmed; Refresh Not Submitted

The upload may have failed or its result may be unknown. The CLI does not submit refresh. Report the upload task ID when present, the last phase, and the record path. Do not state that files were uploaded and do not retry automatically.

### Upload Verified; Refresh Not Confirmed

The file upload completed and matched the expected archive and per-file evidence, but refresh submission was not confirmed. Report that files were uploaded and verified, include both task IDs when available, and state that CDN refresh is unconfirmed. Do not upload again merely to retry refresh; inspect the recorded and service-side tasks first.

### Refresh Submitted

A valid refresh job ID and matching directory response with status `submitted`, `running`, or `completed` confirms submission. Report:

- Selected groups, file count, and total size.
- Upload directory and refresh directories.
- Upload and refresh task IDs.
- `config/mikit-publish.record.json` path and final recorded phase.
- “CDN refresh submitted; actual availability still requires verification.”

Even a `completed` submission response is not direct CDN content verification. Do not claim that caches are already refreshed or assets are live unless the user separately authorizes and performs an appropriate availability check.

### Record Save Failed After External Success

If the CLI says upload was verified or refresh was submitted but saving the record failed, treat the external operation as potentially successful. Preserve the task IDs and error, inspect the service-side tasks, and do not rerun automatically.

## Troubleshoot Without Expanding Scope

- A configuration or local preflight failure occurs before network writes; correct only the reported configuration or file problem.
- An empty source, missing directory, link/junction, path escape, remote collision, or size/count limit must be fixed before execution. Do not weaken the path checks.
- An existing lock can mean another publish is running or a previous process terminated abnormally. Check the process and recorded attempt before considering lock removal.
- Upload success does not authorize an unrelated site release, SVN action, Git commit, or another asset group.
- Publishing generated assets does not authorize rebuilding or manually modifying them. Fix source/configuration in `wwwroot` and run a separately authorized build when regeneration is required.
