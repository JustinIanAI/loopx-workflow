#!/usr/bin/env bash
# Auto-modularized workflow module from bin/loopx-flow (sourced by bin/loopx-flow).

cmd_check() {
    local with_ocr=false feature="" goal_id="" slice_id="" slice_write_scopes="${LOOPX_SLICE_WRITE_SCOPES:-}"
    local -a args=("$@")
    local i arg
    for ((i=0; i<${#args[@]}; i++)); do
        arg="${args[$i]}"
        case "$arg" in
            --with-ocr) with_ocr=true ;;
            --goal-id)
                goal_id="${args[$((i+1))]:-}"
                i=$((i+1))
                ;;
            --slice)
                slice_id="${args[$((i+1))]:-}"
                if [[ -z "$slice_id" || "$slice_id" == -* ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] --slice 需要非空切片标识。${NC}" >&2
                    exit 2
                fi
                i=$((i+1))
                ;;
            --write-scope)
                local _ws="${args[$((i+1))]:-}"
                if [[ -z "$_ws" || "$_ws" == -* ]]; then
                    echo -e "${RED}[-] [FAIL-CLOSED] --write-scope 需要非空路径/glob 取值。${NC}" >&2
                    exit 2
                fi
                slice_write_scopes="${slice_write_scopes:+$slice_write_scopes,}$_ws"
                i=$((i+1))
                ;;
            -*) ;;
            *)
                if [[ -z "$feature" ]]; then feature="$arg"; fi
                ;;
        esac
    done

    local branch
    branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
    if [[ -z "$feature" ]]; then
        feature="$(wf_feature_from_branch "$branch" || true)"
    fi
    if [[ -z "$slice_id" && -n "$feature" ]]; then
        slice_id="$(wf_slice_from_branch "$branch" || true)"
    fi
    # Issue 修复分支直接绑定每 Issue Goal；feature 保持为空，不写 05-evidence。
    if [[ -z "$feature" && -z "$goal_id" && "$branch" =~ ^fix/issue-([0-9]+) ]]; then
        goal_id="issue-${BASH_REMATCH[1]}-goal"
        echo -e "    ${BLUE}[i] 从修复分支 $branch 推断 Issue Goal: $goal_id${NC}"
    fi

    if [[ -z "$feature" && -z "$goal_id" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] check 无法解析 Goal 身份：既不在 feature/<name> 或 fix/issue-<id> 分支，也没有显式 feature 或 --goal-id。${NC}" >&2
        echo -e "💡 为什么阻断？没有 Goal 就无法核验 change-quality 严格收据，不能进入交付。${NC}" >&2
        echo -e "🛠️ 修复指令: 检出 feature/<name> / fix/issue-<id> 分支，或执行: loopx-flow check --goal-id <goal-id>${NC}" >&2
        exit 1
    fi
    if [[ "$with_ocr" == "true" && -z "$feature" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] --with-ocr 只适用于 Feature 胶囊（OCR 证据需回写 05-evidence）；Issue 修复不写 05-evidence。${NC}" >&2
        exit 1
    fi
    local resolved_goal="${goal_id:-${feature}-goal}"

    # 工作区必须干净：receipt/gate-results 记录的是已提交 HEAD，未提交改动会让凭据
    # 指向「没被四门禁测过的内容」，后续 PR 用这份证据等于伪造（Review P1）。
    local dirty_status
    # `.loopx/` 是工具自身运行态（真实仓库已 gitignore）：它不参与四门禁的被测内容，
    # 且 check 之后还要往里写 gate-results；把它算进脏树会让守卫自我触发。
    # 读不到工作区状态同样 fail-closed：把「git 失败」当成「干净」等于放行伪造凭据。
    if ! dirty_status="$(git -C "$PROJECT_ROOT" status --porcelain -- . ':(exclude).loopx' 2>/dev/null)"; then
        echo -e "${RED}[-] [FAIL-CLOSED] 无法读取工作区状态（git status 失败），check 必须能证明工作区干净。${NC}" >&2
        exit 1
    fi
    if [[ -n "$dirty_status" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 工作区不干净：check 会把凭据绑定到已提交 HEAD，未提交改动无法被证据覆盖。${NC}" >&2
        printf '%s\n' "$dirty_status" | head -20 >&2
        echo -e "🛠️ 修复指令: 先提交（git add -A && git commit）或暂存（git stash）改动，再重跑 loopx-flow check。${NC}" >&2
        exit 1
    fi

    # 前置解析真实远程默认基线（GitHub Issue #13）：失败必须早于四大门禁。
    local cq_base_ref
    if ! cq_base_ref="$(resolve_change_quality_base_ref)"; then
        echo -e "${RED}[-] [FAIL-CLOSED] 无法解析远程默认基线：origin/HEAD / origin/main / origin/master 均不存在。${NC}" >&2
        echo -e "[-] 为什么阻断？change-quality prepare/record/verify 必须绑定可解析的远程基线。${NC}" >&2
        echo -e "🛠️ 修复指令: git fetch origin && git remote set-head origin -a" >&2
        exit 1
    fi

    # 双层写范围（ADR-0030 决策 6）：check 校验「PR Declared Slice Scope ⊆ Contract Allowed Write Scope」
    # ∪ 胶囊/Proof/ADR 白名单，与 todo done 的单任务增量尺子分离。
    if [[ -n "$feature" ]]; then
        if ! todo_check_scope_guard "$feature" "$cq_base_ref" "$slice_write_scopes"; then
            exit 1
        fi
    fi

    # 前置诊断 Goal 资格：未启用则 fail-closed，不再空跑四大门禁。
    preflight_change_quality_qualification "$resolved_goal" check

    echo -e "${BLUE}======================================================================${NC}"
    echo -e "${BLUE}        执行本地四大硬门禁与代码质量一体化自检                          ${NC}"
    echo -e "${BLUE}======================================================================${NC}"

    if [[ -n "$feature" ]]; then
        local contract_file="$PROJECT_ROOT/specs/features/$feature/04-contract.md"
        local archive_contract="$PROJECT_ROOT/specs/archive/$feature/04-contract.md"
        if [[ -f "$contract_file" || -f "$archive_contract" ]]; then
            echo -e "${BOLD}[0/3] 先验证冻结节契约 (gate verify contract)...${NC}"
            if ! "$WORKFLOW_ROOT/bin/loopx-flow" ${REGISTRY_ARGS[@]+"${REGISTRY_ARGS[@]}"} gate verify contract "$feature"; then
                echo -e "${RED}[-] [FAIL-CLOSED] 契约门禁未通过，禁止进入 check。${NC}" >&2
                exit 1
            fi
        fi
    fi

    echo -e "${BOLD}[1/3] 正在运行本地四大硬门禁 (Typecheck, Lint, Build, Test)...${NC}"
    wf_run_dir check
    gate_results_file="$WF_RUN_DIR/gate-results.json"
    local gate_failed=0 gate_name gate_out gate_code gate_status
    local gate_state_dir="$PROJECT_ROOT/.loopx/state" # loopx-allow: run-state dir under the project, ignored by git
    mkdir -p "$gate_state_dir"
    local gate_scope="${feature:-$resolved_goal}" gate_scope_file=""
    if [[ -n "$gate_scope" ]]; then
        gate_scope_file="$gate_state_dir/gate-results-${gate_scope//[^A-Za-z0-9._-]/_}.json"
    fi
    if node "$WORKFLOW_ROOT/lib/workflows/gate-cache.js" check-hit "$PROJECT_ROOT" "$gate_scope" >/dev/null 2>&1; then
        echo -e "    ${GREEN}[✓] 命中同 HEAD + tree_oid 干净树门禁收据，跳过重复四门禁执行。${NC}"
        cp "$gate_state_dir/gate-results.json" "$gate_results_file"
    else
        node "$WORKFLOW_ROOT/lib/cli.js" gate-results-init "$gate_results_file"
        for gate_name in typecheck lint build test; do
            if [[ "$gate_failed" -ne 0 ]]; then
                node "$WORKFLOW_ROOT/lib/cli.js" gate-results-update "$gate_results_file" "$gate_name" "null" "not_run"
                continue
            fi
            if gate_out="$(cd "$PROJECT_ROOT" && gate_child_env npm run "$gate_name" 2>&1)"; then
                gate_code=0; gate_status="passed"
            else
                gate_code=$?; gate_status="failed"
            fi
            echo "$gate_out"
            node "$WORKFLOW_ROOT/lib/cli.js" gate-results-update "$gate_results_file" "$gate_name" "$gate_code" "$gate_status"
            if [[ "$gate_code" -ne 0 ]]; then gate_failed=1; fi
        done
        node "$WORKFLOW_ROOT/lib/cli.js" gate-results-finalize "$gate_results_file" \
            "$(git -C "$PROJECT_ROOT" rev-parse HEAD 2>/dev/null || echo '')" \
            "$(git -C "$PROJECT_ROOT" rev-parse 'HEAD^{tree}' 2>/dev/null || echo '')" \
            "$gate_state_dir/gate-results.json" ${gate_scope_file:+"$gate_scope_file"}
    fi
    if [[ "$gate_failed" -ne 0 ]]; then
        if [[ -n "$feature" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] 四大硬门禁未全绿；仍会写 05-evidence 的 failed/not_run 实测，但禁止进入交付。${NC}" >&2
        else
            echo -e "${RED}[-] [FAIL-CLOSED] 四大硬门禁未全绿；Issue 路径不写 05-evidence，禁止进入交付。${NC}" >&2
        fi
        echo -e "    四门禁实测结果文件: $gate_results_file" >&2
    else
        echo -e "    ${GREEN}[✓] 四大硬门禁 100% 全绿通过！${NC}"
    fi

    echo -e "\n${BOLD}[2/3] 正在执行代码级审查与质量适配映射...${NC}"
    if [[ "$with_ocr" == "true" && "$gate_failed" -eq 0 ]]; then
        echo -e "    检测到启用阿里 OCR 选配项，调用技能内自闭环脚本..."
        "$WORKFLOW_ROOT/skills/open-code-review/tools/run-ocr.sh" "$cq_base_ref" "$feature" "$gate_results_file"
    else
        echo -e "    调用默认语义契约审查并送入 LoopX Quality 适配器..."
        node "$WORKFLOW_ROOT/lib/workflows/quality-ingest.js" ${feature:+--feature "$feature"} ${slice_id:+--slice "$slice_id"} --goal-id "$resolved_goal" --base-ref "$cq_base_ref" --gate-results "$gate_results_file"
    fi
    if [[ "$gate_failed" -ne 0 ]]; then
        if [[ -n "$feature" ]]; then
            echo -e "${RED}[-] [FAIL-CLOSED] 四门禁未全绿；已写 05-evidence 实测状态，交付阻断。${NC}" >&2
        else
            echo -e "${RED}[-] [FAIL-CLOSED] 四门禁未全绿；Issue 路径不写 05-evidence，交付阻断。${NC}" >&2
        fi
        exit 1
    fi

    echo -e "\n${BOLD}[3/3] 正在核验 LoopX change-quality 严格收据凭据 (Fail-Closed)...${NC}"
    if ! command -v loopx >/dev/null 2>&1; then
        echo -e "${RED}[-] [FAIL-CLOSED] 严格收据核验失败: 未检测到 loopx CLI，禁止进入交付阶段。${NC}" >&2
        echo -e "💡 为什么阻断？质量门禁收据核验是强阻断项，必须依赖 LoopX 校验不可篡改凭据。" >&2
        echo -e "🛠️ 修复指令: 安装 loopx (python3 -m pip install --upgrade loopx) 后重试。" >&2 # loopx-allow: install hint text
        exit 1
    fi
    local cq_json cq_ok cq_rc=0
    cq_json="$(read_loopx_json change-quality.verify change-quality verify --goal-id "$resolved_goal" --repo-path "$PROJECT_ROOT" --base-ref "$cq_base_ref" --format json)" || cq_rc=$?
    cq_ok="$(node "$WORKFLOW_ROOT/lib/cli.js" json-ok <<< "$cq_json")"
    if [[ "$cq_rc" -ne 0 || "$cq_ok" != "true" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] LoopX change-quality 收据核验未通过 (ok=false)，禁止进入交付阶段。${NC}" >&2
        echo -e "${RED}    verify 退出码: ${cq_rc}；载荷: ${cq_json:0:300}${NC}" >&2
        echo -e "${RED}    请先运行 prepare/review 并记录与当前 exact-scope 对齐的通过收据。${NC}" >&2
        exit 1
    fi
    echo -e "    ${GREEN}[✓] 严格收据核验通过 (ok=true)。${NC}"

    echo -e "${GREEN}======================================================================${NC}"
    echo -e "${GREEN}[✓] 本地门禁、代码审查与质量收据 100% 通过！${NC}"
    if [[ -n "$feature" && -d "$PROJECT_ROOT/specs/features/$feature" ]]; then
        if [[ -n "$slice_id" && "$slice_id" != "full" && "$slice_id" != "spec" ]]; then
            echo -e "${GREEN}    切片凭据已隔离写入: specs/features/$feature/evidence/$slice_id.md${NC}"
        else
            echo -e "${GREEN}    凭据已同步写入: specs/features/$feature/05-evidence.md${NC}"
        fi
    else
        echo -e "${GREEN}    严格收据已记录到 Goal: $resolved_goal (无 feature 胶囊，未写 05-evidence)${NC}"
    fi
    echo -e "${GREEN}======================================================================${NC}"
}
# ==============================================================================
# ADR-0026 审查治理：文档静态分流 / 轮次 / carryover / 同主题检测
# 纯逻辑在 lib/review-governance.js；本段只做 GitHub 读取与编排。
# ==============================================================================
