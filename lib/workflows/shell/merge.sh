#!/usr/bin/env bash
# Auto-modularized workflow module from bin/loopx-flow (sourced by bin/loopx-flow).

merge_enforce_issue_impact() {
    local pr_id="$1" head_oid="$2" head_ref="$3" issue_id="${4:-}"
    local marker files verdict
    marker="$(pr_impact_marker_json "$pr_id" "$issue_id")" || {
        echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 正文，无法核验 impact 分级。${NC}" >&2
        return 1
    }
    files="$(pr_changed_files "$pr_id")" || {
        echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的变更文件，无法核验 impact 分级。${NC}" >&2
        return 1
    }
    if [[ -z "$files" && -z "$marker" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的 body/files，无法核验 impact 分级。${NC}" >&2
        return 1
    fi
    # Issue 才是分级的事实来源：手改 PR 正文把 R2 改成 R1 会让 rollback/ADR 义务直接消失，
    # 所以合入前回读 Issue 正文，标记级别低于声明即阻断。
    if [[ -n "$issue_id" && -n "$marker" ]]; then
        local issue_body_text issue_declared marker_level_now
        issue_body_text="$(gh issue view "$issue_id" --json body --jq '.body // ""' 2>/dev/null || true)"
        if [[ -z "$issue_body_text" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 Issue #$issue_id 正文，无法核验 impact 是否被下调。${NC}" >&2
            return 1
        fi
        issue_declared="$(printf '%s' "$issue_body_text" | issue_impact_from_body)"
        marker_level_now="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get-arg level "$marker" | tr '[:lower:]' '[:upper:]')"
        case "$issue_declared" in
            R0|R1|R2)
                local declared_rank="" marker_rank=""
                case "$issue_declared" in R0) declared_rank=0 ;; R1) declared_rank=1 ;; R2) declared_rank=2 ;; esac
                case "$marker_level_now" in R0) marker_rank=0 ;; R1) marker_rank=1 ;; R2) marker_rank=2 ;; esac
                if [[ -n "$marker_rank" && "$marker_rank" -lt "$declared_rank" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] PR 标记的 impact:${marker_level_now} 低于 Issue #$issue_id 声明的 ${issue_declared}：不能借改正文降级。${NC}" >&2
                    return 1
                fi
                ;;
            INVALID:*)
                # Issue 声明的分级不可解析（R7、R2x 等）时不能静默跳过对账，
                # 否则 PR 可以用较低的 R1 标记绕过 R2 的 ADR/rollback 义务（Review 24 P1）。
                echo -e "${RED}[-] [FAIL-CLOSED] Issue #$issue_id 的 impact 分级非法（${issue_declared#INVALID:}），无法核对 PR 标记是否被降级。${NC}" >&2
                return 1
                ;;
        esac
    fi
    verdict="$(printf '%s' "$files" | node "$WORKFLOW_ROOT/lib/cli.js" merge-impact-verdict "$marker" "$issue_id")"

    local repo adr content list
    local -a adrs
    case "$verdict" in
        "OK R0")
            echo -e "    ${YELLOW}[i] impact:R0 纯文档/隔离配置 PR，免 check 收据，仍走 Gate2。${NC}"
            return 0 ;;
        R0_WITH_CODE*)
            echo -e "${RED}[-] [FAIL-CLOSED] PR 标记 impact:R0，但包含代码文件：${verdict#R0_WITH_CODE }。R0 豁免失效，请改为 R1/R2 并提供复现测试与 Goal。${NC}" >&2
            return 1 ;;
        "OK R1"|"OK R2")
            echo -e "    ${GREEN}[✓] impact:${verdict#OK } 回归路径已随 PR 变更${NC}"
            # R2 的 readiness / review-thread 义务由 merge 后续的 pr-review --check-merge-readiness 覆盖。
            if [[ "${verdict#OK }" == "R2" ]]; then
                echo -e "    ${GREEN}[✓] impact:R2 readiness 与 review-thread 将在本命令后续步骤强制校验${NC}"
            fi
            return 0 ;;
        WARN_NO_REGRESSION*)
            echo -e "    ${YELLOW}[WARN] loopx-impact 未声明 regression[]；已确认默认路径 tests/unit/issues/issue-$issue_id.test.js 在 PR 变更中（否则会以 REGRESSION_MISSING 阻断）。${NC}"
            return 0 ;;
        REGRESSION_MISSING*)
            echo -e "${RED}[-] [FAIL-CLOSED] impact 回归证据缺失：PR 未包含 ${verdict#REGRESSION_MISSING }。${NC}" >&2
            return 1 ;;
        REGRESSION_NOT_TEST*)
            echo -e "${RED}[-] [FAIL-CLOSED] impact 回归证据不是测试文件：${verdict#REGRESSION_NOT_TEST }。regression[] 必须指向 tests/ 下的用例（或 *.test.*）。${NC}" >&2
            return 1 ;;
        CONTRACT_RATIONALE_MISSING)
            echo -e "${RED}[-] [FAIL-CLOSED] impact:R2 且 contract_impact=none，但 PR 标记没有 contract_rationale：必须说明为何不改契约。${NC}" >&2
            return 1 ;;
        REGRESSION_UNKNOWN)
            echo -e "${RED}[-] [FAIL-CLOSED] 无法确定复现测试：PR body 未声明 regression[]，且无法从分支推导 Issue 编号。${NC}" >&2
            return 1 ;;
        ROLLBACK_MISSING)
            echo -e "${RED}[-] [FAIL-CLOSED] impact:R2 缺少 rollback 说明。${NC}" >&2
            return 1 ;;
        DUPLICATE_IMPACT_MARKER)
            echo -e "${RED}[-] [FAIL-CLOSED] PR body 含多条针对同一 Issue 的 loopx-impact 标记：机器声明必须唯一，只允许 pr create/update 生成的那一条。${NC}" >&2
            return 1 ;;
        INVALID)
            echo -e "${RED}[-] [FAIL-CLOSED] PR body 的 loopx-impact 标记非法（level 只接受 R0|R1|R2；contract_impact 只接受 none|changed，R0 只能是 none）。${NC}" >&2
            return 1 ;;
        ADR_MISSING)
            echo -e "${RED}[-] [FAIL-CLOSED] contract_impact=changed，但 adrs[] 为空。${NC}" >&2
            return 1 ;;
        ADR_CHECK*)
            repo="$(github_repo || true)"
            if [[ -z "$repo" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] 无法解析 GitHub 仓库，无法核验 ADR 状态。${NC}" >&2
                return 1
            fi
            list="${verdict#ADR_CHECK }"
            local declared_not_in_diff="${list##*|}" rest="${list%|*}"
            local changed_adrs="${rest#*|}"
            list="${rest%%|*}"
            IFS=',' read -r -a adrs <<< "$list"
            for adr in "${adrs[@]}"; do
                content="$(gh api "repos/$repo/contents/$adr?ref=$head_oid" -H "Accept: application/vnd.github.raw" 2>/dev/null || true)"
                # 本仓库 ADR 模板用「**状态**：Accepted」，英文 Status 只是别名；两种都要认。
                # 只认状态字段所在行：正文里出现「Status 不能是 Accepted」之类的句子不是状态声明。
                if ! printf '%s' "$content" | grep -Eq '^[[:space:]]*([-*][[:space:]]+)?(\*\*)?([Ss]tatus|状态)(\*\*)?[[:space:]]*(:|：)[[:space:]]*(\*\*)?[[:space:]]*Accepted'; then
                    echo -e "${RED}[-] [FAIL-CLOSED] contract_impact=changed 要求 $adr 在 PR head 上为 Accepted。${NC}" >&2
                    return 1
                fi
                # 自证防护：本 PR 自己新增/修改的 ADR，head 上的 Accepted 必须另有
                # accepted_by 在 PR 上绑定当前 head 的授权评论佐证，否则只是作者单方面声明。
                # 两种授权模式都必须有 Owner 的 adr-accepted 评论：Mode A 的非作者 Approve
                # 授权的是「合入这个 PR」，不包含「接受这份 ADR」，二者不能互相顶替。
                if [[ ",$changed_adrs," != *",$adr,"* ]]; then
                    :
                else
                    local accepted_by comments_json
                    if [[ "$(auth_mode)" == "single_owner" ]]; then
                        accepted_by="$(auth_accepted_by 2>/dev/null || true)"
                        if [[ -z "$accepted_by" ]]; then
                            echo -e "${RED}[-] [FAIL-CLOSED] 本 PR 变更了 ${adr}，但配置缺少 accepted_by，无法核验 ADR 接受授权。${NC}" >&2
                            return 1
                        fi
                    else
                        accepted_by="$(mode_a_approver_login "$pr_id" "$head_oid" || true)"
                        if [[ -z "$accepted_by" ]]; then
                            echo -e "${RED}[-] [FAIL-CLOSED] 本 PR 变更了 ${adr}，但没有绑定当前 head 的非作者 APPROVED formal review，无法核验 ADR 接受授权。${NC}" >&2
                            return 1
                        fi
                    fi
                    comments_json="$(gh api "repos/$repo/issues/$pr_id/comments" --paginate 2>/dev/null || true)"
                    if ! printf '%s' "$comments_json" | node "$WORKFLOW_ROOT/lib/cli.js" adr-accepted-ok "$accepted_by" "$adr" "$head_oid"; then
                        echo -e "${RED}[-] [FAIL-CLOSED] $adr 由本 PR 新增/修改，作者自写 Accepted 不能自证。${NC}" >&2
                        echo -e "    需要 ${accepted_by} 在 PR #$pr_id 上发布含 \`adr-accepted: $adr\` 与 \`head=$head_oid\` 的授权评论（\`release-approve $pr_id --prepare\` 会自动带上该行）。${NC}" >&2
                        return 1
                    fi
                fi
            done
            if [[ "$declared_not_in_diff" == "1" ]]; then
                local adr_rationale
                adr_rationale="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get-arg contract_rationale "$marker")"
                if [[ -z "$(printf '%s' "$adr_rationale" | tr -d '[:space:]')" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] [ADR_NOT_IN_DIFF] contract_impact=changed，但 adrs[] 没有一份随本 PR 变更。${NC}" >&2
                    echo -e "    💡 让该 ADR 随本 PR 更新，或用 --contract-rationale 说明既有 ADR 为何仍然适用。${NC}" >&2
                    return 1
                fi
                echo -e "    ${GREEN}[✓] 声明的 ADR 未随本 PR 变更，已记录 contract_rationale 说明相关性${NC}"
            fi
            echo -e "    ${GREEN}[✓] 契约变更 ADR 已在 PR head 接受${NC}"
            if [[ -n "$changed_adrs" ]]; then
                echo -e "    ${GREEN}[✓] 本 PR 变更的 ADR 有 accepted_by 授权评论绑定 head $head_oid${NC}"
            fi
            return 0 ;;
        ISSUE_MISMATCH*)
            echo -e "${RED}[-] [FAIL-CLOSED] PR body 的 loopx-impact 标记属于 Issue #${verdict#ISSUE_MISMATCH }，与分支 issue #$issue_id 不一致。${NC}" >&2
            return 1 ;;
        MISSING)
            # 兜底按 R1 会让「标记没写对/被删掉」直接跳过大半检查：R2 的 rollback 与 ADR 都不再触发。
            # fix/issue-<id> 的正文由 pr create --issue 生成，缺标记说明这不是管线产物。
            echo -e "${RED}[-] [FAIL-CLOSED] PR body 缺少 loopx-impact 标记：无法确定分级，不能默认按 R1 放行。${NC}" >&2
            echo -e "    💡 修复: loopx-flow pr update <pr_id> --issue ${issue_id:-<id>} --goal-id <gid> --impact R1|R2 --regression <path>（R2 另需 --contract-impact/--adr）" >&2
            return 1 ;;
        *)
            echo -e "${RED}[-] [FAIL-CLOSED] impact 核验输出无法识别: ${verdict}${NC}" >&2
            return 1 ;;
    esac
}

