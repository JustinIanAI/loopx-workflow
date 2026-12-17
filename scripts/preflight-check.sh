#!/usr/bin/env bash
# ==============================================================================
# preflight-check.sh: LoopX AI-Native 流水线前置环境与工程骨架体检哨兵 (v2.2)
# 验证必需 CLI、可选 gh/loopx、核心技能，以及外部仓轻量模式 / 源码仓严格模式下的
# package.json 四门禁与必要目录骨架。外部仓缺门禁/目录默认 WARN；--strict 或
# LOOPX_PREFLIGHT_STRICT=1（源码仓自动严格）保持 ERROR fail-closed。
# ==============================================================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=../lib/paths.sh
source "$SCRIPT_DIR/../lib/paths.sh"
wf_init_paths
TARGET_ROOT="${REPO_ROOT:-$PWD}"

AUTO_FIX=false
STRICT=false
for arg in "$@"; do
    case "$arg" in
        --fix) AUTO_FIX=true ;;
        --strict) STRICT=true ;;
        -h|--help)
            echo "用法: preflight-check.sh [--fix] [--strict]"
            exit 0
            ;;
        *)
            echo "[-] preflight-check.sh 未知参数: $arg" >&2
            exit 2
            ;;
    esac
done

TARGET_REAL="$(cd "$TARGET_ROOT" 2>/dev/null && pwd -P || true)"
IS_WORKFLOW_SOURCE=false
if [[ -n "$TARGET_REAL" \
    && -f "$TARGET_REAL/package.json" \
    && -f "$TARGET_REAL/bin/loopx-flow" \
    && -f "$TARGET_REAL/lib/workflows/auth-gate.js" \
    && -f "$TARGET_REAL/scripts/lint-runner.js" ]] \
    && grep -Eq '"name"[[:space:]]*:[[:space:]]*"loopx-workflow"' "$TARGET_REAL/package.json"; then
    IS_WORKFLOW_SOURCE=true
fi
if [[ "$IS_WORKFLOW_SOURCE" == "true" || "${LOOPX_PREFLIGHT_STRICT:-}" == "1" ]]; then
    STRICT=true
fi

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

ERRORS=0
WARNINGS=0

# LoopX doctor 把技能检查标成 required:false，退出码 0 不能当成技能就绪。
# 本机没有 loopx 时不调用这里（缺 CLI 只告警）。
verify_loopx_skill_readiness() {
    node "$SCRIPT_DIR/loopx-skill-readiness.js" --check-loopx-doctor
}

echo -e "${BLUE}======================================================================${NC}"
echo -e "${BLUE}        LoopX AI-Native 研发流水线前置环境自检 (Pre-flight Sentinel)   ${NC}"
if [[ "$STRICT" == "true" ]]; then
    echo -e "${BLUE}        模式: 严格（外部仓/源码仓四门禁缺失为阻断级错误）           ${NC}"
else
    echo -e "${BLUE}        模式: 外部仓轻量（缺四门禁/空目录降级 WARN，不阻断接入）    ${NC}"
fi
echo -e "${BLUE}======================================================================${NC}"

# 1. 检查 Git 仓库状态
echo -n "[1/6] 检查 Git 版本控制状态... "
if git -C "$TARGET_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo -e "${GREEN}PASS${NC} (已在 Git 仓库内)"
    if ! git -C "$TARGET_ROOT" remote -v | grep -q 'origin'; then
        echo -e "      ${YELLOW}[!] 警告: 未配置名为 'origin' 的 Git Remote${NC}"
        WARNINGS=$((WARNINGS + 1))
    fi
else
    echo -e "${RED}FAIL${NC} (当前目录未初始化为 Git 仓库)"
    ERRORS=$((ERRORS + 1))
    if [[ "$AUTO_FIX" == true ]]; then
        echo -e "      ${BLUE}[Auto-Fix] 正在执行 git init...${NC}"
        git -C "$TARGET_ROOT" init
        echo -e "      ${GREEN}[✓] git init 完成${NC}"
        ERRORS=$((ERRORS - 1))
    fi
