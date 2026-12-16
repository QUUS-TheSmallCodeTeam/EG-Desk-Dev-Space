#!/bin/bash
# EG-DESK Project References Setup
# Clones/pulls references from GitHub based on project-refs.txt and ~/.claude/eg-library.tsv.
# Generates references/manifest.tsv for WM/LLM consumption.
#
# project-refs.txt format:
#   Flat:    name
#   Grouped: group-name/
#              name1
#              name2

set -euo pipefail

SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
REF_DIR="$SCRIPT_DIR/references"
REGISTRY="$HOME/.claude/eg-library.tsv"
PROJECT_REFS_FILE="$REF_DIR/project-refs.txt"
MANIFEST="$REF_DIR/manifest.tsv"
NOTES_DIR="$HOME/.claude/reference-notes"
CLAUDE_DIR="$HOME/.claude"
MAX_CLONE_SIZE_KB=512000  # 500MB in KB
TEMP_FILES=()

cleanup_temp_files() {
    local f
    for f in "${TEMP_FILES[@]+"${TEMP_FILES[@]}"}"; do
        if [ -n "$f" ] && [ -e "$f" ]; then
            rm -f -- "$f"
        fi
    done
}
trap cleanup_temp_files EXIT INT TERM

LAST_TEMP_FILE=""

make_temp_file() {
    local dir="${1:-}"
    local mode="${2:-600}"
    if [ -n "$dir" ] && [ -d "$dir" ] && [ ! -L "$dir" ]; then
        LAST_TEMP_FILE="$(mktemp "$dir/.setup-tmp.XXXXXX")"
    else
        LAST_TEMP_FILE="$(mktemp)"
    fi
    chmod "$mode" "$LAST_TEMP_FILE"
    TEMP_FILES+=("$LAST_TEMP_FILE")
}

