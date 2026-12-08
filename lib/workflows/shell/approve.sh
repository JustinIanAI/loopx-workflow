#!/usr/bin/env bash
# Auto-modularized workflow module from bin/loopx-flow (sourced by bin/loopx-flow).

cmd_approve() {
    local target="${1:-}" feature="${2:-}" yes=false prepare=false interactive=false arg
    for arg in "$@"; do
        case "$arg" in
            --yes) yes=true ;;
            --prepare) prepare=true ;;
            --interactive) interactive=true ;;
        esac
    done
    if [[ "$target" != "contract" ]]; then
        echo "[-] 错误: 目前仅支持 approve contract，例如: loopx-flow approve contract user-auth" >&2
        exit 1
    fi
    if [[ -z "$feature" ]]; then
        local branch
        branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
        feature="$(wf_feature_from_branch "$branch" || true)"
    fi
    if [[ -z "$feature" ]]; then
        echo "[-] 错误: 请指定特性名称，例如: loopx-flow approve contract user-auth" >&2
        exit 1
    fi

    local contract_file="$PROJECT_ROOT/specs/features/$feature/04-contract.md"
    local decision_file="$PROJECT_ROOT/specs/features/$feature/01-decisions.md"
    local index_file="$PROJECT_ROOT/specs/features/$feature/00-INDEX.md"

    [[ -f "$contract_file" ]] || { echo "[-] 未找到契约文件: $contract_file" >&2; exit 1; }
    command -v loopx >/dev/null 2>&1 || { echo "[-] [FAIL-CLOSED] 未检测到 loopx CLI，禁止写批准标记。" >&2; exit 1; }

    # Gate1 授权强制启用：缺失/非法配置即 fail-closed（ADR-0009 T3/T4）
    auth_require_config
    local mode
    mode="$(auth_mode)"
    [[ -n "$mode" ]] || { echo "[-] [FAIL-CLOSED] 无法读取 authorization_mode" >&2; exit 1; }
    # 01-decisions 的 APPROVED 落款由本命令在人工授权通过后写入（见下方 decision_file 段），
    # 因此这里只能校验「决策文件存在、可审阅、且未被否决」。历史上这里要求文件已 APPROVED，
    # 等于把本命令自己的输出当成前置条件：新胶囊（status: PROPOSED）永远无法进入 Gate1，
    # 连 --prepare 都拿不到签名模板。Issue #75/#85 即卡死于此（ADR-0025）。
    #
    # 注意：契约文件在第 1297 行已要求位于 specs/features/<feature>/，归档胶囊在此之前就会退出，
    # 因此不再保留 specs/archive 分支（不可达代码，见 #109 评审）。
    if [[ ! -f "$decision_file" ]]; then
        echo "[-] [FAIL-CLOSED] 未找到 01-decisions.md: $decision_file" >&2; exit 1
    fi
    local decision_source="$decision_file"
    # 「可审阅」是机器义务，不是文档措辞：0 字节/只有标题的决策文件不得被冻结成批准。
    if ! decisions_has_content "$decision_source"; then
        echo "[-] [FAIL-CLOSED] 01-decisions 没有可审阅正文（仅空白/标题）: ${decision_source}" >&2
        echo "    修复指令: 先写下本胶囊的实现取舍与关联 ADR，再重跑 approve。" >&2
        exit 1
    fi
    # 显式否决/挂起必须阻断：放行会让本次批准覆盖人类已表达的 REJECTED。
    if decisions_is_vetoed "$decision_source"; then
        if decisions_status_lines "$decision_source" | grep -q .; then
            echo "[-] [FAIL-CLOSED] 01-decisions 含否决/挂起状态，不得进入 Gate1 批准: ${decision_source}" >&2
            decisions_status_lines "$decision_source" >&2
        else
            echo "[-] [FAIL-CLOSED] 01-decisions 的状态写在未列举载体里，无法证明未否决，不得进入 Gate1 批准: ${decision_source}" >&2
            echo "    支持载体: status: / **Status** / **方案状态** / **状态** / **决策状态**（行首可有 > 引用前缀）；请改用其中之一并明确写 APPROVED / 否决。" >&2
        fi
        echo "    修复指令: 先由人类改回 PROPOSED 并写明原因，再重跑 approve（ADR-0025）。" >&2
        exit 1
    fi
    if ! gate1_spec_complete "$feature"; then
        echo "[-] [FAIL-CLOSED] 规格不完整: 04-contract 需含 AC/Scope/Verification Plan/依赖顺序/REQ或ADR，且每个 story id 在 AC 矩阵中有一行" >&2; exit 1
    fi
    # 纯参数校验先于发布前置：--yes 永远拒绝，--interactive 的 TTY 能力也不依赖远端发布状态。
    if [[ "$yes" == "true" ]]; then
        echo "[-] [FAIL-CLOSED] 不支持 --yes：授权必须来自 accepted_by 的 GitHub 评论或 --interactive TTY" >&2
        exit 1
    fi
    if [[ "$interactive" == "true" && ! -t 0 ]]; then
        echo "[-] [FAIL-CLOSED] --interactive 需要 TTY 交互确认" >&2
        exit 1
    fi

    local principal="" executor="" spec_commit=""

    # 先落最终字节：批准标记行固定，不把审批人/时间写进参与哈希的正文。
    # 临时字节写到项目沙箱而非胶囊目录：否则 Gate1 发布前置的「胶囊内无未跟踪文件」检查
    # 会把编排器自己的临时文件当成未跟踪规格包而自我阻断。文件名不含 feature，
    # 避免任意 feature 名（含路径分隔符/引号）参与文件路径构造。
    local temp_contract
    mkdir -p "$LOOPX_TMP_DIR"
    temp_contract="$(mktemp "$LOOPX_TMP_DIR/contract.XXXXXX")"
    wf_register_temp_file "$temp_contract"
    node "$WORKFLOW_ROOT/lib/cli.js" contract-freeze "$contract_file" "$temp_contract"

    # 评论、configure-goal、evidence、最终落盘共用这一份字节的 SHA
    local contract_sha
    contract_sha="$(sha256_file "$temp_contract")"

    # spec_commit 只作追溯（不参与 gate verify）；生产路径必须工作区干净。
    local dirty
    dirty="$(git status --porcelain --untracked-files=no 2>/dev/null || true)"
    if [[ -n "$dirty" ]]; then
        rm -f "$temp_contract"; wf_unregister_temp_file "$temp_contract"
        echo "[-] [FAIL-CLOSED] 工作区不干净，Spec-Commit 无法确定；请先提交" >&2
        exit 1
    fi
    spec_commit="$(git rev-parse HEAD)"

    # ADR-0019：--prepare 只打印 GitHub 签名评论模板，零写入。
    if [[ "$prepare" == "true" ]]; then
        [[ "$yes" != "true" ]] || { rm -f "$temp_contract"; echo "[-] [FAIL-CLOSED] 不支持 --yes：--prepare 也不得跳过人工签名" >&2; exit 1; }
        rm -f "$temp_contract"; wf_unregister_temp_file "$temp_contract"
        wf_unregister_temp_file "$temp_contract"
        if [[ "$mode" == "single_owner" ]]; then
            local prepared_by
            prepared_by="$(auth_accepted_by)"
            echo "[i] Gate1 准备完成（single_owner，未写入任何批准标记）"
            echo "    feature      : $feature"
            echo "    contract_sha : $contract_sha"
            echo "    spec_commit  : $spec_commit"
            echo "    approver     : $prepared_by"
            echo ""
            echo "请在 PR 上以 $prepared_by 身份粘贴以下评论，然后重跑 loopx-flow approve contract ${feature}："
            echo ""
            echo "<!-- loopx-flow:gate1-authorization:$feature@$contract_sha -->"
            echo "gate=1;mode=single_owner;contract_sha=$contract_sha;spec_commit=$spec_commit;approver=$prepared_by"
        else
            echo "[i] Gate1 准备完成（independent，未写入任何批准标记）"
            echo "    feature      : $feature"
            echo "    contract_sha : $contract_sha"
            echo "    spec_commit  : $spec_commit"
            echo ""
            echo "请由【另一个 GitHub 账号】在 PR 上粘贴以下评论（approver 必须替换为该账号 login），"
            echo "然后由执行者重跑 loopx-flow approve contract ${feature}："
            echo ""
            echo "<!-- loopx-flow:gate1-authorization:$feature@$contract_sha -->"
            echo "gate=1;mode=independent;contract_sha=$contract_sha;spec_commit=$spec_commit;approver=<第二 GitHub 账号 login>"
        fi
        exit 0
    fi

    # 发布前置先于任何授权确认：审批人无法从远端审阅规格包时不得进入签字环节（REQ-PR-LIFECYCLE-1）。
    # 放在 --prepare 之后：生成签名模板是零写入动作，不构成授权。
    if ! gate1_publication_preflight "$feature"; then
        echo "[-] [FAIL-CLOSED] Gate1 发布前置未满足，禁止写批准标记。" >&2
        exit 1
    fi

    if [[ "$mode" == "single_owner" ]]; then
        [[ "$yes" != "true" ]] || { echo "[-] [FAIL-CLOSED] 不支持 --yes：授权必须来自 accepted_by 的 GitHub 评论或 --interactive TTY" >&2; exit 1; }
        command -v gh >/dev/null 2>&1 || { echo "[-] [FAIL-CLOSED] single_owner approve 需要 gh" >&2; exit 1; }
        local accepted_by
        accepted_by="$(auth_accepted_by)"
        if [[ "$interactive" == "true" ]]; then
            [[ -t 0 ]] || { rm -f "$temp_contract"; echo "[-] [FAIL-CLOSED] --interactive 需要 TTY 交互确认" >&2; exit 1; }
            executor="$(gh_login)"
            [[ -n "$executor" ]] || { rm -f "$temp_contract"; echo "[-] [FAIL-CLOSED] 无法读取 gh api user login" >&2; exit 1; }
            [[ "$executor" == "$accepted_by" ]] || { rm -f "$temp_contract"; echo "[-] [FAIL-CLOSED] 当前 gh login ($executor) 与 accepted_by ($accepted_by) 不一致" >&2; exit 1; }
            principal="$executor"
            local confirm_reply=""
            printf '确认以 single_owner (%s) 签署 Gate1 契约授权 [%s]? 请输入 yes 继续: ' "$principal" "$feature"
            if ! IFS= read -r confirm_reply; then
                rm -f "$temp_contract"; wf_unregister_temp_file "$temp_contract"
                echo "[-] [FAIL-CLOSED] 未收到交互确认输入，已取消。" >&2
                exit 1
            fi
            if [[ "$confirm_reply" != "yes" && "$confirm_reply" != "y" && "$confirm_reply" != "YES" ]]; then
                rm -f "$temp_contract"; wf_unregister_temp_file "$temp_contract"
                echo "[-] [FAIL-CLOSED] Gate1 授权已取消（需输入 yes 确认）。" >&2
                exit 1
            fi
        else
            principal="$(find_gate1_single_owner_comment "$feature" "$contract_sha" "$spec_commit" "$accepted_by" || true)"
            if [[ -z "$principal" ]]; then
                rm -f "$temp_contract"; wf_unregister_temp_file "$temp_contract"
                echo "[-] [FAIL-CLOSED] 未找到 single_owner 的 GitHub gate=1 授权评论：作者必须是 accepted_by=${accepted_by}，且 contract_sha/spec_commit 与当前一致。" >&2
                echo "🧭 下一步: 运行 loopx-flow approve contract $feature --prepare，把输出评论粘贴到 PR，然后重跑本命令。" >&2
                echo "🧭 如确实要走本机 TTY 确认：追加 --interactive。" >&2
                exit 1
            fi
        fi
    else
        command -v gh >/dev/null 2>&1 || { echo "[-] [FAIL-CLOSED] independent approve 需要 gh" >&2; exit 1; }
        executor="$(gh_login)"
        [[ -n "$executor" ]] || { echo "[-] [FAIL-CLOSED] 无法读取 gh api user login" >&2; exit 1; }
        principal="$(find_gate1_independent_comment "$feature" "$contract_sha" "$executor" "$spec_commit" || true)"
        [[ -n "$principal" ]] || { echo "[-] [FAIL-CLOSED] independent 缺少有效的第二 GitHub 账号 gate=1 评论（评论 contract_sha 必须等于最终锁定字节的 SHA）" >&2; exit 1; }
    fi

    local timestamp operator
    timestamp="$(date '+%Y-%m-%d %H:%M:%S')"
    operator="${principal:-${USER:-$(whoami)}}"

    echo "    契约 SHA256 指纹: $contract_sha (mode=$mode, principal=$principal)"
    local goal_id="$feature-goal"
    local -a write_scope_args=()
    local _ws_lines="" _ws_item=""
    if _ws_lines="$(node "$WORKFLOW_ROOT/lib/contract-spec.js" write-scopes --contract "$temp_contract" 2>/dev/null)"; then
        while IFS= read -r _ws_item; do
            [[ -n "$_ws_item" ]] || continue
            write_scope_args+=(--write-scope "$_ws_item")
        done <<< "$_ws_lines"
        if [[ "${#write_scope_args[@]}" -gt 0 ]]; then
            write_scope_args+=(--replace-write-scope)
        fi
    fi
    local configure_out
    if ! configure_out="$(run_loopx configure-goal --goal-id "$goal_id" --progress-review-contract-revision "$contract_sha" ${write_scope_args[@]+"${write_scope_args[@]}"} --execute 2>&1)"; then
        rm -f "$temp_contract"; wf_unregister_temp_file "$temp_contract"
        echo "[-] [FAIL-CLOSED] 契约 SHA256 物理锁定失败: $configure_out" >&2
        exit 1
    fi

    local agent="${LOOPX_AGENT_ID:-loopx-flow-agent}"
    local register_out
    if ! register_out="$(run_loopx register-agent --goal-id "$goal_id" --agent-id "$agent" --execute 2>&1)"; then
        if ! printf '%s' "$register_out" | grep -qiE 'already|exist|duplicate|idempot|已注册|已存在|重复'; then
            echo -e "${YELLOW}[WARN] register-agent 失败（非幂等冲突，继续审批但需人工核查）: ${register_out}${NC}" >&2
        fi
    fi
    local evidence
    if [[ "$mode" == "single_owner" ]]; then
        evidence="authorization_mode=single_owner;contract_sha=$contract_sha;spec_commit=$spec_commit;feature=$feature;principal=$principal;risk_acceptance=$(auth_accepted_by)@$(auth_accepted_at)"
    else
        evidence="authorization_mode=independent;contract_sha=$contract_sha;spec_commit=$spec_commit;feature=$feature;principal=$principal"
    fi
    local add_out todo_id
    if ! add_out="$(read_loopx_json todo.add --format json todo add --goal-id "$goal_id" --role user --task-class user_gate --text "Gate1 specification authorization: $feature" --decision-scope "other:goal:$contract_sha" --global-gate)"; then
        rm -f "$temp_contract"; echo "[-] [FAIL-CLOSED] 写 user_gate 授权记录失败: $add_out" >&2; exit 1
    fi
    todo_id="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get todo_id <<< "$add_out")"
    [[ -n "$todo_id" ]] || { rm -f "$temp_contract"; echo "[-] [FAIL-CLOSED] user_gate 未返回 todo_id" >&2; exit 1; }
    local complete_out
    if ! complete_out="$(read_loopx_json todo.complete --format json todo complete --goal-id "$goal_id" --todo-id "$todo_id" --agent-id "$agent" --decision-outcome approve --evidence "$evidence")"; then
        rm -f "$temp_contract"; echo "[-] [FAIL-CLOSED] 完成 user_gate 授权记录失败: $complete_out" >&2; exit 1
    fi

    mv "$temp_contract" "$contract_file"
    wf_unregister_temp_file "$temp_contract"

    if [[ -f "$decision_file" ]]; then
        # 落款写失败必须停下：否则会出现「契约已冻结、user_gate 已写、决策未落款」的半成品，
        # gate verify decisions 会把它当未批准（见 #109 评审）。
        if ! node "$WORKFLOW_ROOT/lib/cli.js" decisions-stamp "$decision_file" "$principal" "$timestamp"; then
            echo "[-] [FAIL-CLOSED] 契约与 user_gate 已写入，但决策落款写失败（${decision_file}）。" >&2
            echo "    恢复: 修好该文件权限/路径后重跑 loopx-flow approve contract <feature>（幂等）。" >&2
            exit 1
        fi
    fi
    if [[ -f "$index_file" ]]; then
        node "$WORKFLOW_ROOT/lib/cli.js" index-stamp "$index_file"
    fi

    if ! sync_global_required "$goal_id"; then
        echo "[-] [FAIL-CLOSED] 契约已锁定成功，但 sync-global 失败（已锁定、未同步）" >&2
        exit 1
    fi
    echo "[✓] 断点 1 方案与规格审批通过；契约已锁定。"
}


