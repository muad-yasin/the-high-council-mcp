# Ordinary review and planning on dev

This development checkpoint keeps the existing package version. It enables no
experimental controller, sender, new tool or additional spending permission.

## Starting and resuming a review

New reviews with listed requirements can use their numbered IDs. Preserve the
recorded format on resume. A pending question cannot silently change its format.
The original answer stays available. A repair can expand an unambiguous row
that the reviewer already supplied. A missing or ambiguous judgment still needs
review. See [the format tests](../../test/review-format.test.js) and
[repair examples](../../test/table-pause.test.js).

When a run predates the saved review format, even the description in its
chain file contributes to its input fingerprint. Keep the entire folder.
Use the original inputs, chain and build to resume, including for a replay
or rematch. Two builds can have the same version. Never add, remove or
edit a marker to restart an interrupted review. A mismatch or unreadable
format stops the CLI with exit 2 before replay or spending. On MCP, use the
same working folder. The server checks an old stamped run before accepting
an answer or repair. If it cannot reconstruct those inputs safely, return to
the original setup. The spawning server tracks a pending resume in memory
until admission. A different process sees the child once it takes the lock.

For selected work, the internal review path can check examples against a separate
inventory of the signed source. This checks which examples survived into the work
and the rendered handoff. A matching inventory alone cannot establish that the
examples cover every requirement. Ordinary commands do not appoint an independent
reviewer or authorize implementation. See [coverage tests](../../test/required-checks.test.js).

## Reading a price preview

For an example without a model call, use
`node src/cli.js --dry-run --chain plan-medium-council --rounds 2 --json`.
The MCP tool `dry_run` accepts the same chain, round count and JSON choice.
Only the CLI takes a task file or a draft for this preview.

The optional `planningForecast` is a whole-run scenario for the standard planning
ladder. The typical case allows eight, three and two primary reviews per judge by
layer before applying the round limit. The calculation prices follow-ups and
exchanges separately. It uses three prior plans, two related, so accuracy on new
work remains unknown. Review the display and manual wording before publication.

Keep the forecast sizes in [the display module](../../src/planning-forecast.js).
Putting them into chain settings would also affect admission. The configured
estimate, upper estimate, price warnings, any local history and spending checks
retain their own meanings. The long scenario can be exceeded.
