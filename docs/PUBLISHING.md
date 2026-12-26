# GitHub and Obsidian Community release checklist

Release line: 1.0.x. Automation cannot publish without repository access, a signed-in GitHub account and the community submission form.

1. Create/confirm the public GitHub repository and update `manifest.json.authorUrl` to the real project URL.
2. Confirm `manifest.json` id `snapvault-sync`, version `1.0.5`, minAppVersion `1.11.4`, fundingUrl and `versions.json`.
3. Commit README, CHANGELOG, LICENSE, manifest and source.
4. Create GitHub release tag `1.0.5`; attach the desktop and universal zips plus SHA256SUMS.
5. In a clean test vault, verify desktop and Android/iOS installs with real OSS before marking a release stable.
6. Submit the repository to the Obsidian community plugin directory; it expects root manifest.json, versions.json, main.js built artifact and release assets.

Do not commit AccessKey secrets, test OSS credentials or private vault data.