cmd_release_approve() {
    local pr_id="${1:-}" yes="false" prepare="false" interactive="false" arg
    shift || true
    for arg in "$@"; do
        case "$arg" in
            --yes) yes="true" ;;
            --prepare) prepare="true" ;;
            --interactive) interactive="true" ;;
        esac
    done
    if [[ -z "$pr_id" ]]; then
        echo "[-] 错误: 请指定 PR 编号，例如: loopx-flow release-approve 12" >&2
        exit 1
    fi
    command -v gh >/dev/null 2>&1 || { echo "[-] [FAIL-CLOSED] release-approve 需要 gh" >&2; exit 1; }
    auth_require_config
    local mode
    mode="$(auth_mode)"
    [[ "$yes" != "true" ]] || { echo "[-] [FAIL-CLOSED] 不支持 --yes：授权必须来自 accepted_by 的 GitHub 评论或 --interactive TTY" >&2; exit 1; }
    if [[ "$mode" != "single_owner" ]]; then
        # independent 模式的 Gate2 合入授权来自非作者 formal review，不产出 gate=2 评论；
        # 但本 PR 新增/修改的 ADR 仍需 Owner 的 adr-accepted + head 授权评论（merge 会核验）。
        [[ "$prepare" == "true" ]] || {
            echo "[-] [FAIL-CLOSED] release-approve 只用于 single_owner；independent 模式的合入授权走 GitHub Approve。" >&2
            exit 1
        }
        local ind_head ind_lines ind_accepted_by
        ind_head="$(gh pr view "$pr_id" --json headRefOid --jq '.headRefOid // ""' 2>/dev/null || true)"
        [[ -n "$ind_head" ]] || { echo "[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的 head。" >&2; exit 1; }
        ind_lines="$(release_adr_accept_lines "$pr_id")" || {
            echo "[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的正文/变更文件，无法确认 ADR 接受行。" >&2
            exit 1
        }
        if [[ -z "$ind_lines" ]]; then
            echo "[i] 本 PR 未新增/修改需要 Owner 接受的 ADR：independent 模式下没有 adr-accepted 行。"
            exit 0
        fi
        ind_accepted_by="$(mode_a_approver_login "$pr_id" "$ind_head" 2>/dev/null || true)"
        echo "[i] independent 模式：Gate2 合入授权由非作者 formal review 覆盖，不产出 gate=2 评论。"
        echo "    本 PR 新增/修改了 ADR，仍需该 approver 的授权评论："
        echo ""
        echo "请在 PR #${pr_id} 上以 ${ind_accepted_by:-<Mode A approver>} 身份粘贴以下评论（head 必须等于当前 head）："
        echo ""
        printf '%s\n' "$ind_lines"
        echo "head=${ind_head}"
        exit 0
    fi

    local principal accepted_by
    principal="$(gh_login)"
    accepted_by="$(auth_accepted_by)"
    [[ -n "$principal" ]] || { echo "[-] [FAIL-CLOSED] 无法读取 gh api user login" >&2; exit 1; }
    [[ -n "$accepted_by" ]] || { echo "[-] [FAIL-CLOSED] 缺少 single_owner risk acceptance" >&2; exit 1; }

    local pr_view head_oid head_ref is_draft
    pr_view="$(gh pr view "$pr_id" --json headRefOid,headRefName,isDraft --jq '[.headRefOid, .headRefName, ((.isDraft // false) | tostring)] | join("%")' 2>/dev/null || true)"
    [[ -n "$pr_view" ]] || { echo "[-] [FAIL-CLOSED] 无法读取 PR #$pr_id" >&2; exit 1; }
    IFS="%" read -r head_oid head_ref is_draft <<< "$pr_view"
    [[ "$is_draft" != "true" ]] || { echo "[-] [FAIL-CLOSED] PR #$pr_id 仍为 Draft：先 pr ready，再签发 release-approve。" >&2; exit 1; }
    local feature=""
    feature="$(resolve_pr_feature "$pr_id" "$head_ref")" || {
        echo "[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 正文，无法判定 Feature/Issue 归属。" >&2
        exit 1
    }
    local contract_sha="none"
    if [[ -n "$feature" ]]; then
        contract_sha="$(contract_sha_for "$feature" || true)"
        [[ -n "$contract_sha" ]] || { echo "[-] [FAIL-CLOSED] 缺少 feature ${feature} 的 04-contract.md" >&2; exit 1; }
    else
        echo "[WARN] Issue Goal / 非 feature PR 不绑定 Feature 契约：Gate2 评论 contract_sha=none。" >&2
    fi

    # 本 PR 自己新增/修改的 ADR：Gate2 评论里必须带 Owner 的 `adr-accepted:` 行，
    # 否则 merge 的 ADR 自证防护会阻断（作者不能给自己的 ADR 写 Accepted 就算数）。
    local adr_accept_lines=""
    adr_accept_lines="$(release_adr_accept_lines "$pr_id")" || {
        echo "[-] [FAIL-CLOSED] 无法读取 PR #$pr_id 的正文/变更文件，无法确认 ADR 接受行，拒绝生成不完整的 Gate2 模板。" >&2
        exit 1
    }

    # ADR-0019：--prepare 只打印 GitHub 签名评论模板，零写入。
    if [[ "$prepare" == "true" ]]; then
        echo "[i] Gate2 准备完成（未写入任何授权评论）"
        echo "    pr           : #$pr_id"
        echo "    head         : $head_oid"
        echo "    contract_sha : $contract_sha"
        echo "    principal    : $accepted_by"
        if [[ -n "$adr_accept_lines" ]]; then
            echo "    adr          : $(printf '%s' "$adr_accept_lines" | sed 's/^adr-accepted: //' | paste -sd, - 2>/dev/null || true)"
        fi
        echo ""
        echo "请在 PR #${pr_id} 上以 ${accepted_by} 身份粘贴以下评论，然后重跑 loopx-flow merge ${pr_id}："
        echo ""
        echo "<!-- loopx-flow:release-authorization:$pr_id@$head_oid -->"
        echo "gate=2;mode=single_owner;head=$head_oid;contract_sha=$contract_sha;principal=$accepted_by;risk_acceptance=$(auth_accepted_by)@$(auth_accepted_at)"
        if [[ -n "$adr_accept_lines" ]]; then
            printf '%s\n' "$adr_accept_lines"
        fi
        exit 0
    fi

    # GitHub 签名路径：已存在合法 gate=2 评论即视为授权完成（不重复写）。
    if release_authorization_ok "$pr_id" "$head_oid" "$contract_sha"; then
        echo "[✓] 已检测到 Gate2 GitHub 授权评论（author=${accepted_by}, head=${head_oid}）"
        exit 0
    fi

    if [[ "$interactive" != "true" ]]; then
        echo "[-] [FAIL-CLOSED] 未找到 accepted_by=$accepted_by 的 Gate2 GitHub 授权评论（head 与 contract_sha 必须与当前一致）。" >&2
        echo "🧭 下一步: 运行 loopx-flow release-approve $pr_id --prepare，把输出评论粘贴到 PR，然后重跑 loopx-flow merge ${pr_id}。" >&2
        echo "🧭 如确实要走本机 TTY 确认：追加 --interactive。" >&2
        exit 1
    fi

    [[ "$principal" == "$accepted_by" ]] || { echo "[-] [FAIL-CLOSED] principal ($principal) != accepted_by ($accepted_by)" >&2; exit 1; }
    [[ -t 0 ]] || { echo "[-] [FAIL-CLOSED] --interactive 需要 TTY 交互确认" >&2; exit 1; }
    local confirm_reply=""
    printf '确认以 single_owner (%s) 签发 Gate2 发布授权 PR #%s? 请输入 yes 继续: ' "$principal" "$pr_id"
    if ! IFS= read -r confirm_reply; then
        echo "[-] [FAIL-CLOSED] 未收到交互确认输入，已取消。" >&2
        exit 1
    fi
    if [[ "$confirm_reply" != "yes" && "$confirm_reply" != "y" && "$confirm_reply" != "YES" ]]; then
        echo "[-] [FAIL-CLOSED] Gate2 发布授权已取消（需输入 yes 确认）。" >&2
        exit 1
    fi

    local timestamp
    timestamp="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    local body
    body="<!-- loopx-flow:release-authorization:$pr_id@$head_oid -->
