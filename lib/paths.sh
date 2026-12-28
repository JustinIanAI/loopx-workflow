#!/usr/bin/env bash
# ==============================================================================
# lib/paths.sh: loopx-workflow 唯一路径锚定与运行沙箱模块 (ADR-0007 / D1 / D2)
#
# 职责边界：
#   - 只管理 loopx-workflow 编排层自身路径与运行目录；不触碰 LoopX 原生运行态。
#   - 区分 WORKFLOW_ROOT（脚本/技能静态资产）与 REPO_ROOT（被操作的目标 Git 仓库）。
#   - 统一提供 wf_run_dir / wf_cleanup、wf_require_registry（canonical project registry）、
#     REGISTRY_ARGS 数组（支持含空格路径）与 wf_codex_home。
# ==============================================================================

if [[ -z "${_WF_PATHS_SH_LOADED:-}" ]]; then
_WF_PATHS_SH_LOADED=1

WORKFLOW_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
REPO_ROOT=""
EFFECTIVE_ROOT="$WORKFLOW_ROOT"
IS_GIT_REPO=0
LOOPX_REGISTRY_PATH=""
LOOPX_REGISTRY_EXPLICIT=0
REGISTRY_ARGS=()
REGISTRY_BOOTSTRAP_ARGS=()
WF_CANONICAL_PROJECT_ROOT=""
WF_RUN_DIR=""
_WF_CLEANUP_FILES=()
_WF_TRAP_INSTALLED=0

wf_codex_home() {
    printf '%s' "${CODEX_HOME:-$HOME/.codex}"
}

wf_resolve_repo_root() {
    local cwd="${1:-$PWD}" top=""
    if top="$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null)" && [[ -n "$top" && -d "$top" ]]; then
        (cd "$top" && pwd -P)
        return 0
    fi
    return 1
}

wf_main_checkout_root() {
    local root="${1:-$REPO_ROOT}"
    [[ -n "$root" ]] || return 1
    node "$WORKFLOW_ROOT/scripts/paths-cli.js" --main-checkout-root "$root" 2>/dev/null
}

# linked worktree 的 canonical 项目根是主 checkout；独立 clone 的 canonical 根是自身。
wf_canonical_project_root() {
    local root="${1:-$REPO_ROOT}"
    [[ -n "$root" ]] || return 1
    node "$WORKFLOW_ROOT/scripts/paths-cli.js" --canonical-project-root "$root" 2>/dev/null
}

wf_init_paths() {
    local explicit_registry="${1:-}"
    if REPO_ROOT="$(wf_resolve_repo_root "$PWD")"; then
        IS_GIT_REPO=1
        EFFECTIVE_ROOT="$REPO_ROOT"
    else
        REPO_ROOT=""
        IS_GIT_REPO=0
        EFFECTIVE_ROOT="$WORKFLOW_ROOT"
    fi

    LOOPX_TMP_DIR="${LOOPX_TMP_DIR:-$EFFECTIVE_ROOT/.loopx/tmp}"
    LOOPX_CACHE_DIR="$EFFECTIVE_ROOT/.loopx/cache"
    LOOPX_REVIEW_CACHE_DIR="$LOOPX_CACHE_DIR/reviews"
    WF_CANONICAL_PROJECT_ROOT=""
    if [[ "$IS_GIT_REPO" -eq 1 ]]; then
        WF_CANONICAL_PROJECT_ROOT="$(wf_canonical_project_root "$REPO_ROOT" 2>/dev/null || true)"
    fi

    local _reg_override="" _reg_line="" _has_reg_arg=0 _has_boot_arg=0 _state_out=""
    if [[ -n "$explicit_registry" ]]; then
        _reg_override="$explicit_registry"
    elif [[ -n "${LOOPX_REGISTRY:-}" ]]; then
        _reg_override="$LOOPX_REGISTRY"
    fi
    LOOPX_REGISTRY_PATH=""
    LOOPX_REGISTRY_EXPLICIT=0
    REGISTRY_ARGS=()
    REGISTRY_BOOTSTRAP_ARGS=()
    _state_out="$(node "$WORKFLOW_ROOT/scripts/paths-cli.js" --resolve-registry-state "$EFFECTIVE_ROOT" --canonical "$WF_CANONICAL_PROJECT_ROOT" --is-git "$IS_GIT_REPO" --explicit "$_reg_override" 2>/dev/null || true)"
    while IFS= read -r _reg_line; do
        case "$_reg_line" in
            PATH=*) LOOPX_REGISTRY_PATH="${_reg_line#PATH=}" ;;
            EXPLICIT=*) LOOPX_REGISTRY_EXPLICIT="${_reg_line#EXPLICIT=}" ;;
            HAS_REG_ARG=*) _has_reg_arg="${_reg_line#HAS_REG_ARG=}" ;;
            HAS_BOOT_ARG=*) _has_boot_arg="${_reg_line#HAS_BOOT_ARG=}" ;;
        esac
    done <<< "$_state_out"
    if [[ "$_has_reg_arg" == "1" && -n "$LOOPX_REGISTRY_PATH" ]]; then
        REGISTRY_ARGS=(--registry "$LOOPX_REGISTRY_PATH")
    fi
    if [[ "$_has_boot_arg" == "1" && -n "$LOOPX_REGISTRY_PATH" ]]; then
        REGISTRY_BOOTSTRAP_ARGS=(--registry "$LOOPX_REGISTRY_PATH")
    fi
}

