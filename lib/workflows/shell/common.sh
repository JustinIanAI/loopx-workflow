#!/usr/bin/env bash
# Auto-modularized workflow module from bin/loopx-flow (sourced by bin/loopx-flow).

wf_feature_from_branch() {
    local branch="${1:-}" out=""
    [[ -n "$branch" ]] || return 1
    out="$(node "$WORKFLOW_ROOT/lib/feature-identity.js" parse-branch "$branch" --field feature 2>/dev/null || true)"
    [[ -n "$out" ]] || return 1
    printf '%s' "$out"
}

wf_slice_from_branch() {
    local branch="${1:-}" out=""
    [[ -n "$branch" ]] || return 1
    out="$(node "$WORKFLOW_ROOT/lib/feature-identity.js" parse-branch "$branch" --field slice_id 2>/dev/null || true)"
    [[ -n "$out" ]] || return 1
    printf '%s' "$out"
}

doctor_authorization_config() {
    local f mode
    f="$(auth_config_path)"
    [[ -f "$f" ]] || return 0
    auth_require_config
    mode="$(auth_mode)"
    echo -e "${GREEN}[✓] 授权配置合法: authorization_mode=$mode${NC}"
}

init_authorization_config() {
    local f mode choice accepted_by accepted_at confirm
    f="$(auth_config_path)"
    echo -e "\n${BLUE}==> Gate 授权模式确认 (REQ-AUTH-MODE-1，不静默默认)...${NC}"
    if [[ -f "$f" ]]; then
        auth_require_config
        echo -e "${GREEN}[✓] 授权配置已存在: $f (authorization_mode=$(auth_mode))${NC}"
        return 0
    fi
    if [[ ! -t 0 ]]; then
        echo -e "[-] [FAIL-CLOSED] 首次 init 必须在 TTY 下确认 authorization_mode；非 TTY 拒绝静默默认。" >&2
        exit 1
    fi
    echo "  1) independent  多账号：Draft PR 上第二 GitHub 账号 gate=1 评论（账号级分离）"
    echo "  2) single_owner 单人维护：TTY + 风险接受；Gate2 走 release-approve"
    read -r -p "选择 authorization_mode [1/2]: " choice
    case "$choice" in
        1) mode="independent" ;;
        2) mode="single_owner" ;;
        *) echo -e "[-] [FAIL-CLOSED] 无效选择: $choice" >&2; exit 1 ;;
    esac
    if [[ "$mode" == "single_owner" ]]; then
        command -v gh >/dev/null 2>&1 || { echo -e "[-] [FAIL-CLOSED] single_owner 需要 gh 读取 accepted_by login" >&2; exit 1; }
        accepted_by="$(gh_login)"
        [[ -n "$accepted_by" ]] || { echo -e "[-] [FAIL-CLOSED] 无法读取 gh api user login" >&2; exit 1; }
        read -r -p "风险接受：single_owner 不提供自然人分离，确认接受？输入 YES: " confirm
        [[ "$confirm" == "YES" ]] || { echo -e "[-] [FAIL-CLOSED] 未接受 single_owner 风险，配置未写入" >&2; exit 1; }
        accepted_at="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    fi
    node "$WORKFLOW_ROOT/lib/cli.js" auth-write "$mode" "$f" "${accepted_by:-}" "${accepted_at:-}"
    auth_require_config
    echo -e "${GREEN}[✓] 已写入授权配置: $f (authorization_mode=$mode)${NC}"
}


ensure_loopx_tmp_dir() {
    mkdir -p "$LOOPX_TMP_DIR"
}


sync_global_required() {
    local goal_id="${1:-}"
    local -a args=(sync-global)
    [[ -n "$goal_id" ]] && args+=(--goal-id "$goal_id")
    local attempt out status
    for attempt in 1 2 3; do
        if out="$(run_loopx "${args[@]}" 2>&1)"; then
            return 0
        fi
        status=$?
        echo -e "${YELLOW}[!] loopx sync-global 失败（第 ${attempt}/3 次），1 秒后重试...${NC}" >&2
        sleep 1
    done
    echo -e "${RED}[-] [FAIL-CLOSED] loopx sync-global 重试 3 次仍失败，禁止静默放行。${NC}" >&2
    echo -e "    实际输出: ${out}" >&2
    echo -e "🛠️ 修复指令: loopx sync-global${goal_id:+ --goal-id $goal_id}" >&2
    return 1
}


auth_config_path() {
    printf '%s\n' "$PROJECT_ROOT/loopx-workflow.config.json"
}

auth_require_config() {
    local f
    f="$(auth_config_path)"
    if [[ ! -f "$f" ]]; then
        echo "[-] [FAIL-CLOSED] 缺少授权配置: $f" >&2
        exit 1
    fi
    if ! node "$WORKFLOW_ROOT/lib/cli.js" auth-validate "$f"; then
        echo "[-] [FAIL-CLOSED] 授权配置校验失败: $f" >&2
        exit 1
    fi
}

auth_mode() {
    node "$WORKFLOW_ROOT/lib/cli.js" json-get authorization_mode "$(auth_config_path)" 2>/dev/null || true
}

auth_accepted_by() {
    node "$WORKFLOW_ROOT/lib/cli.js" json-get single_owner_risk_acceptance.accepted_by "$(auth_config_path)" 2>/dev/null || true
}

auth_accepted_at() {
    node "$WORKFLOW_ROOT/lib/cli.js" json-get single_owner_risk_acceptance.accepted_at "$(auth_config_path)" 2>/dev/null || true
}

gh_login() {
    gh api user --jq .login 2>/dev/null || gh api user -q .login 2>/dev/null || true
}

sha256_file() {
    if command -v node >/dev/null 2>&1; then
        node "$WORKFLOW_ROOT/lib/cli.js" sha256-file "$1"
    elif command -v sha256sum >/dev/null 2>&1; then
        sha256sum "$1" | awk '{print $1}'
    else
        LC_ALL=C shasum -a 256 "$1" | awk '{print $1}'
    fi
}

gate1_spec_complete() {
    local feature="$1"
    local contract="$PROJECT_ROOT/specs/features/$feature/04-contract.md"
    local stories="$PROJECT_ROOT/specs/features/$feature/03-stories.md"
    [[ -f "$contract" ]] || return 1
    node "$WORKFLOW_ROOT/lib/contract-spec.js" verify --contract "$contract" --stories "$stories"
}

# presentation 状态文件（阶段 4 pr create --draft 的持久投影，位于不入 Git 的 .loopx/）
presentation_state_file() {
    printf '%s/presentation/%s.json' "$PROJECT_ROOT/.loopx" "$1"
}