gate=2;mode=single_owner;head=$head_oid;contract_sha=$contract_sha;principal=$principal;approved_at=$timestamp;risk_acceptance=$(auth_accepted_by)@$(auth_accepted_at)"
    if [[ -n "$adr_accept_lines" ]]; then
        body="${body}
${adr_accept_lines}"
    fi
    if ! gh pr comment "$pr_id" --body "$body" >/dev/null 2>&1; then
        echo "[-] [FAIL-CLOSED] 写入 release-authorization 评论失败" >&2
        exit 1
    fi
    echo "[✓] Mode B 发布授权已记录到 PR #$pr_id @ $head_oid (principal=$principal)"
}


cmd_gate() {
    local subaction="${1:-}"
    local stage="${2:-}"
    local feature="${3:-}"

    if [[ "$subaction" != "verify" ]]; then
        echo -e "${RED}[-] 错误: 目前仅支持 gate verify <stage> <feature>${NC}" >&2
        exit 1
    fi

    if [[ -z "$stage" || -z "$feature" ]]; then
        echo -e "${RED}[-] 错误: 请指定阶段与特性名称，例如: loopx-flow gate verify contract user-auth${NC}" >&2
        exit 1
    fi

    case "$stage" in
        decisions)
            local decision_file="$PROJECT_ROOT/specs/features/$feature/01-decisions.md"
            if [[ ! -f "$decision_file" && -f "$PROJECT_ROOT/specs/archive/$feature/01-decisions.md" ]]; then
                decision_file="$PROJECT_ROOT/specs/archive/$feature/01-decisions.md"
            fi
            if [[ ! -f "$decision_file" ]]; then
                echo -e "${RED}[-] [GATE FAIL] 未找到决策文件: $decision_file${NC}" >&2
                exit 1
            fi
            # 与 approve 同一口径：否决/挂起优先于 APPROVED，混合状态必须失败（ADR-0025）。
            if decisions_is_vetoed "$decision_file"; then
                echo -e "${RED}[-] [GATE FAIL] 阶段 1 架构决策含否决/挂起状态，不得视为已批准: $decision_file${NC}" >&2
                decisions_status_lines "$decision_file" >&2
                exit 1
            fi
            if ! decisions_is_approved "$decision_file"; then
                echo -e "${RED}[-] [GATE FAIL] 阶段 1 架构决策未标记 APPROVED: $decision_file${NC}" >&2
                echo -e "💡 修复指令: 先完成 Gate1 人工授权，再执行 loopx-flow approve contract <feature> 由命令落款；手工改写 'status: APPROVED' 会绕过 gate=1 评论与 user_gate 授权记录（ADR-0025）。" >&2
                exit 1
            fi
            echo -e "${GREEN}[✓] [GATE PASS] 阶段 1 架构决策签名通过（文本校验；权威授权事实是 gate=1 评论 + user_gate）: $decision_file${NC}"
            ;;
        contract)
            local contract_file="$PROJECT_ROOT/specs/features/$feature/04-contract.md"
            if [[ ! -f "$contract_file" && -f "$PROJECT_ROOT/specs/archive/$feature/04-contract.md" ]]; then
                contract_file="$PROJECT_ROOT/specs/archive/$feature/04-contract.md"
            fi
            if [[ ! -f "$contract_file" ]]; then
                echo -e "${RED}[-] [GATE FAIL] 未找到契约文件: $contract_file${NC}" >&2
                exit 1
            fi
            if ! grep -q -E "Contract-Status.*FROZEN & APPROVED" "$contract_file"; then
                echo -e "${RED}[-] [GATE FAIL] 阶段 4 契约未冻结或未批准: $contract_file${NC}" >&2
                exit 1
            fi

            # Double-anchor SHA256 physical verification against LoopX locked contract revision
            local current_sha
            if command -v node >/dev/null 2>&1; then
                current_sha="$(node "$WORKFLOW_ROOT/lib/cli.js" sha256-file "$contract_file")"
            elif command -v sha256sum >/dev/null 2>&1; then
                current_sha="$(sha256sum "$contract_file" | awk '{print $1}')"
            else
                current_sha="$(LC_ALL=C shasum -a 256 "$contract_file" | awk '{print $1}')"
            fi

            local goal_id="${feature}-goal"
            local locked_sha=""
            local goal_found="false"
            # 允许测试/CI 用独立 registry 隔离（避免污染真实项目控制面状态，见 ADR-0007 INV-ENV-6）
            wf_require_registry
            local reg_file="$LOOPX_REGISTRY_PATH"
            if [[ ! -f "$reg_file" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] 本地注册表缺失 ($reg_file)，无法核验控制面契约锁定状态！${NC}" >&2
                echo -e "💡 为什么阻断？契约标记为已冻结，但本地注册表未就绪，禁止绕过物理指纹核验。" >&2
                echo -e "🛠️ 修复指令: 运行 loopx bootstrap 初始化或运行 loopx-flow approve contract $feature 重新锁定。" >&2
                exit 1
            fi

            local check_info
            check_info="$(node "$WORKFLOW_ROOT/lib/cli.js" gate-contract-check "$reg_file" "$goal_id" "${feature}-feature" 2>/dev/null || echo "NOT_FOUND:")"

            if [[ "$check_info" =~ ^FOUND:(.*) ]]; then
                goal_found="true"
                locked_sha="${BASH_REMATCH[1]}"
            fi

            if [[ "$goal_found" != "true" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] 目标实体未在 LoopX 注册 (GOAL_NOT_FOUND: $goal_id)！${NC}" >&2
                echo -e "💡 为什么阻断？契约标记为 FROZEN & APPROVED，但注册表中未登记对应 Goal，存在虚假审批或状态脱管风险。" >&2
                echo -e "🛠️ 修复指令: 由决策者执行审批以锁定指纹: loopx-flow approve contract $feature" >&2
                exit 1
            fi

            if [[ -z "$locked_sha" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] 契约尚未在 LoopX 控制面锁定指纹 (MISSING_LOCKED_CONTRACT_REVISION)！${NC}" >&2
                echo -e "    Goal: $goal_id 存在于 .loopx/registry.json 但未设置 progress_review.contract_revision" >&2
                echo -e "💡 为什么阻断？双重锚定要求契约必须具备控制面物理指纹锁定，缺失物理锁定视为未完成审批。" >&2
                echo -e "🛠️ 修复指令: 由决策者执行审批以锁定指纹: loopx-flow approve contract $feature" >&2
                exit 1
            fi

            if [[ "$locked_sha" != "$current_sha" ]]; then
                echo -e "${RED}[-] [FAIL-CLOSED] 契约已被篡改 (CONTRACT_TAMPERED)! 契约指纹不一致，门禁物理熔断！${NC}" >&2
                echo -e "    文件当前 SHA256: ${BOLD}$current_sha${NC}" >&2
                echo -e "    已锁定基线指纹: ${BOLD}$locked_sha${NC}" >&2
                echo -e "💡 为什么阻断？契约在批准后发生非授权变更，严禁在未重新审批的情况下私自变更接口与断言不变量。" >&2
                echo -e "🛠️ 修复指令: 还原契约文件修改，或由决策者重新执行: loopx-flow approve contract $feature" >&2
                exit 1
            fi
            gate1_verify_authorization "$feature" "$current_sha"
            echo -e "${GREEN}[✓] [GATE PASS] 阶段 4 契约双重锚定核验通过 (SHA256: $current_sha)${NC}"
            ;;
        *)
            echo -e "${RED}[-] 未知守卫阶段: $stage (可选: decisions, contract)${NC}" >&2
            exit 1
            ;;
    esac
}

