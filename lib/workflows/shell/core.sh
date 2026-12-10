#!/usr/bin/env bash
# Auto-modularized workflow module from bin/loopx-flow (sourced by bin/loopx-flow).

cmd_doctor_control_plane() {
    LOOPX_REGISTRY_PATH="$LOOPX_REGISTRY_PATH" LOOPX_REGISTRY_EXPLICIT="$LOOPX_REGISTRY_EXPLICIT" node "$WORKFLOW_ROOT/lib/workflows/doctor.js"
}


cmd_doctor() {
    LOOPX_REGISTRY_PATH="$LOOPX_REGISTRY_PATH" LOOPX_REGISTRY_EXPLICIT="$LOOPX_REGISTRY_EXPLICIT" node "$WORKFLOW_ROOT/lib/workflows/doctor.js"
}


cmd_gc() {
    local days="14" force="false" as_json="false"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --days) days="${2:-}"; shift 2 ;;
            --force) force="true"; shift ;;
            --json) as_json="true"; shift ;;
            -h|--help)
                echo "用法: loopx-flow gc [--days N] [--force] [--json]"
                return 0
                ;;
            *)
                echo -e "${RED}[-] 未知参数: $1${NC}" >&2
                exit 2
                ;;
        esac
    done
    local -a gc_args=(--gc --repo-root "$PROJECT_ROOT" --tmp-dir "$LOOPX_TMP_DIR" --days "$days")
    [[ "$force" == "true" ]] && gc_args+=(--force)
    [[ "$as_json" == "true" ]] && gc_args+=(--json)
    node "$WORKFLOW_ROOT/lib/paths.js" "${gc_args[@]}"
}

cmd_init() {
    require_goal_project_root || exit 1
    init_authorization_config
    echo -e "${BLUE}==> 正在初始化 LoopX 工作流环境...${NC}"
    "$WORKFLOW_ROOT/scripts/workflow-init.sh"
    mkdir -p "$PROJECT_ROOT/.loopx/tmp"
    echo -e "${GREEN}[✓] 项目本地临时沙箱已就绪: .loopx/tmp (已 gitignore，可用 LOOPX_TMP_DIR 覆盖)${NC}"
    if command -v loopx >/dev/null 2>&1; then
        echo -e "${BLUE}==> 正在连接 LoopX 本地项目状态...${NC}"
        if ! run_loopx_bootstrap bootstrap --project "$GOAL_PROJECT_ROOT"; then
            echo -e "${RED}[-] [FAIL-CLOSED] LoopX 本地项目状态初始化失败！${NC}" >&2
            exit 1
        fi
    fi
    echo -e "${GREEN}[✓] 初始化完成！建议随后运行: loopx-flow doctor${NC}"
}