# Gate2 授权评论需要携带的 ADR 接受行：只针对本 PR 自己新增/修改的 ADR（自证防护）。
# 输出每行 `adr-accepted: <path>`；未声明 contract_impact=changed 时输出为空。
# loopx-impact 标记的唯一拼装实现（create 与 update 共用）：adrs 只增不减，
# regression 缺省回落到本 Issue 的默认用例，rollback 缺省固定文案。
# 参数：<issue> <level> <contract> <adrsJson> <regressionsJson> <prevMarkerJson> <rationale>

cmd_merge() {
    local pr_id="" feature="" goal_id_flag="" goal_acceptance_cli_override="" close_feature_flag=""
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --feature)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --feature 需要取值${NC}" >&2; exit 1; }
                feature="$2"; shift 2 ;;
            --goal-id)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --goal-id 需要取值${NC}" >&2; exit 1; }
                goal_id_flag="$2"; shift 2 ;;
            --goal-acceptance)
                goal_acceptance_cli_override="true"; shift ;;
            --no-goal-acceptance)
                goal_acceptance_cli_override="false"; shift ;;
            --close-feature)
                close_feature_flag="true"; shift ;;
            --no-close-feature)
                close_feature_flag="false"; shift ;;
            --)
                shift; break ;;
            -*)
                echo -e "${RED}[-] 错误: 未知参数 $1${NC}" >&2
                exit 1 ;;
            *)
                if [[ -z "$pr_id" ]]; then
                    pr_id="$1"
                elif [[ -z "$feature" ]]; then
                    feature="$1"
                else
                    echo -e "${RED}[-] 错误: 多余的位置参数 $1${NC}" >&2
                    exit 1
                fi
                shift ;;
        esac
    done

    if [[ -z "$pr_id" ]]; then
        echo -e "${RED}[-] 错误: 请指定 PR 编号，例如: loopx-flow merge 12${NC}" >&2
        exit 1
    fi

    local pr_view state merged_at decision head_oid head_ref base_ref
    pr_view="$(gh pr view "$pr_id" --json state,mergedAt,reviewDecision,headRefOid,headRefName,baseRefName --jq '[.state, (.mergedAt // ""), (.reviewDecision // ""), .headRefOid, .headRefName, .baseRefName] | join("%")' 2>/dev/null || echo "")"
    if [[ -z "$pr_view" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 状态，禁止合入。${NC}" >&2
        exit 1
    fi
    IFS="%" read -r state merged_at decision head_oid head_ref base_ref <<< "$pr_view"

    if [[ -z "$feature" ]]; then
        feature="$(wf_feature_from_branch "$head_ref" || true)"
    fi
    if [[ -z "$feature" && ! "$head_ref" =~ ^fix/issue-[0-9]+ ]]; then
        feature="$(resolve_pr_feature "$pr_id" "$head_ref")" || {
            echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 正文，无法判定 Feature/Issue 归属。${NC}" >&2
            exit 1
        }
    fi
    # Goal 解析优先级：显式 --goal-id > fix/issue-<id> 分支上的 PR body loopx-meta
    # > feature > PR body loopx-meta。create 时 --goal-id X 写进 meta，分支默认值
    # 不能覆盖它，否则会对错误的 Goal 做 stop/retire。
    local merge_goal_id="$goal_id_flag"
    if [[ -z "$merge_goal_id" ]]; then
        if [[ "$head_ref" =~ ^fix/issue-([0-9]+) ]]; then
            merge_goal_id="$(resolve_pr_goal_id "$pr_id")" || {
                echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的 loopx-meta，拒绝猜测 Goal。${NC}" >&2
                exit 1
            }
            [[ -n "$merge_goal_id" ]] || merge_goal_id="issue-${BASH_REMATCH[1]}-goal"
        elif [[ -n "$feature" ]]; then
            merge_goal_id="${feature}-goal"
        else
            merge_goal_id="$(resolve_pr_goal_id "$pr_id")" || {
                echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的 loopx-meta，拒绝猜测 Goal。${NC}" >&2
                exit 1
            }
        fi
    fi
    # Issue 管线的生效范围：分支 fix/issue-<id>，或 PR body 里带 loopx-impact 标记。
    # 只看分支名会让「换个分支名」变成绕过 impact 校验的捷径。
    local impact_active="false" impact_issue=""
    if [[ "$head_ref" =~ ^(fast-fix|fix)/issue-([0-9]+) ]]; then
        impact_active="true"
        impact_issue="${BASH_REMATCH[2]}"
        [[ -n "$merge_goal_id" ]] || merge_goal_id="issue-${impact_issue}-goal"
    else
        local impact_probe impact_probe_rc=0
        impact_probe="$(pr_impact_marker_json "$pr_id" "")" || impact_probe_rc=$?
        if [[ "$impact_probe_rc" -eq 2 ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 正文，无法判定是否属于 Issue 交付。${NC}" >&2
            exit 1
        fi
        if [[ -n "$impact_probe" ]]; then
            local probe_issue
            probe_issue="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get-arg issue "$impact_probe")"
            if [[ ! "$probe_issue" =~ ^[0-9]+$ ]]; then probe_issue=""; fi
            # Feature PR 正文里引用一段示例标记（围栏外）不该被当成 Issue 交付：
            # 这类 PR 没有 issue 声明，走 Feature 胶囊/Gate1 即可；Issue 交付的标记一定带 issue。
            if [[ -z "$probe_issue" && "$head_ref" =~ ^feature/ ]]; then
                echo -e "    ${YELLOW}[i] feature 分支上的 loopx-impact 标记未声明 issue，按 Feature PR 处理（不套用 Issue 交付义务）。${NC}"
            else
                impact_active="true"
                impact_issue="$probe_issue"
            fi
        fi
    fi
    # 非 fix/* 分支但 Goal 是每 Issue Goal（issue-<id>-goal）：这仍是 Issue 交付。
    # 否则「换个分支名 + 删掉 loopx-impact 标记」就能跳过回归/收据义务，只剩 meta 里的 Goal。
    if [[ "$impact_active" == "false" && "$merge_goal_id" =~ ^issue-([0-9]+)-goal$ ]]; then
        impact_active="true"
        impact_issue="${BASH_REMATCH[1]}"
    fi
    if [[ "$state" != "MERGED" && -z "$merged_at" && "$impact_active" == "true" ]]; then
        merge_enforce_issue_impact "$pr_id" "$head_oid" "$head_ref" "$impact_issue" || exit 1
    fi
    # R0 纯文档 / 首次接入没有 Goal：绝不能对未登记的 Goal 做 stop/retire/sync，
    # 否则合入后必然以「已合入、未闭环」非 0 退出（Review P0）。
    # 显式 --goal-id 是操作者断言，仍按原样传递；只有从分支/PR body 推导出的
    # Goal 才要求已登记，避免为 R0 凭空补偿一个不存在的 Goal。
    if [[ -z "$goal_id_flag" && -n "$merge_goal_id" && "$impact_active" == "true" ]] \
        && ! issue_goal_registered "$merge_goal_id"; then
        local derived_level
        derived_level="$(pr_impact_level "$pr_id" "$impact_issue")" || {
            echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的 impact 标记，无法判定是否 R0。${NC}" >&2
            exit 1
        }
        if [[ "$derived_level" == "R0" ]]; then
            echo -e "    ${YELLOW}[i] impact:R0 不建 Goal，跳过 Goal 补偿步骤。${NC}"
            merge_goal_id=""
        else
            echo -e "${RED}[-] [FAIL-CLOSED] Goal ${merge_goal_id} 未登记：R1/R2 必须有 Goal 与 check 收据，不得静默跳过补偿。${NC}" >&2
            echo -e "    💡 修复: loopx-flow issue <id> --init-goal，或显式传 --goal-id <gid>（操作者断言）。" >&2
            exit 1
        fi
    fi
    # R1/R2 的 Issue 交付在合入前必须能核验到该 Goal 的 LoopX 严格收据（ADR-0023）。
    # 注意不能加 `-n "$merge_goal_id"` 前提：非 fix/issue-* 分支只带标记、正文没有 meta 时
    # Goal 为空，加了就整段跳过，正好是绕过每 Issue Goal+Receipt 义务的口子。
    if [[ "$state" != "MERGED" && -z "$merged_at" && "$impact_active" == "true" ]]; then
        local issue_impact_level
        issue_impact_level="$(pr_impact_level "$pr_id" "$impact_issue")" || {
            echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的 impact 标记，无法判定收据义务。${NC}" >&2
            exit 1
        }
        if [[ "$issue_impact_level" == "R1" || "$issue_impact_level" == "R2" ]]; then
            merge_require_issue_receipt "$merge_goal_id" || exit 1
        fi
    fi
    local auth_mode_val=""
    if [[ -f "$(auth_config_path)" ]]; then
        # 文件在但解析失败或 mode 非法时，禁止退回「无配置」的 reviewDecision 路径（ADR-0009：非法配置即非 0）。
        auth_require_config
        auth_mode_val="$(auth_mode)"
        if [[ "$auth_mode_val" != "independent" && "$auth_mode_val" != "single_owner" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] authorization_mode 无法解析，禁止退回 reviewDecision。${NC}" >&2
            exit 1
        fi
    fi
    local original_branch
    original_branch="$(git -C "$PROJECT_ROOT" branch --show-current 2>/dev/null || true)"

    echo -e "${BLUE}======================================================================${NC}"
    echo -e "${BLUE}        LoopX 原子 Squash 合并与目标归档核销 (Fail-Closed)            ${NC}"
    echo -e "${BLUE}======================================================================${NC}"

    local already_merged="false"
    if [[ "$state" == "MERGED" || -n "$merged_at" ]]; then
        already_merged="true"
        echo -e "${YELLOW}[i] PR #$pr_id 已处于 MERGED，跳过重复合并与 readiness，进入补偿模式。${NC}"
        # ADR-0012 T9：网页/管理员绕过 loopx-flow merge 时无法阻止，但必须留审计告警
        if [[ -n "$auth_mode_val" ]]; then
            if [[ "$auth_mode_val" == "single_owner" ]]; then
                local merged_contract_sha="none"
                if [[ -n "$feature" ]]; then
                    merged_contract_sha="$(contract_sha_for "$feature" 2>/dev/null || true)"
                fi
                if [[ -z "$merged_contract_sha" ]] || ! release_authorization_ok "$pr_id" "$head_oid" "$merged_contract_sha"; then
                    echo -e "${YELLOW}[WARN] 审计告警：PR #$pr_id 已 MERGED，但缺少绑定当前 head 的 release-authorization；可能为网页/管理员绕过 loopx-flow merge（Mode B 挡不住该路径，仅记录告警）。${NC}" >&2
                fi
            elif [[ "$auth_mode_val" == "independent" ]] && ! mode_a_review_ok "$pr_id" "$head_oid"; then
                echo -e "${YELLOW}[WARN] 审计告警：PR #$pr_id 已 MERGED，但未找到绑定当前 head 的非作者 APPROVED formal review；可能为管理员绕过 ruleset（仅记录告警）。${NC}" >&2
            fi
        fi
        if [[ -z "$head_oid" ]]; then
            head_oid="$(gh pr view "$pr_id" --json headRefOid --jq .headRefOid 2>/dev/null || echo "")"
        fi
    else
        echo -e "${BOLD}[1/4] 正在校验 GitHub PR 决议与 HEAD SHA...${NC}"
        # ADR-0030 决策 7 / T12：Stacked PR 在父 PR 合入前不得进入 Gate2 合入（须待父 PR 合入并 rebase 重跑精确收据）。
        local stacked_parent=""
        stacked_parent="$(gh pr view "$pr_id" --json body --jq '.body // ""' 2>/dev/null | node "$WORKFLOW_ROOT/lib/cli.js" stacked-parent-from-body 2>/dev/null || true)"
        if [[ -n "$stacked_parent" ]]; then
            local parent_state=""
            parent_state="$(gh pr view "$stacked_parent" --json state --jq .state 2>/dev/null || echo "")"
            if [[ "$parent_state" != "MERGED" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] Stacked PR #${pr_id} 依赖父 PR #${stacked_parent}（当前状态: ${parent_state:-UNKNOWN}），父 PR 未合入前禁止合入子 PR（ADR-0030 T12）。${NC}" >&2
                echo -e "    🛠️ 修复指令: 先合入父 PR #${stacked_parent}，再将当前分支 rebase 到最新主干并重跑 loopx-flow check 生成精确收据后进入 Gate2。" >&2
                exit 1
            fi
        fi
        if [[ -z "$feature" && "$impact_active" == "false" && -z "$merge_goal_id" && -z "$stacked_parent" ]] \
            && ! pr_is_docs_only "$pr_id"; then
            echo -e "${RED}[-] [FAIL-CLOSED] 未分类分支 (${head_ref:-unknown}) 缺少 Feature / Issue / Goal 归属，禁止绕过门禁直接合入。${NC}" >&2
            exit 1
        fi
        if [[ -n "$auth_mode_val" ]]; then
            if pr_is_draft "$pr_id"; then
                echo -e "${RED}[-] [FAIL-CLOSED] PR #$pr_id 仍为 Draft：先 loopx-flow pr ready，再走 Gate2。${NC}" >&2
                exit 1
            fi
        fi
        if [[ "$auth_mode_val" == "single_owner" ]]; then
            local merge_operator accepted_owner
            merge_operator="$(gh_login || true)"
            accepted_owner="$(auth_accepted_by)"
            if [[ -z "$merge_operator" || "$merge_operator" != "$accepted_owner" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] Mode B 操作者身份校验失败: 当前 gh login (${merge_operator:-<empty>}) != accepted_by ($accepted_owner)${NC}" >&2
                exit 1
            fi
            local current_contract_sha="none"
            if [[ -n "$feature" ]]; then
                current_contract_sha="$(contract_sha_for "$feature" || true)"
                if [[ -z "$current_contract_sha" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] 缺少 specs/features/$feature/04-contract.md，无法核验 release-authorization 的 contract_sha。${NC}" >&2
                    exit 1
                fi
            fi
            if ! release_authorization_ok "$pr_id" "$head_oid" "$current_contract_sha"; then
                echo -e "${RED}[-] [FAIL-CLOSED] Mode B 缺少 release-authorization 评论，或 head/contract_sha/principal/risk_acceptance 与当前 PR 不一致${NC}" >&2
                exit 1
            fi
            if ! review_gate_ok "$pr_id" "$head_oid"; then
                echo -e "${RED}[-] [FAIL-CLOSED] Mode B 当前 head 上缺少 Agent 的 COMMENT review（先 loopx-flow review <pr>）。${NC}" >&2
                exit 1
            fi
            echo -e "    ${GREEN}[✓] Mode B release-authorization 已绑定当前 head/contract，Agent COMMENT 在位${NC}"
        elif [[ "$auth_mode_val" == "independent" ]]; then
            if ! mode_a_review_ok "$pr_id" "$head_oid"; then
                echo -e "${RED}[-] [FAIL-CLOSED] 阻断: PR #$pr_id 未获得绑定当前 head 的非作者 APPROVED formal review（或仍为 Draft）${NC}" >&2
                exit 1
            fi
            echo -e "    ${GREEN}[✓] Mode A formal review 已绑定当前 head${NC}"
        else
            if [[ "$decision" != "APPROVED" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] 阻断: PR #$pr_id 尚未在 GitHub 获得人类 APPROVED 审批！(当前状态: ${decision:-<empty>})${NC}" >&2
                echo -e "${RED}    请人类决策者在 GitHub PR 页面核验 8 项事实后点击 Approve，方可执行合并。${NC}" >&2
                exit 1
            fi
            echo -e "    ${GREEN}[✓] GitHub 审查决议确认: APPROVED${NC}"
        fi
        echo -e "    当前 PR 最新 HEAD SHA: ${BOLD}$head_oid${NC}"

        echo -e "\n${BOLD}[2/4] 调用 LoopX 原生合入就绪度物理锁核验 (Fail-Closed)...${NC}"
        if ! command -v loopx >/dev/null 2>&1; then
            echo -e "${RED}[-] [FAIL-CLOSED] LoopX 合入就绪度核验失败: 未检测到 loopx CLI，物理防偷跑锁无法核验，禁止合并。${NC}" >&2
            exit 1
        fi
        if [[ -z "$feature" && "$impact_active" == "false" && -z "$merge_goal_id" && -z "$stacked_parent" ]] \
            && ! pr_is_docs_only "$pr_id"; then
            echo -e "${RED}[-] [FAIL-CLOSED] 未分类分支 (${head_ref:-unknown}) 缺少 Feature / Issue / Goal 归属，禁止绕过门禁直接合入。${NC}" >&2
            exit 1
        fi
        if [[ -n "$auth_mode_val" ]]; then
            if ! branch_protection_ok "$auth_mode_val" "${base_ref:-main}"; then
                exit 1
            fi
            echo -e "    ${GREEN}[✓] 分支保护满足 ${auth_mode_val}（必须走 PR + Four Gates）${NC}"
        fi
        local -a goal_flag=()
        if [[ -n "$merge_goal_id" ]]; then
            goal_flag=(--goal-id "$merge_goal_id")
        fi
        if [[ "$auth_mode_val" == "single_owner" ]]; then
            if ! mode_b_readiness_ok "$pr_id" "$head_oid" "$merge_goal_id"; then
                echo -e "${RED}[-] [FAIL-CLOSED] Mode B readiness 三档判定失败（blocking_reasons 命中允许列表/未知项/缺失）${NC}" >&2
                exit 1
            fi
            echo -e "    ${GREEN}[✓] Mode B readiness 通过${NC}"
        elif [[ "$auth_mode_val" == "independent" ]]; then
            if ! mode_a_readiness_ok "$pr_id" "$head_oid" "$merge_goal_id"; then
                echo -e "${RED}[-] [FAIL-CLOSED] Mode A readiness 未 ready=true: PR #$pr_id @ $head_oid${NC}" >&2
                exit 1
            fi
            echo -e "    ${GREEN}[✓] Mode A readiness ready=true${NC}"
        else
            if ! loopx pr-review ${goal_flag[@]+"${goal_flag[@]}"} --check-merge-readiness "${pr_id}@${head_oid}"; then
                echo -e "${RED}[-] [FAIL-CLOSED] LoopX 合入就绪度核验失败: PR #$pr_id @ ${head_oid:-<unknown>} 未通过物理防偷跑锁核验。${NC}" >&2
                exit 1
            fi
            echo -e "    ${GREEN}[✓] 物理防偷跑核验通过${NC}"
        fi
        # ADR-0012 决策 8：可选 goal-acceptance 校验（复用 W4 探针与 W1 noise-tolerant JSON）
        {
            local _ga_enabled _ga_effective="false" _ga_goal="$merge_goal_id"
            _ga_enabled="$(merge_goal_acceptance_enabled_from_config)"
            # CLI 覆盖优先级最高
            if [[ -n "$goal_acceptance_cli_override" ]]; then
                _ga_effective="$goal_acceptance_cli_override"
            else
                _ga_effective="$_ga_enabled"
            fi
            if [[ "$_ga_effective" == "true" ]]; then
                if [[ -z "$_ga_goal" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] 已启用 goal-acceptance 校验，但无法解析目标 Goal（--goal-id 缺失且 PR 无法推导）。${NC}" >&2
                    echo -e "    blocking_reasons: goal-acceptance enabled but goal_id unresolved" >&2
                    exit 1
                fi
                # 三层探针：goal.acceptance 能力（默认 WARN 档；启用时若探针未明确 PASS 或能力缺失则 fail-closed）
                local _ga_matrix _ga_status
                _ga_matrix="$(probe_loopx_capabilities --scope doctor --format json 2>/dev/null || true)"
                _ga_status="$(node "$WORKFLOW_ROOT/lib/cli.js" capability-status "$_ga_matrix" goal.acceptance 2>/dev/null || echo "FAIL")"
        [[ -n "$_ga_status" ]] || _ga_status="FAIL"
                if [[ "$_ga_status" != "PASS" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] goal-acceptance 已启用但能力探针未通过: status=$_ga_status${NC}" >&2
                    echo -e "    blocking_reasons: goal-acceptance capability unavailable (status=$_ga_status)" >&2
                    exit 1
                fi
                echo -e "${BOLD}    [2.5/4] 可选 goal-acceptance 校验（ADR-0012 决策 8）${NC}"
                if ! merge_goal_acceptance_verify "$_ga_goal"; then
                    echo -e "${RED}[-] [FAIL-CLOSED] goal-acceptance 校验未通过，阻断合入。${NC}" >&2
                    exit 1
                fi
            else
                echo -e "    ${YELLOW}[i] goal-acceptance 未启用，跳过可选校验。${NC}"
            fi
        }
        local head_oid_now
        head_oid_now="$(gh pr view "$pr_id" --json headRefOid --jq .headRefOid 2>/dev/null || echo "$head_oid")"
        if [[ "$head_oid_now" != "$head_oid" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] LoopX 合入就绪度核验失败: HEAD SHA 发生漂移 ($head_oid -> $head_oid_now)，禁止合并。${NC}" >&2
            exit 1
        fi
        echo -e "    ${GREEN}[✓] 物理防偷跑核验通过 (Lock: UNLOCKED @ $head_oid)。${NC}"
        echo -e "\n${BOLD}[3/4] 执行原子 Squash 合并并删除特性分支...${NC}"
        if ! gh pr merge "$pr_id" --squash --delete-branch --match-head-commit "$head_oid"; then
            echo -e "${RED}[-] [FAIL-CLOSED] gh pr merge 失败，禁止继续补偿。${NC}" >&2
            exit 1
        fi
        echo -e "    ${GREEN}[✓] GitHub PR 已成功 Squash 合入主干！${NC}"
    fi

    # ADR-0030 M4: 单 PR 合入解耦。多 PR Feature（pr_role=slice|spec_anchor）默认仅合入本 PR，
    # 不提前停机 Goal 也不归档胶囊；显式 --close-feature / --no-close-feature 可覆盖。
    # Issue 管线与传统单 PR Feature（pr_role 为空或 full）保持既有合入即收尾行为，零回归。
    local pr_role="" do_closeout="true"
    if [[ -n "$feature" && "$impact_active" != "true" ]]; then
        pr_role="$(resolve_pr_role "$pr_id" "$head_ref")"
    fi
    if [[ "$close_feature_flag" == "true" ]]; then
        do_closeout="true"
    elif [[ "$close_feature_flag" == "false" ]]; then
        do_closeout="false"
    elif [[ "$impact_active" != "true" && -n "$feature" && ( "$pr_role" == "slice" || "$pr_role" == "spec_anchor" ) ]]; then
        do_closeout="false"
    fi

    if [[ "$do_closeout" != "true" ]]; then
        local outcome_kind="outcome_progress"
        [[ "$pr_role" == "spec_anchor" ]] && outcome_kind="surface_only"
        echo -e "\n${BOLD}[4/4] 多 PR Feature 单片合入收尾（ADR-0030 解耦模式）...${NC}"
        echo -e "    ${GREEN}[✓] PR #$pr_id (pr_role=${pr_role:-slice}) 已合入；Feature Goal 保持活跃，胶囊未归档。${NC}"
        echo -e "    delivery_outcome=${outcome_kind}"
        echo -e "    💡 所有计划 PR 合入完成后，请执行终验闭环: loopx-flow close $feature${merge_goal_id:+ --goal-id $merge_goal_id}"
        return 0
    fi

    # Issue 修复没有 Feature 胶囊：收尾只做 Goal 停机/退役/同步，措辞不能复用 Feature 语汇。
    if [[ -n "$feature" ]]; then
        echo -e "\n${BOLD}[4/4] 特性资产胶囊归档与 Goal 生命周期补偿...${NC}"
    else
        echo -e "\n${BOLD}[4/4] Goal 生命周期收尾（Issue 修复无 Feature 胶囊）...${NC}"
    fi
    # 只对「本次交付的 Goal」做停机/退役：普通 PR 正文里的 loopx-meta 可能属于无关的长期
    # Goal，静默 stop/retire 会误伤（Review P1）。可信来源：显式 --goal-id、Issue 交付、
    # feature/* 分支，或本地确实存在胶囊的 Feature。
    local goal_compensable="false"
    if [[ -n "$goal_id_flag" || "$impact_active" == "true" || "$head_ref" =~ ^feature/ ]]; then
        goal_compensable="true"
    elif [[ -n "$feature" && -d "$PROJECT_ROOT/specs/features/$feature" ]]; then
        goal_compensable="true"
    fi
    # R0 不建 Goal：即使该 Goal 早已登记（例如 Issue 后来被降级为纯文档），也不得替它
    # 停机/退役——那不是本次交付的 Goal。显式 --goal-id 是操作者断言，仍然执行。
    if [[ "$goal_compensable" == "true" && -z "$goal_id_flag" && "$impact_active" == "true" ]]; then
        local comp_level=""
        comp_level="$(pr_impact_level "$pr_id" "$impact_issue" 2>/dev/null || true)"
        if [[ "$comp_level" == "R0" ]]; then
            echo -e "    ${YELLOW}[i] impact:R0 不建 Goal：跳过 Goal 停机/退役/同步。${NC}"
            goal_compensable="false"
        fi
    fi
    local goal_id=""
    if [[ "$goal_compensable" == "true" ]]; then
        goal_id="$merge_goal_id"
    elif [[ -n "$merge_goal_id" ]]; then
        echo -e "    ${YELLOW}[WARN] PR 正文声明的 Goal $merge_goal_id 不属于本次交付（非 feature/issue 分支且无本地胶囊），跳过停机/退役；如需收尾请显式传 --goal-id。${NC}" >&2
    fi
    local teardown_reason="Feature delivered and archived"
    if [[ -z "$feature" ]]; then teardown_reason="Issue fix delivered (PR #$pr_id)"; fi

    if ! run_goal_closeout_and_archive \
        "$feature" \
        "$goal_id" \
        "${base_ref:-main}" \
        "$teardown_reason" \
        "${original_branch:-}" \
        "Automated capsule archival after PR #$pr_id squash merge." \
        "loopx-flow merge $pr_id${merge_goal_id:+ --goal-id $merge_goal_id}" \
        "PR #$pr_id 交付全流程闭环完成！"; then
        exit 1
    fi
}

# ADR-0002 / PR #158 / ADR-0030 M4 共享幂等前向补偿内核：
# stop -> retire -> sync-global -> archive (+ pre-commit / archive-PR fallback)。
# 由 cmd_merge（单 PR / --close-feature / Issue）与 cmd_close 共同调用，避免双份实现漂移。
run_goal_closeout_and_archive() {
    local feature="$1"
    local goal_id="$2"
    local base_branch="${3:-main}"
    local teardown_reason="${4:-Feature delivered and archived}"
    local original_branch="${5:-}"
    local archive_pr_body="${6:-Automated capsule archival after feature closeout.}"
    local retry_cmd="${7:-loopx-flow close $feature}"
    local done_msg="${8:-交付闭环完成！}"

    local -a step_names=() step_states=() step_details=()
    local failed=0

    if [[ -n "$goal_id" ]]; then
        if ! command -v loopx >/dev/null 2>&1; then
            echo -e "${RED}[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法完成 Goal 停机/退役/同步补偿。${NC}" >&2
            return 1
        fi

        local out status
        if out="$(run_loopx goal-lifecycle --goal-id "$goal_id" --operation stop --actor-kind controller --reason "$teardown_reason" --execute 2>&1)"; then
            step_names+=("stop"); step_states+=("done"); step_details+=("")
            echo -e "    ${GREEN}[✓] Goal $goal_id 已停机。${NC}"
        else
            status=$?
            if grep -Eiq "not found in (the )?registry|already stopped|already inactive|no .*transition|unchanged" <<< "$out"; then
                step_names+=("stop"); step_states+=("skipped"); step_details+=("already stopped")
                echo -e "    ${YELLOW}[i] Goal $goal_id 已停机，跳过。${NC}"
            else
                failed=1
                step_names+=("stop"); step_states+=("failed"); step_details+=("$out")
                echo -e "${RED}[-] Goal $goal_id 停机失败: $out${NC}" >&2
            fi
        fi

        if out="$(run_loopx retire-global-goal --goal-id "$goal_id" --execute 2>&1)"; then
            step_names+=("retire"); step_states+=("done"); step_details+=("")
            echo -e "    ${GREEN}[✓] 全局 Goal $goal_id 已退役。${NC}"
        else
            status=$?
            if grep -Eiq "not found in global registry|already retired|live source_registry|refusing to retire" <<< "$out"; then
                step_names+=("retire"); step_states+=("skipped"); step_details+=("live source registry / already retired")
                echo -e "    ${YELLOW}[i] 全局退役跳过（source registry 仍存活或已退役）。${NC}"
            else
                failed=1
                step_names+=("retire"); step_states+=("failed"); step_details+=("$out")
                echo -e "${RED}[-] 全局 Goal 退役失败: $out${NC}" >&2
            fi
        fi

        if out="$(run_loopx sync-global --goal-id "$goal_id" 2>&1)"; then
            step_names+=("sync"); step_states+=("done"); step_details+=("")
            echo -e "    ${GREEN}[✓] 全局 registry 已同步 ${goal_id}。${NC}"
        else
            status=$?
            failed=1
            step_names+=("sync"); step_states+=("failed"); step_details+=("$out")
            echo -e "${RED}[-] sync-global 失败: $out${NC}" >&2
        fi
    fi

    if [[ "$failed" -eq 0 && -n "$feature" ]]; then
        if [[ "${LOOPX_FLOW_MERGE_SKIP_GIT_SYNC:-0}" == "1" ]]; then
            if [[ -d "$PROJECT_ROOT/specs/features/$feature" && -d "$PROJECT_ROOT/specs/archive/$feature" ]]; then
                failed=1
                step_names+=("archive"); step_states+=("failed"); step_details+=("archive target already exists")
                echo -e "${RED}[-] [FAIL-CLOSED] 归档目标 specs/archive/$feature/ 已存在，拒绝覆盖或嵌套移动。${NC}" >&2
            elif [[ -d "$PROJECT_ROOT/specs/features/$feature" ]]; then
                mkdir -p "$PROJECT_ROOT/specs/archive"
                if mv "$PROJECT_ROOT/specs/features/$feature" "$PROJECT_ROOT/specs/archive/$feature"; then
                    write_archive_state_snapshot "$feature" "$goal_id" "$PROJECT_ROOT/specs/archive/$feature"
                    step_names+=("archive"); step_states+=("done"); step_details+=("")
                    echo -e "    ${GREEN}[✓] 资产包已原子迁移至归档区: specs/archive/$feature/${NC}"
                else
                    failed=1
                    step_names+=("archive"); step_states+=("failed"); step_details+=("mv failed")
                fi
            elif [[ -d "$PROJECT_ROOT/specs/archive/$feature" ]]; then
                write_archive_state_snapshot "$feature" "$goal_id" "$PROJECT_ROOT/specs/archive/$feature"
                step_names+=("archive"); step_states+=("skipped"); step_details+=("already archived")
                echo -e "    ${YELLOW}[i] 资产包已在归档区，跳过。${NC}"
            else
                step_names+=("archive"); step_states+=("skipped"); step_details+=("no capsule")
            fi
        else
            local dirty
            dirty="$(git -C "$PROJECT_ROOT" status --porcelain --untracked-files=no 2>/dev/null | grep -vE "^(..) (specs/archive/$feature/|specs/features/$feature/|\.loopx/)" || true)"
            if [[ -n "$dirty" ]]; then
                failed=1
                step_names+=("archive"); step_states+=("failed"); step_details+=("dirty worktree; base checkout skipped")
                echo -e "${RED}[-] 工作区存在 unrelated 未提交文件，跳过 base 切换与归档（不冒险覆盖）:${NC}" >&2
                echo "$dirty" | sed 's/^/    /' >&2
            elif (cd "$PROJECT_ROOT" && git fetch origin "$base_branch" && git checkout "$base_branch" && git pull --ff-only origin "$base_branch") >/dev/null 2>&1; then
                if [[ -d "$PROJECT_ROOT/specs/features/$feature" && ! -d "$PROJECT_ROOT/specs/archive/$feature" ]]; then
                    mkdir -p "$PROJECT_ROOT/specs/archive"
                    if (cd "$PROJECT_ROOT" && (git mv "specs/features/$feature" "specs/archive/$feature" 2>/dev/null || mv "specs/features/$feature" "specs/archive/$feature")); then
                        write_archive_state_snapshot "$feature" "$goal_id" "$PROJECT_ROOT/specs/archive/$feature"
                        step_names+=("archive"); step_states+=("done"); step_details+=("")
                        echo -e "    ${GREEN}[✓] 资产包已原子迁移至归档区: specs/archive/$feature/${NC}"
                    else
                        failed=1
                        step_names+=("archive"); step_states+=("failed"); step_details+=("mv failed")
                    fi
                elif [[ -d "$PROJECT_ROOT/specs/archive/$feature" ]]; then
                    write_archive_state_snapshot "$feature" "$goal_id" "$PROJECT_ROOT/specs/archive/$feature"
                    step_names+=("archive"); step_states+=("skipped"); step_details+=("already archived")
                    echo -e "    ${YELLOW}[i] 资产包已在归档区，跳过。${NC}"
                else
                    step_names+=("archive"); step_states+=("skipped"); step_details+=("no capsule")
                fi

                if [[ "$failed" -eq 0 ]]; then
                    (cd "$PROJECT_ROOT" && git add -A -- "specs/archive/$feature" >/dev/null 2>&1 || true)
                    (cd "$PROJECT_ROOT" && git ls-files --error-unmatch "specs/features/$feature" >/dev/null 2>&1 && git rm -r -q --cached --ignore-unmatch "specs/features/$feature" || true)
                    if (cd "$PROJECT_ROOT" && ! git diff --cached --quiet); then
                        local archive_branch="chore/archive-$feature" archive_pr_url="" direct_pushed="false"
                        if (cd "$PROJECT_ROOT" && git commit -m "chore($feature): archive capsule after merge" >/dev/null 2>&1); then
                            if (cd "$PROJECT_ROOT" && git push origin "$base_branch" >/dev/null 2>&1); then
                                direct_pushed="true"
                                step_names+=("push"); step_states+=("done"); step_details+=("")
                                echo -e "    ${GREEN}[✓] 本地 $base_branch 已同步并推送 archive 移动。${NC}"
                            fi
                        else
                            echo -e "    ${YELLOW}[i] $base_branch 拒绝直提（pre-commit/分支保护），改走归档分支 PR 闭环。${NC}"
                        fi
                        if [[ "$direct_pushed" != "true" ]]; then
                            local archive_commit_ok="true"
                            if (cd "$PROJECT_ROOT" && git checkout -B "$archive_branch" >/dev/null 2>&1); then
                                if (cd "$PROJECT_ROOT" && ! git diff --cached --quiet); then
                                    (cd "$PROJECT_ROOT" && git commit -m "chore($feature): archive capsule after merge" >/dev/null 2>&1) || archive_commit_ok="false"
                                fi
                                if [[ "$archive_commit_ok" != "true" ]]; then
                                    (cd "$PROJECT_ROOT" && git checkout "$base_branch" >/dev/null 2>&1 && git reset --hard "origin/$base_branch" >/dev/null 2>&1 || true)
                                    failed=1
                                    step_names+=("push"); step_states+=("failed"); step_details+=("archive branch commit failed")
                                elif (cd "$PROJECT_ROOT" && git push -f -u origin "$archive_branch" >/dev/null 2>&1); then
                                    local existing_archive_pr="" archive_pr_query_ok="true"
                                    existing_archive_pr="$(cd "$PROJECT_ROOT" && gh pr list --head "$archive_branch" --state open --json url --jq '.[0].url // ""' 2>/dev/null)" || archive_pr_query_ok="false"
                                    (cd "$PROJECT_ROOT" && git checkout "$base_branch" >/dev/null 2>&1 && git reset --hard "origin/$base_branch" >/dev/null 2>&1 || true)
                                    if [[ "$archive_pr_query_ok" != "true" ]]; then
                                        failed=1
                                        step_names+=("push"); step_states+=("failed"); step_details+=("archive PR query failed")
                                    elif [[ -n "$existing_archive_pr" ]]; then
                                        step_names+=("push"); step_states+=("pr_reused"); step_details+=("$existing_archive_pr")
                                        echo -e "    ${YELLOW}[i] 归档 PR 已存在，复用: $existing_archive_pr${NC}"
                                    else
                                        archive_pr_url="$(cd "$PROJECT_ROOT" && gh pr create --base "$base_branch" --head "$archive_branch" --title "chore($feature): archive capsule after merge" --body "$archive_pr_body" 2>/dev/null || true)"
                                        if [[ -n "$archive_pr_url" ]]; then
                                            step_names+=("push"); step_states+=("pr_created"); step_details+=("$archive_pr_url")
                                            echo -e "    ${YELLOW}[i] 远端 $base_branch 受保护拦截直推，已创建归档 PR: $archive_pr_url${NC}"
                                        else
                                            failed=1
                                            step_names+=("push"); step_states+=("failed"); step_details+=("archive PR create failed")
                                        fi
                                    fi
                                else
                                    (cd "$PROJECT_ROOT" && git checkout "$base_branch" >/dev/null 2>&1 && git reset --hard "origin/$base_branch" >/dev/null 2>&1 || true)
                                    failed=1
                                    step_names+=("push"); step_states+=("failed"); step_details+=("archive branch push failed")
                                fi
                            else
                                (cd "$PROJECT_ROOT" && git checkout "$base_branch" >/dev/null 2>&1 && git reset --hard "origin/$base_branch" >/dev/null 2>&1 || true)
                                failed=1
                                step_names+=("push"); step_states+=("failed"); step_details+=("archive branch checkout failed")
                            fi
                        fi
                    else
                        step_names+=("push"); step_states+=("skipped"); step_details+=("no archive diff")
                    fi
                fi
                if [[ -n "$original_branch" && "$original_branch" != "$base_branch" ]] && git -C "$PROJECT_ROOT" rev-parse --verify "$original_branch" >/dev/null 2>&1; then
                    git -C "$PROJECT_ROOT" checkout "$original_branch" >/dev/null 2>&1 || true
                fi
            else
                failed=1
                step_names+=("archive"); step_states+=("failed"); step_details+=("base refresh failed")
            fi
        fi
    fi

    echo -e "\n${BOLD}补偿步骤汇总:${NC}"
    local i
    for i in "${!step_names[@]}"; do
        echo -e "    - ${step_names[$i]}: ${step_states[$i]}${step_details[$i]:+ (${step_details[$i]})}"
    done

    if [[ "$failed" -ne 0 ]]; then
        echo -e "\n${RED}[-] [FAIL-CLOSED] archive/stop/retire/sync 未闭环。${NC}" >&2
        echo -e "🛠️ 修复后重跑: ${retry_cmd}" >&2
        return 1
    fi

    echo -e "\n${GREEN}[✓] ${done_msg}${NC}"
    return 0
}

# ADR-0030 M4: Feature 终验命令（8 项终验 + 汇总 05-evidence.md + 幂等停机/退役/归档）
cmd_close() {
    local feature="" goal_id_flag="" snapshot_file="" affected_acs="" base_branch="main"
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --help|-h)
                cat <<'EOF'
用法: loopx-flow close <feature> [--goal-id <gid>] [--snapshot <file>] [--affected-acs <csv>] [--base <branch>]
执行 ADR-0030 Feature 终验闭环：
  1) 校验 PR Program 快照（无 open PR、无未 supersede 的 closed PR、每条 REQ coverage=complete）
  2) 校验契约冻结结构、证据完备与 Contract v1->v2 受影响 AC 保鲜
  3) 执行 loopx goal-acceptance verify --execute 与 Todo 全关闭校验
  4) 汇总生成 specs/features/<feature>/05-evidence.md
  5) 幂等执行 Goal stop / retire / sync-global 与胶囊归档
EOF
                return 0 ;;
            --feature)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --feature 需要取值${NC}" >&2; exit 1; }
                feature="$2"; shift 2 ;;
            --goal-id)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --goal-id 需要取值${NC}" >&2; exit 1; }
                goal_id_flag="$2"; shift 2 ;;
            --snapshot)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --snapshot 需要取值${NC}" >&2; exit 1; }
                snapshot_file="$2"; shift 2 ;;
            --affected-acs)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --affected-acs 需要取值${NC}" >&2; exit 1; }
                affected_acs="$2"; shift 2 ;;
            --base)
                [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --base 需要取值${NC}" >&2; exit 1; }
                base_branch="$2"; shift 2 ;;
            --)
                shift; break ;;
            -*)
                echo -e "${RED}[-] 错误: 未知参数 $1${NC}" >&2
                exit 1 ;;
            *)
                if [[ -z "$feature" ]]; then
                    feature="$1"
                else
                    echo -e "${RED}[-] 错误: 多余的位置参数 $1${NC}" >&2
                    exit 1
                fi
                shift ;;
        esac
    done

    local original_branch=""
    original_branch="$(git -C "$PROJECT_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
    if [[ -z "$feature" ]]; then
        feature="$(wf_feature_from_branch "$original_branch" || true)"
    fi
    if [[ -z "$feature" ]]; then
        echo -e "${RED}[-] 错误: 请指定 Feature 名称，例如: loopx-flow close user-auth${NC}" >&2
        exit 1
    fi

    local goal_id="$goal_id_flag"
    if [[ -z "$goal_id" && -f "$PROJECT_ROOT/specs/features/$feature/04-contract.md" ]]; then
        goal_id="$(node "$WORKFLOW_ROOT/lib/contract-spec.js" parse --file "$PROJECT_ROOT/specs/features/$feature/04-contract.md" 2>/dev/null | node "$WORKFLOW_ROOT/lib/cli.js" json-get goal_id 2>/dev/null || true)"
    fi
    [[ -n "$goal_id" ]] || goal_id="${feature}-goal"

    echo -e "${BLUE}==> [Feature 终验] 开始检查 Feature: $feature (Goal: $goal_id)...${NC}"

    local already_archived="false"
    if [[ ! -d "$PROJECT_ROOT/specs/features/$feature" && -d "$PROJECT_ROOT/specs/archive/$feature" ]]; then
        already_archived="true"
        echo -e "    ${YELLOW}[i] 胶囊已在 specs/archive/$feature/，进入幂等补偿续跑模式。${NC}"
    fi

    if [[ "$already_archived" != "true" ]]; then
        if ! command -v loopx >/dev/null 2>&1; then
            echo -e "${RED}[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法执行 Feature 终验。${NC}" >&2
            exit 1
        fi
        mkdir -p "$LOOPX_TMP_DIR" 2>/dev/null || true
        if ! wf_run_dir "close-${feature}"; then
            echo -e "${RED}[-] [FAIL-CLOSED] 无法创建 close 临时工作目录: $LOOPX_TMP_DIR${NC}" >&2
            exit 1
        fi
        local close_tmp="$WF_RUN_DIR"
        local acc_file="$close_tmp/acceptance.json"
        local todos_file="$close_tmp/todos.json"

        echo -e "${BOLD}[1/4] 执行 LoopX goal-acceptance verify --execute...${NC}"
        local acc_out="" acc_rc=0 acc_parsed=""
        acc_out="$(read_loopx_json goal-acceptance.verify goal-acceptance verify --goal-id "$goal_id" --execute --format json 2>&1)" || acc_rc=$?
        acc_parsed="$(readiness_json_field "$acc_out" 2>/dev/null || true)"
        if [[ -n "$acc_parsed" ]]; then
            printf '%s\n' "$acc_parsed" > "$acc_file"
        else
            printf '{"ok":false,"executed":false,"checks_passed":false,"acceptance_ready":false,"raw_rc":%s}\n' "$acc_rc" > "$acc_file"
        fi

        echo -e "${BOLD}[2/4] 读取 Goal 必需工作项（todo list）...${NC}"
        local todos_out="" todos_parsed=""
        todos_out="$(read_loopx_json todo.list --format json todo list --goal-id "$goal_id" 2>&1 || true)"
        todos_parsed="$(readiness_json_field "$todos_out" 2>/dev/null || true)"
        if [[ -n "$todos_parsed" ]]; then
            printf '%s\n' "$todos_parsed" > "$todos_file"
        else
            printf '{"todos":[]}\n' > "$todos_file"
        fi

        echo -e "${BOLD}[3/4] 执行 ADR-0030 终验核查...${NC}"
        local -a eval_args=(evaluate --repo "$PROJECT_ROOT" --feature "$feature" --goal-id "$goal_id" --todos-file "$todos_file" --acceptance-file "$acc_file")
        [[ -n "$snapshot_file" ]] && eval_args+=(--snapshot "$snapshot_file")
        [[ -n "$affected_acs" ]] && eval_args+=(--affected-acs "$affected_acs")
        local eval_out="" eval_rc=0
        eval_out="$(node "$WORKFLOW_ROOT/lib/feature-closeout.js" "${eval_args[@]}" 2>&1)" || eval_rc=$?
        if [[ "$eval_rc" -ne 0 ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] Feature $feature 终验未通过，Goal 保持活跃且未归档:${NC}" >&2
            node "$WORKFLOW_ROOT/lib/cli.js" close-failures-print "$eval_out" >&2
            rm -rf -- "$close_tmp" 2>/dev/null || true
            exit 1
        fi
        echo -e "    ${GREEN}[✓] 终验检查项全部通过。${NC}"

        local -a ev_args=(write-summary-evidence --repo "$PROJECT_ROOT" --feature "$feature" --goal-id "$goal_id" --acceptance-file "$acc_file")
        [[ -n "$snapshot_file" ]] && ev_args+=(--snapshot "$snapshot_file")
        if ! node "$WORKFLOW_ROOT/lib/feature-closeout.js" "${ev_args[@]}" >/dev/null; then
            echo -e "${RED}[-] [FAIL-CLOSED] 生成 Feature 汇总证据 specs/features/$feature/05-evidence.md 失败。${NC}" >&2
            rm -rf -- "$close_tmp" 2>/dev/null || true
            exit 1
        fi
        echo -e "    ${GREEN}[✓] 已生成 Feature 终验汇总证据: specs/features/$feature/05-evidence.md${NC}"
        rm -rf -- "$close_tmp" 2>/dev/null || true
    fi

    echo -e "\n${BOLD}[4/4] 执行 Goal 停机/退役/同步与胶囊归档补偿...${NC}"
    if ! run_goal_closeout_and_archive \
        "$feature" \
        "$goal_id" \
        "$base_branch" \
        "Feature final acceptance closed" \
        "$original_branch" \
        "Automated capsule archival after Feature final acceptance (loopx-flow close $feature)." \
        "loopx-flow close $feature --goal-id $goal_id" \
        "Feature $feature 终验闭环完成！"; then
        exit 1
    fi
    echo -e "    delivery_outcome=primary_goal_outcome"
}
