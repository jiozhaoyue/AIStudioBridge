# AIStudioBridge Release Guide (RELEASING)

**English** | [简体中文](./RELEASING_cn.md)

Zero `dist/` in git; pure TypeScript with zero runtime dependencies, bundled via `esbuild` in CI.

## Three-Track Versioning
| Track | Trigger | Git Tag | Artifacts |
| --- | --- | --- | --- |
| **Stable** | Push `vX.Y.Z` | `v0.1.0` | `AIStudioBridge.user.js`, `AIStudioBridge-mv3.zip`, `SHA256SUMS.txt`, SLSA Attestation |
| **Prerelease** | Push `vX.Y.Z-{alpha,beta,rc}.N` | `v0.1.0-rc.1` | GitHub Prerelease |
| **Dev** | Push `main` | None | CI verify + Docs site update |

## Version Alignment
Keep Git Tag (`vX.Y.Z`), `package.json`, and `extension/manifest.json` identical before tagging.
