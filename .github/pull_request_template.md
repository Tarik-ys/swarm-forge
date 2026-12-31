## Summary

Describe what this pull request changes and why.

## Type of Change

- [ ] Bug fix (non-breaking change fixing an issue)
- [ ] New feature (non-breaking change adding functionality)
- [ ] New IDE adapter
- [ ] Community skill or stack preset addition (`registry/`)
- [ ] Breaking change (fix or feature changing existing public APIs or CLI contracts)
- [ ] Documentation or CI improvement

## Related Issue

Closes #(issue number)

## Verification Checklist

Run the full verification suite locally before requesting review:

- [ ] `npm run typecheck` passes with zero errors
- [ ] `npm run lint` passes with zero errors or warnings
- [ ] `npm test` passes with all existing and new tests green
- [ ] `npm run build` succeeds cleanly (`dist/cli.js`, `dist/index.js`, `dist/index.d.ts`)
- [ ] `npm run validate:registry` passes with bidirectional parity and zero rule conflicts
- [ ] All code, comments, tests, and documentation are in English with zero `TODO`, `FIXME`, or placeholder stubs
- [ ] Documentation (`README.md`, `CHANGELOG.md`) updated if CLI flags, schemas, adapters, or registry entries changed

## Additional Notes for Reviewers

Highlight any design trade-offs, backwards-compatibility considerations, or manual smoke tests performed.