fi

# 2. 检查核心 CLI 工具连通性
echo "[2/6] 检查核心 CLI 工具链..."
REQUIRED_TOOLS=("git" "node" "npm")
RECOMMENDED_TOOLS=("loopx")

for tool in "${REQUIRED_TOOLS[@]}"; do
    if command -v "$tool" >/dev/null 2>&1; then
        if [[ "$tool" == "node" ]]; then
            NODE_VER=$(node -v | sed "s/v//")
            NODE_OK=$(node "$SCRIPT_DIR/loopx-skill-readiness.js" --check-node-version)
            if [[ "$NODE_OK" == "true" ]]; then
                echo -e "      - 必需工具 node: ${GREEN}INSTALLED${NC} ($(command -v node), v${NODE_VER} >= 22.22.3)"
            else
                echo -e "      - 必需工具 node: ${RED}VERSION MISMATCH${NC} (v${NODE_VER} < 22.22.3, LoopX 2.x 要求 Node >= 22.22.3)"
                ERRORS=$((ERRORS + 1))
            fi
        else
            echo -e "      - 必需工具 ${tool}: ${GREEN}INSTALLED${NC} ($(command -v "${tool}"))"
        fi
    else
        echo -e "      - 必需工具 ${tool}: ${RED}NOT FOUND${NC}"
        ERRORS=$((ERRORS + 1))
    fi
done