cmd_feature() {
    require_goal_project_root || exit 1
    local feature="" slice=""
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --slice)
                [[ -n "${2:-}" && "${2:-}" != --* ]] || { echo -e "${RED}[-] 错误: --slice 需要取值${NC}" >&2; exit 1; }
                slice="$2"
                shift 2
                ;;
            -*)
                echo -e "${RED}[-] 错误: 未知参数 $1（用法: loopx-flow feature <name> [--slice <slice>]）${NC}" >&2
                exit 1
                ;;
            *)
                if [[ -z "$feature" ]]; then feature="$1"; shift; else echo -e "${RED}[-] 错误: 多余参数 $1${NC}" >&2; exit 1; fi
                ;;
        esac
    done
    if [[ -z "$feature" ]]; then
        echo -e "${RED}[-] 错误: 请指定特性名称，例如: loopx-flow feature user-auth [--slice slice-a]${NC}" >&2
        exit 1
    fi
    if ! node "$WORKFLOW_ROOT/lib/feature-identity.js" resolve --feature "$feature" ${slice:+--slice "$slice"} >/dev/null 2>&1; then
        echo -e "${RED}[-] [FAIL-CLOSED] 非法特性名或切片名: feature=${feature}${slice:+ slice=$slice}${NC}" >&2
        exit 1
    fi

    local branch_name="feature/$feature"
    if [[ -n "$slice" ]]; then
        branch_name="feature/$feature/$slice"
    fi
    local goal_id="${feature}-goal"

    echo -e "${BLUE}==> [1/3] 检查并切换特性分支: $branch_name ...${NC}"
    if git rev-parse --verify "$branch_name" >/dev/null 2>&1; then
        if ! git checkout "$branch_name" 2>/dev/null; then
            echo -e "${RED}[-] [FAIL-CLOSED] 切换特性分支 $branch_name 失败，流程已物理熔断！${NC}" >&2
            echo -e "💡 为什么阻断？工作区可能存在脏文件阻碍切换，严禁在当前分支继续执行。" >&2
            echo -e "🛠️ 修复指令: 运行 git status 检查未暂存改动或使用 git stash 暂存后重试。" >&2
            exit 1
        fi
    else
        if ! git checkout -b "$branch_name" 2>/dev/null; then
            echo -e "${RED}[-] [FAIL-CLOSED] 创建特性分支 $branch_name 失败，流程已物理熔断！${NC}" >&2
            echo -e "💡 为什么阻断？严禁在 main 主干或非目标分支直接初始化资产包。" >&2
            echo -e "🛠️ 修复指令: 运行 git status 检查工作区状态或使用 git stash 暂存后重试。" >&2
            exit 1
        fi
    fi

    echo -e "${BLUE}==> [2/3] 初始化 Feature 资产胶囊: specs/features/$feature/ ...${NC}"
    local spec_dir="$PROJECT_ROOT/specs/features/$feature"
    mkdir -p "$spec_dir"

    # 1. 00-INDEX.md
    if [[ ! -f "$spec_dir/00-INDEX.md" ]]; then
        cat << INDEXEOF > "$spec_dir/00-INDEX.md"
# Feature Capsule: $feature

