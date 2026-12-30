# Repo private; wave-core stays internal for now

Wyatt, 2026-12-30: make the repository closed-source; wave-core
stays inside the project for now (extraction/open-source deferred,
module boundary still kept clean).

Consequence: WorkBuddy agents can no longer clone the public repo.
Briefs must ship a source snapshot (tarball) with the task, or the
agent works from the previous clone plus applied diffs. Lucy applies
returned diffs and pushes as before.

## Physics engines (Wyatt, 2026-12-30)

- cannon-es: rigid bodies, forces, impulses, fixed timestep —
  lightweight, suitable as reference material.
- Rapier: rigid bodies, collisions, constraints, simulation — more
  complete, but not to be adopted wholesale.

Verdict unchanged: no physics engine adopted now. Board buoyancy,
paddle thrust/inertia, whitewater push and pearl behaviour stay
custom closed-form systems against the analytic wave equation. If a
future brief depends on cannon-es/Rapier patterns, Lucy personally
reads the integrator/timestep source first and distils parameters
and acceptance criteria before assigning DeepSeek. Reconsider an
engine only if scope changes to many colliding bodies, articulated
constraints/ragdoll, or reef/other-surfer collisions custom code
cannot handle cleanly.
