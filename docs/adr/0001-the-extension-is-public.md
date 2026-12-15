# 0001. The extension is public

## Status

Proposed, 2026-12-15, by the campaign quality worker (backlog A5). Becomes accepted when Mark answers campaign decision O3 with (a), "it should be public", and approves this branch.

## Context

`manifest.yaml` said `visibility: private`, but the registry lists `@puddleworks/ami-lineage` 2026.12.07.1 as public (`isPrivate: false` from `https://swamp-club.com/api/v1/extensions/@puddleworks/ami-lineage`, 15 Dec), its page loads for anyone, and this repository is public on GitHub. A republish keeps the visibility already published, so the manifest's value changed nothing; it only told readers the opposite of what is true. The showcase for this extension asks viewers to install it.

## Decision

`manifest.yaml` says `visibility: public`, matching the registry.

## Consequences

The manifest now describes what users see. A later publish stays public, as it would have anyway. If Mark wants the extension private instead (O3 b), this record is rejected and the registry visibility must be changed there, not in the manifest.