# Gate1 发布前置（REQ-PR-LIFECYCLE-1 / ADR-0012 决策 3）：规格包必须已提交、已推送，
# 且存在可读 PR。任何一项不满足即 fail-closed，禁止审批人在无法从远端审阅规格包时盲签。
gate1_publication_preflight() {
    local feature="$1"
    local spec_dir="specs/features/$feature"
    local f missing=()

    command -v gh >/dev/null 2>&1 || {
        echo "[-] [FAIL-CLOSED] Gate1 发布前置失败: 未检测到 gh CLI，无法核验远端 PR。" >&2
        return 1
    }

    for f in 01-decisions.md 04-contract.md; do
        if ! git -C "$PROJECT_ROOT" ls-files --error-unmatch "$spec_dir/$f" >/dev/null 2>&1; then
            missing+=("$spec_dir/$f")
        fi
    done
    # ADR-0030 M1：03-stories.md 允许 0 Story 省略；但若文件存在，必须已被 Git 跟踪。
    if [[ -f "$PROJECT_ROOT/$spec_dir/03-stories.md" ]]; then
        if ! git -C "$PROJECT_ROOT" ls-files --error-unmatch "$spec_dir/03-stories.md" >/dev/null 2>&1; then
            missing+=("$spec_dir/03-stories.md")
        fi
    fi
    if [[ "${#missing[@]}" -gt 0 ]]; then
        echo "[-] [FAIL-CLOSED] Gate1 发布前置失败: 规格包未被 Git 跟踪: ${missing[*]}" >&2
        echo "💡 为什么阻断？审批人不在执行 Agent 的机器上，只有被跟踪并推送的规格包才能进入 PR 被审阅。" >&2
        echo "🛠️ 修复指令: git add $spec_dir && git commit -m \"docs($feature): publish spec package\" && git push" >&2
        return 1
    fi

    local marker
    marker="$(presentation_state_file "$feature")"
    if [[ -f "$marker" ]]; then
        echo "[-] [FAIL-CLOSED] Gate1 发布前置失败: 存在 presentation=pending 标记 ($marker)。" >&2
        echo "💡 为什么阻断？阶段 4 的 pr create --draft 失败后没有恢复，PR 不是可读的审阅载体（旧语义只 WARN，现已 BLOCK）。" >&2
        echo "🛠️ 修复指令: 修复 gh 认证/网络后重跑 loopx-flow pr create $feature --draft，成功后再 approve。" >&2
        return 1
    fi

    local pending
    pending="$(git -C "$PROJECT_ROOT" status --porcelain --untracked-files=all -- "$spec_dir" 2>/dev/null || true)"
    if [[ -n "$pending" ]]; then
        echo "[-] [FAIL-CLOSED] Gate1 发布前置失败: 规格包存在未提交或未跟踪文件:" >&2
        printf '%s\n' "$pending" | sed 's/^/    /' >&2
        echo "🛠️ 修复指令: git add $spec_dir && git commit && git push" >&2
        return 1
    fi

    local branch head_sha remote_sha
    branch="$(git -C "$PROJECT_ROOT" rev-parse --abbrev-ref HEAD 2>/dev/null || true)"
    if [[ -z "$branch" || "$branch" == "HEAD" ]]; then
        echo "[-] [FAIL-CLOSED] Gate1 发布前置失败: 当前处于 detached HEAD，无法绑定远端分支。" >&2
        return 1
    fi
    head_sha="$(git -C "$PROJECT_ROOT" rev-parse HEAD 2>/dev/null || true)"
    remote_sha="$(git -C "$PROJECT_ROOT" ls-remote --heads origin "refs/heads/$branch" 2>/dev/null | awk 'NR==1 {print $1}' || true)"
    if [[ -z "$remote_sha" ]]; then
        echo "[-] [FAIL-CLOSED] Gate1 发布前置失败: 分支 $branch 尚未推送到 origin。" >&2
        echo "🛠️ 修复指令: git push -u origin $branch" >&2
        return 1
    fi
    if [[ "$remote_sha" != "$head_sha" ]]; then
        echo "[-] [FAIL-CLOSED] Gate1 发布前置失败: 本地 HEAD ($head_sha) 与 origin/$branch ($remote_sha) 不一致。" >&2
        echo "💡 为什么阻断？审批人审阅的远端提交必须就是被锁定的 spec_commit；本地领先或落后都禁止签署。" >&2
        echo "🛠️ 修复指令: git pull --rebase origin $branch 或 git push origin $branch 对齐后再 approve" >&2
        return 1
    fi

    local pr_json pr_meta pr_number pr_head
    if ! pr_json="$(cd "$PROJECT_ROOT" && gh pr view "$branch" --json number,state,isDraft,url,headRefOid 2>/dev/null)"; then
        echo "[-] [FAIL-CLOSED] Gate1 发布前置失败: 分支 $branch 没有可读的 PR。" >&2
        echo "🛠️ 修复指令: loopx-flow pr create $feature --draft" >&2
        return 1
    fi
    if ! pr_meta="$(printf '%s' "$pr_json" | node "$WORKFLOW_ROOT/lib/cli.js" pr-meta-open)"; then
        echo "[-] [FAIL-CLOSED] Gate1 发布前置失败: 分支 $branch 的 PR 不可读或不是 OPEN 状态。" >&2
        echo "🛠️ 修复指令: loopx-flow pr create $feature --draft" >&2
        return 1
    fi
    pr_number="${pr_meta%% *}"
    pr_head="${pr_meta#* }"
    if [[ -n "$pr_head" && "$pr_head" != "$head_sha" ]]; then
        echo "[-] [FAIL-CLOSED] Gate1 发布前置失败: PR #$pr_number head ($pr_head) 与本地 HEAD ($head_sha) 不一致。" >&2
        echo "🛠️ 修复指令: git push origin $branch 让 PR head 对齐后再 approve" >&2
        return 1
    fi
    echo "[✓] Gate1 发布前置通过: PR #$pr_number ($branch@${head_sha:0:12}) 可读，规格包已跟踪并推送。" >&2
}

# 统一解析 Gate 授权评论（Gate1 independent / Gate1 single_owner / Gate2 Mode B）。
#
#   gate_comment_author <comments-json> <marker> <eq|neq> <login> <self-key|-> <key=value>...
#
# 输出匹配评论的作者 login；无匹配返回 1；分页载荷不可读返回 2。
#   <eq|neq>    身份条件：评论作者 == login / != login
#   <self-key>  要求该字段值等于评论作者（approver / principal），"-" 表示不校验
#   <key=value> 其余必须逐字相等的字段
#
# 三处调用点只传 marker、身份条件与必需字段，分页拆段、字段解析与自洽校验只有这一份。
gate_comment_author() {
    local comments="$1"
    shift
    node "$WORKFLOW_ROOT/lib/cli.js" gate-comment-author "$@" <<< "$comments"
}