wf_require_repo_root() {
    if [[ "$IS_GIT_REPO" -ne 1 || -z "$REPO_ROOT" ]]; then
        echo "[-] [FAIL-CLOSED] 当前目录不是 Git 仓库（无法锚定 REPO_ROOT）: $PWD" >&2
        exit 1
    fi
}

wf_registry_display_flag() {
    if [[ "${#REGISTRY_ARGS[@]}" -eq 2 ]]; then
        local q
        printf -v q '%q' "${REGISTRY_ARGS[1]}"
        printf '%s' "--registry $q"
    fi
}

wf_is_linked_worktree() {
    local root="${1:-$REPO_ROOT}"
    [[ -n "$root" ]] || return 1
    node "$WORKFLOW_ROOT/scripts/paths-cli.js" --is-linked-worktree "$root" 2>/dev/null
}

# ADR-0024 / TR-REGISTRY-1：薄包装委托 lib/paths.js 单一真相源向 LoopX 索取运行时 registry。
wf_loopx_default_registry() {
    node "$WORKFLOW_ROOT/scripts/paths-cli.js" --loopx-default-registry "$EFFECTIVE_ROOT"
}

# 强制校验 LoopX registry 存在；linked worktree 使用 canonical 主 checkout 的项目
# registry。canonical 文件缺失时 fail-closed，不再回落到 worktree 本地影子文件。
wf_require_registry() {
    wf_require_repo_root
    if [[ -n "$LOOPX_REGISTRY_PATH" && -f "$LOOPX_REGISTRY_PATH" ]]; then
        REGISTRY_ARGS=(--registry "$LOOPX_REGISTRY_PATH")
        return 0
    fi
    if [[ "$LOOPX_REGISTRY_EXPLICIT" -eq 0 ]] && wf_is_linked_worktree "$REPO_ROOT"; then
        local main_root=""
        main_root="$(wf_main_checkout_root "$REPO_ROOT" 2>/dev/null || true)"
        echo "[-] [FAIL-CLOSED] 项目 registry 缺失: ${LOOPX_REGISTRY_PATH:-<unset>}" >&2
        if [[ -n "$main_root" ]]; then
            echo "    可选：(1) 在主 checkout 执行 loopx bootstrap --project \"$main_root\" --goal-id <goal>" >&2
        fi
        echo "          (2) 显式指定 --registry \"${LOOPX_REGISTRY_PATH:-<path>}\" 或导出 LOOPX_REGISTRY" >&2
        exit 1
    fi
    # ADR-0024：非附属 worktree 且未显式指定时，改用 LoopX 自报的运行时 registry。
    if [[ "$LOOPX_REGISTRY_EXPLICIT" -eq 0 ]]; then
        local resolved=""
        if resolved="$(wf_loopx_default_registry)" && [[ -n "$resolved" ]]; then
            LOOPX_REGISTRY_PATH="$resolved"
            REGISTRY_ARGS=(--registry "$resolved")
            echo "[i] 本地 .loopx/registry.json 缺失，改用 LoopX 运行时 registry: $resolved" >&2
            return 0
        fi
    fi
    if [[ "$LOOPX_REGISTRY_EXPLICIT" -eq 1 ]]; then
        echo "[-] [FAIL-CLOSED] 显式指定的 LoopX registry 不存在: $LOOPX_REGISTRY_PATH" >&2
        echo "    修复指令: 检查 --registry / LOOPX_REGISTRY 指向的路径是否正确（显式路径错误时不要改用 bootstrap——那会覆盖你写错的路径）" >&2
        exit 1
    fi
    echo "[-] [FAIL-CLOSED] 本地 LoopX registry 缺失（未默认绑定 <repo>/.loopx/registry.json）" >&2
    echo "    修复指令: loopx bootstrap --project \"$REPO_ROOT\"（或通过 --registry / LOOPX_REGISTRY 显式指定）" >&2
    exit 1
}

