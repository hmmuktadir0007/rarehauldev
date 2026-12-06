#!/bin/sh
# Install the repo's git hooks (spec §14: pre-commit secret scanner).
#   sh scripts/install-hooks.sh
set -e
cd "$(dirname "$0")/.."
mkdir -p .git/hooks
cp .githooks/pre-commit .git/hooks/pre-commit
chmod +x .git/hooks/pre-commit scripts/secret-scan.mjs
echo "Installed .git/hooks/pre-commit (secret scan on staged files)."
echo "If gitleaks is installed it runs too; otherwise scripts/secret-scan.mjs is the scanner."