find_gate1_independent_comment() {
    local feature="$1" pre_sha="$2" executor="$3" spec_commit="$4" branch="feature/$1" repo pr comments
    repo="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || true)"
    [[ -n "$repo" ]] || return 1
    pr="$(gh pr list --head "$branch" --state open --json number,isDraft --jq '.[0] | select(.isDraft == true) | .number' 2>/dev/null || true)"
    [[ -n "$pr" && "$pr" != "null" ]] || return 1
    comments="$(gh api "repos/$repo/issues/$pr/comments" --paginate 2>/dev/null || true)"
    gate_comment_author "$comments" "<!-- loopx-flow:gate1-authorization:$feature@$pre_sha -->" \
        neq "$executor" approver \
        gate=1 mode=independent contract_sha="$pre_sha" spec_commit="$spec_commit"
}

# ADR-0019：当前分支对应的 open PR（Gate1/Gate2 GitHub 签名路径使用）。
# 兼容 feat/* 与 feature/* 分支名，不要求 Draft——授权事实来自评论本身，而不是 PR 展示状态。
current_branch_pr() {
    local branch
    branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
    [[ -n "$branch" && "$branch" != "HEAD" ]] || return 1
    gh pr list --head "$branch" --state open --json number --jq '.[0].number // empty' 2>/dev/null | head -n1
}

# ADR-0019 / ADR-0030 M1：解析 PR 对应 feature。支持 feature/<name>[/<slice>] 分支与 PR body loopx-meta。
resolve_pr_feature() {
    local pr_id="$1" head_ref="$2" feature="" goal="" meta=""
    # Issue 修复不接受 Feature 胶囊：fix/issue-<id> 与 issue-<id>-goal 一律返回空 feature，
    # 否则 issue-<id> 会被误读成特性名并去找不存在的 specs/features/issue-<id>/。
    if [[ "$head_ref" =~ ^fix/issue-[0-9]+ ]]; then printf ''; return 0; fi
    feature="$(wf_feature_from_branch "$head_ref" || true)"
    if [[ -z "$feature" ]]; then
        meta="$(pr_meta_marker_json "$pr_id")" || return 2
        if [[ -n "$meta" ]]; then
            feature="$(node "$WORKFLOW_ROOT/lib/feature-identity.js" resolve --pr-meta-json "$meta" --branch "$head_ref" --field feature 2>/dev/null || true)"
            goal="$(node "$WORKFLOW_ROOT/lib/feature-identity.js" resolve --pr-meta-json "$meta" --branch "$head_ref" --field goal_id 2>/dev/null || true)"
            if [[ "$goal" =~ ^issue-[0-9]+-goal$ ]]; then printf ''; return 0; fi
        fi
    fi
    printf '%s' "$feature"
}

# ADR-0030 M4: 解析 PR 的 pr_role（spec_anchor | slice | full | 空）。
# 优先 PR body 的 loopx-meta / loopx-topic 标记，回落到 feature/<name>/<slice> 分支推断。
resolve_pr_role() {
    local pr_id="$1" head_ref="$2" meta="" role="" slice=""
    meta="$(pr_meta_marker_json "$pr_id" 2>/dev/null || true)"
    if [[ -n "$meta" ]]; then
        role="$(node "$WORKFLOW_ROOT/lib/cli.js" json-get-arg pr_role "$meta" 2>/dev/null || true)"
    fi
    if [[ -z "$role" ]]; then
        local body=""
        body="$(gh pr view "$pr_id" --json body --jq '.body // ""' 2>/dev/null || true)"
        if [[ -n "$body" ]]; then
            role="$(printf '%s' "$body" | pr_marker_from_body topic "" 2>/dev/null | node "$WORKFLOW_ROOT/lib/cli.js" json-get pr_role 2>/dev/null || true)"
        fi
    fi
    if [[ -z "$role" ]]; then
        slice="$(wf_slice_from_branch "$head_ref" || true)"
        if [[ "$slice" == "spec" ]]; then
            role="spec_anchor"
        elif [[ -n "$slice" ]]; then
            role="slice"
        fi
    fi
    printf '%s' "$role"
}

# PR body 机器标记的统一解析（唯一实现）：$1=meta|impact，$2=目标 Issue 编号（仅 impact 用）。
# 只认 HTML 注释标记，跳过围栏/行内 code 里的示例；正文里任意位置的 "goal_id": "..." 不算声明。
pr_marker_from_body() {
    node "$WORKFLOW_ROOT/lib/cli.js" pr-marker "${1:-impact}" "${2:-}"
}

# PR 变更文件全集：`gh pr view --json files` 在大 PR 上会截断（默认上限），
# 截断会让 REGRESSION_MISSING / R0_WITH_CODE / ADR 自证判定误判，改用分页 API。
pr_changed_files() {
    local pr_id="$1" repo
    repo="$(github_repo 2>/dev/null || true)"
    [[ -n "$repo" ]] || return 2
    gh api "repos/$repo/pulls/$pr_id/files" --paginate --jq '.[].filename' 2>/dev/null
}

# 读取 PR body 并解析标记；读取失败返回 2，与「正文里没有标记」区分开（调用方要 fail-closed）。
pr_marker_read() {
    local body
    body="$(gh pr view "$1" --json body --jq '.body // ""' 2>/dev/null)" || return 2
    [[ -n "$body" ]] || return 0
    printf '%s' "$body" | pr_marker_from_body "$2" "${3:-}"
}

# 从 PR body 的 loopx-meta 读取 Goal id（Issue/Feature 共用同一机器标记）。
resolve_pr_goal_id() {
    local pr_id="$1" marker
    marker="$(pr_meta_marker_json "$pr_id")" || return 2
    [[ -n "$marker" ]] || return 0
    node "$WORKFLOW_ROOT/lib/cli.js" json-get-arg goal_id "$marker"
}

# ADR-0019：single_owner 的 Gate1 由 accepted_by 本人在 PR 上的 gate=1 评论签发。
# 与 independent 的唯一差别是身份条件：评论作者 == accepted_by（而非 != executor）。
find_gate1_single_owner_comment() {
    local feature="$1" pre_sha="$2" spec_commit="$3" accepted_by="$4" repo pr comments
    repo="$(github_repo)" || return 1
    [[ -n "$repo" ]] || return 1
    pr="$(current_branch_pr)" || return 1
    [[ -n "$pr" && "$pr" != "null" ]] || return 1
    comments="$(gh api "repos/$repo/issues/$pr/comments" --paginate 2>/dev/null || true)"
    gate_comment_author "$comments" "<!-- loopx-flow:gate1-authorization:$feature@$pre_sha -->" \
        eq "$accepted_by" approver \
        gate=1 mode=single_owner contract_sha="$pre_sha" spec_commit="$spec_commit"
}

