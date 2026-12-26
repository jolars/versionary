# Changelog

## [1.14.0](https://github.com/jolars/versionary/compare/v1.13.0...v1.14.0) (2026-12-26)

### Features

- credit only first-time contributors in GitHub release notes by default ([`d269f3f`](https://github.com/jolars/versionary/commit/d269f3f14351d13380537e6cd7721b71e83f0468))

## [1.13.0](https://github.com/jolars/versionary/compare/v1.12.0...v1.13.0) (2026-12-17)

### Features

- summarize release plans and outcomes on pull requests ([`d6b12ed`](https://github.com/jolars/versionary/commit/d6b12edd28aac2ce9e1131c1cd5974800e310671))
- credit contributors in GitHub releases ([`3539528`](https://github.com/jolars/versionary/commit/3539528a0969c9a369003fc871db39dd4d2cb1f3))

### Bug Fixes

- prepare a corrective PR for stale releases ([`d54f479`](https://github.com/jolars/versionary/commit/d54f479fbb85adba2f73e47bb1a2d04326c32487))

## [1.12.0](https://github.com/jolars/versionary/compare/v1.11.1...v1.12.0) (2026-12-17)

### Features

- support path-only Rust dependency updates ([`d2d01f5`](https://github.com/jolars/versionary/commit/d2d01f581b0d304e152e4b3cd28ea180665cdccc))
- support tag-only package releases ([`dbe7a4e`](https://github.com/jolars/versionary/commit/dbe7a4e9f5068783e122b97be9e2871445dba6a9))

### Bug Fixes

- block stale release PRs before publishing ([`a9be228`](https://github.com/jolars/versionary/commit/a9be228a6725e617459d67f8d8df00fa294aeb08))

## [1.11.1](https://github.com/jolars/versionary/compare/v1.11.0...v1.11.1) (2026-12-01)

### Bug Fixes

- retry transient GitHub pull request listing failures ([`5ee5501`](https://github.com/jolars/versionary/commit/5ee550190b547ab42bca30af9de1a48354feb91c))
- add correct flake lock ([`b8c4fc6`](https://github.com/jolars/versionary/commit/b8c4fc6669b6c09f4e19cdbc5ef3c388ef00685e))

## [1.11.0](https://github.com/jolars/versionary/compare/v1.10.0...v1.11.0) (2026-11-13)

### Features

- support `{{date}}` in regex replacements ([`82e68dd`](https://github.com/jolars/versionary/commit/82e68ddac536e26dbff34baf3dede7b976520d5a))

## [1.10.0](https://github.com/jolars/versionary/compare/v1.9.0...v1.10.0) (2026-11-03)

### Features

- support per-package release modes ([`a09e593`](https://github.com/jolars/versionary/commit/a09e5933f80c4bc8e5372651984ec25c7d39e6f3))

## [1.9.0](https://github.com/jolars/versionary/compare/v1.8.0...v1.9.0) (2026-10-29)

### Features

- add configurable checks for release PRs ([`5333fee`](https://github.com/jolars/versionary/commit/5333feed4b4aa4f63330542369adcd368ef9fff3))

## [1.8.0](https://github.com/jolars/versionary/compare/v1.7.1...v1.8.0) (2026-10-28)

### Features

- support external release workflows ([`3754ab4`](https://github.com/jolars/versionary/commit/3754ab4db468b4a9d7ad4fc784a6afad6fde8e03))

### Bug Fixes

- recover squashed and subsequent releases ([`411284f`](https://github.com/jolars/versionary/commit/411284fc203e5cdb82794e13c094ae00602378f5))

## [1.7.1](https://github.com/jolars/versionary/compare/v1.7.0...v1.7.1) (2026-10-27)

### Bug Fixes

- **python:** discover nested package versions ([`c6d5732`](https://github.com/jolars/versionary/commit/c6d5732fac651405a9f3425b4d37b8c8bbb05130))
- **rust:** preserve locked dependency versions ([`f0a928b`](https://github.com/jolars/versionary/commit/f0a928bed1d02faa812a6e7c0c00eb9bd384c478)), fixes [#108](https://github.com/jolars/versionary/issues/108)

## [1.7.0](https://github.com/jolars/versionary/compare/v1.6.1...v1.7.0) (2026-10-26)

### Features

- support commit exclusions and corrections ([`248a0fb`](https://github.com/jolars/versionary/commit/248a0fb8ae3012c0919d8435a4c9002991f837ce))

### Bug Fixes

- **deps:** update Vue to fix SSR XSS ([`896d15d`](https://github.com/jolars/versionary/commit/896d15d0d80b3e8b4ea2b4689dafaa2521993ac8))

## [1.6.1](https://github.com/jolars/versionary/compare/v1.6.0...v1.6.1) (2026-10-19)

### Bug Fixes

- use package names in NEWS headings ([`c530021`](https://github.com/jolars/versionary/commit/c530021033ab4612773b73bc44badab16ae53c26)), fixes [#105](https://github.com/jolars/versionary/issues/105)
- wait for npm before advancing action tags ([`0fc8690`](https://github.com/jolars/versionary/commit/0fc86903b654a1257e2935108e2ed7e3d1c1de1f))

## [1.6.0](https://github.com/jolars/versionary/compare/v1.5.0...v1.6.0) (2026-09-30)

### Features

- **changelog:** add blankline after headings ([`623af22`](https://github.com/jolars/versionary/commit/623af22272735bb67b23565e9c8fd2260c9d00e7))

### Bug Fixes

- preserve release branch push diagnostics ([`518ba67`](https://github.com/jolars/versionary/commit/518ba6726a6f993177c44c2189a819e6f55711e9)), fixes [#101](https://github.com/jolars/versionary/issues/101)

## [1.5.0](https://github.com/jolars/versionary/compare/v1.4.1...v1.5.0) (2026-09-29)

### Features
- configure latest status for maintenance releases ([`7d5e4cf`](https://github.com/jolars/versionary/commit/7d5e4cfd4d5e78064941d76af89df5901c66d29c)), closes [#98](https://github.com/jolars/versionary/issues/98)

### Bug Fixes
- resolve Rust workspace release names correctly ([`98f3329`](https://github.com/jolars/versionary/commit/98f332965f38de37ea29b2db66b76661fa90b513))

## [1.4.1](https://github.com/jolars/versionary/compare/v1.4.0...v1.4.1) (2026-09-16)

### Bug Fixes
- skip forks without a release token ([`f05b150`](https://github.com/jolars/versionary/commit/f05b150298fe5ab6aa7c9cb0ecad10a8fbac62a4))
- publish direct releases in one run ([`3922ca1`](https://github.com/jolars/versionary/commit/3922ca142b9bae3627c93a39b95feedeb775c2d9))

## [1.4.0](https://github.com/jolars/versionary/compare/v1.3.0...v1.4.0) (2026-09-07)

### Features
- **config:** support per-package draft releases ([`694d86e`](https://github.com/jolars/versionary/commit/694d86e046da426dc69905806cd2ca27af9b3f58)), closes [#91](https://github.com/jolars/versionary/issues/91)

### Bug Fixes
- **verify:** allow package-only monorepos ([`beb4b83`](https://github.com/jolars/versionary/commit/beb4b8307b817bcc757469e29ae83c5e5213c0b4)), fixes [#90](https://github.com/jolars/versionary/issues/90)
- **python:** refresh nested lockfiles ([`f0cd230`](https://github.com/jolars/versionary/commit/f0cd2303e3c5cc2ff51b91437d522a355e4ab346)), fixes [#89](https://github.com/jolars/versionary/issues/89)
- **config:** deprecate pre-major alias ([`3b816c1`](https://github.com/jolars/versionary/commit/3b816c1db48350f96bfefe4a9c27cd519f0b7738))

## [1.3.0](https://github.com/jolars/versionary/compare/v1.2.0...v1.3.0) (2026-09-05)

### Features
- wire pre-major bump policy ([`0ff9871`](https://github.com/jolars/versionary/commit/0ff98713649d01d107f575566ba4bcdde9a972df))

## [1.2.0](https://github.com/jolars/versionary/compare/v1.1.0...v1.2.0) (2026-09-01)

### Features
- **r:** display full x.y.z versions ([`1dbb957`](https://github.com/jolars/versionary/commit/1dbb957ba77a0c92ed0d1c22d850808ae7b816a1))

### Bug Fixes
- **action:** publish stale release commits ([`4c8ac29`](https://github.com/jolars/versionary/commit/4c8ac291bfe21aea5c355f465449ddd99acb87e0))

## [1.1.0](https://github.com/jolars/versionary/compare/v1.0.1...v1.1.0) (2026-08-28)

### Features
- expose ordered release targets ([`4c35593`](https://github.com/jolars/versionary/commit/4c3559311f0eb53918ac61bdc31cbf5f61c0260b))
- add separate package release PRs ([`afd0310`](https://github.com/jolars/versionary/commit/afd03100d99e812fd353e7d90c374e6f7da62226))
- add cmake version strategy ([`8441c03`](https://github.com/jolars/versionary/commit/8441c030e5ff15a7bc291031d1882d63478755c1))
- **artifact-rules:** add expected match counts ([`6edddd1`](https://github.com/jolars/versionary/commit/6edddd1a2dee5603953d400b13996439eec64f77))

### Bug Fixes
- **release:** recover untagged pending releases ([`91928b7`](https://github.com/jolars/versionary/commit/91928b76918f3e2f57d5f442f398612cc4a09f6b))
- **action:** ship stale-run guard ([`f139bd5`](https://github.com/jolars/versionary/commit/f139bd5a3f831678cc240ea12c1a5f16d72b8b85))
- **ci:** refresh nixpkgs lock ([`4306b74`](https://github.com/jolars/versionary/commit/4306b74a137b2812711a624f6393d44eef907db7))

## [1.0.1](https://github.com/jolars/versionary/compare/v1.0.0...v1.0.1) (2026-08-12)

### Bug Fixes
- report root release from its own package plan ([`2ff8149`](https://github.com/jolars/versionary/commit/2ff8149e32fa802dfe2942321a8c23a813fef0f7))

## [1.0.0](https://github.com/jolars/versionary/compare/v0.32.0...v1.0.0) (2026-08-07)

### Breaking changes
- remove deprecated APIs and config keys ([`ae5d264`](https://github.com/jolars/versionary/commit/ae5d2647c6d7d2e5856f5819a8686bb05ed4fe08))
- force releases for stale published dependencies ([`4e4f4b9`](https://github.com/jolars/versionary/commit/4e4f4b9a7d26aa8eba53648a573468b3efdc9344)), closes [#77](https://github.com/jolars/versionary/issues/77)

### Features
- remove deprecated APIs and config keys ([`ae5d264`](https://github.com/jolars/versionary/commit/ae5d2647c6d7d2e5856f5819a8686bb05ed4fe08))
- force releases for stale published dependencies ([`4e4f4b9`](https://github.com/jolars/versionary/commit/4e4f4b9a7d26aa8eba53648a573468b3efdc9344)), closes [#77](https://github.com/jolars/versionary/issues/77)
- **plan:** support Release-As footer to pin next version ([`10c2914`](https://github.com/jolars/versionary/commit/10c29141bca14c74601d10c1bb236b108c5cc396))

## [0.32.0](https://github.com/jolars/versionary/compare/v0.31.0...v0.32.0) (2026-07-04)

### Features
- **artifact-rules:** support templated regex replacement ([`1bc89e5`](https://github.com/jolars/versionary/commit/1bc89e5cbf2bf3e6135ae7f50c737a843217edc0)), closes [#68](https://github.com/jolars/versionary/issues/68)

### Bug Fixes
- **pr:** honor r-news format in single-package PR body ([`d8004c0`](https://github.com/jolars/versionary/commit/d8004c047d6099d2849b0a34bea4bcb94398106a))
- **deps:** bump vite to 8 and esbuild to 0.28.1 ([`b571e22`](https://github.com/jolars/versionary/commit/b571e2226e2afdf8ecc2f34836fd20e9166fec81))

## [0.31.0](https://github.com/jolars/versionary/compare/v0.30.0...v0.31.0) (2026-06-14)

### Features
- **strategies:** add julia strategy ([`3d55271`](https://github.com/jolars/versionary/commit/3d552712d39615098bf937809efd87fb681f3f0d))
- add `allow-stable-major` to package-level options ([`73eab63`](https://github.com/jolars/versionary/commit/73eab63d5c405df1445c51596c49dc19c094a50e))

### Bug Fixes
- handle R NEWS.md convention for manual releases ([`7aced72`](https://github.com/jolars/versionary/commit/7aced726d85a959d886915eac182cf6a7a61978b))
- add missing follows entry in schema ([`9244e49`](https://github.com/jolars/versionary/commit/9244e49a20c97469f3fcfaf67c0c8a0abb7d7685))

## [0.30.0](https://github.com/jolars/versionary/compare/v0.29.0...v0.30.0) (2026-06-11)

### Features
- add top-level `exclude-paths` ([`9ef29fe`](https://github.com/jolars/versionary/commit/9ef29fec8f1ba485f475afa58e2079ed8ed81b9f))

### Bug Fixes
- **release:** publish only the current PR's targets, not the full baseline ([`6030fcb`](https://github.com/jolars/versionary/commit/6030fcbe42d5010b473b365466d38790e59e4881))
- **release:** stop re-posting reference comments for existing releases ([`8aa37e5`](https://github.com/jolars/versionary/commit/8aa37e5db7fb560827f3a085689b903b7da1d3fb))

## [0.29.0](https://github.com/jolars/versionary/compare/v0.28.2...v0.29.0) (2026-06-04)

This release features a redesign of the manual changelog entries, deprecating
the use of `NEXT_RELEASE.md` in favor of directly writing these changelogs into
the `CHANGELOG.md` file (or whatever file name is configured). This makes
versionary compatible with keep-a-changelog style changelogs, and allows users
to highlight important changes in the changelog itself.

### Features
- redesign manual changelog entries ([`5c32e52`](https://github.com/jolars/versionary/commit/5c32e52c75d65424681a234ff1743d491dd46b74))

## [0.28.2](https://github.com/jolars/versionary/compare/v0.28.1...v0.28.2) (2026-06-02)

### Bug Fixes
- **action:** convert action entrypoint to ESM ([`1351401`](https://github.com/jolars/versionary/commit/1351401295e809e7f1180a8fb071a614a9f2dc7f))

## [0.28.1](https://github.com/jolars/versionary/compare/v0.28.0...v0.28.1) (2026-06-02)

### Bug Fixes
- switch to smol-toml to handle the TOML 1.0 spec ([`89de8c2`](https://github.com/jolars/versionary/commit/89de8c24b2fc5e30a750fb525c41a730bc005a91))

## [0.28.0](https://github.com/jolars/versionary/compare/v0.27.0...v0.28.0) (2026-06-01)

### Features
- merge issue and pr comments into one ([`dd2351e`](https://github.com/jolars/versionary/commit/dd2351e21c79cb527a1a85cb140c7fc3ea89d917))

### Bug Fixes
- enforce blankline before section headings in changelog ([`cf32fdd`](https://github.com/jolars/versionary/commit/cf32fddddecded2f3c0431b967e29b4b5be1f357))

## [0.27.0](https://github.com/jolars/versionary/compare/v0.26.1...v0.27.0) (2026-05-27)

### Features
- use github actions as default committer ([`cd1aa88`](https://github.com/jolars/versionary/commit/cd1aa8896c28cc3fb3cc58ec6216c40986cc5ec7))
- add versionary link in issue/pr comment ([`55a935f`](https://github.com/jolars/versionary/commit/55a935fadb4f561298769ebf970b43f5dc2f6f92))
## [0.26.1](https://github.com/jolars/versionary/compare/v0.26.0...v0.26.1) (2026-05-09)

### Bug Fixes
- don't use `.` for root package name ([`c070b60`](https://github.com/jolars/versionary/commit/c070b601f16e803560954715e2ad3651731b6b4e))
## [0.26.0](https://github.com/jolars/versionary/compare/v0.25.0...v0.26.0) (2026-05-07)

### Features
- **python:** allow `__init__.py` in tandem ([`45daa9e`](https://github.com/jolars/versionary/commit/45daa9ea0d6ab8c38e7a48d3709ec942c561b122))

### Bug Fixes
- don't error on missing Cargo.toml in composite python+rust ([`6c00450`](https://github.com/jolars/versionary/commit/6c004503562b8fe24662aa6e5b0618ff3d71f33a))
## [0.25.0](https://github.com/jolars/versionary/compare/v0.24.0...v0.25.0) (2026-05-07)

### Features
- add composite composable strategies ([`4263eb2`](https://github.com/jolars/versionary/commit/4263eb2a73644d366066ac2ca2e4653a9091f4f2))
## [0.24.0](https://github.com/jolars/versionary/compare/v0.23.1...v0.24.0) (2026-05-07)

### Features
- add a python strategy ([`c4c5d78`](https://github.com/jolars/versionary/commit/c4c5d78524acd5fd330dfb6d3d5a724dc2b28cea))
## [0.23.1](https://github.com/jolars/versionary/compare/v0.23.0...v0.23.1) (2026-05-05)

### Bug Fixes
- render dependency section in changelog ([`8962560`](https://github.com/jolars/versionary/commit/8962560d78644b4b64560e5f8af1777d5add1e65))
## [0.23.0](https://github.com/jolars/versionary/compare/v0.22.0...v0.23.0) (2026-05-05)

### Features
- add `follows` option for declaring package-deps ([`4b4482c`](https://github.com/jolars/versionary/commit/4b4482cd798c56ec2c16c527ad9d583b6d4138f3))
## [0.22.0](https://github.com/jolars/versionary/compare/v0.21.0...v0.22.0) (2026-05-04)

### Features
- add manual release notes through `NEXT_RELEASE.md` ([`d976edd`](https://github.com/jolars/versionary/commit/d976edd29758d1193b47885aa7d3a33badd6b033))
- allow `@` in json path ([`b7b1eef`](https://github.com/jolars/versionary/commit/b7b1eef804dae062642c03d17cf4d27836537b2e))
## [0.21.0](https://github.com/jolars/versionary/compare/v0.20.2...v0.21.0) (2026-04-28)

### Features
- allow wildcards in json updater ([`e7a65d7`](https://github.com/jolars/versionary/commit/e7a65d796a9cb0df8e68f2ef0b8226f907bc390e))
## [0.20.2](https://github.com/jolars/versionary/compare/v0.20.1...v0.20.2) (2026-04-27)

### Bug Fixes
- render `perf` commits under Performance Improvements ([`6fedda4`](https://github.com/jolars/versionary/commit/6fedda4b23a695dc32d7b0696407fe81a83cdd90))
## [0.20.1](https://github.com/jolars/versionary/compare/v0.20.0...v0.20.1) (2026-04-25)

### Bug Fixes
- improve empty root rust workspace handling ([`4a196fc`](https://github.com/jolars/versionary/commit/4a196fcee5063033e6a399908063c70f3051560c))
## [0.20.0](https://github.com/jolars/versionary/compare/v0.19.0...v0.20.0) (2026-04-25)

### Features
- handle single-crate rust projects with packages better ([`d2179da`](https://github.com/jolars/versionary/commit/d2179da8d5d4bf1b6253a450f9dcd744303cd633))
- add general strategy for nix files ([`5abf48d`](https://github.com/jolars/versionary/commit/5abf48d272944a88e773cb77b3701bd6025a9427))

### Bug Fixes
- **changelog:** show correct dependency bumps ([`b562691`](https://github.com/jolars/versionary/commit/b562691ade90196341d056ee118f84dc86d098e1))
## [0.19.0](https://github.com/jolars/versionary/compare/v0.18.0...v0.19.0) (2026-04-22)

### Features
- guard against concurrency and race conditions ([`2739163`](https://github.com/jolars/versionary/commit/2739163758a16d6dd8aa977338e586ff5180f533))
- support expl3 latex packages ([`5f12c53`](https://github.com/jolars/versionary/commit/5f12c537a74a37e085677d9d71a9d7f1fc3f48d8))
## [0.18.0](https://github.com/jolars/versionary/compare/v0.17.0...v0.18.0) (2026-04-22)

### Features
- auto-close stale PRs ([`6447c2d`](https://github.com/jolars/versionary/commit/6447c2df6f9ddeab2c140e786649f658359d190e))

### Bug Fixes
- correctly suppress reverts when between releases ([`d6b1779`](https://github.com/jolars/versionary/commit/d6b17790144a9ace66f3096abc05077dc04375e8))
## [0.17.0](https://github.com/jolars/versionary/compare/v0.16.0...v0.17.0) (2026-04-21)

### Features
- **github:** make root release latest ([`f17d860`](https://github.com/jolars/versionary/commit/f17d86019b9ec2ca5b2401242401411d271309dd))
- fail on unknown release strategy ([`8da9ee8`](https://github.com/jolars/versionary/commit/8da9ee87011cc8d2b729c9a35bb39aaf2685ec1f))

### Bug Fixes
- unify changelog creation branches ([`444f4e5`](https://github.com/jolars/versionary/commit/444f4e5dc72012ab092236d03c9b07d6dd1bc94d))
## [0.16.0](https://github.com/jolars/versionary/compare/v0.15.1...v0.16.0) (2026-04-20)

### Features
- **strategies:** add latex strategy ([`ff225d2`](https://github.com/jolars/versionary/commit/ff225d296f5fba2fa40d445c1c06cce95d6e95ce))
- merge fixing and closing phrases in changelogs ([`7a57758`](https://github.com/jolars/versionary/commit/7a577582c16f3443b94bb13aac1de14bde1dc38d))

### Bug Fixes
- deduplicate "fixes #<issue>" notes ([`e6c895e`](https://github.com/jolars/versionary/commit/e6c895e4d47b9adec5f497f3bdfab99372d3d835))

## [0.15.1](https://github.com/jolars/versionary/compare/v0.15.0...v0.15.1) (2026-04-19)

### Bug Fixes
- handle leaky gitpath spec filtering ([`adac8ac`](https://github.com/jolars/versionary/commit/adac8ac28dec76539c6e250e66be431d266c61bc))

## [0.15.0](https://github.com/jolars/versionary/compare/v0.14.1...v0.15.0) (2026-04-19)

### Features
- don't update PR if no changes ([`6d88cf9`](https://github.com/jolars/versionary/commit/6d88cf97fd99f5cae97ba52a716f06d1203270ce))

### Bug Fixes
- handle github's set of issue/pr keywords ([`1c2dfda`](https://github.com/jolars/versionary/commit/1c2dfdab67fe78a076a7aa52135a22853436c020))

## [0.14.1](https://github.com/jolars/versionary/compare/v0.14.0...v0.14.1) (2026-04-18)

### Bug Fixes
- omit reverted chores from changelog ([`1f31a46`](https://github.com/jolars/versionary/commit/1f31a46f514e069749361fab7fcf7e88b3310f6d))

## [0.14.0](https://github.com/jolars/versionary/compare/v0.13.0...v0.14.0) (2026-04-17)

### Features
- make issue commenting off by default, and add options ([`4a91d6c`](https://github.com/jolars/versionary/commit/4a91d6c1441357665c260f6b42c56be7cf0d6288))
- implement issue commenting on GitHub ([`73264a0`](https://github.com/jolars/versionary/commit/73264a049fd2ea4506b2193798001ea7bb68f289)), closes [#23](https://github.com/jolars/versionary/issues/23)

### Bug Fixes
- **changelog:** fix duplicated entries in changelog ([`6bdc88d`](https://github.com/jolars/versionary/commit/6bdc88d60040ac92ffab3df751ed3735dbd2a913))

## [0.13.0](https://github.com/jolars/versionary/compare/v0.12.0...v0.13.0) (2026-04-17)

### Features
- allow `x.y.z.9000`-type of versions in input ([`7c04884`](https://github.com/jolars/versionary/commit/7c04884d8a36a8ae36daf79c3f355411a29b95fd))

### Bug Fixes
- **changelog:** don't require explicit changelog path ([`15f87fe`](https://github.com/jolars/versionary/commit/15f87feddd60e33d6fa5c883e9041f4e155e8291))

## [0.12.0](https://github.com/jolars/versionary/compare/v0.11.1...v0.12.0) (2026-04-16)

### Features
- **changelog:** add "Dependencies" section ([`f3372b8`](https://github.com/jolars/versionary/commit/f3372b8fe9572fac5438b3c7fb4faaf5c1fdbb79))
- support github draft releases ([`88d48a2`](https://github.com/jolars/versionary/commit/88d48a2cd445e7e8ef03ba632974731d58fa6b8e))
- modularize changelog, improve R strategy ([`e30d0c3`](https://github.com/jolars/versionary/commit/e30d0c3b5ffe1ef0b39c5f658731fe4f334a9291))

### Bug Fixes
- **rust:** don't bump non-related crate ([`4115473`](https://github.com/jolars/versionary/commit/41154732a4bf040683558b32d7dfcdd11dbc092d))
- **changelog:** don't strip changelog title ([`16f6b4f`](https://github.com/jolars/versionary/commit/16f6b4f8cb43f48a0a4454e2123f13b93ecfa587))

## [0.11.1](https://github.com/jolars/versionary/compare/v0.11.0...v0.11.1) (2026-04-16)

### Bug Fixes
- recover from stale or invalid commit hashes ([`13f8496`](https://github.com/jolars/versionary/commit/13f8496c8c2603935d38c7d81ecb12dfcd9f9a76))

## [0.11.0](https://github.com/jolars/versionary/compare/v0.10.0...v0.11.0) (2026-04-16)

### Features
- report reverts separately in changelog ([`c417b2f`](https://github.com/jolars/versionary/commit/c417b2f88fdf49c20a6e321e7d9f9856ca28e5a1))

### Bug Fixes
- correctly publish changelog notes for non-root packages ([`d419317`](https://github.com/jolars/versionary/commit/d4193179a34034a1d25f571cb1825c197987f337))

## [0.10.0](https://github.com/jolars/versionary/compare/v0.9.0...v0.10.0) (2026-04-16)

### Breaking changes
- change review-mode to pr + direct, and make pr default ([`e0975be`](https://github.com/jolars/versionary/commit/e0975bea405240c938cf301b569647f98e669ad5))

### Features
- change review-mode to pr + direct, and make pr default ([`e0975be`](https://github.com/jolars/versionary/commit/e0975bea405240c938cf301b569647f98e669ad5))
- **pr:** shorten pr title ([`578020d`](https://github.com/jolars/versionary/commit/578020d658eb7aac3f0fdc505f5f4f521be913af))
- add `--dry-un` and machine-readable output ([`2bc7143`](https://github.com/jolars/versionary/commit/2bc714376d74352db3d1584e025865f1f62fd992))

### Bug Fixes
- maintain release targets from manifest ([`5330da1`](https://github.com/jolars/versionary/commit/5330da1b909411fbef8ccc639a1761d70a7f6bb5))

## [0.9.0](https://github.com/jolars/versionary/compare/v0.8.2...v0.9.0) (2026-04-16)

### Features
- **strategies:** support per-path changelogs ([`86d1810`](https://github.com/jolars/versionary/commit/86d18101b34d8cdecbe193e2798e327280fc701c))
- **strategies:** handle `version.workspace` for rust ([`cf82384`](https://github.com/jolars/versionary/commit/cf82384367edf76fd38cb09301d2ce80cf407102))

### Bug Fixes
- **domain:** refresh cargo lock files across workspace ([`001b0db`](https://github.com/jolars/versionary/commit/001b0dbcb8496ceea3ef01814a044c7b59781524))

## [0.8.2](https://github.com/jolars/versionary/compare/v0.8.1...v0.8.2) (2026-04-16)

### Bug Fixes
- correctly infer tag for package in path ([`d0a9399`](https://github.com/jolars/versionary/commit/d0a9399fc19dec7a7a3f4dcf6e6f6084c22d064d))

## [0.8.1](https://github.com/jolars/versionary/compare/v0.8.0...v0.8.1) (2026-04-16)

### Bug Fixes
- **action:** actually track action script ([`8ef3b55`](https://github.com/jolars/versionary/commit/8ef3b559c6507fdac91bf23c15d3cd6f29e6b925))

## [0.8.0](https://github.com/jolars/versionary/compare/v0.7.0...v0.8.0) (2026-04-16)

### Features
- **action:** migrate to node ([`57397e6`](https://github.com/jolars/versionary/commit/57397e63eea2ac3e30ba2b235a7fd26115d96157))
- harden detection of release commit ([`c461fa9`](https://github.com/jolars/versionary/commit/c461fa90439ab6ed6145e72a5854cc0249558d75))

### Bug Fixes
- **action:** fix unexpected token error ([`cbbe4f6`](https://github.com/jolars/versionary/commit/cbbe4f68b59be06a552395c15879d7dd4decb647))

## [0.7.0](https://github.com/jolars/versionary/compare/v0.6.0...v0.7.0) (2026-04-16)

### Features
- **config:** replace `jsonpath` with `field-path` ([`90316fc`](https://github.com/jolars/versionary/commit/90316fc7eb3cdff3c391576ff74843da6b68eaa1))
- **rust:** re-generate cargo lock files ([`222ae3f`](https://github.com/jolars/versionary/commit/222ae3fd4098342e4836f4ac9f68af416ea8ce13))

### Bug Fixes
- correctly find correct commit ([`fd64b2d`](https://github.com/jolars/versionary/commit/fd64b2d68b1d469dac0ff6d6508670c94b76b3a5))

## [0.6.0](https://github.com/jolars/versionary/compare/v0.5.0...v0.6.0) (2026-04-16)

### Breaking changes
- change manifest to use kebab-case ([`12c92a5`](https://github.com/jolars/versionary/commit/12c92a50b963af56a27b8bee9cdf52db65291763))
- resolve canonical names for packages ([`58c05cf`](https://github.com/jolars/versionary/commit/58c05cf2cdb650871f4754baf390de46b3744502))

### Features
- change manifest to use kebab-case ([`12c92a5`](https://github.com/jolars/versionary/commit/12c92a50b963af56a27b8bee9cdf52db65291763))
- **action:** change `github-token` to `token` ([`689429d`](https://github.com/jolars/versionary/commit/689429d8e0c9d23ba94b8922b5194af60417e007))
- **action:** use github token for API calls and git pushes ([`043ffc7`](https://github.com/jolars/versionary/commit/043ffc774e93097e2a9603a48ba069032158cad5))
- **pr:** handle monorepos in PR title ([`234a5a9`](https://github.com/jolars/versionary/commit/234a5a919a73c0f7d7f28ea0dd9ffcbba0cfc252))
- resolve canonical names for packages ([`58c05cf`](https://github.com/jolars/versionary/commit/58c05cf2cdb650871f4754baf390de46b3744502))
- **pr:** make main label be package name ([`01644da`](https://github.com/jolars/versionary/commit/01644da0c29f94e71fff6179b42dfc3775c82aa2))

### Bug Fixes
- **strategies:** handle rust cargo dep ([`ce3171f`](https://github.com/jolars/versionary/commit/ce3171f370cb3ff7e633526dbeee48602f30cf1a))

## [0.5.0](https://github.com/jolars/versionary/compare/v0.4.0...v0.5.0) (2026-04-15)

### Features
- add depdency graph handling ([`174be1a`](https://github.com/jolars/versionary/commit/174be1aea9bbf07516fa9abd8e679e71ed272691))
- add proper path scoping for workspaces ([`91ca8da`](https://github.com/jolars/versionary/commit/91ca8da5dc3ed43760249650c0194d278029e54e))
- support paths correctly ([`9a6147e`](https://github.com/jolars/versionary/commit/9a6147efd049b377e5247eb7f6d6765ddf5611f6))
- **action:** change name to versionary action ([`cb757ac`](https://github.com/jolars/versionary/commit/cb757acafa0577badf870bf1758980b44152f6b8))

## [0.4.0](https://github.com/jolars/versionary/compare/v0.3.0...v0.4.0) (2026-04-15)

### Features
- add github action ([`79eff26`](https://github.com/jolars/versionary/commit/79eff2672d990993bcee7023ec4ebf420761c7c5))
- add schema for manifest ([`bd67225`](https://github.com/jolars/versionary/commit/bd67225945844719e228f4187120edff5cd311d5))
- add `manifestVersion` to schema ([`dc8b2ce`](https://github.com/jolars/versionary/commit/dc8b2ce6d064bc8d2a49047878090bcbca914e68))
- drop `notes` field from manifest ([`0f47496`](https://github.com/jolars/versionary/commit/0f474966acb92e2a62f1ba4ead503e71f826940f))
- add yaml, json, toml, regex engines ([`d5f16aa`](https://github.com/jolars/versionary/commit/d5f16aa2b030e481b705e76a7a2db14181dbf569))
- add a strategy for R ([`53156d5`](https://github.com/jolars/versionary/commit/53156d5795b3e6ba57d3455dfa2844cca0683099))
- don't require `version.txt` on node strategy ([`4ee363a`](https://github.com/jolars/versionary/commit/4ee363a60a2f7a3304cf0a0a609f9b787d618cb3))
- implement rust strategy ([`044922a`](https://github.com/jolars/versionary/commit/044922aaa7911c87e54302691ae9741be6456ce8))

## [0.3.0](https://github.com/jolars/versionary/compare/v0.2.0...v0.3.0) (2026-04-15)

### Breaking changes
- default to non-major updates for pre-1.0.0 ([`5939fcc`](https://github.com/jolars/versionary/commit/5939fcc2dc99bf922a330ae3caf9b1f2f178d894))
- reorganize package ([`0a10419`](https://github.com/jolars/versionary/commit/0a1041921dbbddd7df314527af16c9dbe279e5e3))

### Features
- add rety and recovery behavior ([`7502011`](https://github.com/jolars/versionary/commit/750201112df9db8434d319fa39e21133c27faa29))
- implement per-package monorepo mode ([`ba41031`](https://github.com/jolars/versionary/commit/ba41031c6a81b471690f65e6ca5969fa76fcab67))
- improve PR body ([`d542e27`](https://github.com/jolars/versionary/commit/d542e27d64692cddf8bde1ff5971143ab314b502))
- improve the layout of the release PR ([`e62ae2f`](https://github.com/jolars/versionary/commit/e62ae2f60f2ff6e21c2b88cc358bb9a2e1b020a4)), closes [#9](https://github.com/jolars/versionary/issues/9)
- default to non-major updates for pre-1.0.0 ([`5939fcc`](https://github.com/jolars/versionary/commit/5939fcc2dc99bf922a330ae3caf9b1f2f178d894))
- add dedicated conventional commits parser ([`6e94963`](https://github.com/jolars/versionary/commit/6e949636151760404b63ff92e19828d5fa6a2e9a))
- add a node release strategy ([`ecbb7ef`](https://github.com/jolars/versionary/commit/ecbb7efff9e476c5f0e165ec9a0ebbf0cfbaa40e))
- add monorepo mode ([`088429e`](https://github.com/jolars/versionary/commit/088429e8d40213c93e1b062b4aad7f31cfcfdf9c))

### Bug Fixes
- harden github plugin ([`9f73132`](https://github.com/jolars/versionary/commit/9f73132211cb54f929f0763265bbc901a1177194))
- fixes #1 ([`4afa832`](https://github.com/jolars/versionary/commit/4afa832b4cfa38edafc46173b1d756ea401a5b9d))
- harden conventional commits parser ([`bb807da`](https://github.com/jolars/versionary/commit/bb807da2af92487eccb20ae0796f30d75a9260fa))
- use correct git sha filtering ([`3df77e4`](https://github.com/jolars/versionary/commit/3df77e4010b37d7a127d1887c27c5150ec73c237))
- fix git filter command ([`2c77a0e`](https://github.com/jolars/versionary/commit/2c77a0e17d3625c617cb900ca2a91a7b74f650e1))

## [0.2.0](https://github.com/jolars/versionary/compare/v0.1.0...v0.2.0) (2026-04-14)

- feat(changelog): make changelog a bit more detailed ([`7053914`](https://github.com/jolars/versionary/commit/7053914e2062f577c61c469212e3e3da5b93d5fb))
- feat(pr): improve pr looks ([`7a9ab39`](https://github.com/jolars/versionary/commit/7a9ab398f724f50b90492c40443a2e78b40547a0))
- feat: add npm plugin ([`b776b67`](https://github.com/jolars/versionary/commit/b776b677df9a0666dab21b946143e412fae33d72))
- fix(filter): allow perf, but not refactor to cause bump ([`0a7387f`](https://github.com/jolars/versionary/commit/0a7387f90d2c98acdde356420ee583bc1e1a45a6))
- feat: improve PR message ([`a917870`](https://github.com/jolars/versionary/commit/a917870e07f75e91c485c6cc41dbe05c1365d6fe))
- feat: filter commit messages ([`a746eb8`](https://github.com/jolars/versionary/commit/a746eb8571a86064964b2beaf7592c81578c2683))
- fix: track git status ([`b584079`](https://github.com/jolars/versionary/commit/b58407982b6307b24906c6d414dad8bf88148c1a))
- fix: don't be so strict with tracking ([`1e25c19`](https://github.com/jolars/versionary/commit/1e25c191d3ee815a409599a856e190b016894d6c))
- fix: loosen git requirement ([`ad1143f`](https://github.com/jolars/versionary/commit/ad1143ff37b83a05382ca45a9d0c3652d31a4d28))
- fix: refine github + ci setup ([`31a347c`](https://github.com/jolars/versionary/commit/31a347c0534aefcb0e21f36d5b11dae1552846a8))
- fix: trim history based on last tag ([`31e7c76`](https://github.com/jolars/versionary/commit/31e7c7695d10d562d09a5e2450730d169af6b7d9))
- feat: simplify github integration ([`4dac6df`](https://github.com/jolars/versionary/commit/4dac6df8cff0cf35e6f2ff455681a0aaf611c34f))
- feat: integrate github pr plugin ([`61b5467`](https://github.com/jolars/versionary/commit/61b546704df501400d213ac09e1e585f12c66fdb))
- feat: add agnostic core + release flow plugin config ([`1373ba4`](https://github.com/jolars/versionary/commit/1373ba48c15fe5ac66c14aeacf46e16515a24430))
- fix: make it one rolling release ([`72f2c71`](https://github.com/jolars/versionary/commit/72f2c71c4684307f8b2ff6109cf345b9b9289063))
- fix: filter out previous commits ([`f1dd57f`](https://github.com/jolars/versionary/commit/f1dd57f9800695b6af67397209c610680177ef5e))
- fix: ignore chore commits ([`17a132b`](https://github.com/jolars/versionary/commit/17a132bba973a47a6940e82f079b57afd424c3bf))
- feat: setup MWP ([`b373a9c`](https://github.com/jolars/versionary/commit/b373a9c2141c581db48d0f7d5dba08174e8acb54))
- feat: add basic architecture for package ([`9af7844`](https://github.com/jolars/versionary/commit/9af7844f1731b0fbd2e79e14f833e68e5d30decf))