trim_ws() {
    local s="$1"
    s="${s%$'\r'}"
    s="${s#"${s%%[![:space:]]*}"}"
    s="${s%"${s##*[![:space:]]}"}"
    printf '%s' "$s"
}

validate_ref_name() {
    local name="$1"
    if [ -z "$name" ] || [ "$name" = "." ] || [ "$name" = ".." ]; then
        return 1
    fi
    if [[ ! "$name" =~ ^[A-Za-z0-9._][A-Za-z0-9._-]*$ ]]; then
        return 1
    fi
    return 0
}

validate_rel_path() {
    local rel="$1"
    if [ -z "$rel" ] || [[ "$rel" == /* ]] || [[ "$rel" == */ ]] || [[ "$rel" == *"//"* ]]; then
        return 1
    fi
    local rest="$rel" seg
    while [ -n "$rest" ]; do
        seg="${rest%%/*}"
        validate_ref_name "$seg" || return 1
        if [ "$seg" = "$rest" ]; then
            break
        fi
        rest="${rest#*/}"
    done
    return 0
}

validate_url() {
    local url="$1"
    if [ -z "$url" ]; then
        return 1
    fi
    case "$url" in
        -*|ext::*|fd::*)
            return 1 ;;
    esac
    if [[ "$url" == *$'\t'* || "$url" == *$'\n'* || "$url" == *$'\r'* || "$url" == *[[:space:]]* ]]; then
        return 1
    fi
    if [[ ! "$url" =~ ^(https?://|ssh://|git@[A-Za-z0-9._-]+:)[[:graph:]]+$ ]]; then
        return 1
    fi
    return 0
}

validate_tsv_field() {
    local val="$1"
    if [[ "$val" == *$'\t'* || "$val" == *$'\n'* || "$val" == *$'\r'* || "$val" == *$'\x1f'* ]]; then
        return 1
    fi
    return 0
}

assert_not_symlink() {
    local target="$1"
    if [ -L "$target" ]; then
        echo "   ❌ Refusing to write through symlink: $target" >&2
        exit 1
    fi
}

assert_safe_ref_subpath() {
    local rel="$1"
    validate_rel_path "$rel" || {
        echo "   ❌ Refusing unsafe reference path: $rel" >&2
        return 1
    }
    if [ -L "$REF_DIR" ]; then
        echo "   ❌ Refusing symlinked references directory: $REF_DIR" >&2
        return 1
    fi
    local cur="$REF_DIR" rest="$rel" seg
    while [ -n "$rest" ]; do
        seg="${rest%%/*}"
        cur="$cur/$seg"
        if [ -L "$cur" ]; then
            echo "   ❌ Refusing symlink inside references path: $cur" >&2
            return 1
        fi
        if [ "$seg" = "$rest" ]; then
            break
        fi
        rest="${rest#*/}"
    done
    return 0
}

safe_git() {
    git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.file.allow=never "$@"
}

parse_tsv_line() {
    local rest="$1"
    rest="${rest%$'\r'}"
    TSV_URL="${rest%%$'\t'*}"
    if [ "$TSV_URL" = "$rest" ]; then
        TSV_NAME=""; TSV_TYPE=""; TSV_TAGS=""; TSV_DESC=""
        return 1
    fi
    rest="${rest#*$'\t'}"
    TSV_NAME="${rest%%$'\t'*}"
    if [ "$TSV_NAME" = "$rest" ]; then
        TSV_TYPE=""; TSV_TAGS=""; TSV_DESC=""
        return 0
    fi
    rest="${rest#*$'\t'}"
    TSV_TYPE="${rest%%$'\t'*}"
    if [ "$TSV_TYPE" = "$rest" ]; then
        TSV_TAGS=""; TSV_DESC=""
        return 0
    fi
    rest="${rest#*$'\t'}"
    TSV_TAGS="${rest%%$'\t'*}"
    if [ "$TSV_TAGS" = "$rest" ]; then
        TSV_DESC=""
        return 0
    fi
    TSV_DESC="${rest#*$'\t'}"
    return 0
}

# ─── Repo Size Check ───
# Returns 0 (ok to clone) or 1 (too large). Uses GitHub API.

check_repo_size() {
    local url="$1"
    local name="$2"
    # Extract owner/repo from URL (https://github.com/owner/repo.git)
    local owner_repo="${url#https://github.com/}"
    if [ "$owner_repo" = "$url" ]; then return 0; fi
    owner_repo="${owner_repo%/}"
    owner_repo="${owner_repo%.git}"
    if [[ ! "$owner_repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
        return 0
    fi

    local size_kb=""
    size_kb="$(curl -sf --connect-timeout 5 --max-time 10 -- "https://api.github.com/repos/$owner_repo" 2>/dev/null | grep '"size":' | head -1 | sed 's/[^0-9]//g' || true)"
    if [ -z "$size_kb" ]; then return 0; fi  # API fail → allow clone

    if [ "$size_kb" -gt "$MAX_CLONE_SIZE_KB" ] && [ "$FULL_CLONE" = false ]; then
        local size_mb=$((size_kb / 1024))
        echo "   ⚠  $name is ${size_mb}MB (>${MAX_CLONE_SIZE_KB}KB) — skipping (use --full to force)"
        return 1
    fi
    return 0
}

# ─── Registry Lookup ───
# Sets REG_URL, REG_NAME, REG_TYPE, REG_TAGS, REG_DESC and returns 0 when found, 1 otherwise.

lookup_registry() {
    local ref_name="$1"
    REG_URL=""; REG_NAME=""; REG_TYPE=""; REG_TAGS=""; REG_DESC=""
    if [ -L "$CLAUDE_DIR" ] || [ ! -f "$REGISTRY" ] || [ -L "$REGISTRY" ]; then
        return 1
    fi
    local raw_line
    while IFS= read -r raw_line || [ -n "$raw_line" ]; do
        [[ "$raw_line" =~ ^#.*$ ]] && continue
        [ -z "$raw_line" ] && continue
        parse_tsv_line "$raw_line" || continue
        [ -z "$TSV_NAME" ] && continue
        if [ "$TSV_NAME" = "$ref_name" ]; then
            REG_URL="$TSV_URL"
            REG_NAME="$TSV_NAME"
            REG_TYPE="$TSV_TYPE"
            REG_TAGS="$TSV_TAGS"
            REG_DESC="$TSV_DESC"
            return 0
        fi
    done < "$REGISTRY"
    return 1
}

# ─── Read project-refs.txt ───
# Output format: rel_path|registry_name
#   Flat:    "theia|theia"
#   Grouped: "browser-automation/playwright|playwright"

read_project_refs() {
    if [ -L "$REF_DIR" ] || [ ! -f "$PROJECT_REFS_FILE" ] || [ -L "$PROJECT_REFS_FILE" ]; then
        echo "   ❌ $PROJECT_REFS_FILE not found (or is a symlink)" >&2
        exit 1
    fi
    # Group stack — supports up to 3 levels of nesting
    local group_0="" group_1="" group_2=""
    local line stripped indent depth trimmed gname path

    while IFS= read -r line || [ -n "$line" ]; do
        line="${line%$'\r'}"
        [[ "$line" =~ ^[[:space:]]*#.*$ || -z "$line" ]] && continue

        # Count leading spaces → depth (2 spaces per level)
        stripped="${line#"${line%%[! ]*}"}"
        indent=$((${#line} - ${#stripped}))
        depth=$((indent / 2))
        trimmed="$(trim_ws "$stripped")"
        [ -z "$trimmed" ] && continue

        # Group header (ends with /)
        if [[ "$trimmed" =~ /$ ]]; then
            gname="${trimmed%/}"
            if ! validate_ref_name "$gname"; then
                echo "   ⚠  Skipping invalid group name in project-refs.txt: $trimmed" >&2
                continue
            fi
            case $depth in
                0) group_0="$gname"; group_1=""; group_2="" ;;
                1) group_1="$gname"; group_2="" ;;
                2) group_2="$gname" ;;
            esac
            continue
        fi

        if ! validate_ref_name "$trimmed"; then
            echo "   ⚠  Skipping invalid reference name in project-refs.txt: $trimmed" >&2
            continue
        fi

        # Flat ref at depth 0 — reset all groups
        if [ "$depth" -eq 0 ]; then
            group_0=""; group_1=""; group_2=""
            printf '%s|%s\n' "$trimmed" "$trimmed"
            continue
        fi

        # Leaf at depth > 0 — build path from group stack
        path=""
        [ -n "$group_0" ] && [ "$depth" -ge 1 ] && path="${group_0}/"
        [ -n "$group_1" ] && [ "$depth" -ge 2 ] && path="${path}${group_1}/"
        [ -n "$group_2" ] && [ "$depth" -ge 3 ] && path="${path}${group_2}/"
        printf '%s%s|%s\n' "$path" "$trimmed" "$trimmed"
    done < "$PROJECT_REFS_FILE"
}

# ─── Generate manifest.tsv ───

generate_manifest() {
    assert_not_symlink "$REF_DIR"
    assert_not_symlink "$MANIFEST"
    mkdir -p "$REF_DIR"
    make_temp_file "$REF_DIR" 644
    local tmp_manifest="$LAST_TEMP_FILE"
    {
        echo "# Auto-generated by setup.sh — do not edit manually"
        echo "# Source: ~/.claude/eg-library.tsv"
        echo "# Format: name<TAB>path<TAB>type<TAB>tags<TAB>description<TAB>status<TAB>has_note"
    } > "$tmp_manifest"

    local rel_path ref_name status has_note
    while IFS='|' read -r rel_path ref_name; do
        validate_rel_path "$rel_path" || continue
        validate_ref_name "$ref_name" || continue
        lookup_registry "$ref_name" || continue

        # Determine status
        status="not-cloned"
        if [ "$REG_TYPE" = "git" ] && [ -d "$REF_DIR/$rel_path/.git" ] && [ ! -L "$REF_DIR/$rel_path" ]; then
            status="cloned"
        elif [ "$REG_TYPE" = "docs" ] && [ -d "$REF_DIR/$rel_path" ] && [ ! -L "$REF_DIR/$rel_path" ]; then
            status="present"
        fi

        # Check for note
        has_note="no"
        if [ -f "$NOTES_DIR/$ref_name.md" ] && [ ! -L "$NOTES_DIR/$ref_name.md" ]; then
            has_note="yes"
        fi

        printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\n" "$ref_name" "$rel_path" "$REG_TYPE" "$REG_TAGS" "$REG_DESC" "$status" "$has_note" >> "$tmp_manifest"
    done < <(read_project_refs)
    mv -f -- "$tmp_manifest" "$MANIFEST"
}

# ─── Sync ~/.claude registry ───

sync_claude_registry() {
    if [ -d "$CLAUDE_DIR/.git" ] && [ ! -L "$CLAUDE_DIR" ]; then
        echo "   📡 Syncing ~/.claude registry..."
        (cd "$CLAUDE_DIR" && safe_git pull --rebase 2>/dev/null) || echo "   ⚠  ~/.claude git pull failed (offline?)"
    fi
}

push_claude_registry() {
    if [ -d "$CLAUDE_DIR/.git" ] && [ ! -L "$CLAUDE_DIR" ]; then
        (cd "$CLAUDE_DIR" && safe_git add -- eg-library.tsv && \
         safe_git commit -m "registry: $1" 2>/dev/null && \
         safe_git pull --rebase 2>/dev/null && \
         safe_git push 2>/dev/null) || echo "   ⚠  ~/.claude git push failed — changes saved locally"
    fi
}

# ─── Health Check ───

check_health() {
    echo ""
    echo "📋 Reference Health Check"
    echo "========================="

    local healthy=0
    local missing=0
    local rel_path ref_name

    while IFS='|' read -r rel_path ref_name; do
        if ! lookup_registry "$ref_name"; then
            echo "   ⚠  $ref_name — not in registry"
            continue
        fi

        if [ "$REG_TYPE" = "git" ]; then
            if [ -d "$REF_DIR/$rel_path/.git" ] && [ ! -L "$REF_DIR/$rel_path" ]; then
                echo "   ✅ $rel_path (git)"
                healthy=$((healthy + 1))
            elif [ -n "$REG_URL" ] && validate_url "$REG_URL" && ! check_repo_size "$REG_URL" "$ref_name" 2>/dev/null; then
                echo "   📦 $rel_path (registry only, too large)"
                healthy=$((healthy + 1))
            else
                echo "   ⬜ $rel_path (not cloned)"
                missing=$((missing + 1))
            fi
        elif [ "$REG_TYPE" = "docs" ]; then
            if [ -d "$REF_DIR/$rel_path" ] && [ ! -L "$REF_DIR/$rel_path" ]; then
                echo "   📁 $rel_path (docs)"
                healthy=$((healthy + 1))
            else
                echo "   ⬜ $rel_path (docs, missing)"
                missing=$((missing + 1))
            fi
        fi
    done < <(read_project_refs)

    echo ""
    echo "   Healthy: $healthy | Missing: $missing"
}

# ─── Orphan Check ───

check_orphans() {
    assert_not_symlink "$REF_DIR"
    local expected_paths=()
    local rel_path _name
    while IFS='|' read -r rel_path _name; do
        expected_paths+=("$rel_path")
    done < <(read_project_refs)

    # Check all git repos at any depth
    local gitdir repo_dir rel found expected
    while IFS= read -r gitdir; do
        repo_dir="$(dirname "$gitdir")"
        rel="${repo_dir#"$REF_DIR/"}"
        found=false
        for expected in "${expected_paths[@]+"${expected_paths[@]}"}"; do
            [ "$expected" = "$rel" ] && found=true && break
        done
        if [ "$found" = false ]; then
            echo "   ⚠  references/$rel/ is not in project-refs.txt"
            echo "      Remove: rm -rf \"references/$rel\""
            echo "      Keep:   Add to references/project-refs.txt"
        fi
    done < <(find "$REF_DIR" -name ".git" -type d 2>/dev/null)

    # Check top-level non-git dirs that aren't group containers
    local dir dname is_group
    for dir in "$REF_DIR"/*/; do
        [ -d "$dir" ] || continue
        [ -L "${dir%/}" ] && continue
        dname="$(basename "$dir")"
        [ "$dname" = "." ] && continue
        [ -d "$dir/.git" ] && continue  # already checked above

        # Skip if this is a group container (any expected path starts with dname/)
        is_group=false
        for expected in "${expected_paths[@]+"${expected_paths[@]}"}"; do
            [[ "$expected" == "$dname/"* ]] && is_group=true && break
        done
        [ "$is_group" = true ] && continue

        # Not a git repo and not a group — orphan docs folder
        found=false
        for expected in "${expected_paths[@]+"${expected_paths[@]}"}"; do
            [ "$expected" = "$dname" ] && found=true && break
        done
        if [ "$found" = false ]; then
            echo "   ⚠  references/$dname/ is not in project-refs.txt"
            echo "      Remove: rm -rf \"references/$dname\""
        fi
    done
}

# ─── Parse arguments ───

ACTION=""
ADD_NAME=""
ADD_URL=""
ADD_TAGS=""
ADD_DESC=""
EDIT_NAME=""
REMOVE_NAME=""
FULL_CLONE=false

require_arg() {
    local flag="$1"
    local need="$2"
    local have="$3"
    if [ "$have" -lt "$need" ]; then
        echo "❌ Missing required argument for $flag" >&2
        exit 1
    fi
}

while [[ $# -gt 0 ]]; do
    case $1 in
        --full)    FULL_CLONE=true; shift ;;
        --update)  ACTION="update"; shift ;;
        --check)   ACTION="check"; shift ;;
        --add-global)
            require_arg "--add-global" 3 $#
            ACTION="add-global"; ADD_NAME="$2"; ADD_URL="$3"; shift 3
            while [[ $# -gt 0 ]]; do
                case $1 in
                    --tags) require_arg "--tags" 2 $#; ADD_TAGS="$2"; shift 2 ;;
                    --desc) require_arg "--desc" 2 $#; ADD_DESC="$2"; shift 2 ;;
                    *) shift ;;
                esac
            done ;;
        --add)
            require_arg "--add" 3 $#
            ACTION="add"; ADD_NAME="$2"; ADD_URL="$3"; shift 3
            while [[ $# -gt 0 ]]; do
                case $1 in
                    --tags) require_arg "--tags" 2 $#; ADD_TAGS="$2"; shift 2 ;;
                    --desc) require_arg "--desc" 2 $#; ADD_DESC="$2"; shift 2 ;;
                    *) shift ;;
                esac
            done ;;
        --edit)
            require_arg "--edit" 2 $#
            ACTION="edit"; EDIT_NAME="$2"; shift 2
            while [[ $# -gt 0 ]]; do
                case $1 in
                    --tags) require_arg "--tags" 2 $#; ADD_TAGS="$2"; shift 2 ;;
                    --desc) require_arg "--desc" 2 $#; ADD_DESC="$2"; shift 2 ;;
                    *) shift ;;
                esac
            done ;;
        --remove)
            require_arg "--remove" 2 $#
            ACTION="remove"; REMOVE_NAME="$2"; shift 2 ;;
        --help|-h)
            echo "Usage: ./setup.sh [options]"
            echo ""
            echo "Options:"
            echo "  (no args)      Clone/pull references + generate manifest (skip >500MB)"
            echo "  --full         Clone all references regardless of size"
            echo "  --update       Git pull all cloned references"
            echo "  --check        Show reference health status"
            echo "  --add <name> <url> --tags <t> --desc <d>   Add a reference (clone + project + registry)"
            echo "  --add-global <name> <url> --tags <t> --desc <d>   Registry only (no clone, no project)"
            echo "  --edit <name> --tags <t> --desc <d>        Edit registry metadata (global)"
            echo "  --remove <name>   Remove from this project (registry unchanged)"
            echo ""
            echo "project-refs.txt format:"
            echo "  name              Flat reference (clone to references/name/)"
            echo "  group-name/       Group folder header"
            echo "    name1           Group member (clone to references/group-name/name1/)"
            echo "    name2"
            exit 0 ;;
        *) shift ;;
    esac
done

# ─── Actions ───

if [ "$ACTION" = "check" ]; then
    check_health
    check_orphans
    exit 0
fi

if [ "$ACTION" = "update" ]; then
    echo "🔄 Updating references..."
    sync_claude_registry
    while IFS='|' read -r rel_path ref_name; do
        lookup_registry "$ref_name" || continue
        if [ "$REG_TYPE" = "git" ] && assert_safe_ref_subpath "$rel_path" && [ -d "$REF_DIR/$rel_path/.git" ]; then
            echo "   📥 $rel_path..."
            (cd "$REF_DIR/$rel_path" && safe_git pull 2>/dev/null) || echo "   ⚠  $rel_path pull failed"
        fi
    done < <(read_project_refs)
    generate_manifest
    check_health
    exit 0
fi

if [ "$ACTION" = "add-global" ]; then
    if [ -z "$ADD_NAME" ] || [ -z "$ADD_URL" ]; then
        echo "❌ Usage: ./setup.sh --add-global <name> <url> --tags <tags> --desc <description>"
        exit 1
    fi
    validate_ref_name "$ADD_NAME" || { echo "❌ Invalid reference name: $ADD_NAME" >&2; exit 1; }
    validate_url "$ADD_URL" || { echo "❌ Invalid repository URL: $ADD_URL" >&2; exit 1; }
    validate_tsv_field "$ADD_TAGS" || { echo "❌ Invalid characters in --tags" >&2; exit 1; }
    validate_tsv_field "$ADD_DESC" || { echo "❌ Invalid characters in --desc" >&2; exit 1; }
    assert_not_symlink "$CLAUDE_DIR"
    assert_not_symlink "$REGISTRY"
    mkdir -p "$CLAUDE_DIR"
    echo "🌐 Adding $ADD_NAME to global registry only..."

    # Upsert registry
    if ! lookup_registry "$ADD_NAME"; then
        printf "%s\t%s\tgit\t%s\t%s\n" "$ADD_URL" "$ADD_NAME" "$ADD_TAGS" "$ADD_DESC" >> "$REGISTRY"
    else
        echo "   ℹ  $ADD_NAME already in registry"
    fi

    push_claude_registry "add-global $ADD_NAME"
    echo "   ✅ $ADD_NAME added to registry (not cloned, not in this project)"
    exit 0
fi

if [ "$ACTION" = "add" ]; then
    if [ -z "$ADD_NAME" ] || [ -z "$ADD_URL" ]; then
        echo "❌ Usage: ./setup.sh --add <name> <url> --tags <tags> --desc <description>"
        exit 1
    fi
    validate_ref_name "$ADD_NAME" || { echo "❌ Invalid reference name: $ADD_NAME" >&2; exit 1; }
    validate_url "$ADD_URL" || { echo "❌ Invalid repository URL: $ADD_URL" >&2; exit 1; }
    validate_tsv_field "$ADD_TAGS" || { echo "❌ Invalid characters in --tags" >&2; exit 1; }
    validate_tsv_field "$ADD_DESC" || { echo "❌ Invalid characters in --desc" >&2; exit 1; }
    assert_safe_ref_subpath "$ADD_NAME"
    assert_not_symlink "$PROJECT_REFS_FILE"
    assert_not_symlink "$CLAUDE_DIR"
    assert_not_symlink "$REGISTRY"
    echo "➕ Adding $ADD_NAME..."

    # Clone (with size check)
    if [ ! -d "$REF_DIR/$ADD_NAME" ]; then
        if check_repo_size "$ADD_URL" "$ADD_NAME"; then
            mkdir -p "$REF_DIR"
            safe_git clone --depth 1 -- "$ADD_URL" "$REF_DIR/$ADD_NAME" || { echo "❌ Clone failed"; exit 1; }
        fi
    fi

    # Add to project-refs.txt (check both flat and grouped)
    in_project_refs=false
    if [ -f "$PROJECT_REFS_FILE" ]; then
        while IFS='|' read -r _rp rn; do
            if [ "$rn" = "$ADD_NAME" ]; then
                in_project_refs=true
                break
            fi
        done < <(read_project_refs 2>/dev/null)
    fi
    if [ "$in_project_refs" = false ]; then
        printf '%s\n' "$ADD_NAME" >> "$PROJECT_REFS_FILE"
    else
        echo "   ℹ  $ADD_NAME already in project-refs.txt"
    fi

    # Upsert registry
    mkdir -p "$CLAUDE_DIR"
    if ! lookup_registry "$ADD_NAME"; then
        printf "%s\t%s\tgit\t%s\t%s\n" "$ADD_URL" "$ADD_NAME" "$ADD_TAGS" "$ADD_DESC" >> "$REGISTRY"
    fi

    push_claude_registry "add $ADD_NAME"
    generate_manifest
    echo "   ✅ $ADD_NAME added"
    exit 0
fi

if [ "$ACTION" = "edit" ]; then
    if [ -z "$EDIT_NAME" ]; then
        echo "❌ Usage: ./setup.sh --edit <name> --tags <tags> --desc <description>"
        exit 1
    fi
    validate_ref_name "$EDIT_NAME" || { echo "❌ Invalid reference name: $EDIT_NAME" >&2; exit 1; }
    validate_tsv_field "$ADD_TAGS" || { echo "❌ Invalid characters in --tags" >&2; exit 1; }
    validate_tsv_field "$ADD_DESC" || { echo "❌ Invalid characters in --desc" >&2; exit 1; }
    assert_not_symlink "$CLAUDE_DIR"
    assert_not_symlink "$REGISTRY"
    echo "✏️  Editing $EDIT_NAME in global registry..."

    if ! lookup_registry "$EDIT_NAME"; then
        echo "❌ $EDIT_NAME not found in registry"
        exit 1
    fi
    old_url="$REG_URL"
    old_name="$REG_NAME"
    old_type="$REG_TYPE"
    old_tags="$REG_TAGS"
    old_desc="$REG_DESC"
    new_tags="${ADD_TAGS:-$old_tags}"
    new_desc="${ADD_DESC:-$old_desc}"

    # Replace line in registry (match by name column)
    make_temp_file "$(dirname "$REGISTRY")" 600
    tmp_file="$LAST_TEMP_FILE"
    while IFS= read -r raw_line || [ -n "$raw_line" ]; do
        # Pass through comments and blank lines verbatim
        if [[ "$raw_line" =~ ^#.*$ ]] || [ -z "$raw_line" ]; then
            printf '%s\n' "$raw_line" >> "$tmp_file"
            continue
        fi
        if parse_tsv_line "$raw_line" && [ "$TSV_NAME" = "$EDIT_NAME" ]; then
            printf "%s\t%s\t%s\t%s\t%s\n" "$old_url" "$old_name" "$old_type" "$new_tags" "$new_desc" >> "$tmp_file"
        else
            printf '%s\n' "$raw_line" >> "$tmp_file"
        fi
    done < "$REGISTRY"
    mv -f -- "$tmp_file" "$REGISTRY"

    push_claude_registry "edit $EDIT_NAME"
    generate_manifest
    echo "   ✅ $EDIT_NAME updated"
    exit 0
fi

if [ "$ACTION" = "remove" ]; then
    if [ -z "$REMOVE_NAME" ]; then
        echo "❌ Usage: ./setup.sh --remove <name>"
        exit 1
    fi
    validate_ref_name "$REMOVE_NAME" || { echo "❌ Invalid reference name: $REMOVE_NAME" >&2; exit 1; }
    assert_not_symlink "$REF_DIR"
    assert_not_symlink "$PROJECT_REFS_FILE"
    echo "➖ Removing $REMOVE_NAME from this project..."

    # Find rel_path for this name
    remove_path=""
    while IFS='|' read -r rel_path ref_name; do
        if [ "$ref_name" = "$REMOVE_NAME" ]; then
            remove_path="$rel_path"
            break
        fi
    done < <(read_project_refs)

    # Remove from project-refs.txt (match trimmed name)
    if [ -f "$PROJECT_REFS_FILE" ]; then
        make_temp_file "$REF_DIR" 644
        tmp_file="$LAST_TEMP_FILE"
        while IFS= read -r line || [ -n "$line" ]; do
            trimmed="$(trim_ws "$line")"
            if [ "$trimmed" = "$REMOVE_NAME" ]; then
                continue
            fi
            printf '%s\n' "$line" >> "$tmp_file"
        done < "$PROJECT_REFS_FILE"
        mv -f -- "$tmp_file" "$PROJECT_REFS_FILE"
    fi

    # Remove folder (use rel_path if found, fallback to name)
    target="${remove_path:-$REMOVE_NAME}"
    assert_safe_ref_subpath "$target"
    if [ -d "$REF_DIR/$target" ] && [ ! -L "$REF_DIR/$target" ]; then
        rm -rf -- "$REF_DIR/$target"
        echo "   🗑  references/$target/ deleted"
    fi

    # Clean up empty group folder if this was a grouped ref
    if [[ "$target" == */* ]]; then
        group_name="$(dirname "$target")"
        if assert_safe_ref_subpath "$group_name"; then
            group_dir="$REF_DIR/$group_name"
            if [ -d "$group_dir" ] && [ ! -L "$group_dir" ] && [ -z "$(ls -A "$group_dir" 2>/dev/null)" ]; then
                rmdir -- "$group_dir"
                echo "   🗑  references/$group_name/ (empty group) deleted"
                # Remove empty group header from project-refs.txt
                if [ -f "$PROJECT_REFS_FILE" ]; then
                    make_temp_file "$REF_DIR" 644
                    tmp_file="$LAST_TEMP_FILE"
                    group_base="$(basename "$group_name")"
                    while IFS= read -r line || [ -n "$line" ]; do
                        trimmed="$(trim_ws "$line")"
                        if [ "$trimmed" = "${group_name}/" ] || [ "$trimmed" = "${group_base}/" ]; then
                            continue
                        fi
                        printf '%s\n' "$line" >> "$tmp_file"
                    done < "$PROJECT_REFS_FILE"
                    mv -f -- "$tmp_file" "$PROJECT_REFS_FILE"
                fi
            fi
        fi
    fi

    generate_manifest
    echo "   ✅ $REMOVE_NAME removed (registry unchanged)"
    exit 0
fi

# ─── Default: Clone/Pull + Manifest ───

echo "📦 Setting up EG-DESK references..."
echo ""

sync_claude_registry

while IFS='|' read -r rel_path ref_name; do
    if ! lookup_registry "$ref_name"; then
        echo "   ⚠  $ref_name — not in registry, skipping"
        continue
    fi
    assert_safe_ref_subpath "$rel_path" || continue
    assert_safe_ref_subpath "$ref_name" || continue

    if [ "$REG_TYPE" = "git" ]; then
        if [ -d "$REF_DIR/$rel_path/.git" ]; then
            echo "   ✅ $rel_path (exists)"
        elif [ "$rel_path" != "$ref_name" ] && [ -d "$REF_DIR/$ref_name/.git" ] && [ ! -L "$REF_DIR/$ref_name" ]; then
            # Flat clone exists but grouped path expected → migrate
            echo "   📦 $ref_name → $rel_path (migrating)..."
            mkdir -p -- "$(dirname "$REF_DIR/$rel_path")"
            mv -- "$REF_DIR/$ref_name" "$REF_DIR/$rel_path"
        elif [ -n "$REG_URL" ]; then
            if ! validate_url "$REG_URL"; then
                echo "   ⚠  $rel_path — unsafe URL skipped"
                continue
            fi
            if check_repo_size "$REG_URL" "$ref_name"; then
                echo "   📥 $rel_path (cloning)..."
                mkdir -p -- "$(dirname "$REF_DIR/$rel_path")"
                safe_git clone --depth 1 -- "$REG_URL" "$REF_DIR/$rel_path" 2>/dev/null || echo "   ❌ $rel_path clone failed"
            fi
        fi
    elif [ "$REG_TYPE" = "docs" ]; then
        if [ -d "$REF_DIR/$rel_path" ]; then
            echo "   📁 $rel_path (docs, exists)"
        elif [ "$rel_path" != "$ref_name" ] && [ -d "$REF_DIR/$ref_name" ] && [ ! -L "$REF_DIR/$ref_name" ]; then
            # Flat docs folder exists but grouped path expected → migrate
            echo "   📦 $ref_name → $rel_path (migrating)..."
            mkdir -p -- "$(dirname "$REF_DIR/$rel_path")"
            mv -- "$REF_DIR/$ref_name" "$REF_DIR/$rel_path"
        else
            mkdir -p -- "$REF_DIR/$rel_path"
            echo "   📁 $rel_path (docs, created — add files manually)"
        fi
    fi
done < <(read_project_refs)

generate_manifest
check_health
check_orphans
