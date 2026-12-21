#!/usr/bin/env bash
set -euo pipefail

echo "Running FixMate automated test suite..."
NODE_ENV=test node --test tests/*.test.js
