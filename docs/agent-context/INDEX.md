# Agent Context Index

Authoritative entrypoint for AI coding agents to discover repository topology, service boundaries, and dependency relationships.

## Context Maps

- [`service-map.md`](service-map.md): High-level system architecture, service responsibilities, and directory locations.
- [`dependency-map.md`](dependency-map.md): Blast radius analysis, dependency graphs, and multi-package flow paths.
- `generated/`: Machine-generated repository graphs and symbol registries.

## Progressive Loading Guide

When given a task:
1. Check `service-map.md` to identify all affected subsystems.
2. Check `dependency-map.md` to discover cross-service ripple effects before editing.
3. Use `.agents/skills/cross-service-change/` if changes touch multiple packages or interface contracts.
