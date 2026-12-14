#!/usr/bin/env bash
set -u
_n="${0##*/}"
if [[ "$0" == */* ]]; then _d="${0%/*}"; else _d="."; fi
exec node "$_d/.${_n}.body.js" "$@"