wf_install_cleanup_trap() {
    [[ "$_WF_TRAP_INSTALLED" -eq 1 ]] && return 0
    _WF_TRAP_INSTALLED=1
    trap 'rc=$?; wf_cleanup "$rc"; exit "$rc"' EXIT
    trap 'wf_cleanup 130; exit 130' INT
    trap 'wf_cleanup 143; exit 143' TERM
}

wf_run_dir() {
    local cmd="${1:-${WF_CMD:-flow}}"
    if [[ -n "${WF_RUN_DIR:-}" && -d "$WF_RUN_DIR" ]]; then
        return 0
    fi
    mkdir -p "$LOOPX_TMP_DIR"
    WF_RUN_DIR="$(mktemp -d "${LOOPX_TMP_DIR}/${cmd}.XXXXXX")"
    wf_install_cleanup_trap
}

wf_register_temp_file() {
    local f="${1:-}"
    [[ -n "$f" ]] || return 0
    _WF_CLEANUP_FILES+=("$f")
    wf_install_cleanup_trap
}

# 门禁子进程环境确定性（Issue #83）：
# 编排器自身导出的 LOOPX_TMP_DIR / LOOPX_REGISTRY / REVIEW_* 会让依赖 ambient env
# 的单测在 `loopx-flow check` 下必红，而单独 `npm test` 全绿。门禁子进程一律剥离这些变量；
# 需要沙箱时由调用方显式传 --tmp-dir / --registry，不靠继承。
# 与 authentic-review.js#isolatedGateEnv 同一思路，不另起机制。
gate_child_env() {
    local -a strip=()
    local -a locale_norm=()
    local name
    while IFS= read -r name; do
        case "$name" in
            LOOPX_TMP_DIR|LOOPX_REGISTRY|REVIEW_*) strip+=(-u "$name") ;;
        esac
    done < <(compgen -e 2>/dev/null || true)
    # macOS 没有 C.UTF-8：bash 的 setlocale 警告会污染捕获的 JSON（fastpath-protection）。
    # 与 authentic-review.js#isolatedGateEnv 同一口径，在门禁子进程里归一到 valid locale。
    if [[ "$(uname -s 2>/dev/null || echo)" == "Darwin" ]]; then
        [[ "${LC_ALL:-}" == "C.UTF-8" ]] && locale_norm+=("LC_ALL=en_US.UTF-8")
        [[ "${LANG:-}" == "C.UTF-8" ]] && locale_norm+=("LANG=en_US.UTF-8")
        [[ "${LC_CTYPE:-}" == "C.UTF-8" ]] && locale_norm+=("LC_CTYPE=en_US.UTF-8")
    fi
    env ${strip[@]+"${strip[@]}"} ${locale_norm[@]+"${locale_norm[@]}"} "$@"
}

wf_unregister_temp_file() {
    local target="${1:-}" item
    local -a next=()
    for item in "${_WF_CLEANUP_FILES[@]:-}"; do
        [[ -n "$item" && "$item" != "$target" ]] && next+=("$item")
    done
    if [[ "${#next[@]}" -gt 0 ]]; then
        _WF_CLEANUP_FILES=("${next[@]}")
    else
        _WF_CLEANUP_FILES=()
    fi
}

wf_cleanup() {
    local rc="${1:-0}" f=""
    for f in "${_WF_CLEANUP_FILES[@]:-}"; do
        [[ -n "$f" ]] && rm -f -- "$f" 2>/dev/null || true
    done
    _WF_CLEANUP_FILES=()
    [[ -z "${WF_RUN_DIR:-}" ]] && return 0
    if [[ "$rc" -eq 0 && "${LOOPX_KEEP_TMP:-0}" != "1" ]]; then
        rm -rf -- "$WF_RUN_DIR" 2>/dev/null || true
    else
        echo "[i] 运行工件保留于: $WF_RUN_DIR" >&2
    fi
    WF_RUN_DIR=""
}

wf_discover_base_ref() {
    local root="${1:-$EFFECTIVE_ROOT}"
    node "$WORKFLOW_ROOT/scripts/paths-cli.js" --discover-base-ref "$root" 2>/dev/null
}

fi
