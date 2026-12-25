#!/bin/sh
set -eu
runtime="$PWD/.data/harness-env"
if [ ! -x "$runtime/bin/python" ]; then
 uv venv "$runtime" --python 3.12
fi
uv pip install --python "$runtime/bin/python" -r tests/benchmarks/requirements-harness.txt
env -i HOME="$PWD/.data" PATH="$runtime/bin:/usr/bin:/bin" "$runtime/bin/python" -I tests/benchmarks/harness.py
