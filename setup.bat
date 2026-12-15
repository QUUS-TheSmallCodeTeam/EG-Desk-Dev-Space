@echo off
setlocal enabledelayedexpansion
REM EG-DESK Project References Setup for Windows
REM Mirrors setup.sh: registry TSV lookup, project-refs.txt, manifest generation.
REM Usage: setup.bat [--update | --check | --add name url [--tags t] [--desc d] | --edit name [--tags t] [--desc d] | --remove name]

set "SCRIPT_DIR=%~dp0"
set "REF_DIR=%SCRIPT_DIR%references"
set "REGISTRY=%USERPROFILE%\.claude\reference-registry.tsv"
set "PROJECT_REFS=%REF_DIR%\project-refs.txt"
set "MANIFEST=%REF_DIR%\manifest.tsv"
set "NOTES_DIR=%USERPROFILE%\.claude\reference-notes"
set "CLAUDE_DIR=%USERPROFILE%\.claude"
set "MAX_CLONE_SIZE_KB=512000"

REM ─── Parse arguments ───
set "ACTION="
set "ADD_NAME="
set "ADD_URL="
set "ADD_TAGS="
set "ADD_DESC="
set "EDIT_NAME="
set "REMOVE_NAME="

if "%~1"=="" goto :default_action
if "%~1"=="--update" set "ACTION=update" & goto :run_action
if "%~1"=="--check" set "ACTION=check" & goto :run_action
if "%~1"=="--help" goto :show_help
if "%~1"=="-h" goto :show_help
if "%~1"=="--add" goto :parse_add
if "%~1"=="--add-global" goto :parse_add_global
if "%~1"=="--edit" goto :parse_edit
if "%~1"=="--remove" goto :parse_remove

goto :default_action

:parse_add
set "ACTION=add"
set "ADD_NAME=%~2"
set "ADD_URL=%~3"
shift
shift
shift
:parse_add_opts
if "%~1"=="" goto :run_action
if "%~1"=="--tags" (
    set "ADD_TAGS=%~2"
    shift
    shift
    goto :parse_add_opts
)
if "%~1"=="--desc" (
    set "ADD_DESC=%~2"
    shift
    shift
    goto :parse_add_opts
)
shift
goto :parse_add_opts

:parse_add_global
set "ACTION=add-global"
set "ADD_NAME=%~2"
set "ADD_URL=%~3"
shift
shift
shift
:parse_addg_opts
if "%~1"=="" goto :run_action
if "%~1"=="--tags" (
    set "ADD_TAGS=%~2"
    shift
    shift
    goto :parse_addg_opts
)
if "%~1"=="--desc" (
    set "ADD_DESC=%~2"
    shift
    shift
    goto :parse_addg_opts
)
shift
goto :parse_addg_opts

:parse_edit
set "ACTION=edit"
set "EDIT_NAME=%~2"
shift
shift
:parse_edit_opts
if "%~1"=="" goto :run_action
if "%~1"=="--tags" (
    set "ADD_TAGS=%~2"
    shift
    shift
    goto :parse_edit_opts
)
if "%~1"=="--desc" (
    set "ADD_DESC=%~2"
    shift
    shift
    goto :parse_edit_opts
)
shift
goto :parse_edit_opts

:parse_remove
set "ACTION=remove"
set "REMOVE_NAME=%~2"
goto :run_action

:show_help
echo Usage: setup.bat [options]
echo.
echo Options:
echo   (no args)      Clone/pull references + generate manifest
echo   --update       Git pull all cloned references
echo   --check        Show reference health status
echo   --add ^<name^> ^<url^> --tags ^<t^> --desc ^<d^>   Add a reference (clone + project + registry)
echo   --add-global ^<name^> ^<url^> --tags ^<t^> --desc ^<d^>   Registry only (no clone)
echo   --edit ^<name^> --tags ^<t^> --desc ^<d^>        Edit registry metadata
echo   --remove ^<name^>   Remove from this project (registry unchanged)
goto :eof

REM ─── Actions ───
:run_action

if "!ACTION!"=="check" goto :action_check
if "!ACTION!"=="update" goto :action_update
if "!ACTION!"=="add" goto :action_add
if "!ACTION!"=="add-global" goto :action_add_global
if "!ACTION!"=="edit" goto :action_edit
if "!ACTION!"=="remove" goto :action_remove

:default_action
echo Setting up EG-DESK references...
echo.

