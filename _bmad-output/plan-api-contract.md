# API contract: what a new version breaks

Status: done (2026-12-22)

## Goal
A removed field, a changed type or a new required parameter breaks the consumers of an API. Flawtrace finds it by
comparing two versions of the OpenAPI / Swagger document, without a model and in well under a second.

## Design
- `lib/api-diff.js`: `diff(before, after)` on the raw documents (3.x and 2.0, JSON). Requests are judged from the side
  of the caller who sends, responses from the side of the caller who reads. Two levels: breaking, and other changes.
  The same change of a shared schema is one line with the list of operations it reaches.
- `lib/yaml-lite.js`: specifications in a repository are mostly YAML. A reader of the subset they use; what it does not
  know is an error with a line number, never a guess.
- Where it runs:
  1. Tools > Rescan: every downloaded specification against the copy it replaces.
  2. Checks on push: specification files changed by the push, base against head, from the clone. A rule reports the
     breaking changes, or fails the commit on them. Existing rules only report.
- Upload of a YAML specification in Sources.

## Not now
- A specification generated only at run time and absent from the repository: the Tools rescan covers it after a deploy.
- Which of our tests or services use the removed field.
