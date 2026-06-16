---
id: ske-o7cs
status: closed
deps: [ske-nj5a]
links: []
created: 2026-06-11T15:19:17Z
type: feature
priority: 1
assignee: Jens Kouros
parent: ske-ba2t
tags: [backend, storage]
---
# Implement sketch storage and HTTP API

Implement local persistence for sketches and a JSON/asset HTTP API used by the web UI and pi extension.

## Design

Sketch directory layout: <workspace>/.pi/sketches/<id>/sketch.excalidraw, sketch.png, sketch.svg, notes.md, metadata.json. Standalone mode falls back to ~/.pi/sketchpad/sketches. API endpoints: list sketches, create/open sketch, save scene, export assets, read asset, mark latest.

## Acceptance Criteria

API can create/list/read/update sketches, persists JSON and PNG to disk, handles project workspace paths safely, and returns stable sketch IDs/paths.

