#!/usr/bin/env bash
# ==============================================================================
# workflow-init.sh: LoopX AI-Native 研发与交付流安全初始化脚手架
# 只写入受控文件（必要目录、pre-commit hook、.gitignore 管理块、可选全局技能软链），
# 绝不自动 git add / git commit / 推送；失败时回滚本次写入并透传诊断。
# ==============================================================================
set -euo pipefail

LINK_GLOBAL_SKILLS=false
NO_GITIGNORE=false
while [[ $# -gt 0 ]]; do
    case "$1" in
        --link-global-skills) LINK_GLOBAL_SKILLS=true ;;
        --no-gitignore) NO_GITIGNORE=true ;;
        -h|--help)
            echo "用法: workflow-init.sh [--no-gitignore] [--link-global-skills]"
            exit 0
            ;;
        *)
            echo "[-] [FAIL-CLOSED] workflow-init.sh 未知参数: $1" >&2
            exit 2
            ;;
    esac
    shift
done

echo "==> [Workflow Init] 开始初始化 LoopX AI-Native 研发环境..."

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=../lib/paths.sh
source "$SCRIPT_DIR/../lib/paths.sh"
wf_init_paths

TARGET_DIR="${REPO_ROOT:-$PWD}"
TARGET_DIR="$(cd "$TARGET_DIR" && pwd -P)"
IGNORE_FILE="$TARGET_DIR/.gitignore"
IGNORE_EXISTED=0
IGNORE_BACKUP=""
HOOK_FILE=""
HOOK_EXISTED=0
HOOK_BACKUP=""
ROLLBACK_DIRS=()
ROLLBACK_ACTIVE=1

# Snapshot target state before any write so a failing step leaves zero partial writes.
if [[ -f "$IGNORE_FILE" ]]; then
    IGNORE_EXISTED=1
    IGNORE_BACKUP="$IGNORE_FILE.loopx-bak.$$"
    cp -p "$IGNORE_FILE" "$IGNORE_BACKUP"
fi
for rel in specs specs/features specs/archive; do
    if [[ ! -d "$TARGET_DIR/$rel" ]]; then
        ROLLBACK_DIRS+=("$rel")
    fi
done

cleanup_init_artifacts() {
    [[ -n "$IGNORE_BACKUP" ]] && rm -f -- "$IGNORE_BACKUP" 2>/dev/null || true
    [[ -n "$HOOK_BACKUP" ]] && rm -f -- "$HOOK_BACKUP" 2>/dev/null || true
    rm -f -- "$IGNORE_FILE.loopx-workflow.tmp.$$" 2>/dev/null || true
    [[ -n "$HOOK_FILE" ]] && rm -f -- "${HOOK_FILE}.wf-tmp.$$" 2>/dev/null || true
}

