# Updating the maintained OpenSide branch

Keep the upstream mirror separate from the branch containing the fixes. In a clone of the fork, fetch both sources and prepare a review branch. Git 2.38 or newer with merge-tree --write-tree is required.

```bash
git fetch origin fix/meeting-upload-recovery
git fetch https://github.com/rinkitadhana/openside.git main
incoming=$(git rev-parse FETCH_HEAD)
git switch fix/meeting-upload-recovery
git merge --ff-only origin/fix/meeting-upload-recovery
branch=$(bash scripts/stage-upstream.sh HEAD "$incoming") || exit 1
git diff --stat HEAD "$branch"
```

The script writes only a local review branch. It verifies the meeting uploader, preview worker and browser replay patches in a temporary index. Missing history, conflicts or changes too close to protected lines stop staging. A stop can also mean that upstream has fixed the same issue differently. Review it before intentionally replacing the baseline.

Review the diff, including migrations, before running a candidate. Use a separate checkout and follow [the network replay instructions](../web/scripts/recording-network.md). Build the core and web clients. Confirm preview generation, the original media settings and any private deployment patches. These checks do not guarantee unchanged behavior in code outside the patches.

After testing, fast-forward the maintained branch to the reviewed candidate and push that branch normally. Keep private configuration and host changes outside the public fork. Updating the mirror alone does not release these changes or update any running installation.