LOOPX_RESOLVED_BIN=""
LOOPX_RESOLVE_ERROR=""
LOOPX_EXPLICIT=false
resolve_loopx_bin() {
    LOOPX_RESOLVED_BIN=""
    LOOPX_RESOLVE_ERROR=""
    local explicit="${LOOPX_BIN:-}"
    explicit="${explicit#"${explicit%%[![:space:]]*}"}"
    explicit="${explicit%"${explicit##*[![:space:]]}"}"
    if [[ -n "$explicit" ]]; then
        LOOPX_EXPLICIT=true
        local candidate=""
        if [[ "$explicit" == */* || "$explicit" == *\\* ]]; then
            if [[ "$explicit" = /* ]]; then candidate="$explicit"; else candidate="$PWD/$explicit"; fi
            if [[ -f "$candidate" && -x "$candidate" ]]; then LOOPX_RESOLVED_BIN="$candidate"; return 0; fi
        else
            candidate="$(command -v -- "$explicit" 2>/dev/null || true)"
            if [[ -n "$candidate" && -f "$candidate" && -x "$candidate" ]]; then LOOPX_RESOLVED_BIN="$candidate"; return 0; fi
        fi
        LOOPX_RESOLVE_ERROR="LOOPX_BIN=$explicit does not point to an executable file. Refusing to fall back to PATH (fail-closed)."
        return 1
    fi
    local from_path
    from_path="$(command -v loopx 2>/dev/null || true)"
    if [[ -n "$from_path" && -f "$from_path" && -x "$from_path" ]]; then LOOPX_RESOLVED_BIN="$from_path"; return 0; fi
    local candidate=""
    if [[ -n "${CONDA_PREFIX:-}" ]]; then
        for candidate in "$CONDA_PREFIX/bin/loopx" "$CONDA_PREFIX/Scripts/loopx.exe"; do
            if [[ -f "$candidate" && -x "$candidate" ]]; then LOOPX_RESOLVED_BIN="$candidate"; return 0; fi
        done
    fi
    if [[ -n "${CONDA_EXE:-}" ]]; then
        candidate="$(dirname "$CONDA_EXE")/loopx"
        if [[ -f "$candidate" && -x "$candidate" ]]; then LOOPX_RESOLVED_BIN="$candidate"; return 0; fi
    fi
    if [[ -n "${VIRTUAL_ENV:-}" ]]; then
        for candidate in "$VIRTUAL_ENV/bin/loopx" "$VIRTUAL_ENV/Scripts/loopx.exe"; do
            if [[ -f "$candidate" && -x "$candidate" ]]; then LOOPX_RESOLVED_BIN="$candidate"; return 0; fi
        done
    fi
    if [[ -n "${MAMBA_ROOT_PREFIX:-}" ]]; then
        for candidate in "$MAMBA_ROOT_PREFIX/bin/loopx" "$MAMBA_ROOT_PREFIX/Scripts/loopx.exe"; do
            if [[ -f "$candidate" && -x "$candidate" ]]; then LOOPX_RESOLVED_BIN="$candidate"; return 0; fi
        done
    fi
    return 1
}

for tool in "${RECOMMENDED_TOOLS[@]}"; do
    if [[ "$tool" == "loopx" ]]; then
        if resolve_loopx_bin; then
            echo -e "      - 推荐工具 ${tool}: ${GREEN}INSTALLED${NC} (${LOOPX_RESOLVED_BIN})"
            if ! verify_loopx_skill_readiness; then
                ERRORS=$((ERRORS + 1))
            fi
        else
            echo -e "      - 推荐工具 ${tool}: ${YELLOW}NOT FOUND (部分控制面特性受限)${NC}"
            if [[ -n "$LOOPX_RESOLVE_ERROR" ]]; then
                echo -e "      ${RED}[FAIL-CLOSED] ${LOOPX_RESOLVE_ERROR}${NC}"
                ERRORS=$((ERRORS + 1))
            else
                WARNINGS=$((WARNINGS + 1))
            fi
        fi
    elif command -v "$tool" >/dev/null 2>&1; then
        echo -e "      - 推荐工具 ${tool}: ${GREEN}INSTALLED${NC} ($(command -v "${tool}"))"
    else
        echo -e "      - 推荐工具 ${tool}: ${YELLOW}NOT FOUND (部分控制面特性受限)${NC}"
        WARNINGS=$((WARNINGS + 1))
    fi
done

# 3. 检查 GitHub CLI 状态（区分二进制缺失与已安装未认证，均为 WARN）
echo -n "[3/6] 检查 GitHub CLI 状态... "
if ! command -v gh >/dev/null 2>&1; then
    echo -e "${YELLOW}WARN${NC} (未安装 gh；本地 init/doctor/feature/pre-review L0 仍可用，pr/review/merge/issue/release-approve 需要安装 gh)"
    WARNINGS=$((WARNINGS + 1))
elif gh auth status >/dev/null 2>&1; then
    echo -e "${GREEN}PASS${NC} (已登录 GitHub)"
else
    echo -e "${YELLOW}WARN${NC} (gh CLI 已安装但未认证；请运行 gh auth login)"
    WARNINGS=$((WARNINGS + 1))
fi

# 4. 检查 package.json 与四大硬门禁配置（外部仓默认 WARN；严格模式 ERROR）
echo -n "[4/6] 检查本地四大硬门禁 (Typecheck, Lint, Build, Test)... "
if [[ -f "$TARGET_ROOT/package.json" ]]; then
    REQUIRED_GATES=("typecheck" "lint" "build" "test")
    MISSING_GATES=()
    for gate in "${REQUIRED_GATES[@]}"; do
        if ! grep -q "\"${gate}\":" "$TARGET_ROOT/package.json"; then
            MISSING_GATES+=("${gate}")
        fi
    done
    if [[ ${#MISSING_GATES[@]} -eq 0 ]]; then
        echo -e "${GREEN}PASS${NC} (四大硬门禁配置完整)"
    elif [[ "$STRICT" == "true" ]]; then
        echo -e "${RED}FAIL${NC} (缺失门禁 scripts: ${MISSING_GATES[*]})"
        ERRORS=$((ERRORS + 1))
    else
        echo -e "${YELLOW}WARN${NC} (缺失门禁 scripts: ${MISSING_GATES[*]}；缺少四门禁，loopx-flow check 的本地门禁收据不可用，但不阻断 init/pre-review L0)"
        WARNINGS=$((WARNINGS + 1))
    fi
else
    if [[ "$STRICT" == "true" ]]; then
        echo -e "${RED}FAIL${NC} (缺失 package.json)"
        ERRORS=$((ERRORS + 1))
    else
        echo -e "${YELLOW}WARN${NC} (缺失 package.json；缺少四门禁，loopx-flow check 的本地门禁收据不可用，但不阻断 init/pre-review L0)"
        WARNINGS=$((WARNINGS + 1))
    fi
fi

# 5. 检查必要的工作流目录骨架（不强制/不创建空 bin、scripts、skills）
echo "[5/6] 检查必要的工作流目录骨架..."
REQUIRED_DIRS=(
    "specs/features"
    "specs/archive"
)

MISSING_DIRS=()
for dir in "${REQUIRED_DIRS[@]}"; do
    if [[ -d "$TARGET_ROOT/$dir" ]]; then
        echo -e "      - 目录 ${dir}: ${GREEN}EXISTS${NC}"
    else
        echo -e "      - 目录 ${dir}: ${YELLOW}MISSING${NC}"
        MISSING_DIRS+=("${dir}")
    fi
done

if [[ ${#MISSING_DIRS[@]} -gt 0 ]]; then
    if [[ "$AUTO_FIX" == true ]]; then
        echo -e "      ${BLUE}[Auto-Fix] 正在创建必要目录...${NC}"
        for dir in "${MISSING_DIRS[@]}"; do
            mkdir -p "$TARGET_ROOT/$dir"
            echo -e "        ${GREEN}[✓] 已创建: ${dir}${NC}"
        done
    else
        echo -e "      ${YELLOW}[!] 存在 ${#MISSING_DIRS[@]} 个缺失的必要目录（可用 --fix 仅补必要目录）${NC}"
        WARNINGS=$((WARNINGS + 1))
    fi
fi

# 6. 检查核心技能挂载状态
echo -n "[6/6] 检查核心技能文件完整性... "
MISSING_SKILLS=0
CORE_SKILLS=(
    "workflow-conductor"
    "spec-capsule"
    "tdd-anti-entropy"
    "systematic-debugging"
    "verification-harness"
    "code-review"
    "open-code-review"
)
for s in "${CORE_SKILLS[@]}"; do
    if [[ ! -f "$TARGET_ROOT/skills/${s}/SKILL.md" && ! -f "$WORKFLOW_ROOT/skills/${s}/SKILL.md" ]]; then
        MISSING_SKILLS=$((MISSING_SKILLS + 1))
    fi
done

if [[ $MISSING_SKILLS -eq 0 ]]; then
    echo -e "${GREEN}PASS${NC} (核心技能全部在位，PR Review / Issue Fix 已下沉 LoopX 原生生态)"
else
    echo -e "${RED}FAIL${NC} (缺失 ${MISSING_SKILLS} 项核心技能)"
    ERRORS=$((ERRORS + 1))
fi

echo -e "${BLUE}======================================================================${NC}"
if [[ $ERRORS -gt 0 ]]; then
    echo -e "${RED}[✗] 前置环境体检失败: 发现 ${ERRORS} 项阻断级错误, ${WARNINGS} 项警告。${NC}"
    if [[ "$IS_WORKFLOW_SOURCE" == "true" ]]; then
        echo -e "    请修复上述错误，或在本仓库执行: bash scripts/preflight-check.sh --fix"
    else
        echo -e "    请按上方修复提示处理后重试；全局命令: loopx-flow init / loopx-flow doctor"
    fi
    exit 1
elif [[ $WARNINGS -gt 0 ]]; then
    echo -e "${YELLOW}[!] 前置环境体检通过（带警告）: 0 阻断错误, ${WARNINGS} 项警告。可正常运行流水线。${NC}"
    exit 0
else
    echo -e "${GREEN}[✓] 前置环境体检 100% 完美通过！流水线已具备无缝执行条件。${NC}"
    exit 0
fi
