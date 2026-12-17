// EUDIPLO_RELEASE_VERSION_ONLY=true keeps only the plugins that determine the
// next version and its notes. The version check of Versioned Release
// (prepare-release) sets it: the other plugins verify publishing rights in
// verifyConditions, and npm grants them only in the `release` environment.
const VERSION_ONLY_PLUGINS = new Set([
    '@semantic-release/commit-analyzer',
    '@semantic-release/release-notes-generator',
]);

const plugins = [
    ['@semantic-release/commit-analyzer', {
        preset: 'angular',
        releaseRules: [
            { type: 'docs', scope: 'README', release: 'patch' },
            { type: 'fix', release: 'patch' },
            { type: 'feat', release: 'minor' },
            { type: 'perf', release: 'patch' },
            { type: 'refactor', release: 'patch' },
            { breaking: true, release: 'major' },
        ],
        parserOpts: {
            noteKeywords: ['BREAKING CHANGE', 'BREAKING CHANGES'],
        },
    }],
    ['@semantic-release/release-notes-generator', {
        preset: 'angular',
        parserOpts: {
            noteKeywords: ['BREAKING CHANGE', 'BREAKING CHANGES', 'BREAKING'],
        },
        writerOpts: {
            commitsSort: ['subject', 'scope'],
        },
    }],
    ['@semantic-release/changelog', {
        changelogFile: 'CHANGELOG.md',
        changelogTitle: '# EU Diplo Changelog',
    }],
    [
        '@semantic-release/exec',
        {
            prepareCmd: 'node scripts/sync-sdk-version.js ${nextRelease.version} && node apps/cli/scripts/sync-cli-version.cjs ${nextRelease.version}',
            publishCmd: 'chmod +x scripts/release-docker.sh && DOCKER_RELEASE_VERSION=${nextRelease.version} ./scripts/release-docker.sh',
        },
    ],
    ['@semantic-release/npm', {
        pkgRoot: 'packages/eudiplo-sdk-core',
    }],
    [
        '@semantic-release/exec',
        {
            publishCmd: 'node apps/cli/scripts/publish-cli.cjs latest',
        },
    ],
    ['@semantic-release/github', {
        assets: [
            {
                path: 'release/*-linux-x64.tar.gz',
                label: 'EUDIPLO CLI — Linux x64',
            },
            {
                path: 'release/*-linux-arm64.tar.gz',
                label: 'EUDIPLO CLI — Linux ARM64',
            },
            {
                path: 'release/*-macos-arm64.tar.gz',
                label: 'EUDIPLO CLI — macOS ARM64',
            },
            {
                path: 'release/*-windows-x64.zip',
                label: 'EUDIPLO CLI — Windows x64',
            },
            {
                path: 'release/SHA256SUMS.txt',
                label: 'SHA256 checksums',
            },
            {
                path: 'release/provenance.sigstore.json',
                label: 'Signed build provenance (Sigstore bundle)',
            },
        ],
        addReleases: 'bottom',
        successComment: '🎉 This PR is included in version ${nextRelease.version}',
        failComment: '❌ semantic-release failed',
        releasedLabels: ['released'],
    }],
];

module.exports = {
    branches: ['main'],
    ci: true,
    plugins:
        process.env.EUDIPLO_RELEASE_VERSION_ONLY === 'true'
            ? plugins.filter(([name]) => VERSION_ONLY_PLUGINS.has(name))
            : plugins,
};
