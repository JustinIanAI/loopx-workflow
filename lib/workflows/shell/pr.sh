#!/usr/bin/env bash
# Auto-modularized workflow module from bin/loopx-flow (sourced by bin/loopx-flow).

cmd_pr() {
    local sub="${1:-}"
    shift || true

    if [[ "$sub" == "--help" || "$sub" == "-h" || -z "$sub" ]]; then
        cat << 'HELPTXT'
用法:
  loopx-flow pr create [feature] [--title "feat(...)"] [--base "main"] [--draft]
                       [--slice <id>] [--role spec_anchor|slice|full] [--covers-ac <AC>] [--write-scope <glob>]
  loopx-flow pr create --issue <id> [--goal-id <gid>] [--impact R0|R1|R2]
  loopx-flow pr create ... [--stack-on <pr>]   声明堆叠父 PR（仅当父 head 是当前 HEAD 祖先）
  loopx-flow pr supersede <pr> [--reason "..."] 同作者关闭旧 PR 并声明被后续交付取代
  loopx-flow pr preview [feature]
  loopx-flow pr update <pr_id> [feature] [--slice <id>] [--role ...] [--covers-ac ...] [--write-scope ...]
  loopx-flow pr ready <pr_id>

说明:
  按照 LoopX PR #7545 官方标准，从特性胶囊与真实 Git Diff 自动生成双语 4-Part 结构的 PR 描述（包含动机剖析、架构思路、关键代码逐文件讲解、主干风险及四大门禁实测矩阵），并直接发起或更新 GitHub PR。
  --issue 模式从 Issue 正文生成动机/风险，并在 body 写入 loopx-meta / loopx-impact 机器标记（不读 Feature 胶囊）。
HELPTXT
        exit 0
    fi

    local current_branch
    current_branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo "")"
    if [[ "$current_branch" == "main" || "$current_branch" == "master" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 严禁在主干分支直接操作 PR。请检出特性分支 (feature/<name>)。${NC}" >&2
        exit 1
    fi

    local feature=""
    local title=""
    local pr_id=""

    case "$sub" in
        preview)
            feature="${1:-}"
            if [[ -z "$feature" ]]; then
                if feature="$(wf_feature_from_branch "$current_branch")"; then
                    :
                elif [[ "$current_branch" =~ ^fix/(.+) ]]; then
                    feature="${BASH_REMATCH[1]}"
                fi
            fi
            if [[ -z "$feature" ]]; then
                echo -e "${RED}[-] 错误: 请指定特性名称或检出 feature/<name> 分支。${NC}" >&2
                exit 1
            fi
            node "$WORKFLOW_ROOT/lib/workflows/authentic-review.js" --generate-pr-body --feature "$feature"
            ;;
        create)
            local base="main"
            local draft="false"
            local issue_id="" goal_id="" impact="" impact_explicit="false" contract_rationale="" rollback_note=""
            local stack_on=""
            local slice_id="" pr_role="" covers_ac_csv="" slice_write_scopes=""
            local -a regressions=()
            local contract_impact="none"
            local -a adrs=()
            local passthru_args=()
            while [[ $# -gt 0 ]]; do
                case "$1" in
                    --title)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --title 需要取值${NC}" >&2; exit 1; }
                        title="$2"
                        shift 2
                        ;;
                    --base)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --base 需要取值${NC}" >&2; exit 1; }
                        base="$2"
                        shift 2
                        ;;
                    --issue)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --issue 需要 Issue 编号${NC}" >&2; exit 1; }
                        issue_id="$2"
                        shift 2
                        ;;
                    --goal-id)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --goal-id 需要取值${NC}" >&2; exit 1; }
                        goal_id="$2"
                        shift 2
                        ;;
                    --slice)
                        [[ -n "${2:-}" && "${2:-}" != -* ]] || { echo -e "${RED}[-] 错误: --slice 需要非空切片标识${NC}" >&2; exit 2; }
                        slice_id="$2"
                        shift 2
                        ;;
                    --role)
                        [[ -n "${2:-}" && "${2:-}" =~ ^(spec_anchor|slice|full)$ ]] || { echo -e "${RED}[-] 错误: --role 只接受 spec_anchor|slice|full${NC}" >&2; exit 2; }
                        pr_role="$2"
                        shift 2
                        ;;
                    --covers-ac)
                        [[ -n "${2:-}" && "${2:-}" != -* ]] || { echo -e "${RED}[-] 错误: --covers-ac 需要 AC 编号${NC}" >&2; exit 2; }
                        covers_ac_csv="${covers_ac_csv:+$covers_ac_csv,}$2"
                        shift 2
                        ;;
                    --write-scope)
                        [[ -n "${2:-}" && "${2:-}" != -* ]] || { echo -e "${RED}[-] 错误: --write-scope 需要路径/glob${NC}" >&2; exit 2; }
                        slice_write_scopes="${slice_write_scopes:+$slice_write_scopes,}$2"
                        shift 2
                        ;;
                    --impact)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --impact 需要取值 R0|R1|R2${NC}" >&2; exit 1; }
                        impact="$2"
                        impact_explicit="true"
                        shift 2
                        ;;
                    --contract-impact)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --contract-impact 需要取值 none|changed${NC}" >&2; exit 1; }
                        contract_impact="$2"
                        shift 2
                        ;;
                    --contract-rationale)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --contract-rationale 需要取值${NC}" >&2; exit 1; }
                        contract_rationale="$2"
                        shift 2
                        ;;
                    --adr)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --adr 需要取值 docs/adr/*.md${NC}" >&2; exit 1; }
                        adrs+=("$2")
                        shift 2
                        ;;
                    --regression)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --regression 需要取值测试文件路径${NC}" >&2; exit 1; }
                        regressions+=("$2")
                        shift 2
                        ;;
                    --rollback)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --rollback 需要取值（R2 的回滚说明）${NC}" >&2; exit 1; }
                        rollback_note="$2"
                        shift 2
                        ;;
                    --draft)
                        draft="true"; shift ;;
                    --no-draft)
                        draft="false"; shift ;;
                    --stack-on)
                        [[ -n "${2:-}" && "${2:-}" =~ ^[0-9]+$ ]] || { echo -e "${RED}[-] 错误: --stack-on 需要 PR 编号${NC}" >&2; exit 2; }
                        stack_on="$2"
                        shift 2
                        ;;
                    *)
                        if [[ -z "$feature" && -z "$issue_id" ]]; then
                            feature="$1"
                            shift
                        else
                            passthru_args+=("$1")
                            shift
                        fi
                        ;;
                esac
            done

            if ! command -v gh >/dev/null 2>&1; then
                echo -e "${RED}[-] 错误: 未安装 gh CLI，无法自动创建 PR。${NC}" >&2
                exit 1
            fi

            # fix/issue-<id> 分支没传 --issue 时自动切 Issue 模式：否则分支名会被当成 Feature
            # （issue-49），生成没有 loopx-impact 标记的 Feature PR，merge 必然以 MISSING 阻断。
            if [[ -z "$issue_id" && -z "$feature" && "$current_branch" =~ ^fix/issue-([0-9]+) ]]; then
                issue_id="${BASH_REMATCH[1]}"
                echo -e "    ${YELLOW}[i] 检测到分支 ${current_branch}：按 Issue #${issue_id} 生成 PR 正文（等价 --issue ${issue_id}）。${NC}" >&2
            fi

            # ADR-0030 M3：提前解析 Feature / Slice 身份，供 Spec Anchor 保护、子集校验与 loopx_topic_v2 冲突检查共用。
            if [[ -z "$issue_id" ]]; then
                if [[ -z "$feature" ]]; then
                    if feature="$(wf_feature_from_branch "$current_branch")"; then
                        :
                    elif [[ "$current_branch" =~ ^fix/(.+) ]]; then
                        feature="${BASH_REMATCH[1]}"
                    fi
                fi
                if [[ -z "$slice_id" && -n "$feature" ]]; then
                    slice_id="$(wf_slice_from_branch "$current_branch" || true)"
                fi
                if [[ -n "$slice_id" && -z "$pr_role" ]]; then
                    if [[ "$slice_id" == "spec" ]]; then pr_role="spec_anchor"; else pr_role="slice"; fi
                fi
            fi

            # ADR-0026 / ADR-0030 决策 10：同主题与防改名绕过冲突检查（loopx_topic_v2）。
            # 必须在生成正文/创建 PR 之前完成，避免冲突时产生半成品。
            local changed_files conflict_json topic_marker stack_head feature_contract_sha=""
            changed_files="$(git diff --name-only "origin/${base}...HEAD" 2>/dev/null || git diff --name-only "${base}...HEAD" 2>/dev/null || true)"
            if [[ -z "$changed_files" ]]; then
                # 新仓库/单提交分支没有可用的 base：退化为 HEAD 提交的文件集。
                changed_files="$(git show --pretty=format: --name-only HEAD 2>/dev/null || true)"
            fi
            if [[ -z "$changed_files" ]]; then
                echo -e "${YELLOW}[WARN] 无法计算变更文件集；本次跳过同主题检查。${NC}" >&2
            fi

            # ADR-0030 决策 7：Spec Anchor 已合入主干后，Slice PR 严禁修改 specs/features/<f>/01~04。
            if [[ -z "$issue_id" && -n "$feature" ]]; then
                local _contract_path="$PROJECT_ROOT/specs/features/$feature/04-contract.md"
                if [[ -f "$_contract_path" ]]; then
                    feature_contract_sha="$(shasum -a 256 "$_contract_path" | awk '{print $1}')"
                fi
                if [[ "$pr_role" == "slice" ]]; then
                    if git -C "$PROJECT_ROOT" cat-file -e "origin/${base}:specs/features/${feature}/04-contract.md" 2>/dev/null || \
                       git -C "$PROJECT_ROOT" cat-file -e "${base}:specs/features/${feature}/04-contract.md" 2>/dev/null; then
                        local spec_touch=""
                        spec_touch="$(printf '%s\n' "$changed_files" | grep -E "^specs/features/${feature}/0[1-4]-.*\.md$" || true)"
                        if [[ -n "$spec_touch" ]]; then
                            echo -e "${RED}[-] [FAIL-CLOSED] Spec Anchor 已合入基线分支 (${base})，Slice PR 严禁修改 specs/features/${feature}/01~04：${NC}" >&2
                            printf '    - %s\n' $spec_touch >&2
                            echo -e "    🛠️ 如需修订契约，请单独发起 Spec 修订 PR 并重新通过 Gate1（ADR-0030 决策 7）。" >&2
                            exit 2
                        fi
                    fi
                fi
                if [[ -n "$slice_write_scopes" && -f "$_contract_path" ]]; then
                    local subset_out="" subset_rc=0
                    subset_out="$(node "$WORKFLOW_ROOT/lib/write-scope-guard.js" check-subset --contract "$_contract_path" --slice-scopes "$slice_write_scopes")" || subset_rc=$?
                    if [[ "$subset_rc" -ne 0 ]]; then
                        echo -e "${RED}[-] [FAIL-CLOSED] --write-scope 超出契约冻结的 Allowed Write Scope（ADR-0030 决策 6）：${NC}" >&2
                        printf '%s\n' "$subset_out" >&2
                        exit 2
                    fi
                fi
            fi

            wf_run_dir pr-topic
            local -a cand_args=(candidate --files - --stack-parent "${stack_on:-0}" --issue "${issue_id:-0}")
            if [[ -z "$issue_id" && -n "$feature" && -n "$slice_id" ]]; then
                local resolved_goal_for_topic="${goal_id:-${feature}-goal}"
                cand_args+=(--feature "$feature" --goal-id "$resolved_goal_for_topic" --contract-sha "${feature_contract_sha:-}" --slice "$slice_id" --role "${pr_role:-slice}")
                [[ -n "$covers_ac_csv" ]] && cand_args+=(--covers-ac "$covers_ac_csv")
                [[ -n "$slice_write_scopes" ]] && cand_args+=(--write-scope "$slice_write_scopes")
            fi
            printf '%s\n' "$changed_files" | review_governance_lib "${cand_args[@]}" > "$WF_RUN_DIR/candidate.json"
            gh pr list --state open --json number,body,files --limit 100 > "$WF_RUN_DIR/open.json" 2>/dev/null || printf '[]\n' > "$WF_RUN_DIR/open.json"
            [[ -s "$WF_RUN_DIR/open.json" ]] || printf '[]\n' > "$WF_RUN_DIR/open.json"
            if ! grep -Eq '^[[:space:]]*\[' "$WF_RUN_DIR/open.json" 2>/dev/null; then
                echo -e "${YELLOW}[WARN] 无法解析 open PR 列表（gh 输出非 JSON）；本次跳过同主题检查。${NC}" >&2
                printf '[]\n' > "$WF_RUN_DIR/open.json"
            fi
            review_governance_lib index-open --json "$WF_RUN_DIR/open.json" > "$WF_RUN_DIR/open-index.json"
            conflict_json="$(review_governance_lib conflict --candidate "$WF_RUN_DIR/candidate.json" --open "$WF_RUN_DIR/open-index.json")"
            if [[ "$(printf '%s' "$conflict_json" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).conflict')" == "true" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] 同一主题已有在途 PR：$(printf '%s' "$conflict_json" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).with.map(n=>"#"+n).join(", ")')${NC}" >&2
                echo -e "    共享 authority roots: $(printf '%s' "$conflict_json" | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).shared.join(", ")')" >&2
                printf '%s' "$conflict_json" | node "$WORKFLOW_ROOT/lib/cli.js" pr-conflict-print
                echo -e "    🛠️ 如属堆叠，使用 --stack-on <pr>；如属替代，先运行 loopx-flow pr supersede <old_pr>" >&2
                exit 2
            fi
            if [[ -n "$stack_on" ]]; then
                stack_head="$(gh pr view "$stack_on" --json headRefOid --jq .headRefOid 2>/dev/null || true)"
                if [[ -z "$stack_head" ]] || ! git merge-base --is-ancestor "$stack_head" HEAD; then
                    echo -e "${RED}[-] [FAIL-CLOSED] --stack-on #$stack_on 的 head 不是当前 HEAD 的祖先，拒绝伪造堆叠。${NC}" >&2
                    exit 2
                fi
            fi
            if [[ -n "$issue_id" ]]; then
                # Issue 修复模式：不要求 Feature 胶囊，PR body 从 Issue 正文生成并写入机器标记。
                if [[ ! "$issue_id" =~ ^[0-9]+$ ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] 非法 --issue ${issue_id}（只接受数字编号）${NC}" >&2
                    exit 1
                fi
                [[ -n "$goal_id" ]] || goal_id="issue-${issue_id}-goal"
                # 总是读 Issue 正文的 impact 声明（loopx-impact 标记或 Impact: 行）：
                # 未显式传 --impact 时继承；显式覆盖时必须告警，避免把 R2 静默写成 R1。
                local issue_impact_probe issue_impact_parsed=""
                issue_impact_probe="$(gh issue view "$issue_id" --json body --jq '.body // ""' 2>/dev/null || true)"
                if [[ -n "$issue_impact_probe" ]]; then
                    issue_impact_parsed="$(printf '%s' "$issue_impact_probe" | issue_impact_from_body)"
                    if [[ "$issue_impact_parsed" == INVALID:* ]]; then
                        echo -e "${RED}[-] [FAIL-CLOSED] Issue #$issue_id 的 impact 分级非法（${issue_impact_parsed#INVALID:}），只接受 R0|R1|R2。${NC}" >&2
                        exit 1
                    fi
                fi
                if [[ "$impact_explicit" == "true" ]]; then
                    # 覆盖可以，但不能降级：R2→R1 会丢掉 rollback 与 ADR 义务，
                    # 而 merge 只按 PR 标记判定。要下调先改 Issue 正文（分级的事实来源）。
                    if [[ "$issue_impact_parsed" =~ ^R[012]$ ]]; then
                        local declared_rank="" impact_rank=""
                        case "$issue_impact_parsed" in R0) declared_rank=0 ;; R1) declared_rank=1 ;; R2) declared_rank=2 ;; esac
                        case "$impact" in R0) impact_rank=0 ;; R1) impact_rank=1 ;; R2) impact_rank=2 ;; esac
                        if [[ -n "$declared_rank" && -n "$impact_rank" && "$impact_rank" -lt "$declared_rank" ]]; then
                            echo -e "${RED}[-] [FAIL-CLOSED] --impact $impact 低于 Issue #$issue_id 声明的 ${issue_impact_parsed}：不能降级。${NC}" >&2
                            echo -e "    💡 若确实需要下调，先修正 Issue 正文的分级（ADR-0023：Issue 是分级的事实来源）。" >&2
                            exit 1
                        fi
                        if [[ "$issue_impact_parsed" != "$impact" ]]; then
                            echo -e "    ${YELLOW}[WARN] CLI --impact $impact 上调覆盖 Issue #$issue_id 声明的 ${issue_impact_parsed}。${NC}" >&2
                        fi
                    fi
                elif [[ "$issue_impact_parsed" =~ ^R[012]$ ]]; then
                    impact="$issue_impact_parsed"
                fi
                [[ -n "$impact" ]] || impact="R1"
                if [[ ! "$impact" =~ ^R[012]$ ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] 非法影响分级 --impact ${impact}（只接受 R0|R1|R2）${NC}" >&2
                    exit 1
                fi
                if [[ ! "$contract_impact" =~ ^(none|changed)$ ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] 非法 --contract-impact ${contract_impact}（只接受 none|changed）${NC}" >&2
                    exit 1
                fi
                if [[ "$impact" == "R0" && "$contract_impact" != "none" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] impact:R0 断言「无行为影响」，不能声明 --contract-impact changed；请改用 R1/R2。${NC}" >&2
                    exit 1
                fi
                if [[ "$contract_impact" == "changed" && ${#adrs[@]} -eq 0 ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] --contract-impact changed 必须用 --adr 指明至少一份 ADR（merge 会核验其在 PR head 上为 Accepted）。${NC}" >&2
                    exit 1
                fi
                # contract_impact=none 的 R2 允许不建 ADR，但必须书面说明为何不改契约（ADR-0023 决策 4）。
                if [[ "$contract_impact" == "none" && "$impact" == "R2" ]] \
                    && [[ -z "$(printf '%s' "$contract_rationale" | tr -d '[:space:]')" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] impact:R2 且 contract_impact=none 必须用 --contract-rationale 说明为何不改契约。${NC}" >&2
                    exit 1
                fi
                if [[ "$current_branch" =~ ^fix/issue-([0-9]+) && "${BASH_REMATCH[1]}" != "$issue_id" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] 当前分支 $current_branch 与 --issue $issue_id 不一致。${NC}" >&2
                    exit 1
                fi
            elif [[ -z "$feature" ]]; then
                if feature="$(wf_feature_from_branch "$current_branch")"; then
                    :
                elif [[ "$current_branch" =~ ^fix/(.+) ]]; then
                    feature="${BASH_REMATCH[1]}"
                fi
            fi
            if [[ -z "$feature" && -z "$issue_id" ]]; then
                echo -e "${RED}[-] 错误: 请指定特性名称、--issue <id>，或检出 feature/<name> 分支。${NC}" >&2
                exit 1
            fi

            if [[ -z "$title" && -n "$issue_id" ]]; then
                local issue_title
                issue_title="$(gh issue view "$issue_id" --json title --jq .title 2>/dev/null || true)"
                title="fix(issue-${issue_id}): ${issue_title:-resolve issue #$issue_id}"
            fi
            if [[ -z "$title" ]]; then
                title="feat(${feature}): implement ${feature} aligned with PR #7545 protocol"
            fi

            local pr_body
            if [[ -n "$issue_id" ]]; then
                wf_run_dir pr-create
                local issue_body_file="$WF_RUN_DIR/issue-${issue_id}-body.md"
                wf_register_temp_file "$issue_body_file"
                if ! gh issue view "$issue_id" --json body --jq '.body // ""' > "$issue_body_file" 2>/dev/null || [[ ! -s "$issue_body_file" ]]; then
                    wf_unregister_temp_file "$issue_body_file"
                    rm -f "$issue_body_file"
                    echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 Issue #$issue_id 正文，拒绝生成无动机的 PR。${NC}" >&2
                    exit 1
                fi
                local -a body_args=(--generate-pr-body --issue-body-file "$issue_body_file" --impact "$impact")
                local gate_evidence
                gate_evidence="$(gate_evidence_path "$feature" "$goal_id")"
                if [[ -f "$gate_evidence" ]]; then
                    # 本地 gate-results 可被手工伪造：只有 LoopX 对该 Goal 存在严格收据时才写进 PR 验证矩阵。
                    if run_loopx change-quality verify --goal-id "$goal_id" --format json >/dev/null 2>&1; then
                        body_args+=(--gate-results "$gate_evidence")
                    else
                        echo -e "${YELLOW}[WARN] LoopX 未核验到 ${goal_id} 的严格收据；不引用本地 gate-results.json，PR 验证矩阵由本次生成时的实测结果填充。${NC}" >&2
                    fi
                fi
                pr_body="$(node "$WORKFLOW_ROOT/lib/workflows/authentic-review.js" "${body_args[@]}")"
                wf_unregister_temp_file "$issue_body_file"
                rm -f "$issue_body_file"
                local adrs_json="[]" regressions_json="[]"
                if [[ ${#adrs[@]} -gt 0 ]]; then
                    adrs_json="$(node "$WORKFLOW_ROOT/lib/cli.js" json-array "${adrs[@]}")"
                fi
                if [[ ${#regressions[@]} -gt 0 ]]; then
                    regressions_json="$(node "$WORKFLOW_ROOT/lib/cli.js" json-array "${regressions[@]}")"
                else
                    regressions_json="[\"tests/unit/issues/issue-${issue_id}.test.js\"]"
                fi
                local impact_marker_json
                impact_marker_json="$(build_impact_marker_json "$issue_id" "$impact" "$contract_impact" "$adrs_json" "$regressions_json" "{}" "$contract_rationale" "$rollback_note")"
                local meta_marker=""
                # R0 按 ADR-0023 不建 Goal：正文里写一个不存在的 Goal 会让 merge 的补偿
                # 与审计误判（重复 bootstrap / 长期悬挂的 meta Goal）。
                if [[ "$impact" != "R0" ]]; then
                    meta_marker="<!-- loopx-meta: {\"goal_id\":\"${goal_id}\"} -->
"
                fi
                pr_body="${pr_body}

${meta_marker}<!-- loopx-impact: ${impact_marker_json} -->"
            else
                pr_body="$(node "$WORKFLOW_ROOT/lib/workflows/authentic-review.js" --generate-pr-body --feature "$feature")"
                if [[ -n "$slice_id" || -n "$pr_role" ]]; then
                    local f_meta_json
                    f_meta_json="$(FEATURE="$feature" GOAL="${goal_id:-${feature}-goal}" CSHA="${feature_contract_sha:-}" SLICE="${slice_id:-}" ROLE="${pr_role:-full}" node "$WORKFLOW_ROOT/lib/cli.js" feature-meta-json)"
                    pr_body="${pr_body}

<!-- loopx-meta: ${f_meta_json} -->"
                fi
            fi

            topic_marker="$(review_governance_lib topic-marker --candidate "$WF_RUN_DIR/candidate.json")"
            pr_body="${pr_body}

${topic_marker}"

            echo -e "${BLUE}==> [PR 提交] 正在通过 GitHub CLI 创建 PR (对齐 PR #7545 双语 4-Part 体系)...${NC}"
            local pr_url pr_err_file pr_err marker="" draft_hint=""
            local -a draft_args=()
            if [[ "$draft" == "true" ]]; then
                draft_args=(--draft)
                draft_hint=" --draft"
            fi
            # Issue 修复没有 Feature 胶囊，也没有 Gate1，因此不落 presentation 标记。
            if [[ -n "$feature" ]]; then marker="$(presentation_state_file "$feature")"; fi
            wf_run_dir pr-create
            pr_err_file="$WF_RUN_DIR/gh-pr-create.err"
            wf_register_temp_file "$pr_err_file"
            if pr_url="$(printf '%s' "$pr_body" | gh pr create --title "$title" --base "$base" --body-file - ${draft_args[@]+"${draft_args[@]}"} ${passthru_args[@]+"${passthru_args[@]}"} 2>"$pr_err_file")"; then
                wf_unregister_temp_file "$pr_err_file"
                rm -f "$pr_err_file"
                if [[ -n "$marker" ]]; then rm -f "$marker"; fi
                echo -e "${GREEN}[✓] PR 创建成功: ${pr_url}${NC}"
                echo "presentation=published"
            else
                pr_err="$(tr '\n' ' ' < "$pr_err_file" 2>/dev/null | cut -c1-400 || true)"
                wf_unregister_temp_file "$pr_err_file"
                rm -f "$pr_err_file"
                if [[ -n "$marker" ]]; then
                    # presentation=pending 必须可观测且持久：Gate1 approve 读取该标记并 BLOCK（不再是 WARN）。
                    mkdir -p "$(dirname "$marker")"
                    node "$WORKFLOW_ROOT/lib/cli.js" presentation-pending-write "$marker" "$feature" "$draft" "${pr_err:-gh pr create failed}"
                    echo -e "${RED}[-] PR 创建失败（presentation=pending）。${NC}" >&2
                else
                    echo -e "${RED}[-] PR 创建失败（Issue 修复路径无 Feature 胶囊，不写 presentation 标记）。${NC}" >&2
                fi
                if [[ -n "$pr_err" ]]; then
                    echo -e "    gh 输出: ${pr_err}${NC}" >&2
                fi
                if [[ -n "$issue_id" ]]; then
                    echo -e "🛠️ 修复指令: 修复 gh 认证/网络后重跑 loopx-flow pr create --issue $issue_id --goal-id ${goal_id} --impact ${impact}${draft_hint}。${NC}" >&2
                else
                    echo -e "🛠️ 修复指令: 修复 gh 认证/网络后重跑 loopx-flow pr create $feature${draft_hint}；presentation=pending 会阻断 Gate1 approve。${NC}" >&2
                fi
                exit 1
            fi
            ;;
        update)
            local upd_issue="" upd_goal="" upd_impact="" upd_contract="none" upd_title=""
            local upd_impact_explicit="false" upd_contract_explicit="false" upd_rationale="" upd_rollback=""
            local upd_slice="" upd_role="" upd_covers_ac="" upd_write_scopes=""
            local -a upd_adrs=() upd_regressions=()
            while [[ $# -gt 0 ]]; do
                case "$1" in
                    --issue)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --issue 需要 Issue 编号${NC}" >&2; exit 1; }
                        upd_issue="$2"; shift 2 ;;
                    --goal-id)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --goal-id 需要取值${NC}" >&2; exit 1; }
                        upd_goal="$2"; shift 2 ;;
                    --slice)
                        [[ -n "${2:-}" && "${2:-}" != -* ]] || { echo -e "${RED}[-] 错误: --slice 需要非空切片标识${NC}" >&2; exit 2; }
                        upd_slice="$2"; shift 2 ;;
                    --role)
                        [[ -n "${2:-}" && "${2:-}" =~ ^(spec_anchor|slice|full)$ ]] || { echo -e "${RED}[-] 错误: --role 只接受 spec_anchor|slice|full${NC}" >&2; exit 2; }
                        upd_role="$2"; shift 2 ;;
                    --covers-ac)
                        [[ -n "${2:-}" && "${2:-}" != -* ]] || { echo -e "${RED}[-] 错误: --covers-ac 需要 AC 编号${NC}" >&2; exit 2; }
                        upd_covers_ac="${upd_covers_ac:+$upd_covers_ac,}$2"; shift 2 ;;
                    --write-scope)
                        [[ -n "${2:-}" && "${2:-}" != -* ]] || { echo -e "${RED}[-] 错误: --write-scope 需要路径/glob${NC}" >&2; exit 2; }
                        upd_write_scopes="${upd_write_scopes:+$upd_write_scopes,}$2"; shift 2 ;;
                    --impact)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --impact 需要取值 R0|R1|R2${NC}" >&2; exit 1; }
                        upd_impact="$2"; upd_impact_explicit="true"; shift 2 ;;
                    --contract-impact)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --contract-impact 需要取值 none|changed${NC}" >&2; exit 1; }
                        upd_contract="$2"; upd_contract_explicit="true"; shift 2 ;;
                    --contract-rationale)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --contract-rationale 需要取值${NC}" >&2; exit 1; }
                        upd_rationale="$2"; shift 2 ;;
                    --rollback)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --rollback 需要取值（R2 的回滚说明）${NC}" >&2; exit 1; }
                        upd_rollback="$2"; shift 2 ;;
                    --adr)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --adr 需要取值 docs/adr/*.md${NC}" >&2; exit 1; }
                        upd_adrs+=("$2"); shift 2 ;;
                    --regression)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --regression 需要取值测试文件路径${NC}" >&2; exit 1; }
                        upd_regressions+=("$2"); shift 2 ;;
                    --title)
                        [[ -n "${2:-}" ]] || { echo -e "${RED}[-] 错误: --title 需要取值${NC}" >&2; exit 1; }
                        upd_title="$2"; shift 2 ;;
                    -*)
                        echo -e "${RED}[-] 错误: 未知参数 $1${NC}" >&2; exit 1 ;;
                    *)
                        if [[ -z "$pr_id" ]]; then pr_id="$1"; elif [[ -z "$feature" ]]; then feature="$1"; fi
                        shift ;;
                esac
            done
            if [[ -z "$pr_id" ]]; then
                echo -e "${RED}[-] 错误: 请指定待更新的 PR 编号，例如: loopx-flow pr update 13${NC}" >&2
                exit 1
            fi
            if [[ -z "$upd_issue" && "$current_branch" =~ ^fix/issue-([0-9]+) ]]; then
                upd_issue="${BASH_REMATCH[1]}"
            fi
            if [[ -z "$feature" && -z "$upd_issue" ]]; then
                if feature="$(wf_feature_from_branch "$current_branch")"; then
                    :
                elif [[ "$current_branch" =~ ^fix/(.+) ]]; then
                    feature="${BASH_REMATCH[1]}"
                fi
            fi
            if [[ -z "$feature" && -z "$upd_issue" ]]; then
                echo -e "${RED}[-] 错误: 请指定特性名称、--issue <id>，或检出 feature/<name> 分支。${NC}" >&2
                exit 1
            fi

            local pr_body
            if [[ -n "$upd_issue" ]]; then
                if [[ ! "$upd_issue" =~ ^[0-9]+$ ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] 非法 --issue ${upd_issue}（只接受数字编号）${NC}" >&2
                    exit 1
                fi
                if [[ "$current_branch" =~ ^fix/issue-([0-9]+) && "${BASH_REMATCH[1]}" != "$upd_issue" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] 当前分支 $current_branch 与 --issue $upd_issue 不一致。${NC}" >&2
                    exit 1
                fi
                # 目标 PR 也必须属于这个 Issue：否则可以站在 fix/issue-49 上把别的 Issue 的 PR
                # 正文重写成 issue:49 标记，问题要到 merge 才以 ISSUE_MISMATCH 暴露。
                local upd_pr_head
                upd_pr_head="$(gh pr view "$pr_id" --json headRefName --jq '.headRefName // ""' 2>/dev/null || true)"
                # 读不到 head 分支就不能证明 PR 属于该 Issue：空值放行等于把跨 Issue 重写留给 merge 才发现。
                if [[ -z "$upd_pr_head" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的 head 分支，拒绝在无法核对 Issue 归属时重写正文。${NC}" >&2
                    exit 1
                fi
                if [[ "$upd_pr_head" =~ ^fix/issue-([0-9]+) && "${BASH_REMATCH[1]}" != "$upd_issue" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] PR #$pr_id 的 head 分支 $upd_pr_head 与 --issue $upd_issue 不一致。${NC}" >&2
                    exit 1
                fi
                # Goal 继承：显式 --goal-id > 现有 PR 的 loopx-meta > 默认 issue-<id>-goal。
                # 不继承会让一次仅改标题的 pr update 把权威 Goal 重绑到默认值（merge 优先采信 meta）。
                local upd_prev_meta upd_meta_goal
                upd_prev_meta="$(pr_meta_marker_json "$pr_id")" || {
                    echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的 loopx-meta，拒绝重绑 Goal。${NC}" >&2
                    exit 1
                }
                upd_meta_goal="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get-arg goal_id "$upd_prev_meta")"
                if [[ -z "$upd_goal" ]]; then
                    upd_goal="$upd_meta_goal"
                    [[ -n "$upd_goal" ]] || upd_goal="issue-${upd_issue}-goal"
                fi
                # 非 fix/issue-<id> 的 head（feature/*、docs/* 等）没有分支层面的归属证明：
                # 只有已有 loopx-meta 绑定 issue-<id>-goal，或正文本身已声明 issue:<id>，才允许重写。
                # 否则一次 pr update 就能把无关 PR 改成 Issue 交付（Review 24 P2）。
                if [[ ! "$upd_pr_head" =~ ^fix/issue-${upd_issue}$ ]]; then
                    if [[ "$upd_meta_goal" != "issue-${upd_issue}-goal" ]]; then
                        local upd_bind_marker upd_bind_issue
                        upd_bind_marker="$(pr_impact_marker_json "$pr_id" "$upd_issue")" || {
                            echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 正文，拒绝在无法核对 Issue 归属时重写。${NC}" >&2
                            exit 1
                        }
                        upd_bind_issue="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get-arg issue "$upd_bind_marker")"
                        if [[ "$upd_bind_issue" != "$upd_issue" ]]; then
                            echo -e "${RED}[-] [FAIL-CLOSED] PR #$pr_id 的 head 分支 $upd_pr_head 不属于 Issue #${upd_issue}：既不是 fix/issue-${upd_issue}，也没有绑定 issue-$upd_issue-goal。${NC}" >&2
                            exit 1
                        fi
                    fi
                fi
                # 继承顺序：显式参数 > 现有 PR 标记 > Issue 正文 > 默认值。
                # 不继承会把已声明的 R2 静默重写成 R1 + contract_impact=none，并丢掉 rollback/adrs。
                local upd_prev_marker
                upd_prev_marker="$(pr_impact_marker_json "$pr_id" "$upd_issue")" || {
                    echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 正文，拒绝在不知道既有标记的情况下重写（会把 R2 静默降级为 R1）。${NC}" >&2
                    exit 1
                }
                if [[ "$upd_prev_marker" == *'"__duplicate__"'* ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] PR #$pr_id 正文含多条针对 Issue #${upd_issue} 的 loopx-impact 标记，无法确定权威声明；请先清理为唯一标记。${NC}" >&2
                    exit 1
                fi
                local upd_prev_level
                upd_prev_level="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get-arg level "$upd_prev_marker" | tr '[:lower:]' '[:upper:]')"
                if [[ "$upd_impact_explicit" != "true" ]]; then
                    upd_impact="$upd_prev_level"
                fi
                # Issue 是分级的事实来源：即使已有标记，也要与 Issue 正文对账。
                # triage 事后把 R1 上调为 R2 时，刷新正文必须跟上，否则 R2 的 rollback/ADR 义务
                # 会因为沿用旧 R1 标记而消失。
                local upd_issue_probe upd_impact_parsed=""
                upd_issue_probe="$(gh issue view "$upd_issue" --json body --jq '.body // ""' 2>/dev/null || true)"
                if [[ -n "$upd_issue_probe" ]]; then
                    upd_impact_parsed="$(printf '%s' "$upd_issue_probe" | issue_impact_from_body)"
                    if [[ "$upd_impact_parsed" == INVALID:* ]]; then
                        echo -e "${RED}[-] [FAIL-CLOSED] Issue #$upd_issue 的 impact 分级非法（${upd_impact_parsed#INVALID:}）。${NC}" >&2
                        exit 1
                    fi
                fi
                if [[ "$upd_impact_parsed" =~ ^R[012]$ ]]; then
                    local issue_rank="" current_rank=""
                    case "$upd_impact_parsed" in R0) issue_rank=0 ;; R1) issue_rank=1 ;; R2) issue_rank=2 ;; esac
                    case "$upd_impact" in R0) current_rank=0 ;; R1) current_rank=1 ;; R2) current_rank=2 ;; esac
                    # Issue 声明是标记的下限，不是上限：显式 --impact 高于声明是合法上调，
                    # 不能反过来被误判成「低于 Issue 声明」的降级（Review 24 P1）。
                    if [[ "$issue_rank" -gt "$current_rank" ]]; then
                        if [[ "$upd_impact_explicit" == "true" ]]; then
                            echo -e "${RED}[-] [FAIL-CLOSED] --impact ${upd_impact} 低于 Issue #$upd_issue 声明的 ${upd_impact_parsed}：不能降级。${NC}" >&2
                            echo -e "    💡 显式分级只能等于或高于 Issue 声明的下行边界；要下调必须先修正 Issue 正文（ADR-0023）。" >&2
                            exit 1
                        fi
                        echo -e "    ${YELLOW}[WARN] Issue #$upd_issue 已上调为 ${upd_impact_parsed}，PR 标记随之上调（原 ${upd_impact:-未声明}）。${NC}" >&2
                        upd_impact="$upd_impact_parsed"
                    fi
                fi
                [[ -n "$upd_impact" ]] || upd_impact="R1"
                local upd_prev_contract
                upd_prev_contract="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get-arg contract_impact "$upd_prev_marker")"
                if [[ "$upd_contract_explicit" != "true" ]]; then
                    if [[ -n "$upd_prev_contract" ]]; then upd_contract="$upd_prev_contract"; fi
                fi
                # 契约说明同样继承：否则一次仅改标题的 update 会丢掉 contract_impact=none 的理由。
                if [[ -z "$upd_rationale" ]]; then
                    upd_rationale="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get-arg contract_rationale "$upd_prev_marker")"
                fi
                # 显式参数只能抬、不能降：R2→R1 或 changed→none 会让 merge 侧的 rollback/ADR 义务直接消失。
                if [[ "$upd_impact_explicit" == "true" && "$upd_prev_level" =~ ^R[012]$ ]]; then
                    local upd_prev_rank="" upd_new_rank=""
                    case "$upd_prev_level" in R0) upd_prev_rank=0 ;; R1) upd_prev_rank=1 ;; R2) upd_prev_rank=2 ;; esac
                    case "$upd_impact" in R0) upd_new_rank=0 ;; R1) upd_new_rank=1 ;; R2) upd_new_rank=2 ;; esac
                    if [[ -n "$upd_prev_rank" && -n "$upd_new_rank" && "$upd_new_rank" -lt "$upd_prev_rank" ]]; then
                        echo -e "${RED}[-] [FAIL-CLOSED] --impact ${upd_impact} 低于现有标记的 ${upd_prev_level}：不能降级。${NC}" >&2
                        echo -e "    💡 若确实需要下调，先修正 Issue 正文的分级再重新生成 PR 正文（ADR-0023）。" >&2
                        exit 1
                    fi
                fi
                if [[ "$upd_contract_explicit" == "true" && "$upd_prev_contract" == "changed" && "$upd_contract" == "none" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] --contract-impact none 低于现有标记的 changed：不能降级。${NC}" >&2
                    echo -e "    💡 契约影响一旦声明为 changed，撤回需要 ADR 说明而不是改标记（ADR-0023）。" >&2
                    exit 1
                fi
                if [[ ! "$upd_impact" =~ ^R[012]$ ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] 非法影响分级 --impact ${upd_impact}（只接受 R0|R1|R2）${NC}" >&2
                    exit 1
                fi
                if [[ ! "$upd_contract" =~ ^(none|changed)$ ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] 非法 --contract-impact ${upd_contract}（只接受 none|changed）${NC}" >&2
                    exit 1
                fi
                # 与 create 对称：R2 的 none 必须带书面理由，否则 merge 侧无法确认「为何不改契约」。
                if [[ "$upd_contract" == "none" && "$upd_impact" == "R2" ]] \
                    && [[ -z "$(printf '%s' "$upd_rationale" | tr -d '[:space:]')" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] impact:R2 且 contract_impact=none 必须用 --contract-rationale 说明为何不改契约。${NC}" >&2
                    exit 1
                fi
                if [[ "$upd_impact" == "R0" && "$upd_contract" != "none" ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] impact:R0 断言「无行为影响」，不能声明 --contract-impact changed；请先上调分级。${NC}" >&2
                    exit 1
                fi
                if [[ "$upd_contract" == "changed" && ${#upd_adrs[@]} -eq 0 ]]; then
                    local upd_prev_adrs_count
                    upd_prev_adrs_count="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get-arg adrs.length "$upd_prev_marker" 2>/dev/null || echo 0)"
                    [[ -n "$upd_prev_adrs_count" ]] || upd_prev_adrs_count=0
                    if [[ "$upd_prev_adrs_count" == "0" ]]; then
                        echo -e "${RED}[-] [FAIL-CLOSED] --contract-impact changed 必须用 --adr 指明至少一份 ADR（merge 会核验其在 PR head 上为 Accepted）。${NC}" >&2
                        exit 1
                    fi
                fi
                wf_run_dir pr-update
                local upd_body_file="$WF_RUN_DIR/issue-${upd_issue}-body.md"
                wf_register_temp_file "$upd_body_file"
                if ! gh issue view "$upd_issue" --json body --jq '.body // ""' > "$upd_body_file" 2>/dev/null || [[ ! -s "$upd_body_file" ]]; then
                    wf_unregister_temp_file "$upd_body_file"
                    rm -f "$upd_body_file"
                    echo -e "${RED}[-] [FAIL-CLOSED] 无法读取 Issue #$upd_issue 正文。${NC}" >&2
                    exit 1
                fi
                local -a upd_args=(--generate-pr-body --issue-body-file "$upd_body_file" --impact "$upd_impact")
                local upd_gate_evidence
                upd_gate_evidence="$(gate_evidence_path "$feature" "$upd_goal")"
                if [[ -f "$upd_gate_evidence" ]]; then
                    # 同上：本地证据必须由 LoopX 严格收据背书，否则不写进 PR 正文。
                    if run_loopx change-quality verify --goal-id "$upd_goal" --format json >/dev/null 2>&1; then
                        upd_args+=(--gate-results "$upd_gate_evidence")
                    else
                        echo -e "${YELLOW}[WARN] LoopX 未核验到 ${upd_goal} 的严格收据；不引用本地 gate-results.json，PR 验证矩阵由本次生成时的实测结果填充。${NC}" >&2
                    fi
                fi
                pr_body="$(node "$WORKFLOW_ROOT/lib/workflows/authentic-review.js" "${upd_args[@]}")"
                wf_unregister_temp_file "$upd_body_file"
                rm -f "$upd_body_file"
                local upd_adrs_json="[]"
                if [[ ${#upd_adrs[@]} -gt 0 ]]; then
                    upd_adrs_json="$(node "$WORKFLOW_ROOT/lib/cli.js" json-array "${upd_adrs[@]}")"
                fi
                local upd_marker_json upd_regressions_json="[]"
                if [[ ${#upd_regressions[@]} -gt 0 ]]; then
                    upd_regressions_json="$(node "$WORKFLOW_ROOT/lib/cli.js" json-array "${upd_regressions[@]}")"
                fi
                upd_marker_json="$(build_impact_marker_json "$upd_issue" "$upd_impact" "$upd_contract" "$upd_adrs_json" "$upd_regressions_json" "$upd_prev_marker" "$upd_rationale" "$upd_rollback")"
                local upd_meta_marker=""
                # 与 create 对齐：R0 按 ADR-0023 不建 Goal，正文不得声明一个不存在的 Goal。
                if [[ "$upd_impact" != "R0" ]]; then
                    upd_meta_marker="<!-- loopx-meta: {\"goal_id\":\"${upd_goal}\"} -->
"
                fi
                pr_body="${pr_body}

${upd_meta_marker}<!-- loopx-impact: ${upd_marker_json} -->"
            else
                pr_body="$(node "$WORKFLOW_ROOT/lib/workflows/authentic-review.js" --generate-pr-body --feature "$feature")"
                if [[ -n "$slice_id" || -n "$pr_role" ]]; then
                    local f_meta_json
                    f_meta_json="$(FEATURE="$feature" GOAL="${goal_id:-${feature}-goal}" CSHA="${feature_contract_sha:-}" SLICE="${slice_id:-}" ROLE="${pr_role:-full}" node "$WORKFLOW_ROOT/lib/cli.js" feature-meta-json)"
                    pr_body="${pr_body}

<!-- loopx-meta: ${f_meta_json} -->"
                fi
            fi

            # ADR-0026 / ADR-0030：pr update 必须刷新 loopx-topic，否则文件集变化后冲突判定使用过期 roots/slice。
            local upd_base upd_changed upd_topic
            wf_run_dir pr-update
            upd_base="$(gh pr view "$pr_id" --json baseRefName --jq .baseRefName 2>/dev/null || echo main)"
            upd_changed="$(git diff --name-only "origin/${upd_base}...HEAD" 2>/dev/null || git show --pretty=format: --name-only HEAD 2>/dev/null || true)"
            if [[ -z "$upd_slice" && -z "$upd_issue" && -n "$feature" ]]; then
                upd_slice="$(wf_slice_from_branch "$current_branch" || true)"
            fi
            local -a upd_cand_args=(candidate --files - --issue "${upd_issue:-0}")
            if [[ -z "$upd_issue" && -n "$feature" && -n "$upd_slice" ]]; then
                local upd_csha=""
                [[ -f "$PROJECT_ROOT/specs/features/$feature/04-contract.md" ]] && upd_csha="$(shasum -a 256 "$PROJECT_ROOT/specs/features/$feature/04-contract.md" | awk '{print $1}')"
                upd_cand_args+=(--feature "$feature" --goal-id "${upd_goal:-${feature}-goal}" --contract-sha "$upd_csha" --slice "$upd_slice" --role "${upd_role:-slice}")
                [[ -n "$upd_covers_ac" ]] && upd_cand_args+=(--covers-ac "$upd_covers_ac")
                [[ -n "$upd_write_scopes" ]] && upd_cand_args+=(--write-scope "$upd_write_scopes")
            fi
            printf '%s\n' "$upd_changed" | review_governance_lib "${upd_cand_args[@]}" > "$WF_RUN_DIR/candidate.json"
            upd_topic="$(review_governance_lib topic-marker --candidate "$WF_RUN_DIR/candidate.json")"
            pr_body="${pr_body}

${upd_topic}"

            echo -e "${BLUE}==> [PR 更新] 正在更新 PR #${pr_id} 描述 (对齐 PR #7545 双语 4-Part 体系)...${NC}"
            local -a edit_args=(--body-file -)
            if [[ -n "$upd_title" ]]; then edit_args+=(--title "$upd_title"); fi
            if printf '%s' "$pr_body" | gh pr edit "$pr_id" "${edit_args[@]}"; then
                echo -e "${GREEN}[✓] PR #${pr_id} 描述已成功更新！${NC}"
            else
                echo -e "${RED}[-] PR 更新失败。${NC}" >&2
                exit 1
            fi
            ;;
        supersede)
            local old_pr="${1:-}" reason="manual supersede" me author
            shift || true
            while [[ $# -gt 0 ]]; do
                case "$1" in
                    --reason) reason="${2:-manual supersede}"; shift 2 ;;
                    *) shift ;;
                esac
            done
            if [[ ! "$old_pr" =~ ^[0-9]+$ ]]; then
                echo -e "${RED}[-] 错误: 请指定要关闭的 PR 编号，例如: loopx-flow pr supersede 129${NC}" >&2
                exit 2
            fi
            me="$(gh api user --jq .login 2>/dev/null || true)"
            author="$(gh pr view "$old_pr" --json author --jq .author.login 2>/dev/null || true)"
            if [[ -z "$me" || -z "$author" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] 无法确认当前用户或 PR 作者，拒绝关闭。${NC}" >&2
                exit 1
            fi
            if [[ "$me" != "$author" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] 只能关闭自己创建的 PR（当前 ${me}，作者 ${author}）。${NC}" >&2
                exit 1
            fi
            # ADR-0026：旧 PR 的 body 也要留下 topic 标记，按 body 审计的自动化才不会漏。
            wf_run_dir pr-supersede
            local old_body old_files old_topic
            old_body="$(gh pr view "$old_pr" --json body --jq '.body // ""' 2>/dev/null || true)"
            old_files="$(pr_files_text "$old_pr")"
            printf '%s\n' "$old_files" | review_governance_lib candidate --files - > "$WF_RUN_DIR/supersede-candidate.json"
            old_topic="$(review_governance_lib topic-marker --candidate "$WF_RUN_DIR/supersede-candidate.json")"
            if ! printf '%s\n\n%s\n' "$old_body" "$old_topic" | gh pr edit "$old_pr" --body-file - >/dev/null; then
                echo -e "${RED}[-] [FAIL-CLOSED] 无法把 loopx-topic 写入旧 PR body，未关闭 PR #${old_pr}。${NC}" >&2
                exit 1
            fi
            printf '本 PR 由后续交付取代：%s\n\n<!-- loopx-superseded-by -->\n' "$reason" \
                | gh pr comment "$old_pr" --body-file - >/dev/null
            gh pr close "$old_pr" >/dev/null
            echo -e "${GREEN}[✓] PR #$old_pr 已标记 superseded 并关闭。${NC}"
            ;;
        ready)
            pr_id="${1:-}"
            shift || true
            if [[ -z "$pr_id" ]]; then
                echo -e "${RED}[-] 错误: 请指定 PR 编号，例如: loopx-flow pr ready 13${NC}" >&2
                exit 1
            fi
            if ! command -v gh >/dev/null 2>&1; then
                echo -e "${RED}[-] 错误: 未安装 gh CLI，无法转换 PR 状态。${NC}" >&2
                exit 1
            fi
            local is_draft
            is_draft="$(gh pr view "$pr_id" --json isDraft --jq '.isDraft' 2>/dev/null || true)"
            if [[ "$is_draft" != "true" ]]; then
                echo -e "${YELLOW}[i] PR #$pr_id 已非 Draft，无需转换。${NC}"
                exit 0
            fi
            if ! gh pr ready "$pr_id"; then
                echo -e "${RED}[-] [FAIL-CLOSED] PR #$pr_id 转 Ready 失败。${NC}" >&2
                exit 1
            fi
            echo -e "${GREEN}[✓] PR #$pr_id 已转为 Ready（不代表合并授权；Gate2 仍须 Mode A/B 授权）。${NC}"
            ;;
        *)
            echo -e "${RED}[-] 未知操作: ${sub}。可用操作: create, preview, update, ready, supersede${NC}" >&2
            exit 1
            ;;
    esac
}