gate1_user_gate_evidence() {
    # 返回码约定：0=取到 evidence；1=载荷可读但没有匹配的 user_gate approve 记录；
    # 2=载荷不可读（命令失败或 schema_version 漂移）。调用方据此给出不同诊断。
    local feature="$1" sha="$2" goal="$1-goal" json err_file
    wf_run_dir gate1
    err_file="$WF_RUN_DIR/gate1-todo-list.err"
    # stderr 单独落文件：不能与 stdout 合并，否则 loopx 镜像里的无害 warning
    # 会让合法载荷 JSON.parse 失败（review #73 P0 复审 finding）。
    if ! json="$(read_loopx_json todo.list --format json todo list --goal-id "$goal" --role user 2>"$err_file")"; then
        # 本函数在 $(...) 子 shell 中执行，全局变量传不出去，诊断直接写 stderr（外层继承）。
        echo "[-] 诊断: $(sed $'s/\033\\[[0-9;]*m//g' "$err_file" 2>/dev/null | tr '\n' ' ')" >&2
        return 2
    fi
    [[ -n "$json" ]] || return 2
    node "$WORKFLOW_ROOT/lib/cli.js" gate1-evidence "$sha" <<< "$json"
}

gate1_verify_authorization() {
    # Gate1 强制启用授权配置校验：缺失或非法配置即 fail-closed（P1-1 / ADR-0009）
    auth_require_config
    local feature="$1" sha="$2" mode evidence accepted_by accepted_at risk evidence_rc=0
    mode="$(auth_mode)"
    evidence="$(gate1_user_gate_evidence "$feature" "$sha")" || evidence_rc=$?
    if [[ "$evidence_rc" -eq 2 ]]; then
        echo "[-] [FAIL-CLOSED] 读取 user_gate 授权记录失败（LoopX todo list 载荷不可用或 schema_version 漂移），见上方诊断。" >&2
        exit 1
    fi
    if [[ -z "$evidence" ]]; then
        echo "[-] [FAIL-CLOSED] 缺少当前 SHA 对应的 user_gate approve 授权记录。" >&2
        exit 1
    fi
    accepted_by="$(auth_accepted_by)"
    accepted_at="$(auth_accepted_at)"
    risk="$accepted_by@$accepted_at"
    if ! node "$WORKFLOW_ROOT/lib/cli.js" gate1-verify-auth "$mode" "$sha" "$accepted_by" "$risk" "$evidence"; then
        exit 1
    fi
    echo "[✓] Gate1 授权记录核验通过 ($mode)"
}

contract_sha_for() {
    local feature="$1" f="$PROJECT_ROOT/specs/features/$feature/04-contract.md"
    [[ -f "$f" ]] || f="$PROJECT_ROOT/specs/archive/$feature/04-contract.md"
    [[ -f "$f" ]] || return 1
    sha256_file "$f"
}

pr_is_draft() {
    local pr_id="$1" out
    out="$(gh pr view "$pr_id" --json isDraft --jq '.isDraft' 2>/dev/null || true)"
    [[ "$out" == "true" ]]
}

github_repo() {
    gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || true
}

# Mode B：当前 head 上必须有 Agent 的 review 记录（ADR-0012 决策 2②）
# 兼容两条现有发布通道：formal review COMMENT（gh api pulls/reviews）或 review issue comment（loopx-flow review 的 upsert 标记）
agent_comment_ok() {
    local pr_id="$1" head_oid="$2" repo reviews comments marker
    repo="$(github_repo)"
    [[ -n "$repo" ]] || return 1
    marker="<!-- loopx-flow:review:${pr_id}@$(printf '%s' "$head_oid" | tr 'A-Z' 'a-z') -->"
    reviews="$(gh api "repos/$repo/pulls/$pr_id/reviews" --paginate 2>/dev/null || true)"
    if node "$WORKFLOW_ROOT/lib/cli.js" agent-comment-reviews "$head_oid" <<< "$reviews"; then
        return 0
    fi
    comments="$(gh api "repos/$repo/issues/$pr_id/comments" --paginate 2>/dev/null || true)"
    node "$WORKFLOW_ROOT/lib/cli.js" agent-comment-body "$marker" <<< "$comments"
}

# Mode B：release-authorization 评论必须绑定当前 head、当前契约 SHA 与 accepted_by（ADR-0012 决策 10）
release_authorization_ok() {
    local pr_id="$1" head_oid="$2" contract_sha="$3" repo comments accepted_by accepted_at risk
    [[ "$(auth_mode)" == "single_owner" ]] || return 1
    accepted_by="$(auth_accepted_by)"
    accepted_at="$(auth_accepted_at)"
    [[ -n "$accepted_by" ]] || return 1
    risk="$accepted_by@$accepted_at"
    repo="$(github_repo)"
    [[ -n "$repo" ]] || return 1
    comments="$(gh api "repos/$repo/issues/$pr_id/comments" --paginate 2>/dev/null || true)"
    # 输出被丢弃：本函数只回 0/1，匹配到的 login 不进入调用方 stdout。
    gate_comment_author "$comments" "<!-- loopx-flow:release-authorization:$pr_id@$head_oid -->" \
        eq "$accepted_by" principal \
        gate=2 mode=single_owner head="$head_oid" contract_sha="$contract_sha" risk_acceptance="$risk" >/dev/null
}

# Mode A：非作者 formal review APPROVED 且 review commit == 当前 head，PR 非 Draft（ADR-0012 决策 2②）
mode_a_review_ok() {
    local pr_id="$1" head_oid="$2" json
    json="$(gh pr view "$pr_id" --json reviews,author,reviewDecision,isDraft --jq '[(.author.login // ""), (.reviewDecision // ""), ((.isDraft // false) | tostring), (.reviews // [])] | @json' 2>/dev/null || true)"
    [[ -n "$json" ]] || return 1
    node "$WORKFLOW_ROOT/lib/cli.js" mode-a-review-ok "$head_oid" <<< "$json"
}

# independent 模式的 ADR 接受主体：绑定当前 head 的非作者 APPROVED formal review 的 GitHub 登录名。
# Mode A 的 Approve 只授权「合入这个 PR」，不自动包含「接受这份 ADR」，但 ADR 接受必须由
# 一个能对 head 负责的外部主体发布，因此取同一条 review 的 approver，而不是任意评论者。
mode_a_approver_login() {
    local pr_id="$1" head_oid="$2" json
    json="$(gh pr view "$pr_id" --json reviews,author,reviewDecision,isDraft --jq '[(.author.login // ""), (.reviewDecision // ""), ((.isDraft // false) | tostring), (.reviews // [])] | @json' 2>/dev/null || true)"
    [[ -n "$json" ]] || return 1
    node "$WORKFLOW_ROOT/lib/cli.js" mode-a-approver "$head_oid" <<< "$json"
}

# readiness JSON 提取（容忍前后日志噪声）
readiness_json_field() {
    local raw="$1"
    node "$WORKFLOW_ROOT/lib/cli.js" readiness-json "$raw"
}

# Mode A readiness：以 JSON ready 字段为准（ADR-0012 决策 2③）
mode_a_readiness_ok() {
    local pr_id="$1" head_oid="$2" goal_id="${3:-}" out parsed
    local -a goal_flag=()
    [[ -n "$goal_id" ]] && goal_flag=(--goal-id "$goal_id")
    out="$(run_loopx pr-review ${goal_flag[@]+"${goal_flag[@]}"} --check-merge-readiness "$pr_id@$head_oid" --format json 2>&1 || true)"
    parsed="$(readiness_json_field "$out")" || return 1
    node "$WORKFLOW_ROOT/lib/cli.js" mode-a-readiness "$parsed"
}

