# Asset Publishing and CDN Refresh

Use this reference when configuring, executing, verifying, or troubleshooting `mikit publish`. The command performs external writes: it uploads an overwrite archive and, only after the upload result is fully verified, submits CDN directory refresh. It is not a preview or local build command.

## Keep Configuration and Execution Authorization Separate

A request to initialize Mikit, add publishing configuration, inspect outputs, build, subset fonts, or prepare a release does not authorize `mikit publish`. Run it only when the user explicitly asks to publish or otherwise clearly authorizes the external upload and refresh submission.

Before configuration, obtain the exact `apiUrl`, `remoteDir`, `cdnRoot`, group names, and each project-relative `source` to remote-relative `dest` mapping. Do not derive an FTP activity directory from a CDN URL or copy placeholder addresses. If an existing output directory such as `dist/font` is detected, it may be offered as a candidate, but the user must confirm its mapping.

When the project has `mikit.publish` or the user requests `mikit publish`, use this workflow. Do not also invoke `webfont-publish` or another publisher for the same assets. A separate legacy publisher requires its own explicit request and must not be chained into the same batch.

## Inspect and Present the Publish Plan

Read [the configuration reference](configuration.md#asset-publishing-and-cdn-refresh), then inspect the selected groups without changing generated output. Confirm:

- `package.json > mikit.publish` parses and all required values are nonempty.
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

Use the project’s exact existing npm script when it represents the requested publish; otherwise follow the normal Mikit invocation precedence. Examples:

```text
mikit publish
mikit publish font
mikit publish images media
```

The command preflights the selected batch and builds the archive before its first network request. It then uploads with `overwrite=true`, waits for the upload task, verifies the remote directory, archive digest, file count, per-file size and SHA-256, and only then submits deduplicated directory refresh URLs.

The project `config/mikit-publish.record.json` stores `lastAttempt` and the latest confirmed `lastSuccess`, including phase, groups, file count, total size, upload task ID, refresh task ID, and errors. It stores a compact publish summary rather than a per-file list. Preserve it for diagnosis and audit. A temporary system lock prevents concurrent publication for the same real project path; do not delete a reported lock until confirming no publish process is running and the previous attempt is no longer active.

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
