// The exact shape of a run folder's name: a plain ISO timestamp, or a --rematch/--replay side run
// of one. Anything that takes a run id from outside (the MCP tools, the run viewer) accepts this and
// nothing else, so an id is never a path.
// Bug audit 2026-09-28 (area 4 LOW-2): `council init` names its example run `<iso>-init`, which
// list_runs showed but run_status and the viewer refused.
export const RUN_FOLDER = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-init|\.(rematch-\d+|replay-\d{4}-\d{2}-\d{2}))?$/;