# Mode B readiness：blocking_reasons 三档判定（ADR-0012 决策 2③ 允许/忽略列表）
mode_b_readiness_ok() {
    local pr_id="$1" head_oid="$2" goal_id="${3:-}" out parsed
    local -a goal_flag=()
    [[ -n "$goal_id" ]] && goal_flag=(--goal-id "$goal_id")
    out="$(run_loopx pr-review ${goal_flag[@]+"${goal_flag[@]}"} --check-merge-readiness "$pr_id@$head_oid" --format json 2>&1 || true)"
    parsed="$(readiness_json_field "$out")" || return 1
    node "$WORKFLOW_ROOT/lib/cli.js" mode-b-readiness "$parsed"
}

# CI/分支保护是 Gate2 前置；缺失时 merge fail-closed（ADR-0012 决策 5）
branch_protection_ok() {
    local mode="$1" branch="${2:-main}" script="$WORKFLOW_ROOT/scripts/setup-branch-protection.sh" out
    if [[ ! -f "$script" ]]; then
        echo "[-] [FAIL-CLOSED] 缺少分支保护检查脚本: $script" >&2
        return 1
    fi
    if out="$(bash "$script" --check --mode "$mode" --branch "$branch" 2>&1)"; then
        return 0
    fi
    echo "[-] [FAIL-CLOSED] 分支保护未满足 authorization_mode=$mode (branch=$branch): ${out:-<no output>}" >&2
    echo "🛠️ 修复指令: bash scripts/setup-branch-protection.sh --apply --branch $branch" >&2
    return 1
}

# 决策文件状态解析：唯一口径（ADR-0025）。`cmd_approve` 与 `cmd_gate` 共用，禁止再写第二套正则。
# 本仓真实出现过三种载体：YAML frontmatter `status:`、`- **Status**:`、`- **方案状态**：`；
# ADR 通用写法 `- **状态**：` / `- **决策状态**：` 同样被胶囊沿用，漏掉即 fail-open（#109 复审）。
decisions_status_lines() {
    # 行首允许 Markdown 引用块前缀 `>`（否决常被写成 `> **方案状态**：已否决`）；
    # 表格等仍未列举的载体不在此匹配，由 decisions_is_vetoed 的「零状态行」分支 fail-closed 兜住
    # （#109 复审 P2：窄口径不得变成否决的静默 fail-open）。
    grep -i -E '^[[:space:]]*(>[[:space:]]*)*(status[[:space:]]*:|([-*][[:space:]]*)?\*\*(Status|方案状态|状态|决策状态)\*\*[[:space:]]*[:：])' "$1" 2>/dev/null || true
}

