# Security reports

Please report possible vulnerabilities privately. Do not put manuscript text,
account tokens, local recovery data, or exploit details in a public issue or pull
request.

Use **Security → Report a vulnerability**, or open the
[private reporting form](https://github.com/slauerma/modern-editor-local/security/advisories/new).
If you cannot access it, contact the maintainer through your existing private
channel. If you have no private contact route, open an issue asking for one
without describing the vulnerability or attaching sensitive material.

Include the affected commit, operating system, expected and observed behavior,
and the smallest synthetic reproduction you can make. Sanitize paths and logs;
recovery folders and discussion records can contain complete source passages.

## Maintenance scope

This is a personal development project. Security fixes are considered for the
current `main` branch. When reporting a Windows issue, include the editor
version and Windows architecture.

## Relevant trust boundaries

- Compile manuscripts you trust. On Windows, TeX and its child processes run
  with your account's file access. The editor disables shell escape and uses
  a Windows Job Object to stop the compiler and its children.
- ME keeps captured compiler logs and build ownership/restoration records outside
  the compiler output folder. Output links cannot redirect those host writes;
  linked or replaced build folders are rejected. Legacy output-side markers do
  not authorize restoration or cleanup. This separation does not isolate ME
  from a compromised process running as the same user.
- ME includes a pinned Codex CLI and uses its own Codex sign-in. You can
  select a supported executable in Settings. Check the context preview to see
  what a request can send to the configured service.
- Document sidecars, recovery data, test evidence, and development runtime
  folders can contain source text and local paths. Git ignore rules do not
  remove files already committed to history.

See [PRIVACY.md](PRIVACY.md) for storage and request details, and
[TESTING.md](TESTING.md) for the scope and limits of validation.
