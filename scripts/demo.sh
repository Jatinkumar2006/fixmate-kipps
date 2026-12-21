#!/usr/bin/env bash
set -euo pipefail

export DEMO_MODE=true
export MOCK_CALLS=true
export ACTIVE_CHANNEL=voice

node scripts/demo.js