# 否决/未知状态：状态值必须落在白名单内，任何一行不在白名单即阻断。
# 黑名单会漏掉中文载体（`已否决`/`挂起`/`驳回`）与未知状态，白名单天然 Fail-Closed（#109 复审）。
# 英文状态必须是完整词：`APPROVED FOR REVIEW` / `APPROVED PENDING` 之类的保留语不得被前缀
# 放行（否则落款会把「有保留的批准」升级成 APPROVED BY HUMAN，#109 复审）。允许 `APPROVED`
# 后接 `(by human)` 与括注（操作者/时间）。
DECISIONS_STATUS_WHITELIST_RE='^((proposed|draft)([[:space:]]*[（(].*)?$|approved([[:space:]]+by([[:space:]]+human)?)?[[:space:]]*([（(].*)?$|(待评审|草案|提议|已批准|进行中)[[:space:]]*$)'
# 状态值归一化：载体解析、白名单判定、批准判定共用这一份切分与去装饰逻辑。
# 每行输出一个「值」（已去首尾空白/反引号/加粗、剥掉内嵌 `Status:` 标签、转小写）。
decisions_status_values() {
    local line value head_half head_full
    while IFS= read -r line; do
        [[ -z "${line//[[:space:]]/}" ]] && continue
        # 按「最先出现的冒号」切分（半角/全角都算）：值本身可能含全角冒号
        # （`APPROVED（人工复核：通过）`），若整行含全角冒号就一律按全角切，会把值从内部
        # 切断成残值、落不到白名单而被误判为否决（#109 复审 minor）。
        head_half="${line%%:*}"
        head_full="${line%%：*}"
        if [[ "$line" != *:* ]]; then
            value="${line#*：}"
        elif [[ "$line" != *：* ]]; then
            value="${line#*:}"
        elif (( ${#head_half} <= ${#head_full} )); then
            value="${line#*:}"
        else
            value="${line#*：}"
        fi
        # 值可能带反引号/加粗符号，旧胶囊甚至会写 `方案状态：\`Status: APPROVED BY HUMAN\``；
        # 去掉装饰与内嵌标签后再做判定（硬熔断胶囊 hard-guard 即此形态）。
        printf '%s\n' "$(printf '%s' "$value" \
            | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/[`*"]//g' \
                  -e 's/^[Ss][Tt][Aa][Tt][Uu][Ss][[:space:]]*:[[:space:]]*//' \
                  -e 's/（/(/g' -e 's/）/)/g' \
            | tr '[:upper:]' '[:lower:]')"
    done < <(decisions_status_lines "$1")
}

# 未列举但形如「状态声明」的行（表格 `| 状态 | REJECTED |`、`### 状态：`、`+ **Status**:` 等）。
# 解析到的状态行是它的子集；只要多出一行未解析的状态样式，就不能证明「未否决」（#109 复审 P1：
# 已识别 PROPOSED 与未识别 REJECTED 并存的混合载体）。
DECISIONS_STATUS_LIKE_RE='^[[:space:]>|#*+~-]*\*{0,2}(状态|status)\*{0,2}[[:space:]]*[:：|]'
decisions_is_vetoed() {
    local value line_count=0 like_count=0
    # 零个可识别状态行时：若文件仍含「状态/status」字样，说明状态写在未列举载体里（如表格
    # `| 状态 | REJECTED |`），无法证明未否决 → Fail-Closed（#109 复审 P2）。
    # 完全不含状态字样（如只在 frontmatter 写 title 的旧胶囊）保持原行为，不凭空阻断。
    line_count="$(decisions_status_lines "$1" | grep -c . || true)"
    like_count="$(grep -i -E "$DECISIONS_STATUS_LIKE_RE" "$1" 2>/dev/null | grep -c . || true)"
    if [[ "${like_count:-0}" -gt "${line_count:-0}" ]]; then
        # 混合载体：可识别行之外还有未解析的状态样式行（如表格里的 REJECTED），否决优先。
        return 0
    fi
    if [[ "${line_count:-0}" -eq 0 ]]; then
        if grep -q -i -E '状态|status' "$1" 2>/dev/null; then
            return 0
        fi
        return 1
    fi
    while IFS= read -r value; do
        grep -q -E "$DECISIONS_STATUS_WHITELIST_RE" <<< "$value" || return 0
        # proposed/draft 的括注同样可能写否决：`PROPOSED (rejected)` / `DRAFT (已否决)`
        # 若只看前缀就会被当成「未否决」，approve 会覆盖人类否决（#109 复审）。
        if [[ "$value" =~ ^(proposed|draft)[[:space:]]*\((.*)\)$ ]]; then
            if grep -q -E "$DECISIONS_EXPLICIT_VETO_RE" <<< "${BASH_REMATCH[2]}"; then
                return 0
            fi
        fi
    done < <(decisions_status_values "$1")
    return 1
}

# 已批准：对「值」做完整匹配，而不是对整行 grep APPROVED 子串（#109 复审 P0）。
# 整行子串匹配会把 `PROPOSED (previously APPROVED)` / `APPROVED (superseded)` 判成批准——
# 值必须以 approved( by human)? 开头，括注里不允许出现「未生效」语义。
# 全角括号已在 decisions_status_values 里归一成半角（BSD grep 的括号表达式不按字符匹配全角）。
DECISIONS_APPROVED_VALUE_RE='^approved([[:space:]]+by([[:space:]]+human)?)?[[:space:]]*(\([^)]*\))?[[:space:]]*$'
# 本命令自己写的落款形态：`(operator@timestamp)`。操作者/时间可能包含任意词（如 legal@…），
# 必须先认出这一形态，不能再拿保留语去误杀（#109 复审）。
DECISIONS_STAMP_NOTE_RE='^\([^()[:space:]]+@[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2}:[0-9]{2}\)$'
# 非落款形态的括注才做保留/失效语义检查：`APPROVED (pending legal)`、`APPROVED (superseded)` 不放行。
DECISIONS_APPROVED_NEGATION_RE='(pending|superseded|supersede|legal|reject|denied|deferred|hold|draft|proposed|needs|revision|否决|驳回|挂起|撤回|撤销|过期|未生效|待)'
# 否决 ≠ 尚未批准：脚手架默认写 `DRAFT (Pending Human Approval)`，把 pending/待/needs
# 当否决会让每个新胶囊在 approve 第一步就被拒（#109 复审第 12 轮 P1）。
DECISIONS_EXPLICIT_VETO_RE='(reject|denied|deferred|supersed|否决|驳回|挂起|撤回|撤销|过期|未生效)'
decisions_is_approved() {
    local value note seen=0
    while IFS= read -r value; do
        seen=1
        # 任何一个状态值不是批准，整体就不是批准：同一文件 `APPROVED` + `PROPOSED`
        # 并存时，只要有一个 approved 就 PASS 是错的（#109 复审：所有状态必须一致）。
        grep -q -E "$DECISIONS_APPROVED_VALUE_RE" <<< "$value" || return 1
        if [[ "$value" == *"("*")"* ]]; then
            note="${value#*(}"
            note="${note%)*}"
            if ! printf '(%s)' "$note" | grep -q -E "$DECISIONS_STAMP_NOTE_RE"; then
                if grep -q -E "$DECISIONS_APPROVED_NEGATION_RE" <<< "$note"; then
                    return 1
                fi
            fi
        fi
    done < <(decisions_status_values "$1")
    [[ "$seen" -eq 1 ]]
}

# 「可审阅」= 除标题/分隔线外至少有一行正文；0 字节或只有标题的文件不得进入 Gate1 批准。
decisions_has_content() {
    # frontmatter 是元数据，不是「正文」：只有 `---` 块（如只写 status/title）而正文为空的
    # 决策文件仍不得进入 Gate1 批准（#109 复审）。
    awk '
        NR==1 && $0 ~ /^---[[:space:]\r]*$/ { fm=1; next }
        fm==1 { if ($0 ~ /^---[[:space:]\r]*$/) fm=0; next }
        $0 !~ /^[[:space:]]*#/ && $0 !~ /^[[:space:]]*(---|===)[[:space:]]*$/ && NF { found=1; exit 0 }
        END { if (!found) exit 1 }
    ' "$1" 2>/dev/null
}

# ADR-0012 决策 8：可选 goal-acceptance 校验
# 配置路径：loopx-workflow.config.json → merge_goal_acceptance.enabled (默认 false)
# CLI 覆盖：--goal-acceptance / --no-goal-acceptance
merge_goal_acceptance_enabled_from_config() {
    local cfg
    cfg="$(auth_config_path)"
    [[ -f "$cfg" ]] || { printf 'false'; return 0; }
    node "$WORKFLOW_ROOT/lib/cli.js" goal-acceptance-enabled "$cfg" 2>/dev/null || printf 'false'
}

# merge 中可选 goal-acceptance 校验（复用 W4 三层探针与 W1 noise-tolerant JSON 解析）
# - 未启用：直接通过（调用点保持默认关闭路径不变）
# - 启用：调用 loopx goal-acceptance verify --goal-id <gid> --execute --format json
#   `--execute` 是「真的执行验收」的唯一开关：2.3.0 无此 flag 时只返回 planned
#   （executed:false）且 ok:true（acceptance.py:573-576），不执行就放行即 fail-open。
#   JSON 解析复用 readiness_json_field（容忍前置噪声，ADR-0012/W1）；
#   载荷契约由 lib/capability-probe.js 的 goal-acceptance.verify 消费方校验（真实字段，
#   不用 schema_version——2.3.0 的 public_goal_acceptance 不输出该字段）。
# - 只有 `executed===true && checks_passed===true && acceptance_ready!==false` 才放行；
#   失败统一输出 blocking_reasons，并区分 acceptance_failed / contract_unrecognized /
#   cli_error / schema_drift，便于定位是验收未过、契约漂移还是 CLI 故障。
merge_goal_acceptance_verify() {
    local goal_id="$1" out parsed="" rc=0
    # 统一 JSON 读取入口：read_loopx_json 在 rc=0 时执行消费方载荷契约校验；
    # rc!=0 时原样返回 payload（graceful），交给下方分类器区分「验收未过」与「CLI 故障」。
    out="$(read_loopx_json goal-acceptance.verify goal-acceptance verify --goal-id "$goal_id" --execute --format json 2>&1)" || rc=$?
    # 容忍前置噪声提取 JSON（复用 W1 加固的 readiness_json_field）；纯文本 CLI 错误无载荷。
    parsed="$(readiness_json_field "$out" 2>/dev/null)" || parsed=""
    node "$WORKFLOW_ROOT/lib/cli.js" goal-acceptance-verify "$rc" "$parsed" "$out" || return 1
    echo -e "    ${GREEN}[✓] goal-acceptance 校验通过（--execute 已执行，checks_passed=true）: Goal $goal_id${NC}"
    return 0
}


review_governance_lib() { node "$WORKFLOW_ROOT/lib/review-governance.js" "$@"; }

review_max_rounds() {
    local cfg raw
    cfg="$(auth_config_path)"
    raw="$(node "$WORKFLOW_ROOT/lib/cli.js" review-max-rounds "$cfg" 2>/dev/null || true)"
    [[ "$raw" =~ ^[1-5]$ ]] && { printf '%s\n' "$raw"; return 0; }
    printf '3\n'
}

pr_files_text() { gh pr view "$1" --json files --jq '.files[].path' 2>/dev/null || true; }
pr_comments_bodies_json() {
    local raw
    raw="$(gh pr view "$1" --json comments --jq '[.comments[].body]' 2>/dev/null || true)"
    if [[ "$raw" =~ ^[[:space:]]*\[ ]]; then
        printf '%s\n' "$raw"
    else
        printf '[]\n'
    fi
}

pr_is_docs_only() {
    local pr="$1" files
    files="$(pr_files_text "$pr")"
    [[ -n "$files" ]] || return 1
    # 用文本匹配解析，避免在只桩 node 的测试环境把空输出误判为 true。
    printf '%s\n' "$files" | review_governance_lib classify --files - | grep -q '"docsOnly":true'
}

pr_has_marker() {
    local pr="$1" marker="$2"
    pr_comments_bodies_json "$pr" | review_governance_lib has-marker --comments - --marker "$marker" >/dev/null 2>&1
}

# 标记评论的作者必须是 PR 作者或 accepted_by；单纯正文子串匹配可被任何评论者伪造（ADR-0026 复审）。
pr_marker_author_ok() {
    local pr="$1" marker="$2" allowed="$3"
    gh pr view "$pr" --json comments,author --jq '.' 2>/dev/null | node "$WORKFLOW_ROOT/lib/cli.js" pr-marker-author-ok "$marker" "$allowed"
}

pr_review_rounds() {
    local pr="$1" raw n
    if ! raw="$(pr_comments_bodies_json "$pr")"; then
        printf 'ERR\n'
        return 1
    fi
    n="$(printf '%s\n' "$raw" \
        | awk '/^[ \t]*(```|~~~)/{in_fence=!in_fence; next} !in_fence{print}' \
        | grep -o "loopx-flow:review:${pr}@[0-9a-fA-F]\\{7,40\\}" \
        | sed 's/.*@//' | tr 'A-F' 'a-f' | sort -u | wc -l | tr -d ' ')"
    if [[ "$n" =~ ^[0-9]+$ ]]; then
        printf '%s\n' "$n"
    else
        printf 'ERR\n'
        return 1
    fi
}

pr_latest_verdict() {
    local pr="$1" head="$2"
    pr_comments_bodies_json "$pr" \
        | review_governance_lib latest-verdict --comments - --pr "$pr" --head "$head" \
        | sed -n 's/.*"verdict":"\([^"]*\)".*/\1/p' | head -1 || printf '\n'
}

pr_adr_accepted_paths() {
    local pr="$1" head="$2"
    pr_comments_bodies_json "$pr" \
        | review_governance_lib adr-accepted --comments - --head "$head" \
        | sed -n 's/.*"paths":\[\([^]]*\)\].*/\1/p' | tr -d '"' | head -1 || printf '\n'
}

# Mode B 的审查证据门（取代裸 agent_comment_ok）：
# - 纯文档 PR：当前 head 的 docs-static 标记即可；
# - 代码 PR：review / review-summary 标记；
# - 复审 >=2 轮时，当前 head 还必须是 APPROVE 或已有 summary（ADR-0026 决策 4）。
review_gate_ok() {
    local pr="$1" head="$2" rounds verdict accepted docs_marker summary_marker review_marker
    accepted="$(auth_accepted_by)"
    [[ -n "$accepted" ]] || return 1
    docs_marker="<!-- loopx-flow:docs-static:${pr}@${head} -->"
    summary_marker="<!-- loopx-flow:review-summary:${pr}@${head} -->"
    review_marker="<!-- loopx-flow:review:${pr}@${head} -->"
    if pr_is_docs_only "$pr" && pr_has_marker "$pr" "$docs_marker"; then
        pr_marker_author_ok "$pr" "$docs_marker" "$accepted"
        return $?
    fi
    if pr_has_marker "$pr" "$summary_marker"; then
        pr_marker_author_ok "$pr" "$summary_marker" "$accepted"
        return $?
    fi
    # 复用既有两条发布通道（formal review COMMENTED 或 review issue comment 标记）
    agent_comment_ok "$pr" "$head" || return 1
    if pr_has_marker "$pr" "$review_marker"; then
        pr_marker_author_ok "$pr" "$review_marker" "$accepted" || return 1
    fi
    rounds="$(pr_review_rounds "$pr")"
    if [[ ! "$rounds" =~ ^[0-9]+$ ]]; then
        return 1
    fi
    (( rounds < 2 )) && return 0
    verdict="$(pr_latest_verdict "$pr" "$head")"
    [[ "$verdict" == "APPROVE" ]]
}

# review 的本地参数校验（唯一实现，review #73 P0）：
# 只判定不依赖外部 CLI 的非法输入（缺 PR 号；--model / --reasoning-effort / --agent-bin
# 的缺失值、空值、换行/空白/控制字符与非法 reasoning-effort 枚举）。
# dispatch 能力门之前调用一次（只校验），cmd_review 在能力门之后调用一次并填充
# REVIEW_PASS_ARGS 透传给审查管线；两处共用同一判据与文案，避免口径漂移。
# 返回值刻意全部写成 `return 1` 而非 `exit 1`：能力门之前的调用点自行决定退出。

issue_impact_from_body() {
    node "$WORKFLOW_ROOT/lib/cli.js" issue-impact-from-body
}

gate_evidence_path() {
    local feature="$1" goal_id="$2" state_dir="$PROJECT_ROOT/.loopx/state" scope # loopx-allow: run-state dir under the project, ignored by git
    scope="${feature:-$goal_id}"
    if [[ -n "$scope" ]]; then
        local scoped="$state_dir/gate-results-${scope//[^A-Za-z0-9._-]/_}.json"
        if [[ -f "$scoped" ]]; then printf '%s' "$scoped"; return 0; fi
    fi
    printf '%s' "$state_dir/gate-results.json"
}

pr_impact_marker_json() { pr_marker_read "$1" impact "${2:-}"; }

pr_meta_marker_json() { pr_marker_read "$1" meta; }

pr_impact_level() {
    local marker
    marker="$(pr_impact_marker_json "$1" "$2")" || return 2
    [[ -n "$marker" ]] || return 0
    node "$WORKFLOW_ROOT/lib/cli.js" json-get-arg level "$marker" | tr '[:lower:]' '[:upper:]'
}

# Issue 修复（R1/R2）在合入前必须能核验到该 Goal 的 LoopX 严格收据（ADR-0023）：
# check 的自校验发生在过去，合入时只有重新 verify 才能证明收据存在且与当前 scope 对齐。
merge_require_issue_receipt() {
    local goal_id="$1" base_ref="" json ok
    [[ -n "$goal_id" ]] || {
        echo -e "${RED}[-] [FAIL-CLOSED] R1/R2 交付必须绑定 Goal：请显式传 --goal-id <gid>。${NC}" >&2
        return 1
    }
    command -v loopx >/dev/null 2>&1 || {
        echo -e "${RED}[-] [FAIL-CLOSED] 未检测到 loopx CLI，无法核验 ${goal_id} 的 change-quality 严格收据。${NC}" >&2
        return 1
    }
    base_ref="$(resolve_change_quality_base_ref 2>/dev/null || true)"
    if [[ -n "$base_ref" ]]; then
        json="$(read_loopx_json change-quality.verify change-quality verify --goal-id "$goal_id" --repo-path "$PROJECT_ROOT" --base-ref "$base_ref" --format json 2>/dev/null || echo '{}')"
    else
        json="$(read_loopx_json change-quality.verify change-quality verify --goal-id "$goal_id" --repo-path "$PROJECT_ROOT" --format json 2>/dev/null || echo '{}')"
    fi
    ok="$(node "$WORKFLOW_ROOT/lib/cli.js" json-ok <<< "$json")"
    if [[ "$ok" != "true" ]]; then
        echo -e "${RED}[-] [FAIL-CLOSED] 未核验到 ${goal_id} 的 LoopX change-quality 严格收据 (ok=false)：R1/R2 必须先在当前 head 跑 loopx-flow check --goal-id ${goal_id}。${NC}" >&2
        return 1
    fi
    echo -e "    ${GREEN}[✓] ${goal_id} 的 change-quality 严格收据已核验${NC}"
}

# Issue 修复 PR 的影响分级检查（ADR-0023）：分支 fix/issue-<id> 或 PR body 带
# loopx-impact 标记即生效（改分支名不能绕过）。R0 免 Goal/Receipt，但出现任何代码
# 文件即取消豁免；R1 必须有随 PR 变更的复现测试；R2 额外要求 rollback，
# contract_impact=changed 时要求 ADR 在 PR head 上为 Accepted 且有 Owner 授权评论。

build_impact_marker_json() {
    node "$WORKFLOW_ROOT/lib/cli.js" build-impact-marker-json "$1" "$2" "$3" "$4" "$5" "$6" "$7" "$8"
}

release_adr_accept_lines() {
    local pr_id="$1" marker files
    marker="$(pr_impact_marker_json "$pr_id" "")" || return 2
    [[ -n "$marker" ]] || return 0
    files="$(pr_changed_files "$pr_id")" || return 2
    [[ -n "$files" ]] || return 2
    printf '%s' "$files" | node "$WORKFLOW_ROOT/lib/cli.js" release-adr-accept-lines "$marker"
}


write_archive_state_snapshot() {
    local feature="$1" goal_id="$2" archive_dir="$3"
    local reg_file="$LOOPX_REGISTRY_PATH"
    local snapshot_at
    snapshot_at="$(git -C "$PROJECT_ROOT" log -1 --format=%cI -- "specs/features/$feature" 2>/dev/null || true)"
    if [[ -z "$snapshot_at" ]]; then
        snapshot_at="$(git -C "$PROJECT_ROOT" log -1 --format=%cI -- "specs/archive/$feature" 2>/dev/null || true)"
    fi
    [[ -n "$snapshot_at" ]] || snapshot_at="1970-01-01T00:00:00Z"
    node "$WORKFLOW_ROOT/lib/cli.js" write-archive-snapshot "$PROJECT_ROOT" "$feature" "$goal_id" "$archive_dir" "$reg_file" "$snapshot_at"
}


issue_goal_registered() {
    local gid="$1" project_arg="${2:-}"
    node "$WORKFLOW_ROOT/lib/cli.js" issue-goal-registered "$gid" "$LOOPX_REGISTRY_PATH" "$(wf_codex_home)" "$project_arg"
}

issue_ensure_goal() {
    local gid="$1" title="$2" project_root="${3:-$PROJECT_ROOT}"
    require_goal_project_root || return 1
    if issue_goal_registered "$gid" "$project_root"; then
        echo -e "    ${YELLOW}[i] Goal ${gid} 已登记，跳过 bootstrap${NC}"
    else
        echo -e "${BLUE}==> 初始化每 Issue Goal: ${gid}${NC}"
        local state_file
        state_file=".loopx/goals/${gid}/ACTIVE_GOAL_STATE.md" # loopx-allow: repo-relative path passed to --project <project_root>
        if ! run_loopx_bootstrap bootstrap \
            --project "$project_root" \
            --goal-id "$gid" \
            --display-name "Issue fix: ${title:-$gid}" \
            --state-file "$state_file"; then
            echo -e "${RED}[-] [FAIL-CLOSED] Goal bootstrap 失败: ${gid}${NC}" >&2
            return 1
        fi
        wf_bind_registry_path
    fi
    if ! run_loopx configure-goal \
        --goal-id "$gid" \
        --change-quality-enabled \
        --change-quality-strict-receipt \
        --execute >/dev/null; then
        echo -e "${RED}[-] [FAIL-CLOSED] configure-goal 失败: ${gid}（无法启用 change-quality 严格收据）${NC}" >&2
        return 1
    fi
    echo -e "    ${GREEN}[✓] Goal ${gid} 已启用 change-quality 严格收据${NC}"
}

capability_status_of() {
    local capability_id="$1" matrix_json="$2"
    node "$WORKFLOW_ROOT/lib/cli.js" capability-status "$matrix_json" "$capability_id"
}


print_register_agent_repair() {
    local goal_id="$1"
    local agent_id="$2"
    local goal_q agent_q
    printf -v goal_q '%q' "$goal_id"
    if [[ "$agent_id" == "<registered-agent-id>" ]]; then
        agent_q="$agent_id"
    else
        printf -v agent_q '%q' "$agent_id"
    fi
    echo -e "${YELLOW}    修复: loopx ${REGISTRY_FLAG} --format json register-agent --goal-id ${goal_q} --agent-id ${agent_q} --execute${NC}" >&2
}

# 读完 agent-directory 的全部分页后再判定 owner。首页最多 24 行，诊断行会占满首页。
# 成功时向 stdout 打印已注册 agent id。失败时打印修复指令并返回 1，不申领租约。

resolve_goal_id() {
    local explicit_goal="${1:-}"
    if [[ -n "$explicit_goal" ]]; then
        echo "$explicit_goal"
        return 0
    fi
    local branch _bf=""
    branch="$(git rev-parse --abbrev-ref HEAD 2>/dev/null || echo '')"
    if _bf="$(wf_feature_from_branch "$branch")"; then
        echo "${_bf}-goal"
        return 0
    fi
    return 1
}