> **特性描述**：$feature 核心功能研发
- **Feature Name**: \`$feature\`
- **Branch**: \`$branch_name\`
- **LoopX Goal**: \`$goal_id\`
- **Current Status**: \`IN_PROGRESS (Stage 1~4 Initialized)\`
- **Contract Status**: \`DRAFT (Pending Approval)\`

## 过程文档索引
1. [01-decisions.md](01-decisions.md) - 阶段 1：架构决策备忘录
2. [02-prd.md](02-prd.md) - 阶段 2：精益 PRD 与承重假设
3. [03-stories.md](03-stories.md) - 阶段 3：Job Stories 拆解
4. [04-contract.md](04-contract.md) - 阶段 4：TypeScript 契约与任务图
5. [05-evidence.md](05-evidence.md) - 阶段 5/6：门禁实测数据与质量收据
INDEXEOF
    fi

    # 2. 01-decisions.md
    if [[ ! -f "$spec_dir/01-decisions.md" ]]; then
        cat << DECEOF > "$spec_dir/01-decisions.md"
# Architecture Decisions: $feature
- **Status**: DRAFT (Pending Human Approval)
- **Feature**: $feature

## 1. 核心技术路线对比与权衡
- **分支 1**: 采用最小侵入性实现，复用既有模块。
DECEOF
    fi

    # 3. 02-prd.md
    if [[ ! -f "$spec_dir/02-prd.md" ]]; then
        cat << PRDEOF > "$spec_dir/02-prd.md"
# Lean PRD: $feature

## 1. 核心目标与用户旅程
实现 $feature 特性。

## 2. 承重假设矩阵
- **假设 1**: 本地四大门禁全绿，无破坏性改动。
PRDEOF
    fi

    # 4. 03-stories.md
    if [[ ! -f "$spec_dir/03-stories.md" ]]; then
        cat << STORYEOF > "$spec_dir/03-stories.md"
# User Stories & Sizing: $feature
> Story 为可选需求建模单元（0..N，支持 User / Job / Technical Story；单一技术改造可留 0 Story 并在 04-contract.md 声明 Technical Requirement + Feature-level AC + Allowed Write Scope）。

- **Story 1**: 完成核心接口契约固化与类型安全定义。
- **Story 2**: TDD 红绿循环实现与单测覆盖。
STORYEOF
    fi

    # 5. 04-contract.md
    local contract_file="$spec_dir/04-contract.md"
    if [[ ! -f "$contract_file" ]]; then
        cat << CONTRACTEOF > "$contract_file"
# Feature Contract & Tasks: $feature

- **Contract-Status**: DRAFT (Pending Approval)
- **Feature Branch**: $branch_name
- **LoopX Goal**: $goal_id

## 1. 契约冻结 (TypeScript Interfaces & Invariants)
\`\`\`typescript
export interface ${feature//-/}Config {
  enabled: boolean;
}
\`\`\`

- **Spec Anchors**: \`REQ-*\` / \`ADR-*\`（至少一条；产品行为变更先立 ADR）

## 2. AC 矩阵
| AC | Story | 可核验断言 |
|---|---|---|
| AC-1 | \`Story-1\` | <填写可观察的 before -> after> |

## 3. Scope
- **In scope**：<列出本胶囊修改的模块/文件>
- **Out of scope**：<明确不做的邻近能力>
- **Allowed Write Scope**：<填写仓库相对 glob，例如 \`lib/**, bin/loopx-flow\`；空值或占位符将在 Gate1 阻断并同步至 LoopX coordination.write_scope>

## 4. 五维 Verification Plan
- **Surface**：\`loopx-flow\` 命令面与 \`usage()\` 一致
- **Run**：单元测试 + 假 CLI 故障注入
- **Drive**：真实 CLI 金丝雀（隔离 \`LOOPX_TMP_DIR\`）
- **Observe**：\`05-evidence.md\` 六状态与 LoopX 收据
- **Isolate**：\`.loopx/\` 运行态不入 Git，主 registry 零残留

## 5. 依赖顺序 (Dependency Order)
\`Story-1\` → \`Story-2\`（按实际依赖填写；0 Story 或无依赖写「无」）

## 6. 任务清单 (Tasks)
- [ ] 【 】t1: 阶段 1 架构决策落实 (\`01-decisions.md\`)
- [ ] 【 】t2: 阶段 2 精益 PRD 与红队攻击 (\`02-prd.md\`)
- [ ] 【 】t3: 阶段 3 需求与故事拆解 (\`03-stories.md\`，允许 0 Story)
- [ ] 【 】t4: 阶段 4 契约冻结（AC 矩阵 / Scope / Allowed Write Scope / Verification / 依赖顺序）
- [ ] 【 】t5: 阶段 5 \`todo plan\` 规划 + 原生 \`loopx todo add\` / \`todo claim\` TDD 实现与单测
- [ ] 【 】t6: 阶段 6 代码质量与审查收据
- [ ] 【 】t7: 阶段 7 交付 PR 发起与 L2 报告
CONTRACTEOF
    fi

    # 6. 05-evidence.md
    if [[ ! -f "$spec_dir/05-evidence.md" ]]; then
        cat << EVIEEOF > "$spec_dir/05-evidence.md"
# Quality & Verification Evidence: $feature
- **Status**: PENDING_EXECUTION
EVIEEOF
    fi

    echo -e "    ${GREEN}[✓] 已生成自包含资产包: specs/features/$feature/${NC}"

    echo -e "${BLUE}==> [3/3] 注册 LoopX Goal 实体与持久化状态 (Capsule State Bound)...${NC}"
    local state_file=".loopx/goals/${goal_id}/ACTIVE_GOAL_STATE.md" # loopx-allow: repo-relative path passed to --project "$GOAL_PROJECT_ROOT"

    if command -v loopx >/dev/null 2>&1; then
        # LoopX 2.0 只有在 --state-file 不存在时才会创建 canonical authority；
        # 因此这里严禁在 bootstrap 前预创建 state_file（issue #17 / ADR-0008 归 LoopX runtime）。
        if ! run_loopx_bootstrap bootstrap --project "$GOAL_PROJECT_ROOT" --goal-id "$goal_id" --display-name "Feature: $feature" --state-file "$state_file"; then
            echo -e "${RED}[-] [FAIL-CLOSED] 注册 LoopX Goal $goal_id 失败，流程已阻断！${NC}" >&2
            echo -e "💡 为什么阻断？目标实体注册失败将导致任务无法被正确追踪与审计。" >&2
            echo -e "🛠️ 修复指令: 运行 loopx doctor 排查本地注册表健康状态。" >&2
            exit 1
        fi
        wf_bind_registry_path
        if [[ ! -f "$GOAL_PROJECT_ROOT/$state_file" ]]; then
            echo -e "${YELLOW}[!] loopx bootstrap 成功但未生成 state_file: $state_file${NC}" >&2
        fi
        if ! sync_global_required "$goal_id"; then
            echo -e "${RED}[-] [FAIL-CLOSED] Goal 已注册，但全局 registry 同步失败；修复 sync 后重跑 feature。${NC}" >&2
            exit 1
        fi
    else
        if [[ ! -f "$GOAL_PROJECT_ROOT/$state_file" ]]; then
            mkdir -p "$(dirname "$GOAL_PROJECT_ROOT/$state_file")"
            cat << STATEEOF > "$GOAL_PROJECT_ROOT/$state_file"
# Active Goal State: $goal_id
- **Feature**: $feature
- **Created At**: $(date "+%Y-%m-%d %H:%M:%S")
- **Status**: active
STATEEOF
        fi
        echo -e "${YELLOW}[!] 未安装 loopx：已生成本地模板，未注册 LoopX Goal。${NC}"
    fi

    echo -e "\n${BOLD}${GREEN}======================================================================${NC}"
    echo -e "${BOLD}${GREEN}  [✓] 特性 $feature 初始化完毕！${NC}"
    echo -e "${BOLD}${GREEN}======================================================================${NC}"
    echo -e "  请审阅资产包: ${BOLD}specs/features/$feature/00-INDEX.md${NC}"
    echo -e "  完成方案与契约核验后，请执行审批放行指令:"
    echo -e "  ${BOLD}${BLUE}loopx-flow approve contract $feature${NC}\n"
}


cmd_context() {
    local feature="${1:-}"
    if [[ -z "$feature" ]]; then
        echo -e "${RED}[-] 错误: 请指定特性名称，例如: loopx-flow context hard-guard${NC}" >&2
        exit 1
    fi

    local index_file="$PROJECT_ROOT/specs/features/$feature/00-INDEX.md"
    if [[ -f "$index_file" ]]; then
        cat "$index_file"
    else
        echo -e "${YELLOW}未找到特性胶囊: $index_file${NC}"
    fi
}


cmd_archive() {
    local feature="${1:-}"
    if [[ -z "$feature" ]]; then
        echo -e "${RED}[-] 错误: 请指定特性名称，例如: loopx-flow archive hard-guard${NC}" >&2
        exit 1
    fi

    local source_dir="$PROJECT_ROOT/specs/features/$feature"
    local archive_dir="$PROJECT_ROOT/specs/archive/$feature"

    if [[ -d "$source_dir" ]]; then
        mkdir -p "$PROJECT_ROOT/specs/archive"
        mv "$source_dir" "$archive_dir"
        write_archive_state_snapshot "$feature" "${feature}-goal" "$archive_dir"
        echo -e "${GREEN}[✓] 特性 $feature 已成功归档至: specs/archive/$feature/${NC}"
    else
        echo -e "${YELLOW}未找到特性目录: $source_dir${NC}"
    fi
}

# Issue 修复管线的 Goal 是否已登记（项目 registry 或全局 registry 任一命中即可）。
