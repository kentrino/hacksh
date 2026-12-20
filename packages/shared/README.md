# @hacksh/shared

Internal helpers used by both standalone logging and CLI output.
`createWriteQueue` preserves write order. `normalizeJson` serializes values
such as errors consistently across file and command output.

Keep log event types in `@hacksh/logger-contract`, formatting in the printers,
and file handling in `@hacksh/logging`.
