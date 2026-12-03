#!/bin/sh
# MAPL - Digital Shift Communication: start script for Linux / macOS.
# Runs server.py from this folder; extra arguments are passed on
# (e.g. ./start_server.sh --no-browser).
cd "$(dirname "$0")" && exec python3 server.py "$@"
