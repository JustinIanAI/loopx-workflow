#!/usr/bin/env bash
_n="${0##*/}"
if [[ "$0" == */* ]]; then _d="${0%/*}"; else _d="."; fi
source "$_d/.${_n}.body.sh"