rollback_init() {
    if [[ -n "$HOOK_FILE" ]]; then
        if [[ "$HOOK_EXISTED" -eq 1 && -n "$HOOK_BACKUP" && -f "$HOOK_BACKUP" ]]; then
            cp -p "$HOOK_BACKUP" "$HOOK_FILE" 2>/dev/null || true
        elif [[ "$HOOK_EXISTED" -eq 0 ]]; then
            rm -f -- "$HOOK_FILE" 2>/dev/null || true
        fi
    fi
    if [[ "$IGNORE_EXISTED" -eq 1 && -n "$IGNORE_BACKUP" && -f "$IGNORE_BACKUP" ]]; then
        cp -p "$IGNORE_BACKUP" "$IGNORE_FILE" 2>/dev/null || true
    elif [[ "$IGNORE_EXISTED" -eq 0 ]]; then
        rm -f -- "$IGNORE_FILE" 2>/dev/null || true
    fi
    local i rel
    for ((i=${#ROLLBACK_DIRS[@]}-1; i>=0; i--)); do
        rel="${ROLLBACK_DIRS[$i]}"
        rmdir "$TARGET_DIR/$rel" 2>/dev/null || true
    done
    cleanup_init_artifacts
}

on_init_exit() {
    local rc=$?
    trap - EXIT
    if [[ "$ROLLBACK_ACTIVE" -eq 1 && "$rc" -ne 0 ]]; then
        rollback_init
    else
        cleanup_init_artifacts
    fi
    exit "$rc"
}
trap on_init_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# 1. 执行前置体检与必要目录修复（外部仓默认轻量模式）
"$SCRIPT_DIR/preflight-check.sh" --fix
wf_init_paths
if [[ -n "$REPO_ROOT" && -d "$REPO_ROOT" ]]; then
    TARGET_DIR="$(cd "$REPO_ROOT" && pwd -P)"
    IGNORE_FILE="$TARGET_DIR/.gitignore"
fi

# 2. 幂等维护 .gitignore 管理块（由随包模板单一提供）
if [[ "$NO_GITIGNORE" == "true" ]]; then
    echo "==> [Workflow Init] 跳过 .gitignore 管理块（--no-gitignore）：.loopx/ 运行态可能出现在 git status"
else
    GITIGNORE_STATUS="$(node "$WORKFLOW_ROOT/scripts/paths-cli.js" --init-gitignore "$IGNORE_FILE")"
    echo "==> [Workflow Init] .gitignore 管理块已就绪（${GITIGNORE_STATUS}）"
fi

# 3. 安装 Git pre-commit 主干保护钩子（遵循 linked worktree 与 core.hooksPath）
if [[ "$IS_GIT_REPO" -eq 1 ]]; then
    RAW_HOOK_PATH="$(cd "$TARGET_DIR" && git rev-parse --git-path hooks/pre-commit 2>/dev/null || true)"
    if [[ -n "$RAW_HOOK_PATH" ]]; then
        if [[ "$RAW_HOOK_PATH" = /* ]]; then
            HOOK_FILE="$RAW_HOOK_PATH"
        else
            HOOK_FILE="$TARGET_DIR/$RAW_HOOK_PATH"
        fi
    fi
fi
if [[ -n "$HOOK_FILE" && -f "$WORKFLOW_ROOT/scripts/git-hooks/pre-commit" ]]; then
    echo "==> [Workflow Init] 正在安装 Git pre-commit 熔断守卫..."
    mkdir -p "$(dirname "$HOOK_FILE")"
    if [[ -f "$HOOK_FILE" ]]; then
        HOOK_EXISTED=1
        HOOK_BACKUP="$HOOK_FILE.wf-bak.$$"
        cp -p "$HOOK_FILE" "$HOOK_BACKUP"
    fi
    cp "$WORKFLOW_ROOT/scripts/git-hooks/pre-commit" "${HOOK_FILE}.wf-tmp.$$"
    chmod +x "${HOOK_FILE}.wf-tmp.$$"
    mv -f "${HOOK_FILE}.wf-tmp.$$" "$HOOK_FILE"
    echo "    - 已安装: ${HOOK_FILE#"$TARGET_DIR"/}"
fi

# 4. 可选：显式挂载本地技能软链接至全局（默认关闭，防多 worktree 污染）
if [[ "$LINK_GLOBAL_SKILLS" == "true" ]]; then
    GLOBAL_SKILLS_DIR="$(wf_codex_home)/skills"
    mkdir -p "$GLOBAL_SKILLS_DIR"
    echo "==> [Workflow Init] 正在挂载项目核心技能至 $GLOBAL_SKILLS_DIR ..."
    for skill_dir in "$WORKFLOW_ROOT/skills"/*; do
        if [[ -d "$skill_dir" ]]; then
            skill_real="$(cd "$skill_dir" && pwd -P)"
            skill_name="$(basename "$skill_real")"
            ln -sfn "$skill_real" "$GLOBAL_SKILLS_DIR/$skill_name"
            echo "    - 已挂载: $skill_name -> $skill_real"
        fi
    done
else
    echo "==> [Workflow Init] 跳过宿主机全局技能软链挂载（防多 worktree 污染；如需显式挂载请传 --link-global-skills）"
fi

ROLLBACK_ACTIVE=0
echo "==> [✓] LoopX AI-Native 研发流水线初始化就绪！"
if [[ "$IS_GIT_REPO" -eq 1 ]]; then
    echo "    - 未自动暂存或提交任何文件；请显式审核后人工提交："
    echo "        git status"
    echo "        git checkout -b feature/<name>  # 若当前在 main/master，先切功能分支再提交"
    echo "        git add .gitignore && git commit -m \"chore(workflow): initialize LoopX workflow\""
else
    echo "    - 当前目录不是 Git 仓库：请先 git init，再审核并人工提交变更。"
fi
echo "    - 后续请使用全局命令: loopx-flow doctor"
echo "    - 查看下一步建议: loopx-flow status --next <feature>"