REM Sync ~/.claude registry
call :sync_claude_registry

REM Process each ref in project-refs.txt
if not exist "!PROJECT_REFS!" (
    echo(   ERROR: !PROJECT_REFS! not found
    exit /b 1
)
for /f "usebackq tokens=* eol=#" %%r in ("!PROJECT_REFS!") do (
    set "REF_NAME=%%r"
    REM Trim whitespace
    for /f "tokens=*" %%t in ("!REF_NAME!") do set "REF_NAME=%%t"
    if not "!REF_NAME!"=="" call :process_ref "!REF_NAME!"
)

call :generate_manifest
call :check_health
call :check_orphans
goto :eof

:action_check
call :check_health
call :check_orphans
goto :eof

:action_update
echo Updating references...
call :sync_claude_registry
if not exist "!PROJECT_REFS!" (
    echo(   ERROR: !PROJECT_REFS! not found
    exit /b 1
)
for /f "usebackq tokens=* eol=#" %%r in ("!PROJECT_REFS!") do (
    set "REF_NAME=%%r"
    for /f "tokens=*" %%t in ("!REF_NAME!") do set "REF_NAME=%%t"
    if not "!REF_NAME!"=="" call :update_ref "!REF_NAME!"
)
call :generate_manifest
call :check_health
goto :eof

:action_add
if "!ADD_NAME!"=="" (
    echo ERROR: Usage: setup.bat --add ^<name^> ^<url^> --tags ^<tags^> --desc ^<description^>
    exit /b 1
)
if "!ADD_URL!"=="" (
    echo ERROR: Usage: setup.bat --add ^<name^> ^<url^> --tags ^<tags^> --desc ^<description^>
    exit /b 1
)
call :validate_ref_name "!ADD_NAME!" || exit /b 1
call :validate_url "!ADD_URL!" || exit /b 1
call :validate_tsv_field "!ADD_TAGS!" || exit /b 1
call :validate_tsv_field "!ADD_DESC!" || exit /b 1
echo(Adding !ADD_NAME!...

REM Clone if not exists
if not exist "!REF_DIR!\!ADD_NAME!" (
    echo(   Cloning !ADD_NAME!...
    if not exist "!REF_DIR!" mkdir "!REF_DIR!"
    git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.file.allow=never clone --depth 1 -- "!ADD_URL!" "!REF_DIR!\!ADD_NAME!" || (
        echo    ERROR: Clone failed
        exit /b 1
    )
)

REM Add to project-refs.txt
findstr /l /x /c:"!ADD_NAME!" "!PROJECT_REFS!" >nul 2>&1 || echo(!ADD_NAME!>>"!PROJECT_REFS!"

REM Upsert registry
if not exist "!CLAUDE_DIR!" mkdir "!CLAUDE_DIR!"
findstr /l /c:"	!ADD_NAME!	" "!REGISTRY!" >nul 2>&1 || (
    echo(!ADD_URL!	!ADD_NAME!	git	!ADD_TAGS!	!ADD_DESC!>>"!REGISTRY!"
)

call :push_claude_registry "add !ADD_NAME!"
call :generate_manifest
echo(   Done: !ADD_NAME! added
goto :eof

:action_add_global
if "!ADD_NAME!"=="" (
    echo ERROR: Usage: setup.bat --add-global ^<name^> ^<url^> --tags ^<tags^> --desc ^<description^>
    exit /b 1
)
if "!ADD_URL!"=="" (
    echo ERROR: Usage: setup.bat --add-global ^<name^> ^<url^> --tags ^<tags^> --desc ^<description^>
    exit /b 1
)
call :validate_ref_name "!ADD_NAME!" || exit /b 1
call :validate_url "!ADD_URL!" || exit /b 1
call :validate_tsv_field "!ADD_TAGS!" || exit /b 1
call :validate_tsv_field "!ADD_DESC!" || exit /b 1
echo(Adding !ADD_NAME! to global registry only...
if not exist "!CLAUDE_DIR!" mkdir "!CLAUDE_DIR!"
findstr /l /c:"	!ADD_NAME!	" "!REGISTRY!" >nul 2>&1 || (
    echo(!ADD_URL!	!ADD_NAME!	git	!ADD_TAGS!	!ADD_DESC!>>"!REGISTRY!"
)
call :push_claude_registry "add-global !ADD_NAME!"
echo(   Done: !ADD_NAME! added to registry (not cloned)
goto :eof

:action_edit
if "!EDIT_NAME!"=="" (
    echo ERROR: Usage: setup.bat --edit ^<name^> --tags ^<tags^> --desc ^<description^>
    exit /b 1
)
call :validate_ref_name "!EDIT_NAME!" || exit /b 1
call :validate_tsv_field "!ADD_TAGS!" || exit /b 1
call :validate_tsv_field "!ADD_DESC!" || exit /b 1
echo(Editing !EDIT_NAME! in global registry...

REM Find and replace line in registry (simplified: rewrite whole file)
set "FOUND=0"
if exist "!REGISTRY!.tmp" del /f /q "!REGISTRY!.tmp"
for /f "usebackq tokens=1,2,3,4,5 delims=	" %%a in ("!REGISTRY!") do (
    set "ROW_A=%%a"
    set "ROW_B=%%b"
    set "ROW_C=%%c"
    set "ROW_D=%%d"
    set "ROW_E=%%e"
    if "!ROW_B!"=="!EDIT_NAME!" (
        set "FOUND=1"
        set "NEW_TAGS=!ADD_TAGS!"
        set "NEW_DESC=!ADD_DESC!"
        if "!NEW_TAGS!"=="" set "NEW_TAGS=!ROW_D!"
        if "!NEW_DESC!"=="" set "NEW_DESC=!ROW_E!"
        echo(!ROW_A!	!ROW_B!	!ROW_C!	!NEW_TAGS!	!NEW_DESC!>>"!REGISTRY!.tmp"
    ) else (
        echo(!ROW_A!	!ROW_B!	!ROW_C!	!ROW_D!	!ROW_E!>>"!REGISTRY!.tmp"
    )
)
if "!FOUND!"=="0" (
    echo(   ERROR: !EDIT_NAME! not found in registry
    if exist "!REGISTRY!.tmp" del /f /q "!REGISTRY!.tmp"
    exit /b 1
)
move /y "!REGISTRY!.tmp" "!REGISTRY!" >nul
call :push_claude_registry "edit !EDIT_NAME!"
call :generate_manifest
echo(   Done: !EDIT_NAME! updated
goto :eof

:action_remove
if "!REMOVE_NAME!"=="" (
    echo ERROR: Usage: setup.bat --remove ^<name^>
    exit /b 1
)
call :validate_ref_name "!REMOVE_NAME!" || exit /b 1
echo(Removing !REMOVE_NAME! from this project...

REM Remove from project-refs.txt
if exist "!PROJECT_REFS!" (
    findstr /v /l /x /c:"!REMOVE_NAME!" "!PROJECT_REFS!" > "!PROJECT_REFS!.tmp" 2>nul
    move /y "!PROJECT_REFS!.tmp" "!PROJECT_REFS!" >nul
)

REM Remove folder (strictly inside REF_DIR and never a symlink/junction)
set "TARGET_DIR=!REF_DIR!\!REMOVE_NAME!"
if exist "!TARGET_DIR!" (
    for %%A in ("!TARGET_DIR!") do set "TARGET_ATTR=%%~aA"
    echo(!TARGET_ATTR!| findstr /i "l" >nul && (
        echo(   ERROR: Refusing to delete symlink or junction: !TARGET_DIR!
        exit /b 1
    )
    rmdir /s /q "!TARGET_DIR!"
    echo(   Deleted references\!REMOVE_NAME!\
)

call :generate_manifest
echo(   Done: !REMOVE_NAME! removed (registry unchanged)
goto :eof

REM ─── Validation Subroutines ───

:validate_ref_name
set "_VNAME=%~1"
if "!_VNAME!"=="" (
    echo ERROR: Invalid empty reference name
    exit /b 1
)
if "!_VNAME!"=="." (
    echo ERROR: Invalid reference name: .
    exit /b 1
)
if "!_VNAME!"==".." (
    echo ERROR: Invalid reference name: ..
    exit /b 1
)
echo(!_VNAME!| findstr /r /x /c:"^[A-Za-z0-9._][A-Za-z0-9._-]*$" >nul || (
    echo(ERROR: Invalid reference name: !_VNAME!
    exit /b 1
)
exit /b 0

:validate_url
set "_VURL=%~1"
if "!_VURL!"=="" (
    echo ERROR: Invalid empty URL
    exit /b 1
)
if "!_VURL:~0,1!"=="-" (
    echo(ERROR: Refusing flag-like URL: !_VURL!
    exit /b 1
)
echo(!_VURL!| findstr /r /x /c:"^[A-Za-z0-9:/._@~-][A-Za-z0-9:/._@~-]*$" >nul || (
    echo(ERROR: Unsafe characters in URL: !_VURL!
    exit /b 1
)
set "_URL_OK=0"
if /i "!_VURL:~0,8!"=="https://" set "_URL_OK=1"
if /i "!_VURL:~0,7!"=="http://" set "_URL_OK=1"
if /i "!_VURL:~0,6!"=="ssh://" set "_URL_OK=1"
if /i "!_VURL:~0,4!"=="git@" set "_URL_OK=1"
if "!_URL_OK!"=="0" (
    echo(ERROR: Unsupported or unsafe URL scheme: !_VURL!
    exit /b 1
)
exit /b 0

:validate_tsv_field
set "_VFIELD=%~1"
if "!_VFIELD!"=="" exit /b 0
echo(!_VFIELD!| findstr /l /c:"	" >nul && (
    echo ERROR: Tabs are not allowed in metadata fields
    exit /b 1
)
exit /b 0

REM ─── Subroutines ───

:sync_claude_registry
if exist "!CLAUDE_DIR!\.git" (
    echo    Syncing ~/.claude registry...
    pushd "!CLAUDE_DIR!" && (
        git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.file.allow=never pull --rebase 2>nul || echo    WARNING: ~/.claude git pull failed
        popd
    )
)
goto :eof

:push_claude_registry
set "_COMMIT_MSG=%~1"
if exist "!CLAUDE_DIR!\.git" (
    pushd "!CLAUDE_DIR!" && (
        git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.file.allow=never add -- reference-registry.tsv 2>nul
        git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.file.allow=never commit -m "registry: !_COMMIT_MSG!" 2>nul
        git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.file.allow=never pull --rebase 2>nul
        git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.file.allow=never push 2>nul || echo    WARNING: ~/.claude git push failed
        popd
    )
)
goto :eof

:process_ref
set "R_NAME=%~1"
call :validate_ref_name "!R_NAME!" || goto :eof
call :lookup_registry "!R_NAME!"
if "!REG_URL!"=="" if not "!REG_TYPE!"=="docs" (
    echo(   WARNING: !R_NAME! not in registry, skipping
    goto :eof
)
if "!REG_TYPE!"=="git" (
    if exist "!REF_DIR!\!R_NAME!\.git" (
        echo(   OK: !R_NAME! ^(exists^)
    ) else if not "!REG_URL!"=="" (
        call :validate_url "!REG_URL!" || goto :eof
        echo(   Cloning !R_NAME!...
        if not exist "!REF_DIR!" mkdir "!REF_DIR!"
        git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.file.allow=never clone --depth 1 -- "!REG_URL!" "!REF_DIR!\!R_NAME!" 2>nul || echo(   ERROR: !R_NAME! clone failed
    )
) else if "!REG_TYPE!"=="docs" (
    if exist "!REF_DIR!\!R_NAME!" (
        echo(   OK: !R_NAME! ^(docs, exists^)
    ) else (
        mkdir "!REF_DIR!\!R_NAME!"
        echo(   Created: !R_NAME! ^(docs — add files manually^)
    )
)
goto :eof

:update_ref
set "R_NAME=%~1"
call :validate_ref_name "!R_NAME!" || goto :eof
call :lookup_registry "!R_NAME!"
if "!REG_URL!"=="" goto :eof
if "!REG_TYPE!"=="git" (
    if exist "!REF_DIR!\!R_NAME!\.git" (
        echo(   Pulling !R_NAME!...
        pushd "!REF_DIR!\!R_NAME!" && (
            git -c core.fsmonitor=false -c core.hooksPath=/dev/null -c protocol.file.allow=never pull 2>nul || echo(   WARNING: !R_NAME! pull failed
            popd
        )
    )
)
goto :eof

:lookup_registry
set "REG_URL="
set "REG_NAME="
set "REG_TYPE="
set "REG_TAGS="
set "REG_DESC="
set "_TARGET=%~1"
if not exist "!REGISTRY!" goto :eof
for /f "usebackq tokens=1,2,3,4,5 delims=	" %%a in ("!REGISTRY!") do (
    set "LINE_START=%%a"
    set "LINE_NAME=%%b"
    if not "!LINE_START:~0,1!"=="#" (
        if "!LINE_NAME!"=="!_TARGET!" (
            set "REG_URL=%%a"
            set "REG_NAME=%%b"
            set "REG_TYPE=%%c"
            set "REG_TAGS=%%d"
            set "REG_DESC=%%e"
            goto :eof
        )
    )
)
goto :eof

:generate_manifest
echo # Auto-generated by setup.bat — do not edit manually> "!MANIFEST!"
echo # Source: ~/.claude/reference-registry.tsv>> "!MANIFEST!"
echo # Format: name^<TAB^>type^<TAB^>tags^<TAB^>description^<TAB^>status^<TAB^>has_note>> "!MANIFEST!"

if not exist "!PROJECT_REFS!" goto :eof
for /f "usebackq tokens=* eol=#" %%r in ("!PROJECT_REFS!") do (
    set "M_NAME=%%r"
    for /f "tokens=*" %%t in ("!M_NAME!") do set "M_NAME=%%t"
    if not "!M_NAME!"=="" call :manifest_entry "!M_NAME!"
)
goto :eof

:manifest_entry
set "_M_ITEM=%~1"
call :validate_ref_name "!_M_ITEM!" || goto :eof
call :lookup_registry "!_M_ITEM!"
if "!REG_NAME!"=="" goto :eof

set "STATUS=not-cloned"
if "!REG_TYPE!"=="git" (
    if exist "!REF_DIR!\!_M_ITEM!\.git" set "STATUS=cloned"
) else if "!REG_TYPE!"=="docs" (
    if exist "!REF_DIR!\!_M_ITEM!" set "STATUS=present"
)

set "HAS_NOTE=no"
if exist "!NOTES_DIR!\!_M_ITEM!.md" set "HAS_NOTE=yes"

echo(!REG_NAME!	!REG_TYPE!	!REG_TAGS!	!REG_DESC!	!STATUS!	!HAS_NOTE!>>"!MANIFEST!"
goto :eof

:check_health
echo.
echo Reference Health Check
echo =========================
set "HEALTHY=0"
set "MISSING=0"
if not exist "!PROJECT_REFS!" goto :health_done
for /f "usebackq tokens=* eol=#" %%r in ("!PROJECT_REFS!") do (
    set "H_NAME=%%r"
    for /f "tokens=*" %%t in ("!H_NAME!") do set "H_NAME=%%t"
    if not "!H_NAME!"=="" call :health_entry "!H_NAME!"
)
:health_done
echo.
echo    Healthy: !HEALTHY! ^| Missing: !MISSING!
goto :eof

:health_entry
set "_H_ITEM=%~1"
call :validate_ref_name "!_H_ITEM!" || goto :eof
call :lookup_registry "!_H_ITEM!"
if "!REG_NAME!"=="" (
    echo(   WARNING: !_H_ITEM! not in registry
    goto :eof
)
if "!REG_TYPE!"=="git" (
    if exist "!REF_DIR!\!_H_ITEM!\.git" (
        echo(   OK: !_H_ITEM! ^(git^)
        set /a HEALTHY+=1
    ) else (
        echo(   MISSING: !_H_ITEM! ^(not cloned^)
        set /a MISSING+=1
    )
) else if "!REG_TYPE!"=="docs" (
    if exist "!REF_DIR!\!_H_ITEM!" (
        echo(   OK: !_H_ITEM! ^(docs^)
        set /a HEALTHY+=1
    ) else (
        echo(   MISSING: !_H_ITEM! ^(docs, missing^)
        set /a MISSING+=1
    )
)
goto :eof

:check_orphans
if not exist "!REF_DIR!" goto :eof
for /d %%d in ("!REF_DIR!\*") do (
    set "DIR_NAME=%%~nxd"
    set "IS_REF=0"
    if exist "!PROJECT_REFS!" (
        findstr /l /x /c:"!DIR_NAME!" "!PROJECT_REFS!" >nul 2>&1 && set "IS_REF=1"
    )
    if "!IS_REF!"=="0" (
        echo(   WARNING: references\!DIR_NAME!\ is not in project-refs.txt
        echo(      Remove: setup.bat --remove !DIR_NAME!
        echo(      Keep:   Add '!DIR_NAME!' to references\project-refs.txt
    )
)
goto :eof
