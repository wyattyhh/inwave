# Repo private; wave-core stays internal for now

Wyatt, 2026-12-30: make the repository closed-source; wave-core
stays inside the project for now (extraction/open-source deferred,
module boundary still kept clean).

Consequence: WorkBuddy agents can no longer clone the public repo.
Briefs must ship a source snapshot (tarball) with the task, or the
agent works from the previous clone plus applied diffs. Lucy applies
returned diffs and pushes as before.
