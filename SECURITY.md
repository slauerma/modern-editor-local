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
current `main` branch; there are no separately maintained release branches or
guaranteed response times. macOS is the currently validated platform. Windows
is not supported.

## Relevant trust boundaries

- TeX subprocesses run as the local user. Disabling shell escape and validating
  copied inputs does not provide an operating-system sandbox. Compile trusted
  documents.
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
